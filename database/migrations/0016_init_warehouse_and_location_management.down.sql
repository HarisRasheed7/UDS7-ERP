-- 0016_init_warehouse_and_location_management.down.sql
-- Clean rollback for Phase 22 Warehouse and Location Management tables, triggers, functions, and permissions.

DROP TABLE IF EXISTS warehouse_sequence_counters;
DROP TABLE IF EXISTS warehouse_trace_events;
DROP TABLE IF EXISTS warehouse_tasks;
DROP TABLE IF EXISTS warehouse_transfer_lines;
DROP TABLE IF EXISTS warehouse_transfers;
DROP TABLE IF EXISTS warehouse_bin_balances;
DROP TABLE IF EXISTS warehouse_serials;
DROP TABLE IF EXISTS warehouse_lots;
DROP TABLE IF EXISTS warehouse_access_grants;
DROP TABLE IF EXISTS warehouse_bins;
DROP TABLE IF EXISTS warehouses;

DROP FUNCTION IF EXISTS app.enforce_warehouse_trace_immutability();

DELETE FROM role_permissions
WHERE permission_id IN (
  SELECT id FROM permissions WHERE module_slug = 'warehouse'
);

DELETE FROM permissions WHERE module_slug = 'warehouse';
