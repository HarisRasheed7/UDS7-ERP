-- 0024_init_accounts_receivable.sql
-- Phase 30 Accounts Receivable and Customer Collections:
-- Seeds finance.ar.* permissions, backfills system roles & SoD policy,
-- and creates 11 FORCE ROW LEVEL SECURITY tables covering:
-- Sequence Counters, AR Control Settings, Customer Invoices, Invoice Lines,
-- Customer Receipts, Payment Allocations, Credit Notes & Write-Offs,
-- Collection Disputes, Dunning Reminders, Append-Only Audit Events, and Idempotency Records.

-- 1. Seed Phase 30 finance.ar.* permissions
INSERT INTO permissions (code, module_slug, resource, action, description, is_sensitive)
VALUES
  ('finance.ar.view', 'finance', 'ar', 'view', 'View customer AR invoices, receipts, credit notes, aging reports, disputes, and statements', FALSE),
  ('finance.ar.invoice_manage', 'finance', 'ar', 'invoice_manage', 'Create, update, and post customer AR invoices and convert sales handoffs', TRUE),
  ('finance.ar.receipt_post', 'finance', 'ar', 'receipt_post', 'Create, post, and allocate customer receipts and partial payments', TRUE),
  ('finance.ar.credit_manage', 'finance', 'ar', 'credit_manage', 'Create and submit AR credit notes and bad-debt write-offs', TRUE),
  ('finance.ar.credit_approve', 'finance', 'ar', 'credit_approve', 'Approve and post AR credit notes and bad-debt write-offs (SoD)', TRUE),
  ('finance.ar.reverse', 'finance', 'ar', 'reverse', 'Reverse posted AR receipts, invoices, or credit notes via opposing GL reversals', TRUE),
  ('finance.ar.collections_manage', 'finance', 'ar', 'collections_manage', 'Manage customer collection disputes, dunning reminders, and follow-ups', FALSE),
  ('finance.ar.reconcile', 'finance', 'ar', 'reconcile', 'Execute AR subledger-to-GL control account reconciliation and customer statements', FALSE)
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'finance.ar.view',
  'finance.ar.invoice_manage',
  'finance.ar.receipt_post',
  'finance.ar.credit_manage',
  'finance.ar.credit_approve',
  'finance.ar.reverse',
  'finance.ar.collections_manage',
  'finance.ar.reconcile'
)
WHERE r.is_system = TRUE AND r.code IN ('OWNER', 'ORG_ADMIN', 'FINANCE_MANAGER')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN ('finance.ar.view')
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
  'SOD_AR_CREDIT_WRITEOFF_MAKER_CHECKER',
  'AR Credit Note or Write-Off Creator Cannot Self-Approve',
  'finance.ar.credit_manage',
  'finance.ar.credit_approve',
  TRUE,
  'BLOCK'
FROM organizations o
WHERE NOT EXISTS (
  SELECT 1 FROM sod_policies sp
  WHERE sp.organization_id = o.id AND sp.code = 'SOD_AR_CREDIT_WRITEOFF_MAKER_CHECKER'
);

-- ---------------------------------------------------------------------------
-- 2. AR Sequence Counters & Control Settings
-- ---------------------------------------------------------------------------

CREATE TABLE ar_sequence_counters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_key VARCHAR(48) NOT NULL,
  last_value INTEGER NOT NULL DEFAULT 0 CHECK (last_value >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, sequence_key)
);

CREATE TRIGGER trg_ar_sequence_counters_updated_at
  BEFORE UPDATE ON ar_sequence_counters
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE ar_sequence_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE ar_sequence_counters FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_ar_sequence_counters ON ar_sequence_counters
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON ar_sequence_counters TO erp_app_runtime;

