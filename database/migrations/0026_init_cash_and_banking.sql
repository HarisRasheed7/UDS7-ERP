-- 0026_init_cash_and_banking.sql
-- Phase 32 Cash, Banking, and Payment Instruments:
-- Seeds 9 finance.banking.* permissions, backfills system roles & 2 SoD policies,
-- and creates 11 FORCE ROW LEVEL SECURITY tables covering:
-- Sequence Counters, Bank/Cash Accounts, Payment Instruments, Bank Transactions,
-- Internal Transfers, External Payment Provider Events, Bank Statements,
-- Statement Lines, Bank Reconciliations, Append-Only Audit Events, and Idempotency Records.

-- 1. Seed Phase 32 finance.banking.* permissions
INSERT INTO permissions (code, module_slug, resource, action, description, is_sensitive)
VALUES
  ('finance.banking.view', 'finance', 'banking', 'view', 'View cash/bank accounts, payment instruments, bank transactions, statements, and reconciliations', FALSE),
  ('finance.banking.account_manage', 'finance', 'banking', 'account_manage', 'Create and update cash/bank accounts linked to General Ledger accounts', TRUE),
  ('finance.banking.tx_create', 'finance', 'banking', 'tx_create', 'Prepare cash/bank deposits, withdrawals, transfers, and linked AR/AP settlement entries', TRUE),
  ('finance.banking.tx_post', 'finance', 'banking', 'tx_post', 'Approve and post cash/bank transactions to the General Ledger (SoD)', TRUE),
  ('finance.banking.transfer_approve', 'finance', 'banking', 'transfer_approve', 'Approve and post internal cash and bank transfers (SoD)', TRUE),
  ('finance.banking.instrument_manage', 'finance', 'banking', 'instrument_manage', 'Issue, present, clear, bounce, or cancel checks and payment instruments', TRUE),
  ('finance.banking.provider_ingest', 'finance', 'banking', 'provider_ingest', 'Ingest and recover external payment provider webhook/settlement events', TRUE),
  ('finance.banking.reconcile', 'finance', 'banking', 'reconcile', 'Import bank statements, match lines, record fee adjustments, and complete bank reconciliations', TRUE),
  ('finance.banking.reverse', 'finance', 'banking', 'reverse', 'Reverse posted bank transactions, internal transfers, or completed bank reconciliations', TRUE)
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'finance.banking.view',
  'finance.banking.account_manage',
  'finance.banking.tx_create',
  'finance.banking.tx_post',
  'finance.banking.transfer_approve',
  'finance.banking.instrument_manage',
  'finance.banking.provider_ingest',
  'finance.banking.reconcile',
  'finance.banking.reverse'
)
WHERE r.is_system = TRUE AND r.code IN ('OWNER', 'ORG_ADMIN', 'FINANCE_MANAGER')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN ('finance.banking.view')
WHERE r.is_system = TRUE AND r.code = 'VIEWER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO sod_policies (
  organization_id,
  code,
  name,
  permission_a,
  permission_b,
  enforce_maker_checker,
  enforcement_mode
)
SELECT
  o.id,
  pol.code,
  pol.name,
  pol.perm_a,
  pol.perm_b,
  TRUE,
  'BLOCK'
FROM organizations o
CROSS JOIN (
  VALUES
    ('SOD_BANKING_TX_MAKER_CHECKER', 'Bank Transaction Creator Cannot Self-Post Transaction', 'finance.banking.tx_create', 'finance.banking.tx_post'),
    ('SOD_BANKING_TRANSFER_MAKER_CHECKER', 'Internal Cash/Bank Transfer Creator Cannot Self-Approve Transfer', 'finance.banking.tx_create', 'finance.banking.transfer_approve')
) AS pol(code, name, perm_a, perm_b)
WHERE NOT EXISTS (
  SELECT 1 FROM sod_policies sp
  WHERE sp.organization_id = o.id AND sp.code = pol.code
);

