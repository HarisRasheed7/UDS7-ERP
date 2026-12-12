-- 0021_init_pos_hardware_extensions.down.sql
-- Cleanly rolls back Phase 27 POS Hardware and Operational Extensions.

DROP TABLE IF EXISTS pos_store_day_closes CASCADE;
DROP TABLE IF EXISTS pos_hardware_diagnostic_logs CASCADE;
DROP FUNCTION IF EXISTS app.enforce_pos_hw_diag_immutability() CASCADE;
DROP TABLE IF EXISTS pos_payment_terminal_intents CASCADE;
DROP TABLE IF EXISTS pos_drawer_kicks CASCADE;
DROP TABLE IF EXISTS pos_print_jobs CASCADE;
DROP TABLE IF EXISTS pos_hardware_devices CASCADE;
DROP TABLE IF EXISTS pos_hardware_profiles CASCADE;

DELETE FROM role_permissions
WHERE permission_id IN (
  SELECT id
  FROM permissions
  WHERE code IN (
    'pos.hardware.view',
    'pos.hardware.manage',
    'pos.hardware.test',
    'pos.print.execute',
    'pos.terminal_payment.execute',
    'pos.store_ops.reconcile'
  )
);

DELETE FROM permissions
WHERE code IN (
  'pos.hardware.view',
  'pos.hardware.manage',
  'pos.hardware.test',
  'pos.print.execute',
  'pos.terminal_payment.execute',
  'pos.store_ops.reconcile'
);
