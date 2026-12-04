-- 0009_init_configuration_and_modules.sql
-- Phase 15 Configuration, Feature/Module Registry, Precedence & Atomic Numbering:
-- Dot-notation permissions, canonical platform configuration/module catalogs,
-- tenant-scoped entries & immutable revision history, dependency-enforced module activation,
-- scoped feature flags & overrides, and concurrency-safe numbering counters with FORCE RLS.

-- 1. Seed canonical Phase 15 dot-notation permissions
INSERT INTO permissions (code, module_slug, resource, action, description, is_sensitive)
VALUES
  ('system.settings.view', 'system', 'settings', 'view', 'Inspect scoped configuration entries, effective values, modules, flags, and numbering series', FALSE),
  ('system.settings.edit', 'system', 'settings', 'edit', 'Create, validate, lock, and modify scoped configuration entries', TRUE),
  ('system.settings.rollback', 'system', 'settings', 'rollback', 'Roll back configuration entries to previous immutable revision snapshots', TRUE),
  ('system.modules.manage', 'system', 'modules', 'manage', 'Enable or disable organization ERP modules subject to dependency checks', TRUE),
  ('system.features.manage', 'system', 'features', 'manage', 'Configure scoped feature flags and rollout overrides cleanly', TRUE),
  ('system.numbering.manage', 'system', 'numbering', 'manage', 'Configure scoped numbering series patterns, resets, and sequences', TRUE)
ON CONFLICT (code) DO NOTHING;

-- Backfill Phase 15 permissions for existing system roles cleanly
INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'system.settings.view',
  'system.settings.edit',
  'system.settings.rollback',
  'system.modules.manage',
  'system.features.manage',
  'system.numbering.manage'
)
WHERE r.is_system = TRUE AND r.code IN ('OWNER', 'ORG_ADMIN')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN ('system.settings.view')
WHERE r.is_system = TRUE AND r.code IN ('FINANCE_MANAGER', 'INVENTORY_OPERATOR', 'VIEWER')
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Platform Default Configuration & Module Dependency Catalogs (Read-Only for Runtime)
-- ---------------------------------------------------------------------------

