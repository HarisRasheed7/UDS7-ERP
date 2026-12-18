-- 0026_init_cash_and_banking.down.sql
DROP TABLE IF EXISTS bank_idempotency_records;
DROP TABLE IF EXISTS bank_audit_events;
DROP TABLE IF EXISTS bank_reconciliations;
DROP TABLE IF EXISTS bank_statement_lines;
DROP TABLE IF EXISTS bank_statements;
DROP TABLE IF EXISTS bank_transactions;
DROP TABLE IF EXISTS bank_transfers;
DROP TABLE IF EXISTS payment_provider_events;
DROP TABLE IF EXISTS payment_instruments;
DROP TABLE IF EXISTS bank_accounts;
DROP TABLE IF EXISTS bank_sequence_counters;

DROP FUNCTION IF EXISTS app.enforce_bank_event_immutability();
DROP FUNCTION IF EXISTS app.enforce_bank_recon_immutability();
DROP FUNCTION IF EXISTS app.enforce_bank_tx_immutability();

DELETE FROM sod_policies
WHERE code IN ('SOD_BANKING_TX_MAKER_CHECKER', 'SOD_BANKING_TRANSFER_MAKER_CHECKER');

DELETE FROM role_permissions
WHERE permission_id IN (
  SELECT id FROM permissions WHERE code LIKE 'finance.banking.%'
);

DELETE FROM permissions WHERE code LIKE 'finance.banking.%';
