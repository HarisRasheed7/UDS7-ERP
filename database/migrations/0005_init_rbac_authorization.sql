-- 0005_init_rbac_authorization.sql
-- Phase 09 Authorization, Roles, Permission Evaluation, ABAC Scopes & SoD:
-- Global dot-notation permission catalog, tenant-scoped roles, explicit ALLOW/DENY
-- role permissions, scoped/temporal user role assignments, SoD policies, and permission versioning.

CREATE TABLE permissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code VARCHAR(120) NOT NULL UNIQUE,
  module_slug VARCHAR(64) NOT NULL,
  resource VARCHAR(64) NOT NULL,
  action VARCHAR(64) NOT NULL,
  description TEXT NULL,
  is_sensitive BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

GRANT SELECT ON permissions TO erp_app_runtime;

-- Seed canonical platform dot-notation permissions (`module.resource.action`)
INSERT INTO permissions (code, module_slug, resource, action, description, is_sensitive)
VALUES
  ('organization.settings.view', 'organization', 'settings', 'view', 'View organization settings and fiscal configuration', FALSE),
  ('organization.settings.manage', 'organization', 'settings', 'manage', 'Update organization fiscal, currency, timezone, and language settings', TRUE),
  ('organization.companies.view', 'organization', 'companies', 'view', 'View legal companies within the organization', FALSE),
  ('organization.companies.manage', 'organization', 'companies', 'manage', 'Create and manage companies within the organization', TRUE),
  ('organization.branches.view', 'organization', 'branches', 'view', 'View branches within authorized companies', FALSE),
  ('organization.branches.manage', 'organization', 'branches', 'manage', 'Create and manage branches', TRUE),
  ('organization.departments.view', 'organization', 'departments', 'view', 'View departments hierarchy', FALSE),
  ('organization.departments.manage', 'organization', 'departments', 'manage', 'Create and manage departments', TRUE),
  ('organization.locations.view', 'organization', 'locations', 'view', 'View physical and operational locations', FALSE),
  ('organization.locations.manage', 'organization', 'locations', 'manage', 'Create and manage locations', TRUE),
  ('organization.fiscal.view', 'organization', 'fiscal', 'view', 'View fiscal years and calendars', FALSE),
  ('organization.fiscal.manage', 'organization', 'fiscal', 'manage', 'Create and configure fiscal years', TRUE),
  ('organization.members.view', 'organization', 'members', 'view', 'View organization member directory', FALSE),
  ('organization.members.manage', 'organization', 'members', 'manage', 'Manage organization memberships and status', TRUE),
  ('organization.hierarchy.export', 'organization', 'hierarchy', 'export', 'Export organization hierarchy data', TRUE),
  ('users.roles.view', 'users', 'roles', 'view', 'View roles, permissions, and assignments', FALSE),
  ('users.roles.manage', 'users', 'roles', 'manage', 'Create custom roles, disable roles, and configure role permissions', TRUE),
  ('users.roles.assign', 'users', 'roles', 'assign', 'Assign and revoke scoped roles for organization members', TRUE),
  ('users.permissions.preview', 'users', 'permissions', 'preview', 'Preview effective computed permissions for other members', TRUE),
  ('audit.logs.view', 'audit', 'logs', 'view', 'View immutable organization audit trail', FALSE),
  ('audit.logs.export', 'audit', 'logs', 'export', 'Export immutable organization audit trail', TRUE),
  ('finance.journal.view', 'finance', 'journal', 'view', 'View general ledger journal entries', FALSE),
  ('finance.journal.create', 'finance', 'journal', 'create', 'Create draft journal entries', FALSE),
  ('finance.journal.edit', 'finance', 'journal', 'edit', 'Edit draft journal entries', FALSE),
  ('finance.journal.approve', 'finance', 'journal', 'approve', 'Approve submitted journal entries (subject to SoD)', TRUE),
  ('finance.journal.post', 'finance', 'journal', 'post', 'Post approved journal entries to general ledger', TRUE),
  ('finance.journal.reverse', 'finance', 'journal', 'reverse', 'Reverse posted journal entries via compensating posting', TRUE),
  ('finance.payment.create', 'finance', 'payment', 'create', 'Prepare payment vouchers', FALSE),
  ('finance.payment.approve', 'finance', 'payment', 'approve', 'Approve payments (subject to SoD)', TRUE),
  ('purchase.order.view', 'purchase', 'order', 'view', 'View purchase orders', FALSE),
  ('purchase.order.create', 'purchase', 'order', 'create', 'Create draft purchase orders', FALSE),
  ('purchase.order.approve', 'purchase', 'order', 'approve', 'Approve purchase orders (subject to SoD)', TRUE),
  ('inventory.stock.view', 'inventory', 'stock', 'view', 'View inventory balances and movements', FALSE),
  ('inventory.stock.adjust', 'inventory', 'stock', 'adjust', 'Create inventory stock adjustments', TRUE),
  ('inventory.adjustment.approve', 'inventory', 'adjustment', 'approve', 'Approve stock valuation adjustments (subject to SoD)', TRUE)