CREATE TABLE platform_configuration_definitions (
  config_key VARCHAR(120) PRIMARY KEY,
  category VARCHAR(64) NOT NULL,
  label VARCHAR(160) NOT NULL,
  description TEXT NULL,
  value_type VARCHAR(32) NOT NULL
    CHECK (value_type IN ('BOOLEAN', 'INTEGER', 'DECIMAL', 'STRING', 'ENUM', 'JSON')),
  default_value JSONB NOT NULL,
  validation_rules JSONB NOT NULL DEFAULT '{}'::jsonb,
  allowed_scopes JSONB NOT NULL DEFAULT '["ORGANIZATION","COMPANY","BRANCH"]'::jsonb,
  is_security_critical BOOLEAN NOT NULL DEFAULT FALSE,
  is_lockable BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

GRANT SELECT ON platform_configuration_definitions TO erp_app_runtime;

INSERT INTO platform_configuration_definitions
  (config_key, category, label, description, value_type, default_value, validation_rules, allowed_scopes, is_security_critical, is_lockable)
VALUES
  (
    'localization.date_format',
    'LOCALIZATION',
    'Date Display Format',
    'Default ISO/regional date pattern inherited down to user preferences.',
    'ENUM',
    '"YYYY-MM-DD"'::jsonb,
    '{"enumValues":["YYYY-MM-DD","DD/MM/YYYY","MM/DD/YYYY","DD-MMM-YYYY"]}'::jsonb,
    '["ORGANIZATION","COMPANY","BRANCH","ROLE","USER"]'::jsonb,
    FALSE,
    FALSE
  ),
  (
    'ui.default_table_page_size',
    'GENERAL',
    'Default Table Page Size',
    'Default row count across list workspaces when not narrowed by user preferences.',
    'INTEGER',
    '25'::jsonb,
    '{"min":10,"max":100}'::jsonb,
    '["ORGANIZATION","COMPANY","ROLE","USER"]'::jsonb,
    FALSE,
    FALSE
  ),
  (
    'inventory.allow_negative_stock',
    'INVENTORY',
    'Allow Negative Stock Balances',
    'Controls whether inventory issues can drive on-hand quantity below zero.',
    'BOOLEAN',
    'false'::jsonb,
    '{}'::jsonb,
    '["ORGANIZATION","COMPANY","BRANCH"]'::jsonb,
    FALSE,
    TRUE
  ),
  (
    'inventory.valuation_method',
    'INVENTORY',
    'Default Inventory Valuation Method',
    'Authoritative stock costing strategy lockable once stock movements exist.',
    'ENUM',
    '"WEIGHTED_AVERAGE"'::jsonb,
    '{"enumValues":["WEIGHTED_AVERAGE","FIFO","STANDARD_COST"]}'::jsonb,
    '["ORGANIZATION","COMPANY"]'::jsonb,
    FALSE,
    TRUE
  ),
  (
    'finance.require_dual_approval',
    'FINANCE',
    'Require Dual Journal Approval',
    'Enforces maker-checker journal approval policy cleanly across financial operations.',
    'BOOLEAN',
    'true'::jsonb,
    '{}'::jsonb,
    '["ORGANIZATION","COMPANY"]'::jsonb,
    FALSE,
    TRUE
  ),
  (
    'finance.approval_threshold_amount',
    'FINANCE',
    'Secondary Approval Threshold',
    'Monetary limit above which executive sign-off is required.',
    'DECIMAL',
    '"10000.0000"'::jsonb,
    '{"min":"0.0000","max":"1000000000.0000"}'::jsonb,
    '["ORGANIZATION","COMPANY","BRANCH"]'::jsonb,
    FALSE,
    FALSE
  ),
  (
    'sales.default_quote_validity_days',
    'SALES',
    'Quote Validity Window (Days)',
    'Default validity duration for newly generated sales quotations.',
    'INTEGER',
    '30'::jsonb,
    '{"min":1,"max":365}'::jsonb,
    '["ORGANIZATION","COMPANY","BRANCH"]'::jsonb,
    FALSE,
    FALSE
  ),
  (
    'documents.max_retention_days',
    'DOCUMENTS',
    'Default Document Retention (Days)',
    'Retention lifespan for uploaded records unless explicitly customized per file.',
    'INTEGER',
    '2555'::jsonb,
    '{"min":30,"max":36500}'::jsonb,
    '["ORGANIZATION","COMPANY"]'::jsonb,
    FALSE,
    FALSE
  ),
  (
    'documents.require_clean_scan_download',
    'SECURITY',
    'Require Clean AV Scan Before Download',
    'Mandatory security invariant blocking downloads of pending or quarantined files.',
    'BOOLEAN',
    'true'::jsonb,
    '{"immutableTrue":true}'::jsonb,
    '["ORGANIZATION"]'::jsonb,
    TRUE,
    TRUE
  ),
  (
    'security.rbac.fail_closed',
    'SECURITY',
    'RBAC Default-Deny Enforcement',
    'Platform security invariant requiring explicit authorization for every protected endpoint.',
    'BOOLEAN',
    'true'::jsonb,
    '{"immutableTrue":true}'::jsonb,
    '["ORGANIZATION"]'::jsonb,
    TRUE,
    TRUE
  ),
  (
    'security.audit.immutable_logs',
    'SECURITY',
    'Immutable Audit Log Preservation',
    'Security invariant guaranteeing audit records cannot be mutated or bypassed via configuration.',
    'BOOLEAN',
    'true'::jsonb,
    '{"immutableTrue":true}'::jsonb,
    '["ORGANIZATION"]'::jsonb,
    TRUE,
    TRUE
  )
ON CONFLICT (config_key) DO NOTHING;

CREATE TABLE platform_module_definitions (
  module_key VARCHAR(64) PRIMARY KEY,
  name VARCHAR(140) NOT NULL,
  category VARCHAR(64) NOT NULL,
  description TEXT NULL,
  dependencies JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_core BOOLEAN NOT NULL DEFAULT FALSE,
  default_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INTEGER NOT NULL DEFAULT 100,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

GRANT SELECT ON platform_module_definitions TO erp_app_runtime;

INSERT INTO platform_module_definitions
  (module_key, name, category, description, dependencies, is_core, default_enabled, sort_order)
VALUES
  ('CORE_PLATFORM', 'Core Identity, Auth & Security', 'FOUNDATION', 'Authentication, RBAC, audit logs, and tenant isolation foundation.', '[]'::jsonb, TRUE, TRUE, 10),
  ('CONFIGURATION', 'Configuration & Registry', 'FOUNDATION', 'Scoped settings, module registry, feature flags, and atomic numbering.', '["CORE_PLATFORM"]'::jsonb, TRUE, TRUE, 20),
  ('MASTER_DATA', 'Master & Reference Data', 'FOUNDATION', 'Shared products, services, customers, suppliers, currencies, taxes, and UOMs.', '["CORE_PLATFORM"]'::jsonb, FALSE, TRUE, 30),
  ('DOCUMENTS', 'Document & File Management', 'FOUNDATION', 'Tenant-isolated versioned file vault, malware quarantine, and record links.', '["CORE_PLATFORM"]'::jsonb, FALSE, TRUE, 40),
  ('INVENTORY', 'Inventory & Stock Engine', 'OPERATIONS', 'Stock ledger movements, balances, reservations, and stock valuation.', '["MASTER_DATA"]'::jsonb, FALSE, TRUE, 50),
  ('WAREHOUSE', 'Warehouse & Bin Management', 'OPERATIONS', 'Multi-warehouse zones, bins, pick/pack waves, and stock transfers.', '["INVENTORY"]'::jsonb, FALSE, FALSE, 60),
  ('PURCHASING', 'Purchasing & Procurement', 'OPERATIONS', 'Purchase requisitions, purchase orders, receipts, and supplier returns.', '["MASTER_DATA"]'::jsonb, FALSE, TRUE, 70),
  ('SALES', 'Sales Orders & Fulfillment', 'OPERATIONS', 'Quotations, sales orders, fulfillment, and customer invoicing readiness.', '["MASTER_DATA"]'::jsonb, FALSE, TRUE, 80),
  ('POS', 'Point of Sale (POS)', 'OPERATIONS', 'Retail counter billing requiring Sales orders, Master Data, and Inventory.', '["SALES","INVENTORY","MASTER_DATA"]'::jsonb, FALSE, FALSE, 90),
  ('CRM', 'Customer Relationship Management', 'OPERATIONS', 'Leads, opportunities, customer communications, and pipeline tracking.', '["MASTER_DATA"]'::jsonb, FALSE, FALSE, 100),
  ('ACCOUNTING', 'Accounting & General Ledger', 'FINANCE', 'Chart of accounts, journals, AR/AP ledgers, fiscal periods, and tax reporting.', '["CORE_PLATFORM","MASTER_DATA"]'::jsonb, FALSE, TRUE, 110),
  ('HR', 'Human Resources & Payroll', 'ENTERPRISE', 'Employee directory, attendance, leave management, and payroll processing.', '["CORE_PLATFORM"]'::jsonb, FALSE, FALSE, 120),
  ('MANUFACTURING', 'Manufacturing & MRP', 'ENTERPRISE', 'Bills of materials, work orders, routing, and material consumption.', '["MASTER_DATA","INVENTORY"]'::jsonb, FALSE, FALSE, 130),
  ('WORKFLOW', 'Workflow & Approval Engine', 'FOUNDATION', 'Governed state transitions and multi-step maker-checker approvals.', '["CORE_PLATFORM","CONFIGURATION"]'::jsonb, FALSE, TRUE, 140),
  ('NOTIFICATIONS', 'Notification Engine', 'FOUNDATION', 'In-app alerts, templated digests, and channel delivery tracking.', '["CORE_PLATFORM"]'::jsonb, FALSE, TRUE, 150),
  ('REPORTING', 'Reporting & Business Intelligence', 'INTELLIGENCE', 'Cross-module analytical dashboards, financial statements, and exports.', '["CORE_PLATFORM","MASTER_DATA"]'::jsonb, FALSE, TRUE, 160)
ON CONFLICT (module_key) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 3. Scoped Configuration Entries & Immutable Revision History
-- ---------------------------------------------------------------------------

CREATE TABLE configuration_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  config_key VARCHAR(120) NOT NULL REFERENCES platform_configuration_definitions(config_key) ON DELETE RESTRICT,
  scope_type VARCHAR(32) NOT NULL CHECK (scope_type IN ('ORGANIZATION', 'COMPANY', 'BRANCH', 'ROLE', 'USER')),
  scope_id UUID NULL,
  value_json JSONB NOT NULL,
  is_locked BOOLEAN NOT NULL DEFAULT FALSE,
  lock_reason TEXT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id)
);

