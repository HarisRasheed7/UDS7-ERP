-- 0007_init_master_data_foundation.down.sql
-- Reverses Phase 13 Master Data & Reference-Data Foundation schema in strict dependency order.

DROP TABLE IF EXISTS party_addresses CASCADE;
DROP TABLE IF EXISTS party_contacts CASCADE;
DROP TABLE IF EXISTS suppliers CASCADE;
DROP TABLE IF EXISTS customers CASCADE;
DROP TABLE IF EXISTS product_barcodes CASCADE;
DROP TABLE IF EXISTS product_variants CASCADE;
DROP TABLE IF EXISTS products CASCADE;
DROP TABLE IF EXISTS master_addresses CASCADE;
DROP TABLE IF EXISTS master_contacts CASCADE;
DROP TABLE IF EXISTS product_categories CASCADE;
DROP TABLE IF EXISTS brands CASCADE;
DROP TABLE IF EXISTS uom_conversions CASCADE;
DROP TABLE IF EXISTS units_of_measure CASCADE;
DROP TABLE IF EXISTS payment_terms CASCADE;
DROP TABLE IF EXISTS tax_profiles CASCADE;
DROP TABLE IF EXISTS currencies CASCADE;

DELETE FROM role_permissions
WHERE permission_id IN (
  SELECT id FROM permissions WHERE code IN (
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
);

DELETE FROM permissions
WHERE code IN (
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
);
