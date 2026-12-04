-- 0010_init_custom_fields_and_forms.sql
-- Phase 16 Custom Fields, Metadata-Driven Forms & Schema Evolution:
-- Dot-notation permissions, typed custom_field_definitions with non-destructive lifecycles,
-- versioned custom_form_layouts & custom_form_versions, and searchable custom_field_values
-- with strict FORCE ROW LEVEL SECURITY.

-- 1. Seed canonical Phase 16 dot-notation permissions
INSERT INTO permissions (code, module_slug, resource, action, description, is_sensitive)
VALUES
  ('customization.fields.view', 'customization', 'fields', 'view', 'Inspect custom field definitions, metadata form layouts, and authorized values', FALSE),
  ('customization.fields.manage', 'customization', 'fields', 'manage', 'Create, validate, edit, and disable custom field definitions and formulas', TRUE),
  ('customization.fields.archive', 'customization', 'fields', 'archive', 'Archive, restore, and manage lifecycle evolution of custom field definitions', TRUE),
  ('customization.forms.manage', 'customization', 'forms', 'manage', 'Configure and publish versioned metadata form layouts and sections', TRUE),
  ('customization.values.edit', 'customization', 'values', 'edit', 'Create and update custom field values attached to authorized business records', FALSE),
  ('customization.values.export', 'customization', 'values', 'export', 'Export permission-filtered custom field datasets', TRUE)
ON CONFLICT (code) DO NOTHING;

-- Backfill Phase 16 permissions for existing system roles cleanly
INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'customization.fields.view',
  'customization.fields.manage',
  'customization.fields.archive',
  'customization.forms.manage',
  'customization.values.edit',
  'customization.values.export'
)
WHERE r.is_system = TRUE AND r.code IN ('OWNER', 'ORG_ADMIN')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'customization.fields.view',
  'customization.values.edit',
  'customization.values.export'
)
WHERE r.is_system = TRUE AND r.code = 'FINANCE_MANAGER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'customization.fields.view',
  'customization.values.edit'
)
WHERE r.is_system = TRUE AND r.code = 'INVENTORY_OPERATOR'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN ('customization.fields.view')
WHERE r.is_system = TRUE AND r.code = 'VIEWER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Custom Field Definitions (Immutable field_key + Controlled Evolution)
-- ---------------------------------------------------------------------------

CREATE TABLE custom_field_definitions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  entity_type VARCHAR(40) NOT NULL
    CHECK (entity_type IN ('PRODUCT', 'CUSTOMER', 'SUPPLIER', 'DOCUMENT', 'COMPANY', 'BRANCH', 'SALES_ORDER', 'PURCHASE_ORDER', 'INVOICE', 'EMPLOYEE', 'ASSET', 'PROJECT', 'TICKET')),
  field_key VARCHAR(64) NOT NULL,
  label VARCHAR(140) NOT NULL,
  description TEXT NULL,
  help_text VARCHAR(300) NULL,
  field_type VARCHAR(32) NOT NULL
    CHECK (field_type IN ('TEXT', 'LONG_TEXT', 'INTEGER', 'DECIMAL', 'BOOLEAN', 'DATE', 'DATETIME', 'CURRENCY', 'PERCENTAGE', 'EMAIL', 'PHONE', 'URL', 'SELECT', 'MULTI_SELECT', 'LOOKUP', 'FORMULA')),
  is_required BOOLEAN NOT NULL DEFAULT FALSE,
  is_searchable BOOLEAN NOT NULL DEFAULT TRUE,
  is_exportable BOOLEAN NOT NULL DEFAULT TRUE,
  default_value JSONB NULL,
  options JSONB NOT NULL DEFAULT '[]'::jsonb,
  validation_rules JSONB NOT NULL DEFAULT '{}'::jsonb,
  formula_expression TEXT NULL,
  view_permission VARCHAR(120) NULL,
  edit_permission VARCHAR(120) NULL,
  visible_scopes JSONB NOT NULL DEFAULT '{}'::jsonb,
  editable_statuses JSONB NOT NULL DEFAULT '[]'::jsonb,
  section_name VARCHAR(100) NOT NULL DEFAULT 'Additional Information',
  sort_order INTEGER NOT NULL DEFAULT 100 CHECK (sort_order >= 0),
  status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DISABLED', 'ARCHIVED')),
  archived_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, entity_type, field_key)
);

CREATE INDEX idx_custom_field_defs_entity_status
  ON custom_field_definitions (organization_id, entity_type, status, sort_order ASC);

CREATE TRIGGER trg_custom_field_definitions_updated_at
  BEFORE UPDATE ON custom_field_definitions
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE custom_field_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE custom_field_definitions FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_custom_field_definitions ON custom_field_definitions
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON custom_field_definitions TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 3. Metadata-Driven Form Layouts & Version Snapshots
-- ---------------------------------------------------------------------------

CREATE TABLE custom_form_layouts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  entity_type VARCHAR(40) NOT NULL,
  form_key VARCHAR(64) NOT NULL DEFAULT 'default_form',
  name VARCHAR(140) NOT NULL,
  layout_mode VARCHAR(32) NOT NULL DEFAULT 'TWO_COLUMN'
    CHECK (layout_mode IN ('SINGLE_COLUMN', 'TWO_COLUMN', 'TABS', 'ACCORDION', 'STEPS')),
  sections JSONB NOT NULL DEFAULT '[]'::jsonb,
  current_version INTEGER NOT NULL DEFAULT 1 CHECK (current_version >= 1),
  status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ARCHIVED')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, entity_type, form_key)
);

CREATE TRIGGER trg_custom_form_layouts_updated_at
  BEFORE UPDATE ON custom_form_layouts
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE custom_form_layouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE custom_form_layouts FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_custom_form_layouts ON custom_form_layouts
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON custom_form_layouts TO erp_app_runtime;

CREATE TABLE custom_form_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  layout_id UUID NOT NULL,
  version_number INTEGER NOT NULL CHECK (version_number >= 1),
  layout_mode VARCHAR(32) NOT NULL,
  sections JSONB NOT NULL,
  change_note TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, layout_id, version_number),
  FOREIGN KEY (organization_id, layout_id)
    REFERENCES custom_form_layouts(organization_id, id) ON DELETE CASCADE
);

ALTER TABLE custom_form_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE custom_form_versions FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_custom_form_versions ON custom_form_versions
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON custom_form_versions TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 4. Runtime Custom Field Values (Normalized, Searchable, Tenant-Isolated)
-- ---------------------------------------------------------------------------

CREATE TABLE custom_field_values (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  entity_type VARCHAR(40) NOT NULL,
  entity_id UUID NOT NULL,
  field_id UUID NOT NULL,
  field_key VARCHAR(64) NOT NULL,
  value_json JSONB NULL,
  text_search_value TEXT NULL,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, entity_type, entity_id, field_key),
  FOREIGN KEY (organization_id, field_id)
    REFERENCES custom_field_definitions(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_custom_field_values_lookup
  ON custom_field_values (organization_id, entity_type, entity_id);

CREATE INDEX idx_custom_field_values_search
  ON custom_field_values (organization_id, entity_type, field_key, text_search_value);

CREATE TRIGGER trg_custom_field_values_updated_at
  BEFORE UPDATE ON custom_field_values
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE custom_field_values ENABLE ROW LEVEL SECURITY;
ALTER TABLE custom_field_values FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_custom_field_values ON custom_field_values
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON custom_field_values TO erp_app_runtime;
