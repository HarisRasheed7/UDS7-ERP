-- 0007_init_master_data_foundation.sql
-- Phase 13 Master Data & Reference-Data Foundation:
-- Permissions, Currencies, Tax Profiles, Payment Terms, Units of Measure & Conversions,
-- Brands, Hierarchical Product Categories, Reusable Contacts & Addresses, Products,
-- Variants, Barcodes, Customers, Suppliers, and Party Links with FORCE ROW LEVEL SECURITY.

-- 1. Seed canonical Phase 13 dot-notation permissions
INSERT INTO permissions (code, module_slug, resource, action, description, is_sensitive)
VALUES
  ('master_data.reference.view', 'master_data', 'reference', 'view', 'View currencies, tax profiles, payment terms, UOMs, brands, and categories', FALSE),
  ('master_data.reference.manage', 'master_data', 'reference', 'manage', 'Create, edit, archive, and configure master reference data', TRUE),
  ('products.catalog.view', 'products', 'catalog', 'view', 'View product and service catalog, variants, and barcodes', FALSE),
  ('products.catalog.create', 'products', 'catalog', 'create', 'Create products, services, variants, and barcodes', FALSE),
  ('products.catalog.edit', 'products', 'catalog', 'edit', 'Update product and service catalog attributes', FALSE),
  ('products.catalog.archive', 'products', 'catalog', 'archive', 'Archive and restore products or services', TRUE),
  ('products.catalog.import', 'products', 'catalog', 'import', 'Validate and bulk-import product catalog datasets', TRUE),
  ('products.price.manage', 'products', 'price', 'manage', 'Manage selling prices and pricing configurations', TRUE),
  ('products.cost.view', 'products', 'cost', 'view', 'View product purchase cost, valuation cost, and margin fields', TRUE),
  ('products.cost.edit', 'products', 'cost', 'edit', 'Set or update product standard and variant cost values', TRUE),
  ('customers.profile.view', 'customers', 'profile', 'view', 'View customer master profiles, contacts, and addresses', FALSE),
  ('customers.profile.create', 'customers', 'profile', 'create', 'Create customer master profiles', FALSE),
  ('customers.profile.edit', 'customers', 'profile', 'edit', 'Edit customer profiles, credit limits, and contacts', TRUE),
  ('customers.profile.archive', 'customers', 'profile', 'archive', 'Archive and restore customer profiles', TRUE),
  ('customers.profile.import', 'customers', 'profile', 'import', 'Validate and bulk-import customer records', TRUE),
  ('suppliers.profile.view', 'suppliers', 'profile', 'view', 'View supplier master profiles, contacts, and addresses', FALSE),
  ('suppliers.profile.create', 'suppliers', 'profile', 'create', 'Create supplier master profiles', FALSE),
  ('suppliers.profile.edit', 'suppliers', 'profile', 'edit', 'Edit supplier profiles, terms, and contacts', TRUE),
  ('suppliers.profile.archive', 'suppliers', 'profile', 'archive', 'Archive and restore supplier profiles', TRUE),
  ('suppliers.profile.import', 'suppliers', 'profile', 'import', 'Validate and bulk-import supplier records', TRUE)
ON CONFLICT (code) DO NOTHING;

-- Backfill newly added Phase 13 permissions for existing system roles cleanly
INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'master_data.reference.view',
  'master_data.reference.manage',
  'products.catalog.view',
  'products.catalog.create',
  'products.catalog.edit',
  'products.catalog.archive',
  'products.catalog.import',
  'products.price.manage',
  'products.cost.view',
  'products.cost.edit',
  'customers.profile.view',
  'customers.profile.create',
  'customers.profile.edit',
  'customers.profile.archive',
  'customers.profile.import',
  'suppliers.profile.view',
  'suppliers.profile.create',
  'suppliers.profile.edit',
  'suppliers.profile.archive',
  'suppliers.profile.import'
)
WHERE r.is_system = TRUE AND r.code IN ('OWNER', 'ORG_ADMIN')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'master_data.reference.view',
  'master_data.reference.manage',
  'products.catalog.view',
  'products.cost.view',
  'customers.profile.view',
  'suppliers.profile.view'
)
WHERE r.is_system = TRUE AND r.code = 'FINANCE_MANAGER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'master_data.reference.view',
  'products.catalog.view',
  'suppliers.profile.view'
)
WHERE r.is_system = TRUE AND r.code = 'INVENTORY_OPERATOR'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'master_data.reference.view',
  'products.catalog.view',
  'customers.profile.view',
  'suppliers.profile.view'
)
WHERE r.is_system = TRUE AND r.code = 'VIEWER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Reference Data Foundations
-- ---------------------------------------------------------------------------

