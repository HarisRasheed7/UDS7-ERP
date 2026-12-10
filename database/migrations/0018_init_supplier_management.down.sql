-- 0018_init_supplier_management.down.sql
-- Clean rollback for Phase 24 Supplier Management tables, triggers, functions, and permissions.

DROP TABLE IF EXISTS supplier_change_events;
DROP TABLE IF EXISTS supplier_performance_reviews;
DROP TABLE IF EXISTS supplier_compliance_documents;
DROP TABLE IF EXISTS supplier_catalog_items;
DROP TABLE IF EXISTS supplier_governance_profiles;

DROP FUNCTION IF EXISTS app.enforce_supplier_event_immutability();

DELETE FROM role_permissions
WHERE permission_id IN (
  SELECT id FROM permissions
  WHERE code IN (
    'suppliers.profile.approve',
    'suppliers.financial.view',
    'suppliers.financial.manage',
    'suppliers.performance.view',
    'suppliers.performance.manage',
    'suppliers.catalog.manage',
    'suppliers.documents.manage'
  )
);

DELETE FROM permissions
WHERE code IN (
  'suppliers.profile.approve',
  'suppliers.financial.view',
  'suppliers.financial.manage',
  'suppliers.performance.view',
  'suppliers.performance.manage',
  'suppliers.catalog.manage',
  'suppliers.documents.manage'
);
