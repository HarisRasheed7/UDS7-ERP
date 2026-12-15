-- 0023_init_accounting_gl.sql
-- Phase 29 Accounting Core and General Ledger:
-- Seeds additional finance.* permissions for Chart of Accounts, Fiscal Periods, and Ledger Reports,
-- backfills system roles, and creates 9 FORCE ROW LEVEL SECURITY tables covering:
-- Chart of Accounts, Fiscal Periods, Exchange Rates, Automated Posting Rules,
-- Journal Entries, Journal Lines, Append-Only Posted Ledger Postings, Audit Events, and Sequence Counters.

-- 1. Seed Phase 29 accounting permissions (extending existing finance.journal.* from 0005)
INSERT INTO permissions (code, module_slug, resource, action, description, is_sensitive)
VALUES
  ('finance.coa.view', 'finance', 'coa', 'view', 'View Chart of Accounts, exchange rates, fiscal periods, and posting rules', FALSE),
  ('finance.coa.manage', 'finance', 'coa', 'manage', 'Create and update Chart of Accounts, exchange rates, and posting rules', TRUE),
  ('finance.period.manage', 'finance', 'period', 'manage', 'Open, soft-close, and lock accounting fiscal periods', TRUE),
  ('finance.ledger.view', 'finance', 'ledger', 'view', 'View posted General Ledger entries, Trial Balance, and Account Statements', FALSE)
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'finance.coa.view',
  'finance.coa.manage',
  'finance.period.manage',
  'finance.ledger.view'
)
WHERE r.is_system = TRUE AND r.code IN ('OWNER', 'ORG_ADMIN', 'FINANCE_MANAGER')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN ('finance.coa.view', 'finance.ledger.view')
WHERE r.is_system = TRUE AND r.code = 'VIEWER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- Ensure fiscal_years supports composite tenant FK (organization_id, id)
ALTER TABLE fiscal_years
  ADD CONSTRAINT uq_fiscal_years_org_id UNIQUE (organization_id, id);

-- ---------------------------------------------------------------------------
-- 2. Accounting Sequence Counters & Chart of Accounts
-- ---------------------------------------------------------------------------

CREATE TABLE gl_sequence_counters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_key VARCHAR(48) NOT NULL,
  last_value INTEGER NOT NULL DEFAULT 0 CHECK (last_value >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, sequence_key)
);

CREATE TRIGGER trg_gl_sequence_counters_updated_at
  BEFORE UPDATE ON gl_sequence_counters
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE gl_sequence_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE gl_sequence_counters FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_gl_sequence_counters ON gl_sequence_counters
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON gl_sequence_counters TO erp_app_runtime;

CREATE TABLE gl_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  parent_account_id UUID NULL,
  account_code VARCHAR(32) NOT NULL,
  name VARCHAR(160) NOT NULL,
  account_type VARCHAR(24) NOT NULL
    CHECK (account_type IN ('ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE')),
  normal_balance VARCHAR(16) NOT NULL
    CHECK (normal_balance IN ('DEBIT', 'CREDIT')),
  currency_code CHAR(3) NOT NULL DEFAULT 'USD',
  is_control_account BOOLEAN NOT NULL DEFAULT FALSE,
  allow_direct_posting BOOLEAN NOT NULL DEFAULT TRUE,
  description TEXT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'INACTIVE', 'ARCHIVED')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, parent_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_gl_accounts_org_code_norm
  ON gl_accounts (organization_id, LOWER(TRIM(account_code)));

CREATE TRIGGER trg_gl_accounts_updated_at
  BEFORE UPDATE ON gl_accounts
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE gl_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE gl_accounts FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_gl_accounts ON gl_accounts
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON gl_accounts TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 3. Accounting Fiscal Periods & Multi-Currency Exchange Rates
-- ---------------------------------------------------------------------------

CREATE TABLE gl_fiscal_periods (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  fiscal_year_id UUID NULL,
  period_code VARCHAR(32) NOT NULL,
  name VARCHAR(120) NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL CHECK (end_date >= start_date),
  status VARCHAR(24) NOT NULL DEFAULT 'OPEN'
    CHECK (status IN ('OPEN', 'SOFT_CLOSED', 'LOCKED')),
  closed_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  closed_at TIMESTAMPTZ NULL,
  locked_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  locked_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, period_code),
  FOREIGN KEY (organization_id, fiscal_year_id)
    REFERENCES fiscal_years(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_gl_fiscal_periods_org_dates
  ON gl_fiscal_periods (organization_id, start_date, end_date);

CREATE TRIGGER trg_gl_fiscal_periods_updated_at
  BEFORE UPDATE ON gl_fiscal_periods
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE gl_fiscal_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE gl_fiscal_periods FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_gl_fiscal_periods ON gl_fiscal_periods
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON gl_fiscal_periods TO erp_app_runtime;

CREATE TABLE gl_exchange_rates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  from_currency CHAR(3) NOT NULL,
  to_currency CHAR(3) NOT NULL,
  effective_date DATE NOT NULL,
  rate NUMERIC(20, 8) NOT NULL CHECK (rate > 0),
  source VARCHAR(64) NOT NULL DEFAULT 'MANUAL',
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE')),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, from_currency, to_currency, effective_date)
);