CREATE UNIQUE INDEX idx_config_entries_unique_scope
  ON configuration_entries (
    organization_id,
    config_key,
    scope_type,
    COALESCE(scope_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );

CREATE TRIGGER trg_configuration_entries_updated_at
  BEFORE UPDATE ON configuration_entries
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE configuration_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE configuration_entries FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_configuration_entries ON configuration_entries
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON configuration_entries TO erp_app_runtime;

CREATE TABLE configuration_revisions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  entry_id UUID NOT NULL,
  config_key VARCHAR(120) NOT NULL,
  scope_type VARCHAR(32) NOT NULL,
  scope_id UUID NULL,
  version_number INTEGER NOT NULL CHECK (version_number >= 1),
  previous_value JSONB NULL,
  new_value JSONB NOT NULL,
  revision_status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE'
    CHECK (revision_status IN ('ACTIVE', 'SUPERSEDED', 'ROLLED_BACK')),
  change_reason TEXT NULL,
  actor_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, entry_id, version_number),
  FOREIGN KEY (organization_id, entry_id)
    REFERENCES configuration_entries(organization_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_config_revisions_entry_ver
  ON configuration_revisions (organization_id, entry_id, version_number DESC);

ALTER TABLE configuration_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE configuration_revisions FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_configuration_revisions ON configuration_revisions
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON configuration_revisions TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 4. Organization Module Enablement States
-- ---------------------------------------------------------------------------

CREATE TABLE organization_modules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  module_key VARCHAR(64) NOT NULL REFERENCES platform_module_definitions(module_key) ON DELETE RESTRICT,
  status VARCHAR(32) NOT NULL DEFAULT 'ENABLED' CHECK (status IN ('ENABLED', 'DISABLED')),
  disabled_at TIMESTAMPTZ NULL,
  change_reason TEXT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, module_key)
);

