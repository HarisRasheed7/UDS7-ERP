-- 0025_init_accounts_payable.down.sql
-- Cleanly rolls back Phase 31 Accounts Payable and Supplier Payments.

DROP TABLE IF EXISTS ap_idempotency_records CASCADE;
DROP TABLE IF EXISTS ap_audit_events CASCADE;
DROP FUNCTION IF EXISTS app.enforce_ap_event_immutability() CASCADE;
DROP TABLE IF EXISTS ap_payment_allocations CASCADE;
DROP TABLE IF EXISTS ap_debit_notes CASCADE;
DROP TABLE IF EXISTS ap_payments CASCADE;
DROP TABLE IF EXISTS ap_payment_schedules CASCADE;
DROP TABLE IF EXISTS ap_three_way_matches CASCADE;
DROP TABLE IF EXISTS ap_bill_lines CASCADE;
DROP TABLE IF EXISTS ap_bills CASCADE;
DROP FUNCTION IF EXISTS app.enforce_ap_posted_bill_immutability() CASCADE;
DROP TABLE IF EXISTS ap_control_settings CASCADE;
DROP TABLE IF EXISTS ap_sequence_counters CASCADE;

DELETE FROM sod_policies
WHERE code IN (
  'SOD_AP_BILL_MAKER_CHECKER',
  'SOD_AP_PAYMENT_MAKER_CHECKER',
  'SOD_AP_DEBIT_MAKER_CHECKER'
);

DELETE FROM role_permissions
WHERE permission_id IN (
  SELECT id
  FROM permissions
  WHERE code IN (
    'finance.ap.view',
    'finance.ap.bill_manage',
    'finance.ap.bill_approve',
    'finance.ap.hold_manage',
    'finance.ap.payment_create',
    'finance.ap.payment_approve',
    'finance.ap.debit_manage',
    'finance.ap.debit_approve',
    'finance.ap.reverse',
    'finance.ap.reconcile'
  )
);

DELETE FROM permissions
WHERE code IN (
  'finance.ap.view',
  'finance.ap.bill_manage',
  'finance.ap.bill_approve',
  'finance.ap.hold_manage',
  'finance.ap.payment_create',
  'finance.ap.payment_approve',
  'finance.ap.debit_manage',
  'finance.ap.debit_approve',
  'finance.ap.reverse',
  'finance.ap.reconcile'
);