CREATE TABLE currencies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  code CHAR(3) NOT NULL,
  name VARCHAR(120) NOT NULL,
  symbol VARCHAR(12) NOT NULL,
  decimal_places SMALLINT NOT NULL DEFAULT 2 CHECK (decimal_places BETWEEN 0 AND 4),
  exchange_rate NUMERIC(18, 6) NOT NULL DEFAULT 1.000000 CHECK (exchange_rate > 0),
  is_base BOOLEAN NOT NULL DEFAULT FALSE,
  status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE', 'ARCHIVED')),
  archived_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, code),
  UNIQUE (organization_id, id)
);

CREATE UNIQUE INDEX idx_currencies_single_base
  ON currencies (organization_id)
  WHERE is_base = TRUE AND status <> 'ARCHIVED';

CREATE TRIGGER trg_currencies_updated_at
  BEFORE UPDATE ON currencies
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE currencies ENABLE ROW LEVEL SECURITY;
ALTER TABLE currencies FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_currencies ON currencies
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON currencies TO erp_app_runtime;

-- ---------------------------------------------------------------------------

CREATE TABLE tax_profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  code VARCHAR(64) NOT NULL,
  name VARCHAR(120) NOT NULL,
  tax_type VARCHAR(32) NOT NULL DEFAULT 'BOTH' CHECK (tax_type IN ('SALES', 'PURCHASE', 'BOTH', 'EXEMPT')),
  rate_percent NUMERIC(18, 6) NOT NULL DEFAULT 0.000000 CHECK (rate_percent BETWEEN 0 AND 100),
  is_inclusive BOOLEAN NOT NULL DEFAULT FALSE,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  description TEXT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE', 'ARCHIVED')),
  archived_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id)
);

CREATE UNIQUE INDEX idx_tax_profiles_org_code_norm
  ON tax_profiles (organization_id, LOWER(TRIM(code)));

CREATE TRIGGER trg_tax_profiles_updated_at
  BEFORE UPDATE ON tax_profiles
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE tax_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE tax_profiles FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_tax_profiles ON tax_profiles
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON tax_profiles TO erp_app_runtime;

-- ---------------------------------------------------------------------------

CREATE TABLE payment_terms (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  code VARCHAR(64) NOT NULL,
  name VARCHAR(120) NOT NULL,
  due_days INTEGER NOT NULL DEFAULT 0 CHECK (due_days >= 0),
  discount_days INTEGER NULL CHECK (discount_days IS NULL OR discount_days >= 0),
  discount_percent NUMERIC(18, 6) NULL CHECK (discount_percent IS NULL OR (discount_percent BETWEEN 0 AND 100)),
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  description TEXT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE', 'ARCHIVED')),
  archived_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id)
);

CREATE UNIQUE INDEX idx_payment_terms_org_code_norm
  ON payment_terms (organization_id, LOWER(TRIM(code)));

CREATE TRIGGER trg_payment_terms_updated_at
  BEFORE UPDATE ON payment_terms
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE payment_terms ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_terms FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_payment_terms ON payment_terms
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON payment_terms TO erp_app_runtime;

-- ---------------------------------------------------------------------------

CREATE TABLE units_of_measure (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  code VARCHAR(64) NOT NULL,
  name VARCHAR(100) NOT NULL,
  uom_category VARCHAR(32) NOT NULL DEFAULT 'COUNT'
    CHECK (uom_category IN ('COUNT', 'WEIGHT', 'VOLUME', 'LENGTH', 'TIME', 'PACKAGING', 'OTHER')),
  is_base BOOLEAN NOT NULL DEFAULT FALSE,
  status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE', 'ARCHIVED')),
  archived_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id)
);

CREATE UNIQUE INDEX idx_uom_org_code_norm
  ON units_of_measure (organization_id, LOWER(TRIM(code)));

CREATE TRIGGER trg_units_of_measure_updated_at
  BEFORE UPDATE ON units_of_measure
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE units_of_measure ENABLE ROW LEVEL SECURITY;
ALTER TABLE units_of_measure FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_units_of_measure ON units_of_measure
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON units_of_measure TO erp_app_runtime;