CREATE TRIGGER trg_organization_modules_updated_at
  BEFORE UPDATE ON organization_modules
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE organization_modules ENABLE ROW LEVEL SECURITY;
ALTER TABLE organization_modules FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_organization_modules ON organization_modules
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON organization_modules TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 5. Scoped Feature Flags & Overrides
-- ---------------------------------------------------------------------------

CREATE TABLE feature_flags (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  flag_key VARCHAR(120) NOT NULL,
  name VARCHAR(140) NOT NULL,
  description TEXT NULL,
  is_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  rollout_percent INTEGER NOT NULL DEFAULT 100 CHECK (rollout_percent BETWEEN 0 AND 100),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, flag_key)
);

CREATE TRIGGER trg_feature_flags_updated_at
  BEFORE UPDATE ON feature_flags
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE feature_flags ENABLE ROW LEVEL SECURITY;
ALTER TABLE feature_flags FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_feature_flags ON feature_flags
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON feature_flags TO erp_app_runtime;

CREATE TABLE feature_flag_overrides (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  feature_flag_id UUID NOT NULL,
  scope_type VARCHAR(32) NOT NULL CHECK (scope_type IN ('COMPANY', 'BRANCH', 'ROLE', 'USER')),
  scope_id UUID NOT NULL,
  is_enabled BOOLEAN NOT NULL,
  rollout_percent INTEGER NOT NULL DEFAULT 100 CHECK (rollout_percent BETWEEN 0 AND 100),
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, feature_flag_id, scope_type, scope_id),
  FOREIGN KEY (organization_id, feature_flag_id)
    REFERENCES feature_flags(organization_id, id) ON DELETE CASCADE
);

CREATE TRIGGER trg_feature_flag_overrides_updated_at
  BEFORE UPDATE ON feature_flag_overrides
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE feature_flag_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE feature_flag_overrides FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_feature_flag_overrides ON feature_flag_overrides
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON feature_flag_overrides TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 6. Concurrency-Safe Scoped Numbering Series & Sequence Counters
-- ---------------------------------------------------------------------------

CREATE TABLE numbering_series (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  document_type VARCHAR(64) NOT NULL,
  scope_type VARCHAR(32) NOT NULL DEFAULT 'ORGANIZATION'
    CHECK (scope_type IN ('ORGANIZATION', 'COMPANY', 'BRANCH')),
  scope_id UUID NULL,
  prefix VARCHAR(24) NOT NULL DEFAULT '',
  suffix VARCHAR(24) NOT NULL DEFAULT '',
  padding_length INTEGER NOT NULL DEFAULT 6 CHECK (padding_length BETWEEN 2 AND 12),
  include_fiscal_year BOOLEAN NOT NULL DEFAULT TRUE,
  reset_policy VARCHAR(32) NOT NULL DEFAULT 'YEARLY' CHECK (reset_policy IN ('NONE', 'YEARLY', 'MONTHLY')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id)
);

CREATE UNIQUE INDEX idx_numbering_series_unique_scope
  ON numbering_series (
    organization_id,
    document_type,
    scope_type,
    COALESCE(scope_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );

CREATE TRIGGER trg_numbering_series_updated_at
  BEFORE UPDATE ON numbering_series
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE numbering_series ENABLE ROW LEVEL SECURITY;
ALTER TABLE numbering_series FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_numbering_series ON numbering_series
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON numbering_series TO erp_app_runtime;

CREATE TABLE numbering_counters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  series_id UUID NOT NULL,
  period_key VARCHAR(32) NOT NULL DEFAULT 'ALL',
  last_sequence INTEGER NOT NULL DEFAULT 0 CHECK (last_sequence >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, series_id, period_key),
  FOREIGN KEY (organization_id, series_id)
    REFERENCES numbering_series(organization_id, id) ON DELETE CASCADE
);

CREATE TRIGGER trg_numbering_counters_updated_at
  BEFORE UPDATE ON numbering_counters
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE numbering_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE numbering_counters FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_numbering_counters ON numbering_counters
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON numbering_counters TO erp_app_runtime;
