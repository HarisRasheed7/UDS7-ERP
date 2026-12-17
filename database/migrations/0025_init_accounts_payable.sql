-- 0025_init_accounts_payable.sql
-- Phase 31 Accounts Payable and Supplier Payments:
-- Seeds finance.ap.* permissions, backfills system roles & 3 SoD policies,
-- and creates 11 FORCE ROW LEVEL SECURITY tables covering:
-- Sequence Counters, AP Control Settings, Supplier Bills, Bill Lines,
-- Payment Schedules, Supplier Payments, Debit/Credit Notes, Payment Allocations,
-- 3-Way Match Results, Append-Only Audit Events, and Idempotency Records.

-- 1. Seed Phase 31 finance.ap.* permissions
INSERT INTO permissions (code, module_slug, resource, action, description, is_sensitive)
VALUES
  ('finance.ap.view', 'finance', 'ap', 'view', 'View supplier bills, 3-way match status, payment schedules, payments, debit notes, and AP aging', FALSE),
  ('finance.ap.bill_manage', 'finance', 'ap', 'bill_manage', 'Create, update, and submit supplier AP bills and match purchase handoffs', TRUE),
  ('finance.ap.bill_approve', 'finance', 'ap', 'bill_approve', 'Approve, post, and override 3-way match variance on supplier AP bills (SoD)', TRUE),
  ('finance.ap.hold_manage', 'finance', 'ap', 'hold_manage', 'Place or release payment holds on supplier AP bills', TRUE),
  ('finance.ap.payment_create', 'finance', 'ap', 'payment_create', 'Create and schedule supplier payments for approval', TRUE),
  ('finance.ap.payment_approve', 'finance', 'ap', 'payment_approve', 'Approve, post, and allocate supplier payments (SoD)', TRUE),
  ('finance.ap.debit_manage', 'finance', 'ap', 'debit_manage', 'Create and submit supplier debit/credit adjustments', TRUE),
  ('finance.ap.debit_approve', 'finance', 'ap', 'debit_approve', 'Approve and post supplier debit/credit notes (SoD)', TRUE),
  ('finance.ap.reverse', 'finance', 'ap', 'reverse', 'Void unallocated AP bills or reverse posted supplier payments and debit notes', TRUE),
  ('finance.ap.reconcile', 'finance', 'ap', 'reconcile', 'Run AP subledger-to-GL control account reconciliation and supplier statements', FALSE)
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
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
WHERE r.is_system = TRUE AND r.code IN ('OWNER', 'ORG_ADMIN', 'FINANCE_MANAGER')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN ('finance.ap.view')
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
    ('SOD_AP_BILL_MAKER_CHECKER', 'Supplier Bill Creator Cannot Self-Approve Bill', 'finance.ap.bill_manage', 'finance.ap.bill_approve'),
    ('SOD_AP_PAYMENT_MAKER_CHECKER', 'Supplier Payment Preparer Cannot Self-Approve Payment', 'finance.ap.payment_create', 'finance.ap.payment_approve'),
    ('SOD_AP_DEBIT_MAKER_CHECKER', 'Supplier Debit Note Creator Cannot Self-Approve Note', 'finance.ap.debit_manage', 'finance.ap.debit_approve')
) AS pol(code, name, perm_a, perm_b)
WHERE NOT EXISTS (
  SELECT 1 FROM sod_policies sp
  WHERE sp.organization_id = o.id AND sp.code = pol.code
);

-- ---------------------------------------------------------------------------
-- 2. AP Sequence Counters & Control Settings
-- ---------------------------------------------------------------------------

CREATE TABLE ap_sequence_counters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_key VARCHAR(48) NOT NULL,
  last_value INTEGER NOT NULL DEFAULT 0 CHECK (last_value >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, sequence_key)
);

CREATE TRIGGER trg_ap_sequence_counters_updated_at
  BEFORE UPDATE ON ap_sequence_counters
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE ap_sequence_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE ap_sequence_counters FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_ap_sequence_counters ON ap_sequence_counters
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON ap_sequence_counters TO erp_app_runtime;