-- ---------------------------------------------------------------------------
-- 2. Banking Sequence Counters & Cash/Bank Accounts
-- ---------------------------------------------------------------------------

CREATE TABLE bank_sequence_counters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_key VARCHAR(48) NOT NULL,
  last_value INTEGER NOT NULL DEFAULT 0 CHECK (last_value >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, sequence_key)
);

CREATE TRIGGER trg_bank_sequence_counters_updated_at
  BEFORE UPDATE ON bank_sequence_counters
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE bank_sequence_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE bank_sequence_counters FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_bank_sequence_counters ON bank_sequence_counters
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON bank_sequence_counters TO erp_app_runtime;

CREATE TABLE bank_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  gl_account_id UUID NOT NULL,
  account_code VARCHAR(48) NOT NULL,
  account_name VARCHAR(160) NOT NULL,
  account_type VARCHAR(32) NOT NULL DEFAULT 'CHECKING'
    CHECK (account_type IN ('CASH', 'PETTY_CASH', 'CHECKING', 'SAVINGS', 'MERCHANT_CLEARING', 'MOBILE_WALLET')),
  bank_name VARCHAR(160) NULL,
  account_number_masked VARCHAR(64) NULL,
  routing_or_iban_masked VARCHAR(64) NULL,
  currency_code CHAR(3) NOT NULL DEFAULT 'USD',
  opening_balance NUMERIC(20, 4) NOT NULL DEFAULT 0.0000,
  book_balance NUMERIC(20, 4) NOT NULL DEFAULT 0.0000,
  reconciled_balance NUMERIC(20, 4) NOT NULL DEFAULT 0.0000,
  last_reconciled_date DATE NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  notes TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, account_code),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, gl_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_bank_accounts_org_active
  ON bank_accounts (organization_id, is_active, account_type);

CREATE TRIGGER trg_bank_accounts_updated_at
  BEFORE UPDATE ON bank_accounts
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE bank_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE bank_accounts FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_bank_accounts ON bank_accounts
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON bank_accounts TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 3. Payment Instruments (Checks, Wires, Card Batches, Provider Tokens)
-- ---------------------------------------------------------------------------