ALTER TABLE gl_exchange_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE gl_exchange_rates FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_gl_exchange_rates ON gl_exchange_rates
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON gl_exchange_rates TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 4. Automated Posting Rule Templates
-- ---------------------------------------------------------------------------

CREATE TABLE gl_posting_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  rule_code VARCHAR(48) NOT NULL,
  name VARCHAR(160) NOT NULL,
  source_event_type VARCHAR(64) NOT NULL,
  debit_account_id UUID NOT NULL,
  credit_account_id UUID NOT NULL,
  tax_account_id UUID NULL,
  description TEXT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, rule_code),
  FOREIGN KEY (organization_id, debit_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, credit_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, tax_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_gl_posting_rules_updated_at
  BEFORE UPDATE ON gl_posting_rules
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE gl_posting_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE gl_posting_rules FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_gl_posting_rules ON gl_posting_rules
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON gl_posting_rules TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 5. Journal Entries & Double-Entry Lines (Immutable once POSTED / REVERSED)
-- ---------------------------------------------------------------------------

CREATE TABLE gl_journal_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  fiscal_period_id UUID NOT NULL,
  entry_number VARCHAR(64) NOT NULL,
  journal_type VARCHAR(32) NOT NULL DEFAULT 'GENERAL'
    CHECK (journal_type IN ('GENERAL', 'ADJUSTMENT', 'CLOSING', 'REVERSAL', 'AUTOMATED_HANDOFF')),
  source_module VARCHAR(48) NOT NULL DEFAULT 'ACCOUNTING',
  source_document_type VARCHAR(48) NULL,
  source_document_id UUID NULL,
  posting_date DATE NOT NULL,
  currency_code CHAR(3) NOT NULL DEFAULT 'USD',
  functional_currency CHAR(3) NOT NULL DEFAULT 'USD',
  exchange_rate NUMERIC(20, 8) NOT NULL DEFAULT 1.00000000 CHECK (exchange_rate > 0),
  total_debit NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (total_debit >= 0),
  total_credit NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (total_credit >= 0),
  functional_total_debit NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (functional_total_debit >= 0),
  functional_total_credit NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (functional_total_credit >= 0),
  memo TEXT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'POSTED', 'REVERSED')),
  reversed_entry_id UUID NULL,
  reversed_by_entry_id UUID NULL,
  reversal_reason TEXT NULL,
  idempotency_key VARCHAR(128) NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ NULL,
  posted_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  posted_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, entry_number),
  CONSTRAINT chk_gl_journal_totals_balanced CHECK (
    status IN ('DRAFT') OR (
      total_debit = total_credit AND functional_total_debit = functional_total_credit
    )
  ),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, fiscal_period_id)
    REFERENCES gl_fiscal_periods(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, reversed_entry_id)
    REFERENCES gl_journal_entries(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, reversed_by_entry_id)
    REFERENCES gl_journal_entries(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_gl_journal_entries_org_idemp
  ON gl_journal_entries (organization_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX idx_gl_journal_entries_org_posting
  ON gl_journal_entries (organization_id, posting_date DESC, status);

CREATE OR REPLACE FUNCTION app.enforce_gl_posted_journal_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('POSTED', 'REVERSED') THEN
      RAISE EXCEPTION 'Posted journal entry % cannot be deleted; issue a reversal.', OLD.entry_number
        USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status IN ('POSTED', 'REVERSED') THEN
    -- Allow strictly transitioning POSTED -> REVERSED to record the reversal pointer
    IF OLD.status = 'POSTED'
       AND NEW.status = 'REVERSED'
       AND NEW.reversed_by_entry_id IS NOT NULL
       AND NEW.total_debit = OLD.total_debit
       AND NEW.total_credit = OLD.total_credit
       AND NEW.posting_date = OLD.posting_date
       AND NEW.fiscal_period_id = OLD.fiscal_period_id THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Posted journal entry % is immutable and cannot be directly modified; use reversal.', OLD.entry_number
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_gl_journal_entries_immutable
  BEFORE UPDATE OR DELETE ON gl_journal_entries
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_gl_posted_journal_immutability();

CREATE TRIGGER trg_gl_journal_entries_updated_at
  BEFORE UPDATE ON gl_journal_entries
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE gl_journal_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE gl_journal_entries FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_gl_journal_entries ON gl_journal_entries
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON gl_journal_entries TO erp_app_runtime;

CREATE TABLE gl_journal_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  journal_entry_id UUID NOT NULL,
  line_number INTEGER NOT NULL CHECK (line_number >= 1),
  account_id UUID NOT NULL,
  cost_center_code VARCHAR(48) NULL,
  profit_center_code VARCHAR(48) NULL,
  debit_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (debit_amount >= 0),
  credit_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (credit_amount >= 0),
  functional_debit NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (functional_debit >= 0),
  functional_credit NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (functional_credit >= 0),
  description TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (journal_entry_id, line_number),
  CONSTRAINT chk_gl_journal_line_single_side CHECK (
    (debit_amount > 0 AND credit_amount = 0) OR (credit_amount > 0 AND debit_amount = 0)
  ),
  FOREIGN KEY (organization_id, journal_entry_id)
    REFERENCES gl_journal_entries(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT
);

CREATE OR REPLACE FUNCTION app.enforce_gl_posted_line_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_status VARCHAR(24);
BEGIN
  SELECT status INTO v_status
  FROM gl_journal_entries
  WHERE id = COALESCE(OLD.journal_entry_id, NEW.journal_entry_id);

  IF v_status IN ('POSTED', 'REVERSED') THEN
    RAISE EXCEPTION 'Lines of a posted journal entry are immutable.'
      USING ERRCODE = '42501';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

CREATE TRIGGER trg_gl_journal_lines_immutable
  BEFORE UPDATE OR DELETE ON gl_journal_lines
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_gl_posted_line_immutability();

ALTER TABLE gl_journal_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE gl_journal_lines FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_gl_journal_lines ON gl_journal_lines
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON gl_journal_lines TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 6. Append-Only General Ledger Postings & Audit Events
-- ---------------------------------------------------------------------------

CREATE TABLE gl_ledger_postings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  posting_sequence BIGSERIAL NOT NULL,
  company_id UUID NULL,
  branch_id UUID NULL,
  fiscal_period_id UUID NOT NULL,
  journal_entry_id UUID NOT NULL,
  journal_line_id UUID NOT NULL,
  account_id UUID NOT NULL,
  posting_date DATE NOT NULL,
  currency_code CHAR(3) NOT NULL,
  functional_currency CHAR(3) NOT NULL,
  exchange_rate NUMERIC(20, 8) NOT NULL,
  debit_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (debit_amount >= 0),
  credit_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (credit_amount >= 0),
  functional_debit NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (functional_debit >= 0),
  functional_credit NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (functional_credit >= 0),
  cost_center_code VARCHAR(48) NULL,
  posted_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  posted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (organization_id, fiscal_period_id)
    REFERENCES gl_fiscal_periods(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, journal_entry_id)
    REFERENCES gl_journal_entries(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, journal_line_id)
    REFERENCES gl_journal_lines(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_gl_ledger_postings_org_acct_date
  ON gl_ledger_postings (organization_id, account_id, posting_date);

CREATE OR REPLACE FUNCTION app.enforce_gl_ledger_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Posted General Ledger entries are append-only and cannot be modified or deleted.'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_gl_ledger_postings_immutable
  BEFORE UPDATE OR DELETE ON gl_ledger_postings
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_gl_ledger_immutability();

ALTER TABLE gl_ledger_postings ENABLE ROW LEVEL SECURITY;
ALTER TABLE gl_ledger_postings FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_gl_ledger_postings ON gl_ledger_postings
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON gl_ledger_postings TO erp_app_runtime;
GRANT USAGE, SELECT ON SEQUENCE gl_ledger_postings_posting_sequence_seq TO erp_app_runtime;

CREATE TABLE gl_audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_no BIGSERIAL NOT NULL,
  entity_type VARCHAR(32) NOT NULL
    CHECK (entity_type IN ('ACCOUNT', 'PERIOD', 'EXCHANGE_RATE', 'POSTING_RULE', 'JOURNAL')),
  entity_id UUID NOT NULL,
  document_number VARCHAR(64) NULL,
  event_type VARCHAR(48) NOT NULL,
  actor_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  summary TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION app.enforce_gl_event_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Accounting GL audit events are append-only and cannot be modified or deleted.'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_gl_audit_events_immutable
  BEFORE UPDATE OR DELETE ON gl_audit_events
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_gl_event_immutability();

ALTER TABLE gl_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE gl_audit_events FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_gl_audit_events ON gl_audit_events
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON gl_audit_events TO erp_app_runtime;
GRANT USAGE, SELECT ON SEQUENCE gl_audit_events_sequence_no_seq TO erp_app_runtime;