-- ---------------------------------------------------------------------------

CREATE TABLE uom_conversions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  from_uom_id UUID NOT NULL,
  to_uom_id UUID NOT NULL,
  conversion_factor NUMERIC(18, 6) NOT NULL CHECK (conversion_factor > 0),
  status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE', 'ARCHIVED')),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (from_uom_id <> to_uom_id),
  UNIQUE (organization_id, from_uom_id, to_uom_id),
  FOREIGN KEY (organization_id, from_uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, to_uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_uom_conversions_updated_at
  BEFORE UPDATE ON uom_conversions
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE uom_conversions ENABLE ROW LEVEL SECURITY;
ALTER TABLE uom_conversions FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_uom_conversions ON uom_conversions
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON uom_conversions TO erp_app_runtime;

-- ---------------------------------------------------------------------------

CREATE TABLE brands (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  code VARCHAR(64) NOT NULL,
  name VARCHAR(120) NOT NULL,
  description TEXT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE', 'ARCHIVED')),
  archived_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id)
);

CREATE UNIQUE INDEX idx_brands_org_code_norm
  ON brands (organization_id, LOWER(TRIM(code)));

CREATE TRIGGER trg_brands_updated_at
  BEFORE UPDATE ON brands
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE brands ENABLE ROW LEVEL SECURITY;
ALTER TABLE brands FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_brands ON brands
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON brands TO erp_app_runtime;

-- ---------------------------------------------------------------------------

CREATE TABLE product_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  parent_id UUID NULL,
  code VARCHAR(64) NOT NULL,
  name VARCHAR(120) NOT NULL,
  description TEXT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE', 'ARCHIVED')),
  archived_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (parent_id IS NULL OR parent_id <> id),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, parent_id)
    REFERENCES product_categories(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_product_categories_org_code_norm
  ON product_categories (organization_id, LOWER(TRIM(code)));

CREATE TRIGGER trg_product_categories_updated_at
  BEFORE UPDATE ON product_categories
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE product_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_categories FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_product_categories ON product_categories
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON product_categories TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 3. Reusable Contacts & Addresses
-- ---------------------------------------------------------------------------

CREATE TABLE master_contacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  first_name VARCHAR(100) NOT NULL,
  last_name VARCHAR(100) NULL,
  full_name VARCHAR(210) NOT NULL,
  job_title VARCHAR(120) NULL,
  email VARCHAR(255) NULL,
  phone VARCHAR(50) NULL,
  mobile VARCHAR(50) NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE', 'ARCHIVED')),
  archived_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id)
);

CREATE INDEX idx_master_contacts_org_email
  ON master_contacts (organization_id, LOWER(TRIM(email)));

CREATE TRIGGER trg_master_contacts_updated_at
  BEFORE UPDATE ON master_contacts
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE master_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE master_contacts FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_master_contacts ON master_contacts
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON master_contacts TO erp_app_runtime;

-- ---------------------------------------------------------------------------

CREATE TABLE master_addresses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  address_type VARCHAR(32) NOT NULL DEFAULT 'BILLING'
    CHECK (address_type IN ('BILLING', 'SHIPPING', 'OFFICE', 'HOME', 'WAREHOUSE', 'BRANCH', 'DELIVERY')),
  label VARCHAR(120) NULL,
  line1 VARCHAR(255) NOT NULL,
  line2 VARCHAR(255) NULL,
  city VARCHAR(120) NOT NULL,
  state_province VARCHAR(120) NULL,
  postal_code VARCHAR(32) NULL,
  country_code CHAR(2) NOT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE', 'ARCHIVED')),
  archived_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id)
);

CREATE TRIGGER trg_master_addresses_updated_at
  BEFORE UPDATE ON master_addresses
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE master_addresses ENABLE ROW LEVEL SECURITY;
ALTER TABLE master_addresses FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_master_addresses ON master_addresses
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON master_addresses TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 4. Product & Service Catalog, Variants, Barcodes
-- ---------------------------------------------------------------------------