CREATE TABLE payment_instruments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  bank_account_id UUID NOT NULL,
  instrument_code VARCHAR(64) NOT NULL,
  instrument_type VARCHAR(32) NOT NULL
    CHECK (instrument_type IN ('CHECK_ISSUED', 'CHECK_RECEIVED', 'WIRE_REF', 'ACH_REF', 'CARD_BATCH', 'PROVIDER_TOKEN', 'OTHER')),
  instrument_number VARCHAR(120) NOT NULL,
  counterparty_type VARCHAR(24) NOT NULL DEFAULT 'OTHER'
    CHECK (counterparty_type IN ('CUSTOMER', 'SUPPLIER', 'INTERNAL', 'OTHER')),
  counterparty_id UUID NULL,
  counterparty_name VARCHAR(160) NULL,
  issue_date DATE NOT NULL,
  maturity_date DATE NULL,
  cleared_date DATE NULL,
  currency_code CHAR(3) NOT NULL DEFAULT 'USD',
  amount NUMERIC(20, 4) NOT NULL CHECK (amount > 0),
  status VARCHAR(24) NOT NULL DEFAULT 'ISSUED'
    CHECK (status IN ('ISSUED', 'PRESENTED', 'CLEARED', 'BOUNCED', 'CANCELLED', 'EXPIRED')),
  status_reason TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, instrument_code),
  FOREIGN KEY (organization_id, bank_account_id)
    REFERENCES bank_accounts(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_payment_instruments_unique_active_ref
  ON payment_instruments (organization_id, bank_account_id, instrument_type, LOWER(TRIM(instrument_number)))
  WHERE status NOT IN ('CANCELLED', 'EXPIRED');

CREATE TRIGGER trg_payment_instruments_updated_at
  BEFORE UPDATE ON payment_instruments
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE payment_instruments ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_instruments FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_payment_instruments ON payment_instruments
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON payment_instruments TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 4. External Payment Provider Events (Integration Isolation Boundary)
-- ---------------------------------------------------------------------------

CREATE TABLE payment_provider_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  provider_code VARCHAR(32) NOT NULL
    CHECK (provider_code IN ('STRIPE', 'PAYPAL', 'ADYEN', 'BANK_FEED', 'LOCAL_GATEWAY', 'SIMULATED')),
  external_event_id VARCHAR(128) NOT NULL,
  event_type VARCHAR(64) NOT NULL,
  bank_account_id UUID NULL,
  settlement_direction VARCHAR(16) NOT NULL DEFAULT 'INFLOW'
    CHECK (settlement_direction IN ('INFLOW', 'OUTFLOW')),
  target_subledger VARCHAR(24) NOT NULL DEFAULT 'NONE'
    CHECK (target_subledger IN ('NONE', 'AR_RECEIPT', 'AP_PAYMENT')),
  target_customer_id UUID NULL,
  target_supplier_id UUID NULL,
  target_ar_receipt_id UUID NULL,
  target_ap_payment_id UUID NULL,
  currency_code CHAR(3) NOT NULL DEFAULT 'USD',
  amount NUMERIC(20, 4) NOT NULL CHECK (amount > 0),
  event_date DATE NOT NULL,
  signature_verified BOOLEAN NOT NULL DEFAULT TRUE,
  raw_payload_hash VARCHAR(64) NOT NULL,
  processing_status VARCHAR(24) NOT NULL DEFAULT 'RECEIVED'
    CHECK (processing_status IN ('RECEIVED', 'PROCESSED', 'DUPLICATE_IGNORED', 'FAILED_RECOVERABLE', 'REVERSED')),
  bank_tx_id UUID NULL,
  retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  error_message TEXT NULL,
  idempotency_key VARCHAR(128) NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  processed_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, provider_code, external_event_id),
  FOREIGN KEY (organization_id, bank_account_id)
    REFERENCES bank_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, target_customer_id)
    REFERENCES customers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, target_supplier_id)
    REFERENCES suppliers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, target_ar_receipt_id)
    REFERENCES ar_receipts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, target_ap_payment_id)
    REFERENCES ap_payments(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_payment_provider_events_status
  ON payment_provider_events (organization_id, processing_status, created_at DESC);

CREATE TRIGGER trg_payment_provider_events_updated_at
  BEFORE UPDATE ON payment_provider_events
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE payment_provider_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_provider_events FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_payment_provider_events ON payment_provider_events
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON payment_provider_events TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 5. Cash & Bank Transactions and Internal Transfers
-- ---------------------------------------------------------------------------

CREATE TABLE bank_transfers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  transfer_number VARCHAR(64) NOT NULL,
  from_bank_account_id UUID NOT NULL,
  to_bank_account_id UUID NOT NULL,
  transfer_date DATE NOT NULL,
  currency_code CHAR(3) NOT NULL DEFAULT 'USD',
  amount NUMERIC(20, 4) NOT NULL CHECK (amount > 0),
  fee_amount NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (fee_amount >= 0),
  fee_gl_account_id UUID NULL,
  reference_number VARCHAR(120) NULL,
  memo TEXT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'PENDING_APPROVAL'
    CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'POSTED', 'REVERSED')),
  outflow_tx_id UUID NULL,
  inflow_tx_id UUID NULL,
  gl_journal_entry_id UUID NULL,
  reversal_journal_entry_id UUID NULL,
  idempotency_key VARCHAR(128) NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ NULL,
  posted_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  posted_at TIMESTAMPTZ NULL,
  reversed_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  reversed_at TIMESTAMPTZ NULL,
  reversal_reason TEXT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, transfer_number),
  CONSTRAINT chk_bank_transfer_distinct_accounts CHECK (from_bank_account_id <> to_bank_account_id),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, from_bank_account_id)
    REFERENCES bank_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, to_bank_account_id)
    REFERENCES bank_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, fee_gl_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, gl_journal_entry_id)
    REFERENCES gl_journal_entries(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, reversal_journal_entry_id)
    REFERENCES gl_journal_entries(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_bank_transfers_org_idemp
  ON bank_transfers (organization_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TRIGGER trg_bank_transfers_updated_at
  BEFORE UPDATE ON bank_transfers
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE bank_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE bank_transfers FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_bank_transfers ON bank_transfers
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON bank_transfers TO erp_app_runtime;

CREATE TABLE bank_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  bank_account_id UUID NOT NULL,
  tx_number VARCHAR(64) NOT NULL,
  tx_type VARCHAR(24) NOT NULL
    CHECK (tx_type IN ('DEPOSIT', 'WITHDRAWAL', 'RECEIPT', 'DISBURSEMENT', 'TRANSFER_IN', 'TRANSFER_OUT', 'BANK_FEE', 'INTEREST', 'ADJUSTMENT')),
  direction VARCHAR(16) NOT NULL
    CHECK (direction IN ('INFLOW', 'OUTFLOW')),
  tx_date DATE NOT NULL,
  value_date DATE NULL,
  currency_code CHAR(3) NOT NULL DEFAULT 'USD',
  functional_currency CHAR(3) NOT NULL DEFAULT 'USD',
  exchange_rate NUMERIC(20, 8) NOT NULL DEFAULT 1.00000000 CHECK (exchange_rate > 0),
  amount NUMERIC(20, 4) NOT NULL CHECK (amount > 0),
  functional_amount NUMERIC(20, 4) NOT NULL CHECK (functional_amount > 0),
  offset_gl_account_id UUID NULL,
  ar_receipt_id UUID NULL,
  ap_payment_id UUID NULL,
  payment_instrument_id UUID NULL,
  transfer_id UUID NULL,
  provider_event_id UUID NULL,
  reference_number VARCHAR(120) NULL,
  counterparty_name VARCHAR(160) NULL,
  description TEXT NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'PENDING_APPROVAL'
    CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'POSTED', 'REVERSED')),
  is_reconciled BOOLEAN NOT NULL DEFAULT FALSE,
  reconciliation_id UUID NULL,
  reconciled_at TIMESTAMPTZ NULL,
  gl_journal_entry_id UUID NULL,
  reversal_journal_entry_id UUID NULL,
  idempotency_key VARCHAR(128) NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ NULL,
  posted_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  posted_at TIMESTAMPTZ NULL,
  reversed_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  reversed_at TIMESTAMPTZ NULL,
  reversal_reason TEXT NULL,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, tx_number),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, bank_account_id)
    REFERENCES bank_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, offset_gl_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, ar_receipt_id)
    REFERENCES ar_receipts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, ap_payment_id)
    REFERENCES ap_payments(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, payment_instrument_id)
    REFERENCES payment_instruments(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, transfer_id)
    REFERENCES bank_transfers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, provider_event_id)
    REFERENCES payment_provider_events(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, gl_journal_entry_id)
    REFERENCES gl_journal_entries(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, reversal_journal_entry_id)
    REFERENCES gl_journal_entries(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_bank_transactions_org_idemp
  ON bank_transactions (organization_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX idx_bank_transactions_org_acct_date
  ON bank_transactions (organization_id, bank_account_id, tx_date DESC, status);

CREATE INDEX idx_bank_transactions_org_recon
  ON bank_transactions (organization_id, bank_account_id, is_reconciled, status);

CREATE OR REPLACE FUNCTION app.enforce_bank_tx_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('POSTED', 'REVERSED') THEN
      RAISE EXCEPTION 'Posted cash/bank transaction % cannot be deleted; issue a reversal instead.', OLD.tx_number
        USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status IN ('POSTED', 'REVERSED') THEN
    IF NEW.bank_account_id <> OLD.bank_account_id
       OR NEW.tx_type <> OLD.tx_type
       OR NEW.direction <> OLD.direction
       OR NEW.tx_date <> OLD.tx_date
       OR NEW.currency_code <> OLD.currency_code
       OR NEW.amount <> OLD.amount
       OR NEW.functional_amount <> OLD.functional_amount THEN
      RAISE EXCEPTION 'Posted cash/bank transaction % principal amount, account, direction, and date are immutable.', OLD.tx_number
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_bank_transactions_immutable
  BEFORE UPDATE OR DELETE ON bank_transactions
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_bank_tx_immutability();

CREATE TRIGGER trg_bank_transactions_updated_at
  BEFORE UPDATE ON bank_transactions
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE bank_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE bank_transactions FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_bank_transactions ON bank_transactions
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON bank_transactions TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 6. Bank Statements, Statement Lines & Reconciliations
-- ---------------------------------------------------------------------------

CREATE TABLE bank_statements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  bank_account_id UUID NOT NULL,
  statement_number VARCHAR(64) NOT NULL,
  statement_date DATE NOT NULL,
  period_start_date DATE NOT NULL,
  period_end_date DATE NOT NULL CHECK (period_end_date >= period_start_date),
  opening_balance NUMERIC(20, 4) NOT NULL,
  closing_balance NUMERIC(20, 4) NOT NULL,
  currency_code CHAR(3) NOT NULL DEFAULT 'USD',
  status VARCHAR(24) NOT NULL DEFAULT 'IMPORTED'
    CHECK (status IN ('IMPORTED', 'IN_RECONCILIATION', 'RECONCILED', 'REVERSED')),
  idempotency_key VARCHAR(128) NULL,
  notes TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, statement_number),
  FOREIGN KEY (organization_id, bank_account_id)
    REFERENCES bank_accounts(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_bank_statements_org_idemp
  ON bank_statements (organization_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TRIGGER trg_bank_statements_updated_at
  BEFORE UPDATE ON bank_statements
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE bank_statements ENABLE ROW LEVEL SECURITY;
ALTER TABLE bank_statements FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_bank_statements ON bank_statements
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON bank_statements TO erp_app_runtime;

CREATE TABLE bank_statement_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  statement_id UUID NOT NULL,
  line_number INTEGER NOT NULL CHECK (line_number >= 1),
  tx_date DATE NOT NULL,
  value_date DATE NULL,
  reference VARCHAR(120) NULL,
  description TEXT NOT NULL,
  direction VARCHAR(16) NOT NULL CHECK (direction IN ('CREDIT', 'DEBIT')),
  amount NUMERIC(20, 4) NOT NULL CHECK (amount > 0),
  signed_amount NUMERIC(20, 4) NOT NULL,
  match_status VARCHAR(24) NOT NULL DEFAULT 'UNMATCHED'
    CHECK (match_status IN ('UNMATCHED', 'MATCHED', 'FEE_OR_INTEREST', 'EXCLUDED')),
  matched_bank_tx_id UUID NULL,
  adjustment_bank_tx_id UUID NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (statement_id, line_number),
  FOREIGN KEY (organization_id, statement_id)
    REFERENCES bank_statements(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, matched_bank_tx_id)
    REFERENCES bank_transactions(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, adjustment_bank_tx_id)
    REFERENCES bank_transactions(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_bank_statement_lines_updated_at
  BEFORE UPDATE ON bank_statement_lines
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE bank_statement_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE bank_statement_lines FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_bank_statement_lines ON bank_statement_lines
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON bank_statement_lines TO erp_app_runtime;

CREATE TABLE bank_reconciliations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  reconciliation_number VARCHAR(64) NOT NULL,
  bank_account_id UUID NOT NULL,
  statement_id UUID NOT NULL,
  as_of_date DATE NOT NULL,
  statement_closing_balance NUMERIC(20, 4) NOT NULL,
  book_balance_snapshot NUMERIC(20, 4) NOT NULL,
  unreconciled_book_inflows NUMERIC(20, 4) NOT NULL DEFAULT 0.0000,
  unreconciled_book_outflows NUMERIC(20, 4) NOT NULL DEFAULT 0.0000,
  unmatched_statement_net NUMERIC(20, 4) NOT NULL DEFAULT 0.0000,
  adjusted_book_balance NUMERIC(20, 4) NOT NULL,
  difference_amount NUMERIC(20, 4) NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'OPEN'
    CHECK (status IN ('OPEN', 'COMPLETED', 'REVERSED')),
  notes TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ NULL,
  reversed_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  reversed_at TIMESTAMPTZ NULL,
  reversal_reason TEXT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, reconciliation_number),
  FOREIGN KEY (organization_id, bank_account_id)
    REFERENCES bank_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, statement_id)
    REFERENCES bank_statements(organization_id, id) ON DELETE RESTRICT
);

CREATE OR REPLACE FUNCTION app.enforce_bank_recon_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('COMPLETED', 'REVERSED') THEN
      RAISE EXCEPTION 'Completed bank reconciliation % cannot be deleted; issue a reversal.', OLD.reconciliation_number
        USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status = 'COMPLETED' AND NEW.status <> 'REVERSED' THEN
    IF NEW.statement_closing_balance <> OLD.statement_closing_balance
       OR NEW.difference_amount <> OLD.difference_amount THEN
      RAISE EXCEPTION 'Completed bank reconciliation % figures cannot be altered after lock.', OLD.reconciliation_number
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_bank_reconciliations_immutable
  BEFORE UPDATE OR DELETE ON bank_reconciliations
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_bank_recon_immutability();

CREATE TRIGGER trg_bank_reconciliations_updated_at
  BEFORE UPDATE ON bank_reconciliations
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE bank_reconciliations ENABLE ROW LEVEL SECURITY;
ALTER TABLE bank_reconciliations FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_bank_reconciliations ON bank_reconciliations
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON bank_reconciliations TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 7. Append-Only Banking Audit Events & Idempotency Ledger
-- ---------------------------------------------------------------------------

CREATE TABLE bank_audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_no BIGSERIAL NOT NULL,
  entity_type VARCHAR(32) NOT NULL
    CHECK (entity_type IN ('ACCOUNT', 'INSTRUMENT', 'TRANSACTION', 'TRANSFER', 'PROVIDER_EVENT', 'STATEMENT', 'RECONCILIATION')),
  entity_id UUID NOT NULL,
  document_number VARCHAR(64) NULL,
  event_type VARCHAR(48) NOT NULL,
  actor_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  summary TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION app.enforce_bank_event_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Cash & Banking audit events are append-only and cannot be modified or deleted.'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_bank_audit_events_immutable
  BEFORE UPDATE OR DELETE ON bank_audit_events
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_bank_event_immutability();

ALTER TABLE bank_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE bank_audit_events FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_bank_audit_events ON bank_audit_events
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON bank_audit_events TO erp_app_runtime;
GRANT USAGE, SELECT ON SEQUENCE bank_audit_events_sequence_no_seq TO erp_app_runtime;

CREATE TABLE bank_idempotency_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  operation_scope VARCHAR(32) NOT NULL,
  idempotency_key VARCHAR(128) NOT NULL,
  request_hash VARCHAR(64) NOT NULL,
  response_status INTEGER NOT NULL CHECK (response_status BETWEEN 200 AND 299),
  response_body JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, operation_scope, idempotency_key)
);

ALTER TABLE bank_idempotency_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE bank_idempotency_records FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_bank_idempotency_records ON bank_idempotency_records
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON bank_idempotency_records TO erp_app_runtime;
