-- 0018_init_supplier_management.sql
-- Phase 24 Supplier Management (Part III Core Business Modules):
-- Extends canonical 0007 suppliers identity without duplicating vendor identities.
-- Seeds granular Phase 24 supplier.* permissions, backfills system roles, and creates
-- 5 FORCE ROW LEVEL SECURITY tables covering governance/restricted financial profiles,
-- supplier catalog item terms, compliance documents, performance scorecards, and
-- append-only supplier change history.

-- 1. Seed canonical Phase 24 supplier.* permissions (alongside 0007 suppliers.profile.*)
INSERT INTO permissions (code, module_slug, resource, action, description, is_sensitive)
VALUES
  ('suppliers.profile.approve', 'suppliers', 'profile', 'approve', 'Approve, reject, or suspend supplier onboarding/changes (subject to SoD)', TRUE),
  ('suppliers.financial.view', 'suppliers', 'financial', 'view', 'View restricted supplier bank settlement accounts, IBAN, withholding tax, and credit limit', TRUE),
  ('suppliers.financial.manage', 'suppliers', 'financial', 'manage', 'Manage restricted supplier banking/tax settlement details, credit limits, and holds', TRUE),
  ('suppliers.performance.view', 'suppliers', 'performance', 'view', 'Inspect supplier delivery/quality KPIs and periodic performance scorecards', FALSE),
  ('suppliers.performance.manage', 'suppliers', 'performance', 'manage', 'Create and publish supplier performance evaluation reviews', FALSE),
  ('suppliers.catalog.manage', 'suppliers', 'catalog', 'manage', 'Manage supplier SKU contracts, agreed unit prices, MOQs, and lead times', FALSE),
  ('suppliers.documents.manage', 'suppliers', 'documents', 'manage', 'Manage supplier compliance certificates, expiry tracking, and verification', FALSE)
ON CONFLICT (code) DO NOTHING;

-- Backfill Phase 24 permissions across system roles cleanly
INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.module_slug = 'suppliers'
WHERE r.is_system = TRUE AND r.code IN ('OWNER', 'ORG_ADMIN')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'suppliers.profile.approve',
  'suppliers.financial.view',
  'suppliers.financial.manage',
  'suppliers.performance.view'
)
WHERE r.is_system = TRUE AND r.code = 'FINANCE_MANAGER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'suppliers.performance.view',
  'suppliers.catalog.manage',
  'suppliers.documents.manage'
)
WHERE r.is_system = TRUE AND r.code = 'INVENTORY_OPERATOR'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'suppliers.performance.view'
)
WHERE r.is_system = TRUE AND r.code = 'VIEWER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Supplier Governance, Approval, Credit & Restricted Banking Profile (1:1)
-- ---------------------------------------------------------------------------

CREATE TABLE supplier_governance_profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  supplier_id UUID NOT NULL,
  onboarding_status VARCHAR(24) NOT NULL DEFAULT 'DRAFT'
    CHECK (onboarding_status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'SUSPENDED')),
  risk_tier VARCHAR(16) NOT NULL DEFAULT 'LOW'
    CHECK (risk_tier IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  credit_limit NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (credit_limit >= 0),
  credit_hold BOOLEAN NOT NULL DEFAULT FALSE,
  hold_reason TEXT NULL,
  on_hold_at TIMESTAMPTZ NULL,
  on_hold_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  bank_name VARCHAR(160) NULL,
  bank_account_name VARCHAR(160) NULL,
  bank_account_number VARCHAR(80) NULL,
  bank_routing_code VARCHAR(64) NULL,
  iban VARCHAR(64) NULL,
  swift_code VARCHAR(32) NULL,
  withholding_tax_rate_pct NUMERIC(7, 4) NOT NULL DEFAULT 0 CHECK (withholding_tax_rate_pct >= 0 AND withholding_tax_rate_pct <= 100),
  tax_exempt BOOLEAN NOT NULL DEFAULT FALSE,
  submitted_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  submitted_at TIMESTAMPTZ NULL,
  approved_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ NULL,
  decision_reason TEXT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, supplier_id),
  FOREIGN KEY (organization_id, supplier_id)
    REFERENCES suppliers(organization_id, id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX idx_supplier_gov_org_iban_norm
  ON supplier_governance_profiles (organization_id, UPPER(REPLACE(TRIM(iban), ' ', '')))
  WHERE iban IS NOT NULL AND TRIM(iban) <> '';

CREATE UNIQUE INDEX idx_supplier_gov_org_bank_acct_norm
  ON supplier_governance_profiles (organization_id, COALESCE(LOWER(TRIM(bank_routing_code)), ''), LOWER(TRIM(bank_account_number)))
  WHERE bank_account_number IS NOT NULL AND TRIM(bank_account_number) <> '';

CREATE INDEX idx_supplier_gov_org_status
  ON supplier_governance_profiles (organization_id, onboarding_status, credit_hold);

CREATE TRIGGER trg_supplier_governance_profiles_updated_at
  BEFORE UPDATE ON supplier_governance_profiles
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE supplier_governance_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE supplier_governance_profiles FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_supplier_governance_profiles ON supplier_governance_profiles
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON supplier_governance_profiles TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 3. Supplier Catalog Items, Pricing & Lead-Time Contracts
-- ---------------------------------------------------------------------------

CREATE TABLE supplier_catalog_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  supplier_id UUID NOT NULL,
  product_id UUID NOT NULL,
  variant_id UUID NULL,
  uom_id UUID NOT NULL,
  supplier_sku VARCHAR(120) NULL,
  agreed_unit_price NUMERIC(20, 4) NOT NULL CHECK (agreed_unit_price >= 0),
  currency_code CHAR(3) NOT NULL DEFAULT 'USD',
  min_order_qty NUMERIC(20, 4) NOT NULL DEFAULT 1 CHECK (min_order_qty > 0),
  contract_lead_time_days INTEGER NOT NULL DEFAULT 0 CHECK (contract_lead_time_days >= 0),
  is_preferred BOOLEAN NOT NULL DEFAULT FALSE,
  effective_from DATE NULL,
  effective_to DATE NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'INACTIVE', 'ARCHIVED')),
  notes TEXT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (effective_to IS NULL OR effective_from IS NULL OR effective_to >= effective_from),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, supplier_id)
    REFERENCES suppliers(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, variant_id)
    REFERENCES product_variants(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_supplier_catalog_unique_item
  ON supplier_catalog_items (
    organization_id,
    supplier_id,
    product_id,
    COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid),
    uom_id
  )
  WHERE status <> 'ARCHIVED';

