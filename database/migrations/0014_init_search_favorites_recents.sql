-- 0014_init_search_favorites_recents.sql
-- Phase 20 Universal Search, Favorites, Recents & Command Palette:
-- Enable pg_trgm trigram matching alongside full-text tsvector indexing, seed canonical search permissions,
-- create tenant-isolated search projections, index checkpoint/recovery state, per-user favorites, and
-- per-user recent items strictly enforcing FORCE ROW LEVEL SECURITY.

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- 1. Seed canonical Phase 20 dot-notation permissions
INSERT INTO permissions (code, module_slug, resource, action, description, is_sensitive)
VALUES
  ('search.global.query', 'search', 'global', 'query', 'Query permission-filtered global search, autocomplete suggestions, recent items, and command palette', FALSE),
  ('search.preferences.manage', 'search', 'preferences', 'manage', 'Pin/unpin personal favorites and manage recent items and saved search history', FALSE),
  ('search.index.manage', 'search', 'index', 'manage', 'Inspect search index sync health, trigger full rebuilds, and purge stale projections', TRUE)
ON CONFLICT (code) DO NOTHING;

-- Backfill Phase 20 permissions cleanly across system roles
INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.module_slug = 'search'
WHERE r.is_system = TRUE AND r.code IN ('OWNER', 'ORG_ADMIN')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'search.global.query',
  'search.preferences.manage'
)
WHERE r.is_system = TRUE AND r.code IN ('FINANCE_MANAGER', 'INVENTORY_OPERATOR', 'VIEWER')
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Authoritative Tenant-Isolated Search Index Projections
-- ---------------------------------------------------------------------------

CREATE TABLE search_index_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  entity_type VARCHAR(48) NOT NULL
    CHECK (entity_type IN (
      'PRODUCT',
      'CUSTOMER',
      'SUPPLIER',
      'DOCUMENT',
      'WORKFLOW_DEFINITION',
      'WORKFLOW_INSTANCE',
      'COMPANY',
      'BRANCH',
      'DEPARTMENT',
      'BACKGROUND_JOB'
    )),
  entity_id UUID NOT NULL,
  company_id UUID NULL,
  branch_id UUID NULL,
  owner_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  title VARCHAR(255) NOT NULL,
  subtitle VARCHAR(300) NULL,
  identifier VARCHAR(120) NULL,
  category VARCHAR(80) NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
  searchable_text TEXT NOT NULL DEFAULT '',
  search_vector TSVECTOR GENERATED ALWAYS AS (
    to_tsvector(
      'simple',
      coalesce(title, '') || ' ' ||
      coalesce(identifier, '') || ' ' ||
      coalesce(subtitle, '') || ' ' ||
      coalesce(category, '') || ' ' ||
      coalesce(searchable_text, '')
    )
  ) STORED,
  required_permission VARCHAR(120) NOT NULL,
  sensitivity_level VARCHAR(16) NOT NULL DEFAULT 'NORMAL'
    CHECK (sensitivity_level IN ('NORMAL', 'RESTRICTED', 'HIGH')),
  action_url VARCHAR(300) NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  entity_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  indexed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, entity_type, entity_id),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_search_entries_tsv
  ON search_index_entries USING GIN (search_vector);

CREATE INDEX idx_search_entries_trgm_title
  ON search_index_entries USING GIN (title gin_trgm_ops);

CREATE INDEX idx_search_entries_trgm_identifier
  ON search_index_entries USING GIN (identifier gin_trgm_ops);

CREATE INDEX idx_search_entries_filters
  ON search_index_entries (organization_id, entity_type, status, branch_id, entity_updated_at DESC);

CREATE TRIGGER trg_search_index_entries_updated_at
  BEFORE UPDATE ON search_index_entries
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE search_index_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE search_index_entries FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_search_index_entries ON search_index_entries
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON search_index_entries TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 3. Search Index Sync Checkpoint & Failure Visibility
-- ---------------------------------------------------------------------------

