-- 0015_init_inventory_transaction_engine.down.sql
-- Clean rollback for Phase 21 Inventory Transaction Engine tables, triggers, functions, and permissions.

DROP TABLE IF EXISTS inventory_reconciliation_runs;
DROP TABLE IF EXISTS inventory_idempotency_records;
DROP TABLE IF EXISTS inventory_stock_reservations;
DROP TABLE IF EXISTS inventory_stock_balances;
DROP TABLE IF EXISTS inventory_stock_movements;
DROP TABLE IF EXISTS inventory_transaction_lines;
DROP TABLE IF EXISTS inventory_transactions;
DROP TABLE IF EXISTS inventory_sequence_counters;
DROP TABLE IF EXISTS inventory_period_locks;
DROP TABLE IF EXISTS inventory_policies;

DROP FUNCTION IF EXISTS app.enforce_inventory_balance_guard();
DROP FUNCTION IF EXISTS app.enforce_inventory_movement_immutability();

DELETE FROM role_permissions
WHERE permission_id IN (
  SELECT id FROM permissions WHERE code IN (
    'inventory.transactions.receive',
    'inventory.transactions.issue',
    'inventory.transactions.transfer',
    'inventory.transactions.reverse',
    'inventory.reservations.manage',
    'inventory.policies.manage',
    'inventory.reconcile.execute'
  )
);

DELETE FROM permissions WHERE code IN (
  'inventory.transactions.receive',
  'inventory.transactions.issue',
  'inventory.transactions.transfer',
  'inventory.transactions.reverse',
  'inventory.reservations.manage',
  'inventory.policies.manage',
  'inventory.reconcile.execute'
);
