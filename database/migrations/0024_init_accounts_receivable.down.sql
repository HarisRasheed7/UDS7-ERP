-- 0024_init_accounts_receivable.down.sql
-- Cleanly rolls back Phase 30 Accounts Receivable and Customer Collections.

DROP TABLE IF EXISTS ar_idempotency_records CASCADE;
DROP TABLE IF EXISTS ar_audit_events CASCADE;
DROP FUNCTION IF EXISTS app.enforce_ar_event_immutability() CASCADE;
DROP TABLE IF EXISTS ar_collection_reminders CASCADE;
DROP TABLE IF EXISTS ar_collection_disputes CASCADE;
DROP TABLE IF EXISTS ar_payment_allocations CASCADE;
DROP TABLE IF EXISTS ar_credit_notes CASCADE;
DROP TABLE IF EXISTS ar_receipts CASCADE;
DROP TABLE IF EXISTS ar_invoice_lines CASCADE;
DROP TABLE IF EXISTS ar_invoices CASCADE;
DROP FUNCTION IF EXISTS app.enforce_ar_posted_invoice_immutability() CASCADE;
DROP TABLE IF EXISTS ar_control_settings CASCADE;
DROP TABLE IF EXISTS ar_sequence_counters CASCADE;

DELETE FROM sod_policies
WHERE code = 'SOD_AR_CREDIT_WRITEOFF_MAKER_CHECKER';

DELETE FROM role_permissions
WHERE permission_id IN (
  SELECT id
  FROM permissions
  WHERE code IN (
    'finance.ar.view',
    'finance.ar.invoice_manage',
    'finance.ar.receipt_post',
    'finance.ar.credit_manage',
    'finance.ar.credit_approve',
    'finance.ar.reverse',
    'finance.ar.collections_manage',
    'finance.ar.reconcile'
  )
);

DELETE FROM permissions
WHERE code IN (
  'finance.ar.view',
  'finance.ar.invoice_manage',
  'finance.ar.receipt_post',
  'finance.ar.credit_manage',
  'finance.ar.credit_approve',
  'finance.ar.reverse',
  'finance.ar.collections_manage',
  'finance.ar.reconcile'
);