CREATE TRIGGER trg_supplier_catalog_items_updated_at
  BEFORE UPDATE ON supplier_catalog_items
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE supplier_catalog_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE supplier_catalog_items FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_supplier_catalog_items ON supplier_catalog_items
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON supplier_catalog_items TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 4. Supplier Compliance Documents & Verification Records
-- ---------------------------------------------------------------------------

CREATE TABLE supplier_compliance_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  supplier_id UUID NOT NULL,
  document_id UUID NULL,
  doc_type VARCHAR(32) NOT NULL
    CHECK (doc_type IN ('TAX_CERT', 'W9_W8', 'INSURANCE', 'ISO_CERT', 'BANK_LETTER', 'CONTRACT_SLA', 'OTHER')),
  title VARCHAR(200) NOT NULL,
  reference_number VARCHAR(120) NULL,
  issue_date DATE NULL,
  expiry_date DATE NULL,
  verification_status VARCHAR(24) NOT NULL DEFAULT 'PENDING'
    CHECK (verification_status IN ('PENDING', 'VERIFIED', 'REJECTED', 'EXPIRED')),
  verified_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  verified_at TIMESTAMPTZ NULL,
  notes TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, supplier_id)
    REFERENCES suppliers(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, document_id)
    REFERENCES documents(organization_id, id) ON DELETE SET NULL
);

CREATE INDEX idx_supplier_docs_org_supplier
  ON supplier_compliance_documents (organization_id, supplier_id, verification_status);

CREATE TRIGGER trg_supplier_compliance_documents_updated_at
  BEFORE UPDATE ON supplier_compliance_documents
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE supplier_compliance_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE supplier_compliance_documents FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_supplier_compliance_documents ON supplier_compliance_documents
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON supplier_compliance_documents TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 5. Supplier Periodic Performance Reviews & Scorecards
-- ---------------------------------------------------------------------------

CREATE TABLE supplier_performance_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  supplier_id UUID NOT NULL,
  review_period VARCHAR(32) NOT NULL,
  on_time_score NUMERIC(7, 2) NOT NULL CHECK (on_time_score BETWEEN 0 AND 100),
  quality_score NUMERIC(7, 2) NOT NULL CHECK (quality_score BETWEEN 0 AND 100),
  cost_score NUMERIC(7, 2) NOT NULL CHECK (cost_score BETWEEN 0 AND 100),
  responsiveness_score NUMERIC(7, 2) NOT NULL CHECK (responsiveness_score BETWEEN 0 AND 100),
  overall_score NUMERIC(7, 2) NOT NULL CHECK (overall_score BETWEEN 0 AND 100),
  review_notes TEXT NULL,
  reviewed_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  reviewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, supplier_id)
    REFERENCES suppliers(organization_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_supplier_perf_reviews_lookup
  ON supplier_performance_reviews (organization_id, supplier_id, reviewed_at DESC);

CREATE TRIGGER trg_supplier_performance_reviews_updated_at
  BEFORE UPDATE ON supplier_performance_reviews
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE supplier_performance_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE supplier_performance_reviews FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_supplier_performance_reviews ON supplier_performance_reviews
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON supplier_performance_reviews TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 6. Append-Only Supplier Lifecycle & Restricted-Field Change History
-- ---------------------------------------------------------------------------

CREATE TABLE supplier_change_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_no BIGSERIAL NOT NULL,
  supplier_id UUID NOT NULL,
  event_type VARCHAR(48) NOT NULL,
  actor_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  summary TEXT NOT NULL,
  changed_fields JSONB NOT NULL DEFAULT '[]'::jsonb,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, supplier_id)
    REFERENCES suppliers(organization_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_supplier_change_events_lookup
  ON supplier_change_events (organization_id, supplier_id, sequence_no DESC);

CREATE OR REPLACE FUNCTION app.enforce_supplier_event_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Supplier change history events are append-only and cannot be modified or deleted.'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_supplier_change_events_immutable
  BEFORE UPDATE OR DELETE ON supplier_change_events
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_supplier_event_immutability();

ALTER TABLE supplier_change_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE supplier_change_events FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_supplier_change_events ON supplier_change_events
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON supplier_change_events TO erp_app_runtime;
GRANT USAGE, SELECT ON SEQUENCE supplier_change_events_sequence_no_seq TO erp_app_runtime;
