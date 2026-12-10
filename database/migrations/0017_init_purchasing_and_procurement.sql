-- 0017_init_purchasing_and_procurement.sql
-- Phase 23 Purchasing and Procurement (Part III Core Business Modules):
-- Seeds canonical purchase.* permissions, backfills system roles, creates 13 FORCE RLS tables
-- covering Purchase Requisitions, Purchase Orders & Supplier Commercial Terms, Goods Receipts
-- with Discrepancy Tracking, Purchase Returns, Commitments & AP Handoff Contracts,
-- Append-Only Document History Events, Idempotency Deduplication, and Counters.

-- 1. Seed canonical Phase 23 purchase.* permissions (alongside 0005 purchase.order.*)
INSERT INTO permissions (code, module_slug, resource, action, description, is_sensitive)
VALUES
  ('purchase.requisition.view', 'purchase', 'requisition', 'view', 'View purchase requisitions and conversion status', FALSE),
  ('purchase.requisition.create', 'purchase', 'requisition', 'create', 'Create, submit, and cancel purchase requisitions', FALSE),
  ('purchase.requisition.approve', 'purchase', 'requisition', 'approve', 'Approve or reject purchase requisitions (subject to SoD)', TRUE),
  ('purchase.order.manage', 'purchase', 'order', 'manage', 'Submit, amend, close commitments, or cancel purchase orders', TRUE),
  ('purchase.receipt.view', 'purchase', 'receipt', 'view', 'View goods receipts, discrepancies, and stock postings', FALSE),
  ('purchase.receipt.post', 'purchase', 'receipt', 'post', 'Post goods receipts (partial/full) and record discrepancies', TRUE),
  ('purchase.return.view', 'purchase', 'return', 'view', 'View purchase returns and supplier debit handoffs', FALSE),
  ('purchase.return.create', 'purchase', 'return', 'create', 'Create and submit purchase returns against receipts/orders', FALSE),
  ('purchase.return.approve', 'purchase', 'return', 'approve', 'Approve purchase returns and execute stock issue (SoD)', TRUE),
  ('purchase.handoff.view', 'purchase', 'handoff', 'view', 'Inspect open purchase commitments and AP 3-way match handoffs', FALSE)
ON CONFLICT (code) DO NOTHING;

-- Backfill Phase 23 permissions cleanly across existing system roles
INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.module_slug = 'purchase'
WHERE r.is_system = TRUE AND r.code IN ('OWNER', 'ORG_ADMIN')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'purchase.requisition.view',
  'purchase.order.view',
  'purchase.order.approve',
  'purchase.receipt.view',
  'purchase.return.view',
  'purchase.return.approve',
  'purchase.handoff.view'
)
WHERE r.is_system = TRUE AND r.code = 'FINANCE_MANAGER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'purchase.requisition.view',
  'purchase.requisition.create',
  'purchase.order.view',
  'purchase.receipt.view',
  'purchase.receipt.post',
  'purchase.return.view',
  'purchase.return.create'
)
WHERE r.is_system = TRUE AND r.code = 'INVENTORY_OPERATOR'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'purchase.requisition.view',
  'purchase.order.view',
  'purchase.receipt.view',
  'purchase.return.view',
  'purchase.handoff.view'
)
WHERE r.is_system = TRUE AND r.code = 'VIEWER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Purchase Requisitions & Requisition Lines
-- ---------------------------------------------------------------------------