CREATE TABLE ar_control_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  receivables_control_account_id UUID NOT NULL,
  revenue_account_id UUID NOT NULL,
  tax_payable_account_id UUID NULL,
  cash_clearing_account_id UUID NOT NULL,
  credit_memo_account_id UUID NULL,
  writeoff_expense_account_id UUID NULL,
  default_currency CHAR(3) NOT NULL DEFAULT 'USD',
  enforce_credit_limit BOOLEAN NOT NULL DEFAULT TRUE,
  auto_post_gl BOOLEAN NOT NULL DEFAULT TRUE,
  aging_bucket_days JSONB NOT NULL DEFAULT '[30, 60, 90]'::jsonb,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, receivables_control_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, revenue_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, tax_payable_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, cash_clearing_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, credit_memo_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, writeoff_expense_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_ar_control_settings_updated_at
  BEFORE UPDATE ON ar_control_settings
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE ar_control_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE ar_control_settings FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_ar_control_settings ON ar_control_settings
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON ar_control_settings TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 3. Customer Invoices & Lines
-- ---------------------------------------------------------------------------

CREATE TABLE ar_invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  customer_id UUID NOT NULL,
  sales_order_id UUID NULL,
  sales_handoff_id UUID NULL,
  payment_term_id UUID NULL,
  invoice_number VARCHAR(64) NOT NULL,
  invoice_date DATE NOT NULL,
  due_date DATE NOT NULL CHECK (due_date >= invoice_date),
  currency_code CHAR(3) NOT NULL DEFAULT 'USD',
  functional_currency CHAR(3) NOT NULL DEFAULT 'USD',
  exchange_rate NUMERIC(20, 8) NOT NULL DEFAULT 1.00000000 CHECK (exchange_rate > 0),
  subtotal_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (subtotal_amount >= 0),
  discount_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  tax_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
  total_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
  paid_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
  credited_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (credited_amount >= 0),
  written_off_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (written_off_amount >= 0),
  balance_due NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (balance_due >= 0),
  functional_total_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (functional_total_amount >= 0),
  functional_balance_due NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (functional_balance_due >= 0),
  status VARCHAR(24) NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'POSTED', 'PARTIALLY_PAID', 'PAID', 'DISPUTED', 'VOIDED', 'WRITTEN_OFF')),
  gl_journal_entry_id UUID NULL,
  reversal_journal_entry_id UUID NULL,
  idempotency_key VARCHAR(128) NULL,
  notes TEXT NULL,
  posted_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  posted_at TIMESTAMPTZ NULL,
  voided_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  voided_at TIMESTAMPTZ NULL,
  void_reason TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, invoice_number),
  CONSTRAINT chk_ar_invoice_balance_equation CHECK (
    paid_amount + credited_amount + written_off_amount <= total_amount
  ),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, customer_id)
    REFERENCES customers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, sales_order_id)
    REFERENCES sales_orders(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, sales_handoff_id)
    REFERENCES sales_invoicing_handoffs(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, payment_term_id)
    REFERENCES payment_terms(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, gl_journal_entry_id)
    REFERENCES gl_journal_entries(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, reversal_journal_entry_id)
    REFERENCES gl_journal_entries(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_ar_invoices_org_idemp
  ON ar_invoices (organization_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX idx_ar_invoices_org_handoff
  ON ar_invoices (organization_id, sales_handoff_id)
  WHERE sales_handoff_id IS NOT NULL AND status <> 'VOIDED';

CREATE INDEX idx_ar_invoices_org_cust_status_due
  ON ar_invoices (organization_id, customer_id, status, due_date ASC);

CREATE OR REPLACE FUNCTION app.enforce_ar_posted_invoice_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'DRAFT' THEN
      RAISE EXCEPTION 'Posted AR invoice % cannot be deleted; issue a credit note or void reversal.', OLD.invoice_number
        USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status <> 'DRAFT' THEN
    IF NEW.customer_id <> OLD.customer_id
       OR NEW.invoice_date <> OLD.invoice_date
       OR NEW.currency_code <> OLD.currency_code
       OR NEW.subtotal_amount <> OLD.subtotal_amount
       OR NEW.discount_amount <> OLD.discount_amount
       OR NEW.tax_amount <> OLD.tax_amount
       OR NEW.total_amount <> OLD.total_amount THEN
      RAISE EXCEPTION 'Posted AR invoice % principal amounts, date, and customer are immutable.', OLD.invoice_number
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_ar_invoices_immutable
  BEFORE UPDATE OR DELETE ON ar_invoices
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_ar_posted_invoice_immutability();

CREATE TRIGGER trg_ar_invoices_updated_at
  BEFORE UPDATE ON ar_invoices
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE ar_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE ar_invoices FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_ar_invoices ON ar_invoices
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON ar_invoices TO erp_app_runtime;

CREATE TABLE ar_invoice_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  invoice_id UUID NOT NULL,
  line_number INTEGER NOT NULL CHECK (line_number >= 1),
  product_id UUID NULL,
  description VARCHAR(400) NOT NULL,
  quantity NUMERIC(20, 4) NOT NULL CHECK (quantity > 0),
  unit_price NUMERIC(20, 4) NOT NULL CHECK (unit_price >= 0),
  discount_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  tax_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
  line_total NUMERIC(20, 4) NOT NULL CHECK (line_total >= 0),
  revenue_account_id UUID NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (invoice_id, line_number),
  FOREIGN KEY (organization_id, invoice_id)
    REFERENCES ar_invoices(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, revenue_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT
);

ALTER TABLE ar_invoice_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE ar_invoice_lines FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_ar_invoice_lines ON ar_invoice_lines
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON ar_invoice_lines TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 4. Customer Receipts, Credit Notes / Write-Offs & Payment Allocations
-- ---------------------------------------------------------------------------

CREATE TABLE ar_receipts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  customer_id UUID NOT NULL,
  receipt_number VARCHAR(64) NOT NULL,
  receipt_date DATE NOT NULL,
  payment_method VARCHAR(24) NOT NULL DEFAULT 'BANK_TRANSFER'
    CHECK (payment_method IN ('CASH', 'BANK_TRANSFER', 'CHECK', 'CARD', 'ACH', 'WIRE', 'OTHER')),
  payment_reference VARCHAR(128) NULL,
  currency_code CHAR(3) NOT NULL DEFAULT 'USD',
  functional_currency CHAR(3) NOT NULL DEFAULT 'USD',
  exchange_rate NUMERIC(20, 8) NOT NULL DEFAULT 1.00000000 CHECK (exchange_rate > 0),
  total_amount NUMERIC(20, 4) NOT NULL CHECK (total_amount > 0),
  allocated_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (allocated_amount >= 0),
  unapplied_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (unapplied_amount >= 0),
  functional_total_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (functional_total_amount >= 0),
  deposit_account_id UUID NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'POSTED', 'REVERSED')),
  gl_journal_entry_id UUID NULL,
  reversal_journal_entry_id UUID NULL,
  reversed_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  reversed_at TIMESTAMPTZ NULL,
  reversal_reason TEXT NULL,
  idempotency_key VARCHAR(128) NULL,
  notes TEXT NULL,
  posted_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  posted_at TIMESTAMPTZ NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, receipt_number),
  CONSTRAINT chk_ar_receipt_allocation_bounds CHECK (allocated_amount <= total_amount),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, customer_id)
    REFERENCES customers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, deposit_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, gl_journal_entry_id)
    REFERENCES gl_journal_entries(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, reversal_journal_entry_id)
    REFERENCES gl_journal_entries(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_ar_receipts_org_idemp
  ON ar_receipts (organization_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX idx_ar_receipts_org_cust_date
  ON ar_receipts (organization_id, customer_id, receipt_date DESC, status);

CREATE TRIGGER trg_ar_receipts_updated_at
  BEFORE UPDATE ON ar_receipts
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE ar_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE ar_receipts FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_ar_receipts ON ar_receipts
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON ar_receipts TO erp_app_runtime;

CREATE TABLE ar_credit_notes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  document_type VARCHAR(24) NOT NULL DEFAULT 'CREDIT_NOTE'
    CHECK (document_type IN ('CREDIT_NOTE', 'WRITE_OFF')),
  customer_id UUID NOT NULL,
  invoice_id UUID NULL,
  sales_return_id UUID NULL,
  sales_handoff_id UUID NULL,
  credit_number VARCHAR(64) NOT NULL,
  issue_date DATE NOT NULL,
  currency_code CHAR(3) NOT NULL DEFAULT 'USD',
  functional_currency CHAR(3) NOT NULL DEFAULT 'USD',
  exchange_rate NUMERIC(20, 8) NOT NULL DEFAULT 1.00000000 CHECK (exchange_rate > 0),
  net_amount NUMERIC(20, 4) NOT NULL CHECK (net_amount > 0),
  tax_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
  total_amount NUMERIC(20, 4) NOT NULL CHECK (total_amount > 0),
  applied_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (applied_amount >= 0),
  remaining_amount NUMERIC(20, 4) NOT NULL CHECK (remaining_amount >= 0),
  functional_total_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (functional_total_amount >= 0),
  reason TEXT NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'POSTED', 'APPLIED', 'REVERSED')),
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
  UNIQUE (organization_id, credit_number),
  CONSTRAINT chk_ar_credit_note_bounds CHECK (applied_amount <= total_amount),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, customer_id)
    REFERENCES customers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, invoice_id)
    REFERENCES ar_invoices(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, sales_return_id)
    REFERENCES sales_returns(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, sales_handoff_id)
    REFERENCES sales_invoicing_handoffs(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, gl_journal_entry_id)
    REFERENCES gl_journal_entries(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, reversal_journal_entry_id)
    REFERENCES gl_journal_entries(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_ar_credit_notes_org_idemp
  ON ar_credit_notes (organization_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX idx_ar_credit_notes_org_cust_status
  ON ar_credit_notes (organization_id, customer_id, status, issue_date DESC);

CREATE TRIGGER trg_ar_credit_notes_updated_at
  BEFORE UPDATE ON ar_credit_notes
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE ar_credit_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE ar_credit_notes FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_ar_credit_notes ON ar_credit_notes
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON ar_credit_notes TO erp_app_runtime;

CREATE TABLE ar_payment_allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  allocation_type VARCHAR(24) NOT NULL DEFAULT 'RECEIPT'
    CHECK (allocation_type IN ('RECEIPT', 'CREDIT_NOTE', 'WRITE_OFF')),
  receipt_id UUID NULL,
  credit_note_id UUID NULL,
  invoice_id UUID NOT NULL,
  customer_id UUID NOT NULL,
  allocation_date DATE NOT NULL,
  allocated_amount NUMERIC(20, 4) NOT NULL CHECK (allocated_amount > 0),
  functional_allocated_amount NUMERIC(20, 4) NOT NULL CHECK (functional_allocated_amount > 0),
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'REVERSED')),
  reversed_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  reversed_at TIMESTAMPTZ NULL,
  reversal_reason TEXT NULL,
  idempotency_key VARCHAR(128) NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  CONSTRAINT chk_ar_alloc_source CHECK (
    (allocation_type = 'RECEIPT' AND receipt_id IS NOT NULL AND credit_note_id IS NULL) OR
    (allocation_type IN ('CREDIT_NOTE', 'WRITE_OFF') AND credit_note_id IS NOT NULL AND receipt_id IS NULL)
  ),
  FOREIGN KEY (organization_id, receipt_id)
    REFERENCES ar_receipts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, credit_note_id)
    REFERENCES ar_credit_notes(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, invoice_id)
    REFERENCES ar_invoices(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, customer_id)
    REFERENCES customers(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_ar_payment_allocations_invoice
  ON ar_payment_allocations (organization_id, invoice_id, status);

CREATE INDEX idx_ar_payment_allocations_receipt
  ON ar_payment_allocations (organization_id, receipt_id, status);

CREATE TRIGGER trg_ar_payment_allocations_updated_at
  BEFORE UPDATE ON ar_payment_allocations
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE ar_payment_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE ar_payment_allocations FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_ar_payment_allocations ON ar_payment_allocations
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON ar_payment_allocations TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 5. Collections Disputes & Dunning Reminders
-- ---------------------------------------------------------------------------

CREATE TABLE ar_collection_disputes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  customer_id UUID NOT NULL,
  invoice_id UUID NOT NULL,
  dispute_number VARCHAR(64) NOT NULL,
  reason_code VARCHAR(32) NOT NULL
    CHECK (reason_code IN ('PRICING', 'DAMAGED_GOODS', 'SHORT_DELIVERY', 'BILLING_ERROR', 'TAX_EXEMPTION', 'OTHER')),
  disputed_amount NUMERIC(20, 4) NOT NULL CHECK (disputed_amount > 0),
  status VARCHAR(32) NOT NULL DEFAULT 'OPEN'
    CHECK (status IN ('OPEN', 'IN_REVIEW', 'RESOLVED_COLLECTIBLE', 'RESOLVED_CREDIT_ISSUED', 'CLOSED')),
  owner_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  due_follow_up_date DATE NULL,
  resolved_at TIMESTAMPTZ NULL,
  resolution_notes TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, dispute_number),
  FOREIGN KEY (organization_id, customer_id)
    REFERENCES customers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, invoice_id)
    REFERENCES ar_invoices(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_ar_disputes_org_status_cust
  ON ar_collection_disputes (organization_id, status, customer_id);

CREATE TRIGGER trg_ar_collection_disputes_updated_at
  BEFORE UPDATE ON ar_collection_disputes
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE ar_collection_disputes ENABLE ROW LEVEL SECURITY;
ALTER TABLE ar_collection_disputes FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_ar_collection_disputes ON ar_collection_disputes
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON ar_collection_disputes TO erp_app_runtime;

CREATE TABLE ar_collection_reminders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  customer_id UUID NOT NULL,
  invoice_id UUID NULL,
  reminder_number VARCHAR(64) NOT NULL,
  reminder_level VARCHAR(24) NOT NULL
    CHECK (reminder_level IN ('COURTESY', 'FIRST_OVERDUE', 'SECOND_OVERDUE', 'FINAL_DEMAND', 'STATEMENT')),
  channel VARCHAR(24) NOT NULL DEFAULT 'EMAIL'
    CHECK (channel IN ('EMAIL', 'IN_APP', 'PHONE', 'LETTER')),
  sent_to VARCHAR(255) NULL,
  outstanding_snapshot NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (outstanding_snapshot >= 0),
  status VARCHAR(24) NOT NULL DEFAULT 'SENT'
    CHECK (status IN ('SCHEDULED', 'SENT', 'ACKNOWLEDGED', 'CANCELLED')),
  scheduled_for TIMESTAMPTZ NULL,
  sent_at TIMESTAMPTZ NULL,
  notes TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, reminder_number),
  FOREIGN KEY (organization_id, customer_id)
    REFERENCES customers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, invoice_id)
    REFERENCES ar_invoices(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_ar_collection_reminders_updated_at
  BEFORE UPDATE ON ar_collection_reminders
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE ar_collection_reminders ENABLE ROW LEVEL SECURITY;
ALTER TABLE ar_collection_reminders FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_ar_collection_reminders ON ar_collection_reminders
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON ar_collection_reminders TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 6. Append-Only Audit Events & Operation Idempotency Ledger
-- ---------------------------------------------------------------------------

CREATE TABLE ar_audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_no BIGSERIAL NOT NULL,
  entity_type VARCHAR(32) NOT NULL
    CHECK (entity_type IN ('CONTROL', 'INVOICE', 'RECEIPT', 'ALLOCATION', 'CREDIT_NOTE', 'WRITE_OFF', 'DISPUTE', 'REMINDER', 'RECONCILIATION')),
  entity_id UUID NOT NULL,
  document_number VARCHAR(64) NULL,
  event_type VARCHAR(48) NOT NULL,
  actor_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  summary TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION app.enforce_ar_event_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Accounts Receivable audit events are append-only and cannot be modified or deleted.'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_ar_audit_events_immutable
  BEFORE UPDATE OR DELETE ON ar_audit_events
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_ar_event_immutability();

ALTER TABLE ar_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE ar_audit_events FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_ar_audit_events ON ar_audit_events
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON ar_audit_events TO erp_app_runtime;
GRANT USAGE, SELECT ON SEQUENCE ar_audit_events_sequence_no_seq TO erp_app_runtime;

CREATE TABLE ar_idempotency_records (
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

ALTER TABLE ar_idempotency_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE ar_idempotency_records FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_ar_idempotency_records ON ar_idempotency_records
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON ar_idempotency_records TO erp_app_runtime;