ON CONFLICT (code) DO NOTHING;

-- ---------------------------------------------------------------------------

ALTER TABLE organization_memberships
  ADD COLUMN IF NOT EXISTS permission_version INTEGER NOT NULL DEFAULT 1 CHECK (permission_version >= 1);

-- ---------------------------------------------------------------------------

CREATE TABLE roles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  code VARCHAR(64) NOT NULL,
  name VARCHAR(100) NOT NULL,
  description TEXT NULL,
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'DISABLED', 'ARCHIVED')),
  parent_role_id UUID NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, code),
  UNIQUE (organization_id, name),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, parent_role_id)
    REFERENCES roles(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_roles_org_status
  ON roles (organization_id, status);

CREATE TRIGGER trg_roles_updated_at
  BEFORE UPDATE ON roles
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE roles FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_roles ON roles
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON roles TO erp_app_runtime;

-- ---------------------------------------------------------------------------

CREATE TABLE role_permissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  role_id UUID NOT NULL,
  permission_id UUID NOT NULL REFERENCES permissions(id) ON DELETE RESTRICT,
  effect VARCHAR(16) NOT NULL DEFAULT 'ALLOW'
    CHECK (effect IN ('ALLOW', 'DENY')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (role_id, permission_id),
  FOREIGN KEY (organization_id, role_id)
    REFERENCES roles(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_role_permissions_org_role
  ON role_permissions (organization_id, role_id);

ALTER TABLE role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE role_permissions FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_role_permissions ON role_permissions
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON role_permissions TO erp_app_runtime;

-- ---------------------------------------------------------------------------

CREATE TABLE user_role_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  role_id UUID NOT NULL,
  scope_type VARCHAR(32) NOT NULL DEFAULT 'ORGANIZATION'
    CHECK (scope_type IN ('ORGANIZATION', 'COMPANY', 'BRANCH', 'DEPARTMENT', 'WAREHOUSE', 'LOCATION', 'OWNED')),
  scope_id UUID NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'REVOKED', 'EXPIRED')),
  effective_from TIMESTAMPTZ NULL,
  effective_until TIMESTAMPTZ NULL,
  assigned_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  revoked_at TIMESTAMPTZ NULL,
  revoked_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (organization_id, role_id)
    REFERENCES roles(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_user_role_assignments_active_unique
  ON user_role_assignments (
    organization_id,
    user_id,
    role_id,
    scope_type,
    COALESCE(scope_id, '00000000-0000-0000-0000-000000000000'::uuid)
  )
  WHERE status = 'ACTIVE';

CREATE INDEX idx_user_role_assignments_lookup
  ON user_role_assignments (organization_id, user_id, status);

CREATE TRIGGER trg_user_role_assignments_updated_at
  BEFORE UPDATE ON user_role_assignments
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE user_role_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_role_assignments FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_user_role_assignments ON user_role_assignments
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON user_role_assignments TO erp_app_runtime;

-- ---------------------------------------------------------------------------

CREATE TABLE sod_policies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  code VARCHAR(64) NOT NULL,
  name VARCHAR(150) NOT NULL,
  permission_a VARCHAR(120) NOT NULL REFERENCES permissions(code) ON DELETE RESTRICT,
  permission_b VARCHAR(120) NOT NULL REFERENCES permissions(code) ON DELETE RESTRICT,
  enforce_maker_checker BOOLEAN NOT NULL DEFAULT TRUE,
  enforcement_mode VARCHAR(16) NOT NULL DEFAULT 'BLOCK'
    CHECK (enforcement_mode IN ('BLOCK', 'WARN')),
  status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'DISABLED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, code)
);

CREATE INDEX idx_sod_policies_org_status
  ON sod_policies (organization_id, status);

ALTER TABLE sod_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE sod_policies FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_sod_policies ON sod_policies
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON sod_policies TO erp_app_runtime;