CREATE TABLE ap_control_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  payables_control_account_id UUID NOT NULL,
  expense_or_grni_account_id UUID NOT NULL,
  tax_receivable_account_id UUID NULL,
  cash_clearing_account_id UUID NOT NULL,
  withholding_tax_payable_account_id UUID NULL,
  debit_memo_account_id UUID NULL,
  price_variance_account_id UUID NULL,
  default_currency CHAR(3) NOT NULL DEFAULT 'USD',
  three_way_match_tolerance_pct NUMERIC(7, 4) NOT NULL DEFAULT 2.0000
    CHECK (three_way_match_tolerance_pct >= 0 AND three_way_match_tolerance_pct <= 100),
  enforce_three_way_match BOOLEAN NOT NULL DEFAULT TRUE,
  auto_post_gl BOOLEAN NOT NULL DEFAULT TRUE,
  aging_bucket_days JSONB NOT NULL DEFAULT '[30, 60, 90]'::jsonb,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, payables_control_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, expense_or_grni_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, tax_receivable_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, cash_clearing_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, withholding_tax_payable_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, debit_memo_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, price_variance_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_ap_control_settings_updated_at
  BEFORE UPDATE ON ap_control_settings
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE ap_control_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE ap_control_settings FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_ap_control_settings ON ap_control_settings
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON ap_control_settings TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 3. Supplier Bills, Bill Lines & 3-Way Match Verification
-- ---------------------------------------------------------------------------

