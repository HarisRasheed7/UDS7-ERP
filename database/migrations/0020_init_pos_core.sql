-- 0020_init_pos_core.sql
-- Phase 26 Point of Sale (POS) Core (Part III Core Business Modules):
-- Seeds canonical pos.* permissions, backfills system roles, and creates 12 FORCE RLS tables
-- covering Registers, Cashier Shift Sessions, Cash Drawer Movements, Suspended/Active Carts,
-- Immutable POS Sale/Refund Transactions, Multi-Tender Split Payments, Financial Handoffs,
-- Append-Only POS Audit Events, Idempotency Deduplication, and Sequence Counters.

-- 1. Seed canonical Phase 26 pos.* permissions
INSERT INTO permissions (code, module_slug, resource, action, description, is_sensitive)
VALUES
  ('pos.register.view', 'pos', 'register', 'view', 'View POS registers and store lane configuration', FALSE),
  ('pos.register.manage', 'pos', 'register', 'manage', 'Create, configure, and retire POS registers', TRUE),
  ('pos.session.view', 'pos', 'session', 'view', 'View POS cashier shifts, drawer balances, and shift history', FALSE),
  ('pos.session.open', 'pos', 'session', 'open', 'Open a cashier shift session and declare opening cash float', FALSE),
  ('pos.session.close', 'pos', 'session', 'close', 'Close a cashier shift and declare counted cash drawer total', FALSE),
  ('pos.session.reconcile', 'pos', 'session', 'reconcile', 'Verify and reconcile closed POS shift cash variance (SoD)', TRUE),
  ('pos.sale.view', 'pos', 'sale', 'view', 'View POS carts, receipts, tenders, and barcode item lookups', FALSE),
  ('pos.sale.create', 'pos', 'sale', 'create', 'Execute POS checkout, hold/recall carts, and sync offline sales', FALSE),
  ('pos.sale.discount', 'pos', 'sale', 'discount', 'Apply manual line or cart discounts on POS sales', TRUE),
  ('pos.sale.price_override', 'pos', 'sale', 'price_override', 'Override catalog unit selling price on POS checkout lines', TRUE),
  ('pos.sale.tax_exempt', 'pos', 'sale', 'tax_exempt', 'Apply tax-exempt status with audit reason on a POS receipt', TRUE),
  ('pos.sale.void', 'pos', 'sale', 'void', 'Void completed POS receipts, restock inventory, and reverse tenders (SoD)', TRUE),
  ('pos.sale.refund', 'pos', 'sale', 'refund', 'Issue bounded POS customer refunds with optional inventory restocking (SoD)', TRUE),
  ('pos.cash_movement.manage', 'pos', 'cash_movement', 'manage', 'Record drawer pay-ins, cash drops, and petty cash movements during active shift', TRUE)
ON CONFLICT (code) DO NOTHING;

-- Backfill Phase 26 permissions cleanly across existing system roles
INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.module_slug = 'pos'
WHERE r.is_system = TRUE AND r.code IN ('OWNER', 'ORG_ADMIN')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'pos.register.view',
  'pos.session.view',
  'pos.session.reconcile',
  'pos.sale.view',
  'pos.sale.void',
  'pos.sale.refund'
)
WHERE r.is_system = TRUE AND r.code = 'FINANCE_MANAGER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'pos.register.view',
  'pos.session.view',
  'pos.session.open',
  'pos.session.close',
  'pos.sale.view',
  'pos.sale.create',
  'pos.sale.discount',
  'pos.cash_movement.manage'
)
WHERE r.is_system = TRUE AND r.code = 'INVENTORY_OPERATOR'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'pos.register.view',
  'pos.session.view',
  'pos.sale.view'
)
WHERE r.is_system = TRUE AND r.code = 'VIEWER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. POS Registers
-- ---------------------------------------------------------------------------