CREATE TABLE purchase_requisitions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  department_id UUID NULL,
  destination_warehouse_id UUID NULL,
  destination_location_id UUID NULL,
  preferred_supplier_id UUID NULL,
  requisition_number VARCHAR(64) NOT NULL,
  title VARCHAR(200) NOT NULL,
  priority VARCHAR(16) NOT NULL DEFAULT 'NORMAL'
    CHECK (priority IN ('LOW', 'NORMAL', 'HIGH', 'URGENT')),
  needed_by_date DATE NULL,
  currency_code CHAR(3) NOT NULL DEFAULT 'USD',
  estimated_total NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (estimated_total >= 0),
  status VARCHAR(24) NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'PARTIALLY_CONVERTED', 'CONVERTED', 'CANCELLED')),
  justification TEXT NULL,
  decision_reason TEXT NULL,
  requested_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  submitted_at TIMESTAMPTZ NULL,
  approved_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ NULL,
  cancelled_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  cancelled_at TIMESTAMPTZ NULL,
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
  FOREIGN KEY (organization_id, department_id)
    REFERENCES departments(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, destination_warehouse_id)
    REFERENCES warehouses(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, destination_location_id)
    REFERENCES locations(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, preferred_supplier_id)
    REFERENCES suppliers(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_purchase_requisitions_org_num
  ON purchase_requisitions (organization_id, requisition_number);

CREATE INDEX idx_purchase_requisitions_org_status
  ON purchase_requisitions (organization_id, status, created_at DESC);

CREATE TRIGGER trg_purchase_requisitions_updated_at
  BEFORE UPDATE ON purchase_requisitions
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE purchase_requisitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_requisitions FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_purchase_requisitions ON purchase_requisitions
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON purchase_requisitions TO erp_app_runtime;

CREATE TABLE purchase_requisition_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  requisition_id UUID NOT NULL,
  line_number INTEGER NOT NULL CHECK (line_number >= 1),
  product_id UUID NOT NULL,
  variant_id UUID NULL,
  uom_id UUID NOT NULL,
  requested_qty NUMERIC(20, 4) NOT NULL CHECK (requested_qty > 0),
  converted_qty NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (converted_qty >= 0 AND converted_qty <= requested_qty),
  estimated_unit_price NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (estimated_unit_price >= 0),
  estimated_line_total NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (estimated_line_total >= 0),
  notes TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, requisition_id, line_number),
  FOREIGN KEY (organization_id, requisition_id)
    REFERENCES purchase_requisitions(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, variant_id)
    REFERENCES product_variants(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_purchase_requisition_lines_updated_at
  BEFORE UPDATE ON purchase_requisition_lines
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE purchase_requisition_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_requisition_lines FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_purchase_requisition_lines ON purchase_requisition_lines
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON purchase_requisition_lines TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 3. Purchase Orders & Purchase Order Lines (with Supplier Commercial Snapshot)
-- ---------------------------------------------------------------------------

CREATE TABLE purchase_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  department_id UUID NULL,
  requisition_id UUID NULL,
  supplier_id UUID NOT NULL,
  destination_warehouse_id UUID NULL,
  destination_location_id UUID NOT NULL,
  po_number VARCHAR(64) NOT NULL,
  order_date DATE NOT NULL DEFAULT CURRENT_DATE,
  expected_delivery_date DATE NULL,
  payment_term_id UUID NULL,
  payment_term_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  supplier_terms_notes TEXT NULL,
  currency_code CHAR(3) NOT NULL DEFAULT 'USD',
  exchange_rate NUMERIC(18, 6) NOT NULL DEFAULT 1 CHECK (exchange_rate > 0),
  tax_profile_id UUID NULL,
  over_delivery_tolerance_pct NUMERIC(7, 4) NOT NULL DEFAULT 0 CHECK (over_delivery_tolerance_pct >= 0 AND over_delivery_tolerance_pct <= 100),
  subtotal_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (subtotal_amount >= 0),
  tax_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
  total_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
  status VARCHAR(24) NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED', 'CANCELLED')),
  approval_revision INTEGER NOT NULL DEFAULT 1 CHECK (approval_revision >= 1),
  decision_reason TEXT NULL,
  cancellation_reason TEXT NULL,
  notes TEXT NULL,
  submitted_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  submitted_at TIMESTAMPTZ NULL,
  approved_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ NULL,
  closed_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  closed_at TIMESTAMPTZ NULL,
  cancelled_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  cancelled_at TIMESTAMPTZ NULL,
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
  FOREIGN KEY (organization_id, department_id)
    REFERENCES departments(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, requisition_id)
    REFERENCES purchase_requisitions(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, supplier_id)
    REFERENCES suppliers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, destination_warehouse_id)
    REFERENCES warehouses(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, destination_location_id)
    REFERENCES locations(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, payment_term_id)
    REFERENCES payment_terms(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, tax_profile_id)
    REFERENCES tax_profiles(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_purchase_orders_org_num
  ON purchase_orders (organization_id, po_number);

CREATE INDEX idx_purchase_orders_org_status
  ON purchase_orders (organization_id, status, supplier_id, order_date DESC);

CREATE TRIGGER trg_purchase_orders_updated_at
  BEFORE UPDATE ON purchase_orders
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE purchase_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_orders FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_purchase_orders ON purchase_orders
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON purchase_orders TO erp_app_runtime;

CREATE TABLE purchase_order_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  purchase_order_id UUID NOT NULL,
  requisition_line_id UUID NULL,
  line_number INTEGER NOT NULL CHECK (line_number >= 1),
  product_id UUID NOT NULL,
  variant_id UUID NULL,
  uom_id UUID NOT NULL,
  ordered_qty NUMERIC(20, 4) NOT NULL CHECK (ordered_qty > 0),
  received_qty NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (received_qty >= 0),
  accepted_qty NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (accepted_qty >= 0),
  rejected_qty NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (rejected_qty >= 0),
  returned_qty NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (returned_qty >= 0),
  cancelled_qty NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (cancelled_qty >= 0),
  unit_price NUMERIC(20, 4) NOT NULL CHECK (unit_price >= 0),
  tax_rate_pct NUMERIC(7, 4) NOT NULL DEFAULT 0 CHECK (tax_rate_pct >= 0 AND tax_rate_pct <= 100),
  line_subtotal NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (line_subtotal >= 0),
  line_tax_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (line_tax_amount >= 0),
  line_total NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (line_total >= 0),
  notes TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, purchase_order_id, line_number),
  FOREIGN KEY (organization_id, purchase_order_id)
    REFERENCES purchase_orders(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, requisition_line_id)
    REFERENCES purchase_requisition_lines(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, variant_id)
    REFERENCES product_variants(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_purchase_order_lines_updated_at
  BEFORE UPDATE ON purchase_order_lines
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE purchase_order_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_order_lines FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_purchase_order_lines ON purchase_order_lines
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON purchase_order_lines TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 4. Goods Receipts (GRN) & Discrepancy Lines (Linked 1:1 to Inventory Tx)
-- ---------------------------------------------------------------------------

CREATE TABLE goods_receipts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  purchase_order_id UUID NOT NULL,
  supplier_id UUID NOT NULL,
  warehouse_id UUID NULL,
  location_id UUID NOT NULL,
  receipt_number VARCHAR(64) NOT NULL,
  receipt_date DATE NOT NULL DEFAULT CURRENT_DATE,
  supplier_delivery_note VARCHAR(120) NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'POSTED'
    CHECK (status IN ('POSTED', 'PARTIALLY_RETURNED', 'RETURNED', 'CANCELLED')),
  inventory_tx_id UUID NULL,
  idempotency_key VARCHAR(128) NULL,
  total_accepted_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (total_accepted_amount >= 0),
  total_tax_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (total_tax_amount >= 0),
  has_discrepancy BOOLEAN NOT NULL DEFAULT FALSE,
  discrepancy_summary TEXT NULL,
  notes TEXT NULL,
  posted_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  posted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, purchase_order_id)
    REFERENCES purchase_orders(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, supplier_id)
    REFERENCES suppliers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, warehouse_id)
    REFERENCES warehouses(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, location_id)
    REFERENCES locations(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, inventory_tx_id)
    REFERENCES inventory_transactions(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_goods_receipts_org_num
  ON goods_receipts (organization_id, receipt_number);

CREATE UNIQUE INDEX idx_goods_receipts_org_idemp
  ON goods_receipts (organization_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX idx_goods_receipts_po_date
  ON goods_receipts (organization_id, purchase_order_id, receipt_date DESC);

CREATE TRIGGER trg_goods_receipts_updated_at
  BEFORE UPDATE ON goods_receipts
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE goods_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE goods_receipts FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_goods_receipts ON goods_receipts
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON goods_receipts TO erp_app_runtime;

CREATE TABLE goods_receipt_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  goods_receipt_id UUID NOT NULL,
  purchase_order_line_id UUID NOT NULL,
  line_number INTEGER NOT NULL CHECK (line_number >= 1),
  product_id UUID NOT NULL,
  variant_id UUID NULL,
  uom_id UUID NOT NULL,
  bin_id UUID NULL,
  ordered_qty NUMERIC(20, 4) NOT NULL CHECK (ordered_qty > 0),
  received_qty NUMERIC(20, 4) NOT NULL CHECK (received_qty >= 0),
  accepted_qty NUMERIC(20, 4) NOT NULL CHECK (accepted_qty >= 0),
  rejected_qty NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (rejected_qty >= 0),
  returned_qty NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (returned_qty >= 0),
  unit_cost NUMERIC(20, 4) NOT NULL CHECK (unit_cost >= 0),
  line_accepted_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (line_accepted_amount >= 0),
  discrepancy_type VARCHAR(24) NOT NULL DEFAULT 'NONE'
    CHECK (discrepancy_type IN ('NONE', 'SHORT_DELIVERY', 'OVER_DELIVERY', 'DAMAGED', 'QUALITY_HOLD', 'WRONG_ITEM')),
  discrepancy_qty NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (discrepancy_qty >= 0),
  discrepancy_reason TEXT NULL,
  batch_number VARCHAR(100) NULL,
  expiry_date DATE NULL,
  serial_numbers JSONB NOT NULL DEFAULT '[]'::jsonb,
  notes TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (accepted_qty + rejected_qty = received_qty),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, goods_receipt_id, line_number),
  FOREIGN KEY (organization_id, goods_receipt_id)
    REFERENCES goods_receipts(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, purchase_order_line_id)
    REFERENCES purchase_order_lines(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, variant_id)
    REFERENCES product_variants(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, bin_id)
    REFERENCES warehouse_bins(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_goods_receipt_lines_updated_at
  BEFORE UPDATE ON goods_receipt_lines
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE goods_receipt_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE goods_receipt_lines FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_goods_receipt_lines ON goods_receipt_lines
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON goods_receipt_lines TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 5. Purchase Returns & Return Lines (Authoritative Issue + SoD Approval)
-- ---------------------------------------------------------------------------

CREATE TABLE purchase_returns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  purchase_order_id UUID NOT NULL,
  goods_receipt_id UUID NULL,
  supplier_id UUID NOT NULL,
  warehouse_id UUID NULL,
  location_id UUID NOT NULL,
  return_number VARCHAR(64) NOT NULL,
  return_date DATE NOT NULL DEFAULT CURRENT_DATE,
  return_reason TEXT NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'POSTED', 'CANCELLED')),
  inventory_tx_id UUID NULL,
  total_return_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (total_return_amount >= 0),
  decision_reason TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ NULL,
  posted_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  posted_at TIMESTAMPTZ NULL,
  cancelled_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  cancelled_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, purchase_order_id)
    REFERENCES purchase_orders(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, goods_receipt_id)
    REFERENCES goods_receipts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, supplier_id)
    REFERENCES suppliers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, warehouse_id)
    REFERENCES warehouses(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, location_id)
    REFERENCES locations(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, inventory_tx_id)
    REFERENCES inventory_transactions(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_purchase_returns_org_num
  ON purchase_returns (organization_id, return_number);

CREATE INDEX idx_purchase_returns_org_po_status
  ON purchase_returns (organization_id, purchase_order_id, status);

CREATE TRIGGER trg_purchase_returns_updated_at
  BEFORE UPDATE ON purchase_returns
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE purchase_returns ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_returns FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_purchase_returns ON purchase_returns
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON purchase_returns TO erp_app_runtime;

CREATE TABLE purchase_return_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  purchase_return_id UUID NOT NULL,
  purchase_order_line_id UUID NOT NULL,
  goods_receipt_line_id UUID NULL,
  line_number INTEGER NOT NULL CHECK (line_number >= 1),
  product_id UUID NOT NULL,
  variant_id UUID NULL,
  uom_id UUID NOT NULL,
  bin_id UUID NULL,
  return_qty NUMERIC(20, 4) NOT NULL CHECK (return_qty > 0),
  unit_cost NUMERIC(20, 4) NOT NULL CHECK (unit_cost >= 0),
  line_total NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (line_total >= 0),
  batch_number VARCHAR(100) NULL,
  serial_numbers JSONB NOT NULL DEFAULT '[]'::jsonb,
  reason TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, purchase_return_id, line_number),
  FOREIGN KEY (organization_id, purchase_return_id)
    REFERENCES purchase_returns(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, purchase_order_line_id)
    REFERENCES purchase_order_lines(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, goods_receipt_line_id)
    REFERENCES goods_receipt_lines(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, variant_id)
    REFERENCES product_variants(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, bin_id)
    REFERENCES warehouse_bins(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_purchase_return_lines_updated_at
  BEFORE UPDATE ON purchase_return_lines
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE purchase_return_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_return_lines FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_purchase_return_lines ON purchase_return_lines
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON purchase_return_lines TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 6. Procurement Commitments & Future Accounts Payable (AP) Handoff Contracts
-- ---------------------------------------------------------------------------

CREATE TABLE purchase_commitments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  purchase_order_id UUID NOT NULL,
  supplier_id UUID NOT NULL,
  currency_code CHAR(3) NOT NULL DEFAULT 'USD',
  exchange_rate NUMERIC(18, 6) NOT NULL DEFAULT 1 CHECK (exchange_rate > 0),
  committed_amount NUMERIC(20, 4) NOT NULL CHECK (committed_amount >= 0),
  liquidated_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (liquidated_amount >= 0),
  released_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (released_amount >= 0),
  remaining_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (remaining_amount >= 0),
  status VARCHAR(24) NOT NULL DEFAULT 'OPEN'
    CHECK (status IN ('OPEN', 'PARTIALLY_LIQUIDATED', 'LIQUIDATED', 'RELEASED')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, purchase_order_id),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, purchase_order_id)
    REFERENCES purchase_orders(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, supplier_id)
    REFERENCES suppliers(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_purchase_commitments_org_status
  ON purchase_commitments (organization_id, status, supplier_id);

CREATE TRIGGER trg_purchase_commitments_updated_at
  BEFORE UPDATE ON purchase_commitments
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE purchase_commitments ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_commitments FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_purchase_commitments ON purchase_commitments
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON purchase_commitments TO erp_app_runtime;

CREATE TABLE purchase_ap_handoffs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  handoff_number VARCHAR(64) NOT NULL,
  handoff_type VARCHAR(24) NOT NULL
    CHECK (handoff_type IN ('ACCRUAL_RECEIPT', 'DEBIT_RETURN_MEMO')),
  purchase_order_id UUID NOT NULL,
  goods_receipt_id UUID NULL,
  purchase_return_id UUID NULL,
  supplier_id UUID NOT NULL,
  currency_code CHAR(3) NOT NULL DEFAULT 'USD',
  exchange_rate NUMERIC(18, 6) NOT NULL DEFAULT 1 CHECK (exchange_rate > 0),
  net_amount NUMERIC(20, 4) NOT NULL,
  tax_amount NUMERIC(20, 4) NOT NULL DEFAULT 0,
  gross_amount NUMERIC(20, 4) NOT NULL,
  payment_term_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  three_way_match_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status VARCHAR(24) NOT NULL DEFAULT 'PENDING_AP_MATCH'
    CHECK (status IN ('PENDING_AP_MATCH', 'MATCHED', 'PARTIALLY_BILLED', 'BILLED', 'CANCELLED')),
  ap_invoice_reference VARCHAR(120) NULL,
  matched_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, handoff_number),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, purchase_order_id)
    REFERENCES purchase_orders(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, goods_receipt_id)
    REFERENCES goods_receipts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, purchase_return_id)
    REFERENCES purchase_returns(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, supplier_id)
    REFERENCES suppliers(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_purchase_ap_handoffs_org_status
  ON purchase_ap_handoffs (organization_id, status, supplier_id, created_at DESC);

CREATE TRIGGER trg_purchase_ap_handoffs_updated_at
  BEFORE UPDATE ON purchase_ap_handoffs
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE purchase_ap_handoffs ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_ap_handoffs FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_purchase_ap_handoffs ON purchase_ap_handoffs
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON purchase_ap_handoffs TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 7. Append-Only Procurement Document History, Idempotency & Sequence Counters
-- ---------------------------------------------------------------------------

CREATE TABLE purchase_document_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_no BIGSERIAL NOT NULL,
  document_type VARCHAR(32) NOT NULL
    CHECK (document_type IN ('REQUISITION', 'PURCHASE_ORDER', 'GOODS_RECEIPT', 'PURCHASE_RETURN')),
  document_id UUID NOT NULL,
  document_number VARCHAR(64) NOT NULL,
  event_type VARCHAR(48) NOT NULL,
  from_status VARCHAR(32) NULL,
  to_status VARCHAR(32) NULL,
  actor_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  summary TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id)
);

