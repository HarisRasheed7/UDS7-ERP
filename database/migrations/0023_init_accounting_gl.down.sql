-- 0023_init_accounting_gl.down.sql
-- Cleanly rolls back Phase 29 Accounting Core & General Ledger.

DROP TABLE IF EXISTS gl_audit_events CASCADE;
DROP FUNCTION IF EXISTS app.enforce_gl_event_immutability() CASCADE;
DROP TABLE IF EXISTS gl_ledger_postings CASCADE;
DROP FUNCTION IF EXISTS app.enforce_gl_ledger_immutability() CASCADE;
DROP TABLE IF EXISTS gl_journal_lines CASCADE;
DROP FUNCTION IF EXISTS app.enforce_gl_posted_line_immutability() CASCADE;
DROP TABLE IF EXISTS gl_journal_entries CASCADE;
DROP FUNCTION IF EXISTS app.enforce_gl_posted_journal_immutability() CASCADE;
DROP TABLE IF EXISTS gl_posting_rules CASCADE;
DROP TABLE IF EXISTS gl_exchange_rates CASCADE;
DROP TABLE IF EXISTS gl_fiscal_periods CASCADE;
DROP TABLE IF EXISTS gl_accounts CASCADE;
DROP TABLE IF EXISTS gl_sequence_counters CASCADE;

ALTER TABLE fiscal_years DROP CONSTRAINT IF EXISTS uq_fiscal_years_org_id;

DELETE FROM role_permissions
WHERE permission_id IN (
  SELECT id
  FROM permissions
  WHERE code IN (
    'finance.coa.view',
    'finance.coa.manage',
    'finance.period.manage',
    'finance.ledger.view'
  )
);

DELETE FROM permissions
WHERE code IN (
  'finance.coa.view',
  'finance.coa.manage',
  'finance.period.manage',
  'finance.ledger.view'
);