CREATE TABLE pos_registers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  location_id UUID NOT NULL,
  warehouse_id UUID NULL,
  register_code VARCHAR(48) NOT NULL,
  name VARCHAR(160) NOT NULL,
  currency_code CHAR(3) NOT NULL DEFAULT 'USD',
  default_opening_float NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (default_opening_float >= 0),
  require_customer BOOLEAN NOT NULL DEFAULT FALSE,
  allow_offline_mode BOOLEAN NOT NULL DEFAULT TRUE,
  receipt_header TEXT NULL,
  receipt_footer TEXT NULL,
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
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, location_id)
    REFERENCES locations(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, warehouse_id)
    REFERENCES warehouses(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_pos_registers_org_code_norm
  ON pos_registers (organization_id, LOWER(TRIM(register_code)));

CREATE TRIGGER trg_pos_registers_updated_at
  BEFORE UPDATE ON pos_registers
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE pos_registers ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_registers FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_pos_registers ON pos_registers
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON pos_registers TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 3. Cashier Shift Sessions & Drawer Movements
-- ---------------------------------------------------------------------------

CREATE TABLE pos_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  register_id UUID NOT NULL,
  session_number VARCHAR(64) NOT NULL,
  cashier_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  status VARCHAR(24) NOT NULL DEFAULT 'OPEN'
    CHECK (status IN ('OPEN', 'CLOSED', 'RECONCILED')),
  opening_float NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (opening_float >= 0),
  expected_cash_amount NUMERIC(20, 4) NOT NULL DEFAULT 0,
  counted_cash_amount NUMERIC(20, 4) NULL CHECK (counted_cash_amount IS NULL OR counted_cash_amount >= 0),
  cash_variance_amount NUMERIC(20, 4) NULL,
  total_sales_gross NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (total_sales_gross >= 0),
  total_refunds_gross NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (total_refunds_gross >= 0),
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at TIMESTAMPTZ NULL,
  closed_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  reconciled_at TIMESTAMPTZ NULL,
  reconciled_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  open_notes TEXT NULL,
  close_notes TEXT NULL,
  reconciliation_notes TEXT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, register_id)
    REFERENCES pos_registers(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_pos_sessions_org_num
  ON pos_sessions (organization_id, session_number);

CREATE UNIQUE INDEX idx_pos_sessions_one_open_per_register
  ON pos_sessions (organization_id, register_id)
  WHERE status = 'OPEN';

CREATE TRIGGER trg_pos_sessions_updated_at
  BEFORE UPDATE ON pos_sessions
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE pos_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_sessions FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_pos_sessions ON pos_sessions
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON pos_sessions TO erp_app_runtime;

CREATE TABLE pos_cash_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  session_id UUID NOT NULL,
  register_id UUID NOT NULL,
  movement_type VARCHAR(24) NOT NULL
    CHECK (movement_type IN ('PAY_IN', 'CASH_DROP', 'SAFE_DROP', 'PETTY_CASH_OUT')),
  amount NUMERIC(20, 4) NOT NULL CHECK (amount > 0),
  reason TEXT NOT NULL,
  performed_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (organization_id, session_id)
    REFERENCES pos_sessions(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, register_id)
    REFERENCES pos_registers(organization_id, id) ON DELETE RESTRICT
);

ALTER TABLE pos_cash_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_cash_movements FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_pos_cash_movements ON pos_cash_movements
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON pos_cash_movements TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 4. Suspended / Active POS Carts
-- ---------------------------------------------------------------------------