CREATE TABLE ap_bills (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  supplier_id UUID NOT NULL,
  purchase_order_id UUID NULL,
  goods_receipt_id UUID NULL,
  purchase_handoff_id UUID NULL,
  payment_term_id UUID NULL,
  bill_number VARCHAR(64) NOT NULL,
  supplier_invoice_number VARCHAR(120) NOT NULL,
  bill_date DATE NOT NULL,
  due_date DATE NOT NULL CHECK (due_date >= bill_date),
  currency_code CHAR(3) NOT NULL DEFAULT 'USD',
  functional_currency CHAR(3) NOT NULL DEFAULT 'USD',
  exchange_rate NUMERIC(20, 8) NOT NULL DEFAULT 1.00000000 CHECK (exchange_rate > 0),
  subtotal_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (subtotal_amount >= 0),
  discount_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  tax_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
  total_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
  withholding_tax_rate_pct NUMERIC(7, 4) NOT NULL DEFAULT 0
    CHECK (withholding_tax_rate_pct >= 0 AND withholding_tax_rate_pct <= 100),
  withholding_tax_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (withholding_tax_amount >= 0),
  net_payable_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (net_payable_amount >= 0),
  paid_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
  debited_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (debited_amount >= 0),
  balance_due NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (balance_due >= 0),
  functional_net_payable NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (functional_net_payable >= 0),
  functional_balance_due NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (functional_balance_due >= 0),
  match_status VARCHAR(24) NOT NULL DEFAULT 'UNMATCHED'
    CHECK (match_status IN ('UNMATCHED', 'MATCHED', 'VARIANCE_HOLD', 'OVERRIDE_APPROVED')),
  payment_hold BOOLEAN NOT NULL DEFAULT FALSE,
  hold_reason TEXT NULL,
  held_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  held_at TIMESTAMPTZ NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'POSTED', 'PARTIALLY_PAID', 'PAID', 'VOIDED')),
  gl_journal_entry_id UUID NULL,
  reversal_journal_entry_id UUID NULL,
  idempotency_key VARCHAR(128) NULL,
  notes TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ NULL,
  posted_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  posted_at TIMESTAMPTZ NULL,
  voided_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  voided_at TIMESTAMPTZ NULL,
  void_reason TEXT NULL,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, bill_number),
  CONSTRAINT chk_ap_bill_wht_equation CHECK (
    withholding_tax_amount <= total_amount AND
    net_payable_amount = total_amount - withholding_tax_amount
  ),
  CONSTRAINT chk_ap_bill_settlement_equation CHECK (
    paid_amount + debited_amount <= net_payable_amount
  ),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, supplier_id)
    REFERENCES suppliers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, purchase_order_id)
    REFERENCES purchase_orders(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, goods_receipt_id)
    REFERENCES goods_receipts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, purchase_handoff_id)
    REFERENCES purchase_ap_handoffs(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, payment_term_id)
    REFERENCES payment_terms(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, gl_journal_entry_id)
    REFERENCES gl_journal_entries(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, reversal_journal_entry_id)
    REFERENCES gl_journal_entries(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_ap_bills_org_supp_inv_norm
  ON ap_bills (organization_id, supplier_id, LOWER(TRIM(supplier_invoice_number)))
  WHERE status <> 'VOIDED';

CREATE UNIQUE INDEX idx_ap_bills_org_idemp
  ON ap_bills (organization_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX idx_ap_bills_org_handoff
  ON ap_bills (organization_id, purchase_handoff_id)
  WHERE purchase_handoff_id IS NOT NULL AND status <> 'VOIDED';

CREATE INDEX idx_ap_bills_org_supp_status_due
  ON ap_bills (organization_id, supplier_id, status, due_date ASC);

CREATE OR REPLACE FUNCTION app.enforce_ap_posted_bill_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('POSTED', 'PARTIALLY_PAID', 'PAID', 'VOIDED') THEN
      RAISE EXCEPTION 'Posted supplier bill % cannot be deleted; issue a debit note or void reversal.', OLD.bill_number
        USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status IN ('POSTED', 'PARTIALLY_PAID', 'PAID', 'VOIDED') THEN
    IF NEW.supplier_id <> OLD.supplier_id
       OR NEW.supplier_invoice_number <> OLD.supplier_invoice_number
       OR NEW.bill_date <> OLD.bill_date
       OR NEW.currency_code <> OLD.currency_code
       OR NEW.subtotal_amount <> OLD.subtotal_amount
       OR NEW.discount_amount <> OLD.discount_amount
       OR NEW.tax_amount <> OLD.tax_amount
       OR NEW.total_amount <> OLD.total_amount
       OR NEW.withholding_tax_amount <> OLD.withholding_tax_amount
       OR NEW.net_payable_amount <> OLD.net_payable_amount THEN
      RAISE EXCEPTION 'Posted supplier bill % principal amounts, date, supplier, and invoice number are immutable.', OLD.bill_number
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_ap_bills_immutable
  BEFORE UPDATE OR DELETE ON ap_bills
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_ap_posted_bill_immutability();

CREATE TRIGGER trg_ap_bills_updated_at
  BEFORE UPDATE ON ap_bills
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE ap_bills ENABLE ROW LEVEL SECURITY;
ALTER TABLE ap_bills FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_ap_bills ON ap_bills
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON ap_bills TO erp_app_runtime;

CREATE TABLE ap_bill_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  bill_id UUID NOT NULL,
  line_number INTEGER NOT NULL CHECK (line_number >= 1),
  product_id UUID NULL,
  purchase_order_line_id UUID NULL,
  goods_receipt_line_id UUID NULL,
  description VARCHAR(400) NOT NULL,
  quantity NUMERIC(20, 4) NOT NULL CHECK (quantity > 0),
  unit_price NUMERIC(20, 4) NOT NULL CHECK (unit_price >= 0),
  discount_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  tax_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
  line_total NUMERIC(20, 4) NOT NULL CHECK (line_total >= 0),
  expense_account_id UUID NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (bill_id, line_number),
  FOREIGN KEY (organization_id, bill_id)
    REFERENCES ap_bills(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, purchase_order_line_id)
    REFERENCES purchase_order_lines(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, goods_receipt_line_id)
    REFERENCES goods_receipt_lines(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, expense_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT
);

ALTER TABLE ap_bill_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE ap_bill_lines FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_ap_bill_lines ON ap_bill_lines
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON ap_bill_lines TO erp_app_runtime;

CREATE TABLE ap_three_way_matches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  bill_id UUID NOT NULL,
  purchase_order_id UUID NULL,
  goods_receipt_id UUID NULL,
  purchase_handoff_id UUID NULL,
  po_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (po_amount >= 0),
  receipt_accepted_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (receipt_accepted_amount >= 0),
  billed_net_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (billed_net_amount >= 0),
  variance_amount NUMERIC(20, 4) NOT NULL DEFAULT 0,
  variance_pct NUMERIC(9, 4) NOT NULL DEFAULT 0,
  tolerance_pct NUMERIC(7, 4) NOT NULL DEFAULT 2.0000,
  match_outcome VARCHAR(24) NOT NULL
    CHECK (match_outcome IN ('MATCHED', 'VARIANCE_HOLD', 'OVERRIDE_APPROVED')),
  override_reason TEXT NULL,
  evaluated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  evaluated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, bill_id),
  FOREIGN KEY (organization_id, bill_id)
    REFERENCES ap_bills(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, purchase_order_id)
    REFERENCES purchase_orders(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, goods_receipt_id)
    REFERENCES goods_receipts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, purchase_handoff_id)
    REFERENCES purchase_ap_handoffs(organization_id, id) ON DELETE RESTRICT
);