CREATE INDEX idx_purchase_doc_events_lookup
  ON purchase_document_events (organization_id, document_type, document_id, sequence_no DESC);

CREATE OR REPLACE FUNCTION app.enforce_purchase_event_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Purchasing document history events are append-only and cannot be modified or deleted.'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_purchase_document_events_immutable
  BEFORE UPDATE OR DELETE ON purchase_document_events
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_purchase_event_immutability();

ALTER TABLE purchase_document_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_document_events FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_purchase_document_events ON purchase_document_events
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON purchase_document_events TO erp_app_runtime;
GRANT USAGE, SELECT ON SEQUENCE purchase_document_events_sequence_no_seq TO erp_app_runtime;

CREATE TABLE purchase_idempotency_records (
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

ALTER TABLE purchase_idempotency_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_idempotency_records FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_purchase_idempotency_records ON purchase_idempotency_records
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON purchase_idempotency_records TO erp_app_runtime;

CREATE TABLE purchase_sequence_counters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_key VARCHAR(48) NOT NULL,
  last_value INTEGER NOT NULL DEFAULT 0 CHECK (last_value >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, sequence_key)
);

CREATE TRIGGER trg_purchase_sequence_counters_updated_at
  BEFORE UPDATE ON purchase_sequence_counters
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE purchase_sequence_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_sequence_counters FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_purchase_sequence_counters ON purchase_sequence_counters
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON purchase_sequence_counters TO erp_app_runtime;