CREATE TABLE products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  sku VARCHAR(64) NOT NULL,
  name VARCHAR(200) NOT NULL,
  description TEXT NULL,
  product_type VARCHAR(32) NOT NULL DEFAULT 'STOCK_ITEM'
    CHECK (product_type IN ('STOCK_ITEM', 'NON_STOCK_ITEM', 'SERVICE', 'BUNDLE', 'KIT', 'RAW_MATERIAL', 'FINISHED_GOOD', 'ASSET', 'DIGITAL')),
  tracking_type VARCHAR(32) NOT NULL DEFAULT 'NONE'
    CHECK (tracking_type IN ('NONE', 'BATCH', 'SERIAL', 'BOTH')),
  category_id UUID NULL,
  brand_id UUID NULL,
  default_uom_id UUID NOT NULL,
  tax_profile_id UUID NULL,
  currency_code CHAR(3) NOT NULL DEFAULT 'USD',
  selling_price NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (selling_price >= 0),
  standard_cost NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (standard_cost >= 0),
  attributes JSONB NOT NULL DEFAULT '{}'::jsonb,
  pricing_config JSONB NOT NULL DEFAULT '{}'::jsonb,
  inventory_config JSONB NOT NULL DEFAULT '{}'::jsonb,
  attachment_refs JSONB NOT NULL DEFAULT '[]'::jsonb,
  status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE', 'ARCHIVED')),
  archived_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, category_id)
    REFERENCES product_categories(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, brand_id)
    REFERENCES brands(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, default_uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, tax_profile_id)
    REFERENCES tax_profiles(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_products_org_sku_norm
  ON products (organization_id, LOWER(TRIM(sku)));

CREATE INDEX idx_products_org_status_name
  ON products (organization_id, status, LOWER(name));

CREATE INDEX idx_products_org_category_brand
  ON products (organization_id, category_id, brand_id);

CREATE TRIGGER trg_products_updated_at
  BEFORE UPDATE ON products
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE products ENABLE ROW LEVEL SECURITY;
ALTER TABLE products FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_products ON products
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON products TO erp_app_runtime;

-- ---------------------------------------------------------------------------

CREATE TABLE product_variants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  product_id UUID NOT NULL,
  variant_sku VARCHAR(64) NOT NULL,
  name VARCHAR(200) NOT NULL,
  attribute_values JSONB NOT NULL DEFAULT '{}'::jsonb,
  selling_price_override NUMERIC(20, 4) NULL CHECK (selling_price_override IS NULL OR selling_price_override >= 0),
  cost_override NUMERIC(20, 4) NULL CHECK (cost_override IS NULL OR cost_override >= 0),
  status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE', 'ARCHIVED')),
  archived_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_product_variants_org_sku_norm
  ON product_variants (organization_id, LOWER(TRIM(variant_sku)));

CREATE TRIGGER trg_product_variants_updated_at
  BEFORE UPDATE ON product_variants
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE product_variants ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_variants FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_product_variants ON product_variants
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON product_variants TO erp_app_runtime;

-- ---------------------------------------------------------------------------

CREATE TABLE product_barcodes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  product_id UUID NOT NULL,
  variant_id UUID NULL,
  barcode_type VARCHAR(32) NOT NULL DEFAULT 'CODE128'
    CHECK (barcode_type IN ('EAN13', 'UPCA', 'CODE128', 'QR', 'INTERNAL', 'OTHER')),
  barcode_value VARCHAR(128) NOT NULL,
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, variant_id)
    REFERENCES product_variants(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_product_barcodes_org_value_norm
  ON product_barcodes (organization_id, LOWER(TRIM(barcode_value)));

ALTER TABLE product_barcodes ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_barcodes FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_product_barcodes ON product_barcodes
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON product_barcodes TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 5. Customers, Suppliers & Reusable Party Links
-- ---------------------------------------------------------------------------

CREATE TABLE customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  customer_code VARCHAR(64) NOT NULL,
  name VARCHAR(200) NOT NULL,
  customer_type VARCHAR(32) NOT NULL DEFAULT 'COMPANY'
    CHECK (customer_type IN ('INDIVIDUAL', 'COMPANY', 'ORGANIZATION', 'GROUP')),
  customer_group VARCHAR(80) NULL,
  email VARCHAR(255) NULL,
  phone VARCHAR(50) NULL,
  tax_number VARCHAR(100) NULL,
  currency_code CHAR(3) NOT NULL DEFAULT 'USD',
  payment_term_id UUID NULL,
  credit_limit NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (credit_limit >= 0),
  primary_contact_id UUID NULL,
  billing_address_id UUID NULL,
  shipping_address_id UUID NULL,
  attachment_refs JSONB NOT NULL DEFAULT '[]'::jsonb,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE', 'ARCHIVED')),
  archived_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, payment_term_id)
    REFERENCES payment_terms(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, primary_contact_id)
    REFERENCES master_contacts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, billing_address_id)
    REFERENCES master_addresses(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, shipping_address_id)
    REFERENCES master_addresses(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_customers_org_code_norm
  ON customers (organization_id, LOWER(TRIM(customer_code)));

CREATE UNIQUE INDEX idx_customers_org_tax_norm
  ON customers (organization_id, LOWER(TRIM(tax_number)))
  WHERE tax_number IS NOT NULL AND TRIM(tax_number) <> '' AND status <> 'ARCHIVED';

CREATE INDEX idx_customers_org_status_name
  ON customers (organization_id, status, LOWER(name));

CREATE TRIGGER trg_customers_updated_at
  BEFORE UPDATE ON customers
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE customers FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_customers ON customers
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON customers TO erp_app_runtime;

-- ---------------------------------------------------------------------------

CREATE TABLE suppliers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  supplier_code VARCHAR(64) NOT NULL,
  name VARCHAR(200) NOT NULL,
  supplier_type VARCHAR(32) NOT NULL DEFAULT 'COMPANY'
    CHECK (supplier_type IN ('INDIVIDUAL', 'COMPANY', 'ORGANIZATION', 'GROUP')),
  supplier_category VARCHAR(80) NULL,
  email VARCHAR(255) NULL,
  phone VARCHAR(50) NULL,
  tax_number VARCHAR(100) NULL,
  currency_code CHAR(3) NOT NULL DEFAULT 'USD',
  payment_term_id UUID NULL,
  lead_time_days INTEGER NOT NULL DEFAULT 0 CHECK (lead_time_days >= 0),
  rating SMALLINT NULL CHECK (rating IS NULL OR (rating BETWEEN 1 AND 5)),
  primary_contact_id UUID NULL,
  billing_address_id UUID NULL,
  shipping_address_id UUID NULL,
  attachment_refs JSONB NOT NULL DEFAULT '[]'::jsonb,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE', 'ARCHIVED')),
  archived_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, payment_term_id)
    REFERENCES payment_terms(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, primary_contact_id)
    REFERENCES master_contacts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, billing_address_id)
    REFERENCES master_addresses(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, shipping_address_id)
    REFERENCES master_addresses(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_suppliers_org_code_norm
  ON suppliers (organization_id, LOWER(TRIM(supplier_code)));

CREATE UNIQUE INDEX idx_suppliers_org_tax_norm
  ON suppliers (organization_id, LOWER(TRIM(tax_number)))
  WHERE tax_number IS NOT NULL AND TRIM(tax_number) <> '' AND status <> 'ARCHIVED';

CREATE INDEX idx_suppliers_org_status_name
  ON suppliers (organization_id, status, LOWER(name));

CREATE TRIGGER trg_suppliers_updated_at
  BEFORE UPDATE ON suppliers
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE suppliers FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_suppliers ON suppliers
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON suppliers TO erp_app_runtime;

-- ---------------------------------------------------------------------------

CREATE TABLE party_contacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  party_type VARCHAR(16) NOT NULL CHECK (party_type IN ('CUSTOMER', 'SUPPLIER')),
  party_id UUID NOT NULL,
  contact_id UUID NOT NULL,
  role_label VARCHAR(80) NULL,
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, party_type, party_id, contact_id),
  FOREIGN KEY (organization_id, contact_id)
    REFERENCES master_contacts(organization_id, id) ON DELETE RESTRICT
);

ALTER TABLE party_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE party_contacts FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_party_contacts ON party_contacts
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON party_contacts TO erp_app_runtime;

-- ---------------------------------------------------------------------------

CREATE TABLE party_addresses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  party_type VARCHAR(16) NOT NULL CHECK (party_type IN ('CUSTOMER', 'SUPPLIER')),
  party_id UUID NOT NULL,
  address_id UUID NOT NULL,
  is_default_billing BOOLEAN NOT NULL DEFAULT FALSE,
  is_default_shipping BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, party_type, party_id, address_id),
  FOREIGN KEY (organization_id, address_id)
    REFERENCES master_addresses(organization_id, id) ON DELETE RESTRICT
);

ALTER TABLE party_addresses ENABLE ROW LEVEL SECURITY;
ALTER TABLE party_addresses FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_party_addresses ON party_addresses
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON party_addresses TO erp_app_runtime;