ALTER TABLE ap_three_way_matches ENABLE ROW LEVEL SECURITY;
ALTER TABLE ap_three_way_matches FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_ap_three_way_matches ON ap_three_way_matches
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON ap_three_way_matches TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 4. Payment Schedules, Supplier Payments, Debit Notes & Allocations
-- ---------------------------------------------------------------------------

CREATE TABLE ap_payment_schedules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  bill_id UUID NOT NULL,
  supplier_id UUID NOT NULL,
  installment_number INTEGER NOT NULL DEFAULT 1 CHECK (installment_number >= 1),
  scheduled_date DATE NOT NULL,
  scheduled_amount NUMERIC(20, 4) NOT NULL CHECK (scheduled_amount > 0),
  paid_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
  status VARCHAR(24) NOT NULL DEFAULT 'SCHEDULED'
    CHECK (status IN ('SCHEDULED', 'PARTIAL', 'PAID', 'ON_HOLD', 'CANCELLED')),
  notes TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (bill_id, installment_number),
  CHECK (paid_amount <= scheduled_amount),
  FOREIGN KEY (organization_id, bill_id)
    REFERENCES ap_bills(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, supplier_id)
    REFERENCES suppliers(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_ap_payment_schedules_org_date
  ON ap_payment_schedules (organization_id, scheduled_date ASC, status);

CREATE TRIGGER trg_ap_payment_schedules_updated_at
  BEFORE UPDATE ON ap_payment_schedules
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE ap_payment_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE ap_payment_schedules FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_ap_payment_schedules ON ap_payment_schedules
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON ap_payment_schedules TO erp_app_runtime;

CREATE TABLE ap_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  supplier_id UUID NOT NULL,
  payment_number VARCHAR(64) NOT NULL,
  payment_date DATE NOT NULL,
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
  payment_account_id UUID NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'PENDING_APPROVAL'
    CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'POSTED', 'REVERSED')),
  gl_journal_entry_id UUID NULL,
  reversal_journal_entry_id UUID NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ NULL,
  posted_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  posted_at TIMESTAMPTZ NULL,
  reversed_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  reversed_at TIMESTAMPTZ NULL,
  reversal_reason TEXT NULL,
  idempotency_key VARCHAR(128) NULL,
  notes TEXT NULL,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, payment_number),
  CONSTRAINT chk_ap_payment_allocation_bounds CHECK (allocated_amount <= total_amount),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, supplier_id)
    REFERENCES suppliers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, payment_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, gl_journal_entry_id)
    REFERENCES gl_journal_entries(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, reversal_journal_entry_id)
    REFERENCES gl_journal_entries(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_ap_payments_org_idemp
  ON ap_payments (organization_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX idx_ap_payments_org_supp_date
  ON ap_payments (organization_id, supplier_id, payment_date DESC, status);

CREATE TRIGGER trg_ap_payments_updated_at
  BEFORE UPDATE ON ap_payments
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE ap_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE ap_payments FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_ap_payments ON ap_payments
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON ap_payments TO erp_app_runtime;

CREATE TABLE ap_debit_notes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  document_type VARCHAR(24) NOT NULL DEFAULT 'DEBIT_NOTE'
    CHECK (document_type IN ('DEBIT_NOTE', 'CREDIT_ADJUSTMENT')),
  supplier_id UUID NOT NULL,
  bill_id UUID NULL,
  purchase_return_id UUID NULL,
  purchase_handoff_id UUID NULL,
  note_number VARCHAR(64) NOT NULL,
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
  status VARCHAR(24) NOT NULL DEFAULT 'PENDING_APPROVAL'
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
  UNIQUE (organization_id, note_number),
  CONSTRAINT chk_ap_debit_note_bounds CHECK (applied_amount <= total_amount),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, supplier_id)
    REFERENCES suppliers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, bill_id)
    REFERENCES ap_bills(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, purchase_return_id)
    REFERENCES purchase_returns(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, purchase_handoff_id)
    REFERENCES purchase_ap_handoffs(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, gl_journal_entry_id)
    REFERENCES gl_journal_entries(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, reversal_journal_entry_id)
    REFERENCES gl_journal_entries(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_ap_debit_notes_org_idemp
  ON ap_debit_notes (organization_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX idx_ap_debit_notes_org_supp_status
  ON ap_debit_notes (organization_id, supplier_id, status, issue_date DESC);

CREATE TRIGGER trg_ap_debit_notes_updated_at
  BEFORE UPDATE ON ap_debit_notes
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE ap_debit_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE ap_debit_notes FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_ap_debit_notes ON ap_debit_notes
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON ap_debit_notes TO erp_app_runtime;

CREATE TABLE ap_payment_allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  allocation_type VARCHAR(24) NOT NULL DEFAULT 'PAYMENT'
    CHECK (allocation_type IN ('PAYMENT', 'DEBIT_NOTE')),
  payment_id UUID NULL,
  debit_note_id UUID NULL,
  bill_id UUID NOT NULL,
  supplier_id UUID NOT NULL,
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
  CONSTRAINT chk_ap_alloc_source CHECK (
    (allocation_type = 'PAYMENT' AND payment_id IS NOT NULL AND debit_note_id IS NULL) OR
    (allocation_type = 'DEBIT_NOTE' AND debit_note_id IS NOT NULL AND payment_id IS NULL)
  ),
  FOREIGN KEY (organization_id, payment_id)
    REFERENCES ap_payments(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, debit_note_id)
    REFERENCES ap_debit_notes(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, bill_id)
    REFERENCES ap_bills(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, supplier_id)
    REFERENCES suppliers(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_ap_payment_allocations_bill
  ON ap_payment_allocations (organization_id, bill_id, status);

CREATE INDEX idx_ap_payment_allocations_payment
  ON ap_payment_allocations (organization_id, payment_id, status);

CREATE TRIGGER trg_ap_payment_allocations_updated_at
  BEFORE UPDATE ON ap_payment_allocations
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE ap_payment_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE ap_payment_allocations FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_ap_payment_allocations ON ap_payment_allocations
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON ap_payment_allocations TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 5. Append-Only Audit Events & Operation Idempotency Ledger
-- ---------------------------------------------------------------------------

CREATE TABLE ap_audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_no BIGSERIAL NOT NULL,
  entity_type VARCHAR(32) NOT NULL
    CHECK (entity_type IN ('CONTROL', 'BILL', 'MATCH', 'SCHEDULE', 'PAYMENT', 'ALLOCATION', 'DEBIT_NOTE', 'RECONCILIATION')),
  entity_id UUID NOT NULL,
  document_number VARCHAR(64) NULL,
  event_type VARCHAR(48) NOT NULL,
  actor_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  summary TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION app.enforce_ap_event_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Accounts Payable audit events are append-only and cannot be modified or deleted.'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_ap_audit_events_immutable
  BEFORE UPDATE OR DELETE ON ap_audit_events
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_ap_event_immutability();

ALTER TABLE ap_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE ap_audit_events FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_ap_audit_events ON ap_audit_events
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON ap_audit_events TO erp_app_runtime;
GRANT USAGE, SELECT ON SEQUENCE ap_audit_events_sequence_no_seq TO erp_app_runtime;

CREATE TABLE ap_idempotency_records (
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

ALTER TABLE ap_idempotency_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE ap_idempotency_records FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_ap_idempotency_records ON ap_idempotency_records
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON ap_idempotency_records TO erp_app_runtime;