CREATE TABLE search_index_checkpoints (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL UNIQUE REFERENCES organizations(id) ON DELETE RESTRICT,
  last_sync_status VARCHAR(24) NOT NULL DEFAULT 'IDLE'
    CHECK (last_sync_status IN ('IDLE', 'RUNNING', 'SUCCEEDED', 'FAILED')),
  last_synced_at TIMESTAMPTZ NULL,
  last_rebuilt_at TIMESTAMPTZ NULL,
  indexed_count INTEGER NOT NULL DEFAULT 0 CHECK (indexed_count >= 0),
  failed_count INTEGER NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  last_error_message TEXT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_search_index_checkpoints_updated_at
  BEFORE UPDATE ON search_index_checkpoints
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE search_index_checkpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE search_index_checkpoints FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_search_index_checkpoints ON search_index_checkpoints
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON search_index_checkpoints TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 4. User Favorites (Tenant & User Partitioned, Re-Authorized on Access)
-- ---------------------------------------------------------------------------

CREATE TABLE user_favorites (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  item_type VARCHAR(32) NOT NULL
    CHECK (item_type IN ('PAGE', 'RECORD', 'REPORT', 'DASHBOARD', 'WORKFLOW')),
  entity_type VARCHAR(48) NULL,
  entity_id UUID NULL,
  title VARCHAR(200) NOT NULL,
  subtitle VARCHAR(255) NULL,
  action_url VARCHAR(300) NOT NULL,
  required_permission VARCHAR(120) NULL,
  company_id UUID NULL,
  branch_id UUID NULL,
  pinned_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_user_favorites_entity_uniq
  ON user_favorites (organization_id, user_id, item_type, entity_type, entity_id)
  WHERE entity_id IS NOT NULL;

CREATE UNIQUE INDEX idx_user_favorites_page_uniq
  ON user_favorites (organization_id, user_id, item_type, action_url)
  WHERE entity_id IS NULL;

CREATE INDEX idx_user_favorites_user_list
  ON user_favorites (organization_id, user_id, pinned_order ASC, created_at DESC);

CREATE TRIGGER trg_user_favorites_updated_at
  BEFORE UPDATE ON user_favorites
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE user_favorites ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_favorites FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_user_favorites ON user_favorites
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON user_favorites TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 5. User Recent Items (Records, Screens, Queries & Actions)
-- ---------------------------------------------------------------------------

CREATE TABLE user_recent_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  item_type VARCHAR(32) NOT NULL
    CHECK (item_type IN ('PAGE', 'RECORD', 'SEARCH_QUERY', 'ACTION', 'REPORT')),
  entity_type VARCHAR(48) NULL,
  entity_id UUID NULL,
  title VARCHAR(200) NOT NULL,
  subtitle VARCHAR(255) NULL,
  action_url VARCHAR(300) NULL,
  search_query VARCHAR(200) NULL,
  required_permission VARCHAR(120) NULL,
  company_id UUID NULL,
  branch_id UUID NULL,
  access_count INTEGER NOT NULL DEFAULT 1 CHECK (access_count >= 1),
  last_accessed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_user_recent_items_entity_uniq
  ON user_recent_items (organization_id, user_id, item_type, entity_type, entity_id)
  WHERE entity_id IS NOT NULL;

CREATE UNIQUE INDEX idx_user_recent_items_page_uniq
  ON user_recent_items (organization_id, user_id, item_type, action_url)
  WHERE entity_id IS NULL AND action_url IS NOT NULL;

CREATE UNIQUE INDEX idx_user_recent_items_query_uniq
  ON user_recent_items (organization_id, user_id, LOWER(TRIM(search_query)))
  WHERE item_type = 'SEARCH_QUERY' AND search_query IS NOT NULL;

CREATE INDEX idx_user_recent_items_user_list
  ON user_recent_items (organization_id, user_id, last_accessed_at DESC);

CREATE TRIGGER trg_user_recent_items_updated_at
  BEFORE UPDATE ON user_recent_items
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE user_recent_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_recent_items FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_user_recent_items ON user_recent_items
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON user_recent_items TO erp_app_runtime;