CREATE TABLE pos_carts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  register_id UUID NOT NULL,
  session_id UUID NULL,
  customer_id UUID NULL,
  cart_number VARCHAR(64) NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'SUSPENDED'
    CHECK (status IN ('SUSPENDED', 'COMPLETED', 'ABANDONED')),
  tax_exempt BOOLEAN NOT NULL DEFAULT FALSE,
  tax_exempt_reason TEXT NULL,
  notes TEXT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, register_id)
    REFERENCES pos_registers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, session_id)
    REFERENCES pos_sessions(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, customer_id)
    REFERENCES customers(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_pos_carts_org_num
  ON pos_carts (organization_id, cart_number);

CREATE TRIGGER trg_pos_carts_updated_at
  BEFORE UPDATE ON pos_carts
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE pos_carts ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_carts FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_pos_carts ON pos_carts
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON pos_carts TO erp_app_runtime;

CREATE TABLE pos_cart_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  cart_id UUID NOT NULL,
  line_number INTEGER NOT NULL CHECK (line_number >= 1),
  product_id UUID NOT NULL,
  variant_id UUID NULL,
  uom_id UUID NOT NULL,
  quantity NUMERIC(20, 4) NOT NULL CHECK (quantity > 0),
  list_unit_price NUMERIC(20, 4) NOT NULL CHECK (list_unit_price >= 0),
  unit_price NUMERIC(20, 4) NOT NULL CHECK (unit_price >= 0),
  price_overridden BOOLEAN NOT NULL DEFAULT FALSE,
  discount_pct NUMERIC(7, 4) NOT NULL DEFAULT 0 CHECK (discount_pct >= 0 AND discount_pct <= 100),
  tax_rate_pct NUMERIC(7, 4) NOT NULL DEFAULT 0 CHECK (tax_rate_pct >= 0 AND tax_rate_pct <= 100),
  notes TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, cart_id, line_number),
  FOREIGN KEY (organization_id, cart_id)
    REFERENCES pos_carts(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, variant_id)
    REFERENCES product_variants(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_pos_cart_lines_updated_at
  BEFORE UPDATE ON pos_cart_lines
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE pos_cart_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_cart_lines FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_pos_cart_lines ON pos_cart_lines
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON pos_cart_lines TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 5. Posted POS Sale / Refund Transactions, Lines & Split Payment Tenders
-- ---------------------------------------------------------------------------

CREATE TABLE pos_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  register_id UUID NOT NULL,
  session_id UUID NOT NULL,
  customer_id UUID NULL,
  original_transaction_id UUID NULL,
  source_cart_id UUID NULL,
  transaction_number VARCHAR(64) NOT NULL,
  transaction_type VARCHAR(24) NOT NULL DEFAULT 'SALE'
    CHECK (transaction_type IN ('SALE', 'REFUND', 'EXCHANGE')),
  status VARCHAR(24) NOT NULL DEFAULT 'COMPLETED'
    CHECK (status IN ('COMPLETED', 'PARTIALLY_REFUNDED', 'REFUNDED', 'VOIDED')),
  tax_exempt BOOLEAN NOT NULL DEFAULT FALSE,
  tax_exempt_reason TEXT NULL,
  subtotal_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (subtotal_amount >= 0),
  discount_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  tax_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
  total_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
  paid_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
  change_due_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (change_due_amount >= 0),
  currency_code CHAR(3) NOT NULL DEFAULT 'USD',
  inventory_tx_id UUID NULL,
  offline_local_id VARCHAR(128) NULL,
  idempotency_key VARCHAR(128) NULL,
  receipt_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  cashier_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  authorized_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  void_reason TEXT NULL,
  voided_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  voided_at TIMESTAMPTZ NULL,
  posted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, register_id)
    REFERENCES pos_registers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, session_id)
    REFERENCES pos_sessions(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, customer_id)
    REFERENCES customers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, original_transaction_id)
    REFERENCES pos_transactions(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, source_cart_id)
    REFERENCES pos_carts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, inventory_tx_id)
    REFERENCES inventory_transactions(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_pos_transactions_org_num
  ON pos_transactions (organization_id, transaction_number);

CREATE UNIQUE INDEX idx_pos_transactions_org_offline_id
  ON pos_transactions (organization_id, offline_local_id)
  WHERE offline_local_id IS NOT NULL;

CREATE UNIQUE INDEX idx_pos_transactions_org_idemp
  ON pos_transactions (organization_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX idx_pos_transactions_org_session
  ON pos_transactions (organization_id, session_id, posted_at DESC);

CREATE TRIGGER trg_pos_transactions_updated_at
  BEFORE UPDATE ON pos_transactions
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE pos_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_transactions FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_pos_transactions ON pos_transactions
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON pos_transactions TO erp_app_runtime;

CREATE TABLE pos_transaction_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  transaction_id UUID NOT NULL,
  original_line_id UUID NULL,
  line_number INTEGER NOT NULL CHECK (line_number >= 1),
  product_id UUID NOT NULL,
  variant_id UUID NULL,
  uom_id UUID NOT NULL,
  quantity NUMERIC(20, 4) NOT NULL CHECK (quantity > 0),
  refunded_qty NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (refunded_qty >= 0 AND refunded_qty <= quantity),
  list_unit_price NUMERIC(20, 4) NOT NULL CHECK (list_unit_price >= 0),
  unit_price NUMERIC(20, 4) NOT NULL CHECK (unit_price >= 0),
  price_overridden BOOLEAN NOT NULL DEFAULT FALSE,
  discount_pct NUMERIC(7, 4) NOT NULL DEFAULT 0 CHECK (discount_pct >= 0 AND discount_pct <= 100),
  tax_rate_pct NUMERIC(7, 4) NOT NULL DEFAULT 0 CHECK (tax_rate_pct >= 0 AND tax_rate_pct <= 100),
  line_subtotal NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (line_subtotal >= 0),
  line_discount_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (line_discount_amount >= 0),
  line_tax_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (line_tax_amount >= 0),
  line_total NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (line_total >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, transaction_id, line_number),
  FOREIGN KEY (organization_id, transaction_id)
    REFERENCES pos_transactions(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, original_line_id)
    REFERENCES pos_transaction_lines(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, variant_id)
    REFERENCES product_variants(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_pos_transaction_lines_updated_at
  BEFORE UPDATE ON pos_transaction_lines
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE pos_transaction_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_transaction_lines FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_pos_transaction_lines ON pos_transaction_lines
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON pos_transaction_lines TO erp_app_runtime;

CREATE TABLE pos_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  transaction_id UUID NOT NULL,
  session_id UUID NOT NULL,
  payment_method VARCHAR(32) NOT NULL
    CHECK (payment_method IN ('CASH', 'CARD_TERMINAL', 'MOBILE_WALLET', 'GIFT_CARD', 'ON_ACCOUNT', 'BANK_TRANSFER', 'OTHER')),
  amount NUMERIC(20, 4) NOT NULL CHECK (amount >= 0),
  tendered_amount NUMERIC(20, 4) NOT NULL CHECK (tendered_amount >= 0),
  change_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (change_amount >= 0),
  external_reference VARCHAR(120) NULL,
  token_last4 VARCHAR(8) NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'CAPTURED'
    CHECK (status IN ('CAPTURED', 'VOIDED', 'REFUNDED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (organization_id, transaction_id)
    REFERENCES pos_transactions(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, session_id)
    REFERENCES pos_sessions(organization_id, id) ON DELETE RESTRICT
);

ALTER TABLE pos_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_payments FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_pos_payments ON pos_payments
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON pos_payments TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 6. Financial Handoffs, Immutable Audit Events, Idempotency & Sequence Counters
-- ---------------------------------------------------------------------------

CREATE TABLE pos_financial_handoffs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  handoff_number VARCHAR(64) NOT NULL,
  handoff_type VARCHAR(32) NOT NULL
    CHECK (handoff_type IN ('POS_SALE_JOURNAL', 'POS_REFUND_JOURNAL', 'POS_VOID_REVERSAL', 'POS_SHIFT_SETTLEMENT')),
  pos_transaction_id UUID NULL,
  pos_session_id UUID NOT NULL,
  currency_code CHAR(3) NOT NULL DEFAULT 'USD',
  net_amount NUMERIC(20, 4) NOT NULL,
  tax_amount NUMERIC(20, 4) NOT NULL DEFAULT 0,
  gross_amount NUMERIC(20, 4) NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status VARCHAR(24) NOT NULL DEFAULT 'PENDING_POSTING'
    CHECK (status IN ('PENDING_POSTING', 'POSTED', 'CANCELLED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, handoff_number),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, pos_transaction_id)
    REFERENCES pos_transactions(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, pos_session_id)
    REFERENCES pos_sessions(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_pos_financial_handoffs_updated_at
  BEFORE UPDATE ON pos_financial_handoffs
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE pos_financial_handoffs ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_financial_handoffs FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_pos_financial_handoffs ON pos_financial_handoffs
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON pos_financial_handoffs TO erp_app_runtime;

CREATE TABLE pos_audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_no BIGSERIAL NOT NULL,
  entity_type VARCHAR(32) NOT NULL
    CHECK (entity_type IN ('REGISTER', 'SESSION', 'CART', 'TRANSACTION')),
  entity_id UUID NOT NULL,
  document_number VARCHAR(64) NOT NULL,
  event_type VARCHAR(48) NOT NULL,
  actor_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  summary TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id)
);

CREATE OR REPLACE FUNCTION app.enforce_pos_event_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'POS audit events are append-only and cannot be modified or deleted.'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_pos_audit_events_immutable
  BEFORE UPDATE OR DELETE ON pos_audit_events
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_pos_event_immutability();

ALTER TABLE pos_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_audit_events FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_pos_audit_events ON pos_audit_events
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON pos_audit_events TO erp_app_runtime;
GRANT USAGE, SELECT ON SEQUENCE pos_audit_events_sequence_no_seq TO erp_app_runtime;

CREATE TABLE pos_idempotency_records (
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

ALTER TABLE pos_idempotency_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_idempotency_records FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_pos_idempotency_records ON pos_idempotency_records
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON pos_idempotency_records TO erp_app_runtime;

CREATE TABLE pos_sequence_counters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_key VARCHAR(48) NOT NULL,
  last_value INTEGER NOT NULL DEFAULT 0 CHECK (last_value >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, sequence_key)
);

CREATE TRIGGER trg_pos_sequence_counters_updated_at
  BEFORE UPDATE ON pos_sequence_counters
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE pos_sequence_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_sequence_counters FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_pos_sequence_counters ON pos_sequence_counters
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON pos_sequence_counters TO erp_app_runtime;
