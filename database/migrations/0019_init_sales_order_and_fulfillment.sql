-- 0019_init_sales_order_and_fulfillment.sql
-- Phase 25 Sales Order and Fulfillment Management (Part III Core Business Modules):
-- Seeds canonical sales.* permissions, backfills system roles, and creates 12 FORCE RLS tables
-- covering Quotations, Sales Orders (integrated with Phase 21 Reservations), Partial/Full
-- Deliveries & Shipments, Sales Returns, AR Invoicing Handoffs, Append-Only History,
-- Idempotency Deduplication, and Counters.

-- 1. Seed canonical Phase 25 sales.* permissions
INSERT INTO permissions (code, module_slug, resource, action, description, is_sensitive)
VALUES
  ('sales.quotation.view', 'sales', 'quotation', 'view', 'View sales quotations and validity status', FALSE),
  ('sales.quotation.manage', 'sales', 'quotation', 'manage', 'Create, send, expire, or cancel sales quotations', FALSE),
  ('sales.quotation.convert', 'sales', 'quotation', 'convert', 'Convert accepted quotations into sales orders', FALSE),
  ('sales.order.view', 'sales', 'order', 'view', 'View sales orders, reservations, fulfillment status, and customer history', FALSE),
  ('sales.order.create', 'sales', 'order', 'create', 'Create draft sales orders cleanly', FALSE),
  ('sales.order.manage', 'sales', 'order', 'manage', 'Update draft sales orders and submit for approval', FALSE),
  ('sales.order.confirm', 'sales', 'order', 'confirm', 'Confirm sales orders and allocate authoritative stock reservations', TRUE),
  ('sales.order.cancel', 'sales', 'order', 'cancel', 'Cancel open or partially fulfilled sales orders and release open reservations', TRUE),
  ('sales.price.override', 'sales', 'price', 'override', 'Override catalog unit selling price on quotation or order lines', TRUE),
  ('sales.discount.apply', 'sales', 'discount', 'apply', 'Apply line or order discounts within policy thresholds', TRUE),
  ('sales.discount.approve', 'sales', 'discount', 'approve', 'Approve sales orders with high discounts exceeding standard thresholds (SoD)', TRUE),
  ('sales.fulfillment.view', 'sales', 'fulfillment', 'view', 'View delivery notes and shipment dispatches', FALSE),
  ('sales.fulfillment.execute', 'sales', 'fulfillment', 'execute', 'Post partial or full deliveries issuing reserved inventory atomically', TRUE),
  ('sales.return.view', 'sales', 'return', 'view', 'View customer sales returns and credit handoffs', FALSE),
  ('sales.return.create', 'sales', 'return', 'create', 'Create customer sales returns bounded by delivered quantities', FALSE),
  ('sales.return.approve', 'sales', 'return', 'approve', 'Approve and post sales returns with optional inventory restocking (SoD)', TRUE),
  ('sales.handoff.view', 'sales', 'handoff', 'view', 'Inspect AR invoicing and credit memo handoff contracts', FALSE),
  ('sales.handoff.manage', 'sales', 'handoff', 'manage', 'Update AR invoicing handoff matching/billing status cleanly', TRUE)
ON CONFLICT (code) DO NOTHING;

-- Backfill Phase 25 permissions across existing system roles
INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.module_slug = 'sales'
WHERE r.is_system = TRUE AND r.code IN ('OWNER', 'ORG_ADMIN')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'sales.quotation.view',
  'sales.order.view',
  'sales.discount.approve',
  'sales.fulfillment.view',
  'sales.return.view',
  'sales.return.approve',
  'sales.handoff.view',
  'sales.handoff.manage'
)
WHERE r.is_system = TRUE AND r.code = 'FINANCE_MANAGER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'sales.quotation.view',
  'sales.order.view',
  'sales.fulfillment.view',
  'sales.fulfillment.execute',
  'sales.return.view',
  'sales.return.create'
)
WHERE r.is_system = TRUE AND r.code = 'INVENTORY_OPERATOR'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'sales.quotation.view',
  'sales.order.view',
  'sales.fulfillment.view',
  'sales.return.view',
  'sales.handoff.view'
)
WHERE r.is_system = TRUE AND r.code = 'VIEWER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Sales Quotations & Quotation Lines
-- ---------------------------------------------------------------------------

CREATE TABLE sales_quotations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  customer_id UUID NOT NULL,
  source_warehouse_id UUID NULL,
  source_location_id UUID NOT NULL,
  quotation_number VARCHAR(64) NOT NULL,
  quote_date DATE NOT NULL DEFAULT CURRENT_DATE,
  valid_until DATE NULL,
  payment_term_id UUID NULL,
  currency_code CHAR(3) NOT NULL DEFAULT 'USD',
  exchange_rate NUMERIC(18, 6) NOT NULL DEFAULT 1 CHECK (exchange_rate > 0),
  subtotal_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (subtotal_amount >= 0),
  discount_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  tax_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
  total_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
  status VARCHAR(24) NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'SENT', 'ACCEPTED', 'CONVERTED', 'EXPIRED', 'REJECTED', 'CANCELLED')),
  notes TEXT NULL,
  converted_order_id UUID NULL,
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
  FOREIGN KEY (organization_id, customer_id)
    REFERENCES customers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, source_warehouse_id)
    REFERENCES warehouses(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, source_location_id)
    REFERENCES locations(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, payment_term_id)
    REFERENCES payment_terms(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_sales_quotations_org_num
  ON sales_quotations (organization_id, quotation_number);

CREATE INDEX idx_sales_quotations_org_cust_status
  ON sales_quotations (organization_id, customer_id, status, quote_date DESC);

CREATE TRIGGER trg_sales_quotations_updated_at
  BEFORE UPDATE ON sales_quotations
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE sales_quotations ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_quotations FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_sales_quotations ON sales_quotations
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON sales_quotations TO erp_app_runtime;

CREATE TABLE sales_quotation_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  quotation_id UUID NOT NULL,
  line_number INTEGER NOT NULL CHECK (line_number >= 1),
  product_id UUID NOT NULL,
  variant_id UUID NULL,
  uom_id UUID NOT NULL,
  quantity NUMERIC(20, 4) NOT NULL CHECK (quantity > 0),
  list_unit_price NUMERIC(20, 4) NOT NULL CHECK (list_unit_price >= 0),
  unit_price NUMERIC(20, 4) NOT NULL CHECK (unit_price >= 0),
  discount_pct NUMERIC(7, 4) NOT NULL DEFAULT 0 CHECK (discount_pct >= 0 AND discount_pct <= 100),
  tax_rate_pct NUMERIC(7, 4) NOT NULL DEFAULT 0 CHECK (tax_rate_pct >= 0 AND tax_rate_pct <= 100),
  line_subtotal NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (line_subtotal >= 0),
  line_discount_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (line_discount_amount >= 0),
  line_tax_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (line_tax_amount >= 0),
  line_total NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (line_total >= 0),
  notes TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, quotation_id, line_number),
  FOREIGN KEY (organization_id, quotation_id)
    REFERENCES sales_quotations(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, variant_id)
    REFERENCES product_variants(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_sales_quotation_lines_updated_at
  BEFORE UPDATE ON sales_quotation_lines
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE sales_quotation_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_quotation_lines FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_sales_quotation_lines ON sales_quotation_lines
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON sales_quotation_lines TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 3. Sales Orders & Lines (Integrated with Inventory Stock Reservations)
-- ---------------------------------------------------------------------------

CREATE TABLE sales_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  quotation_id UUID NULL,
  customer_id UUID NOT NULL,
  source_warehouse_id UUID NULL,
  source_location_id UUID NOT NULL,
  order_number VARCHAR(64) NOT NULL,
  order_date DATE NOT NULL DEFAULT CURRENT_DATE,
  requested_delivery_date DATE NULL,
  payment_term_id UUID NULL,
  currency_code CHAR(3) NOT NULL DEFAULT 'USD',
  exchange_rate NUMERIC(18, 6) NOT NULL DEFAULT 1 CHECK (exchange_rate > 0),
  subtotal_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (subtotal_amount >= 0),
  discount_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  tax_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
  total_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
  max_line_discount_pct NUMERIC(7, 4) NOT NULL DEFAULT 0 CHECK (max_line_discount_pct >= 0 AND max_line_discount_pct <= 100),
  requires_discount_approval BOOLEAN NOT NULL DEFAULT FALSE,
  status VARCHAR(24) NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'CONFIRMED', 'PARTIALLY_FULFILLED', 'FULFILLED', 'CANCELLED', 'REJECTED')),
  decision_reason TEXT NULL,
  cancellation_reason TEXT NULL,
  notes TEXT NULL,
  approved_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ NULL,
  confirmed_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  confirmed_at TIMESTAMPTZ NULL,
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
  FOREIGN KEY (organization_id, quotation_id)
    REFERENCES sales_quotations(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, customer_id)
    REFERENCES customers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, source_warehouse_id)
    REFERENCES warehouses(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, source_location_id)
    REFERENCES locations(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, payment_term_id)
    REFERENCES payment_terms(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_sales_orders_org_num
  ON sales_orders (organization_id, order_number);

CREATE INDEX idx_sales_orders_org_cust_status
  ON sales_orders (organization_id, customer_id, status, order_date DESC);

CREATE TRIGGER trg_sales_orders_updated_at
  BEFORE UPDATE ON sales_orders
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE sales_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_orders FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_sales_orders ON sales_orders
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON sales_orders TO erp_app_runtime;

CREATE TABLE sales_order_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sales_order_id UUID NOT NULL,
  line_number INTEGER NOT NULL CHECK (line_number >= 1),
  product_id UUID NOT NULL,
  variant_id UUID NULL,
  uom_id UUID NOT NULL,
  ordered_qty NUMERIC(20, 4) NOT NULL CHECK (ordered_qty > 0),
  reserved_qty NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (reserved_qty >= 0),
  delivered_qty NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (delivered_qty >= 0),
  returned_qty NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (returned_qty >= 0),
  cancelled_qty NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (cancelled_qty >= 0),
  list_unit_price NUMERIC(20, 4) NOT NULL CHECK (list_unit_price >= 0),
  unit_price NUMERIC(20, 4) NOT NULL CHECK (unit_price >= 0),
  price_overridden BOOLEAN NOT NULL DEFAULT FALSE,
  discount_pct NUMERIC(7, 4) NOT NULL DEFAULT 0 CHECK (discount_pct >= 0 AND discount_pct <= 100),
  tax_rate_pct NUMERIC(7, 4) NOT NULL DEFAULT 0 CHECK (tax_rate_pct >= 0 AND tax_rate_pct <= 100),
  line_subtotal NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (line_subtotal >= 0),
  line_discount_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (line_discount_amount >= 0),
  line_tax_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (line_tax_amount >= 0),
  line_total NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (line_total >= 0),
  inventory_reservation_id UUID NULL,
  notes TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, sales_order_id, line_number),
  FOREIGN KEY (organization_id, sales_order_id)
    REFERENCES sales_orders(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, variant_id)
    REFERENCES product_variants(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, inventory_reservation_id)
    REFERENCES inventory_stock_reservations(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_sales_order_lines_updated_at
  BEFORE UPDATE ON sales_order_lines
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE sales_order_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_order_lines FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_sales_order_lines ON sales_order_lines
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON sales_order_lines TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 4. Sales Deliveries / Shipments (Authoritative Inventory Issue Link)
-- ---------------------------------------------------------------------------

CREATE TABLE sales_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  sales_order_id UUID NOT NULL,
  customer_id UUID NOT NULL,
  warehouse_id UUID NULL,
  location_id UUID NOT NULL,
  delivery_number VARCHAR(64) NOT NULL,
  delivery_date DATE NOT NULL DEFAULT CURRENT_DATE,
  carrier_name VARCHAR(120) NULL,
  tracking_reference VARCHAR(120) NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'DISPATCHED'
    CHECK (status IN ('DISPATCHED', 'DELIVERED', 'PARTIALLY_RETURNED', 'RETURNED')),
  inventory_tx_id UUID NULL,
  idempotency_key VARCHAR(128) NULL,
  total_delivered_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (total_delivered_amount >= 0),
  total_tax_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (total_tax_amount >= 0),
  notes TEXT NULL,
  dispatched_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  dispatched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, sales_order_id)
    REFERENCES sales_orders(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, customer_id)
    REFERENCES customers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, warehouse_id)
    REFERENCES warehouses(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, location_id)
    REFERENCES locations(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, inventory_tx_id)
    REFERENCES inventory_transactions(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_sales_deliveries_org_num
  ON sales_deliveries (organization_id, delivery_number);

CREATE UNIQUE INDEX idx_sales_deliveries_org_idemp
  ON sales_deliveries (organization_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TRIGGER trg_sales_deliveries_updated_at
  BEFORE UPDATE ON sales_deliveries
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE sales_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_deliveries FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_sales_deliveries ON sales_deliveries
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON sales_deliveries TO erp_app_runtime;

CREATE TABLE sales_delivery_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  delivery_id UUID NOT NULL,
  sales_order_line_id UUID NOT NULL,
  line_number INTEGER NOT NULL CHECK (line_number >= 1),
  product_id UUID NOT NULL,
  variant_id UUID NULL,
  uom_id UUID NOT NULL,
  bin_id UUID NULL,
  delivered_qty NUMERIC(20, 4) NOT NULL CHECK (delivered_qty > 0),
  returned_qty NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (returned_qty >= 0 AND returned_qty <= delivered_qty),
  unit_price NUMERIC(20, 4) NOT NULL CHECK (unit_price >= 0),
  line_total NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (line_total >= 0),
  batch_number VARCHAR(100) NULL,
  serial_numbers JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, delivery_id, line_number),
  FOREIGN KEY (organization_id, delivery_id)
    REFERENCES sales_deliveries(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, sales_order_line_id)
    REFERENCES sales_order_lines(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, variant_id)
    REFERENCES product_variants(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, bin_id)
    REFERENCES warehouse_bins(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_sales_delivery_lines_updated_at
  BEFORE UPDATE ON sales_delivery_lines
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE sales_delivery_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_delivery_lines FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_sales_delivery_lines ON sales_delivery_lines
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON sales_delivery_lines TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 5. Sales Returns & Restock Receipts (SoD Approval)
-- ---------------------------------------------------------------------------

CREATE TABLE sales_returns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  sales_order_id UUID NOT NULL,
  delivery_id UUID NULL,
  customer_id UUID NOT NULL,
  warehouse_id UUID NULL,
  location_id UUID NOT NULL,
  return_number VARCHAR(64) NOT NULL,
  return_date DATE NOT NULL DEFAULT CURRENT_DATE,
  return_reason TEXT NOT NULL,
  restock_inventory BOOLEAN NOT NULL DEFAULT TRUE,
  status VARCHAR(24) NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'POSTED', 'CANCELLED')),
  inventory_tx_id UUID NULL,
  total_refund_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (total_refund_amount >= 0),
  decision_reason TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ NULL,
  posted_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  posted_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, sales_order_id)
    REFERENCES sales_orders(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, delivery_id)
    REFERENCES sales_deliveries(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, customer_id)
    REFERENCES customers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, warehouse_id)
    REFERENCES warehouses(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, location_id)
    REFERENCES locations(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, inventory_tx_id)
    REFERENCES inventory_transactions(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_sales_returns_org_num
  ON sales_returns (organization_id, return_number);

CREATE TRIGGER trg_sales_returns_updated_at
  BEFORE UPDATE ON sales_returns
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE sales_returns ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_returns FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_sales_returns ON sales_returns
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON sales_returns TO erp_app_runtime;

CREATE TABLE sales_return_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sales_return_id UUID NOT NULL,
  sales_order_line_id UUID NOT NULL,
  delivery_line_id UUID NULL,
  line_number INTEGER NOT NULL CHECK (line_number >= 1),
  product_id UUID NOT NULL,
  variant_id UUID NULL,
  uom_id UUID NOT NULL,
  bin_id UUID NULL,
  return_qty NUMERIC(20, 4) NOT NULL CHECK (return_qty > 0),
  unit_price NUMERIC(20, 4) NOT NULL CHECK (unit_price >= 0),
  line_total NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (line_total >= 0),
  batch_number VARCHAR(100) NULL,
  serial_numbers JSONB NOT NULL DEFAULT '[]'::jsonb,
  reason TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, sales_return_id, line_number),
  FOREIGN KEY (organization_id, sales_return_id)
    REFERENCES sales_returns(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, sales_order_line_id)
    REFERENCES sales_order_lines(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, delivery_line_id)
    REFERENCES sales_delivery_lines(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, variant_id)
    REFERENCES product_variants(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, bin_id)
    REFERENCES warehouse_bins(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_sales_return_lines_updated_at
  BEFORE UPDATE ON sales_return_lines
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE sales_return_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_return_lines FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_sales_return_lines ON sales_return_lines
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON sales_return_lines TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 6. AR Invoicing & Credit Memo Handoff Contracts + Immutable Events
-- ---------------------------------------------------------------------------

CREATE TABLE sales_invoicing_handoffs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  handoff_number VARCHAR(64) NOT NULL,
  handoff_type VARCHAR(24) NOT NULL
    CHECK (handoff_type IN ('INVOICE_SALE', 'CREDIT_NOTE')),
  sales_order_id UUID NOT NULL,
  delivery_id UUID NULL,
  sales_return_id UUID NULL,
  customer_id UUID NOT NULL,
  currency_code CHAR(3) NOT NULL DEFAULT 'USD',
  exchange_rate NUMERIC(18, 6) NOT NULL DEFAULT 1 CHECK (exchange_rate > 0),
  net_amount NUMERIC(20, 4) NOT NULL,
  tax_amount NUMERIC(20, 4) NOT NULL DEFAULT 0,
  gross_amount NUMERIC(20, 4) NOT NULL,
  invoicing_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status VARCHAR(24) NOT NULL DEFAULT 'READY_TO_INVOICE'
    CHECK (status IN ('READY_TO_INVOICE', 'INVOICED', 'POSTED_TO_AR', 'CANCELLED')),
  ar_invoice_reference VARCHAR(120) NULL,
  invoiced_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, handoff_number),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, sales_order_id)
    REFERENCES sales_orders(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, delivery_id)
    REFERENCES sales_deliveries(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, sales_return_id)
    REFERENCES sales_returns(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, customer_id)
    REFERENCES customers(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_sales_invoicing_handoffs_lookup
  ON sales_invoicing_handoffs (organization_id, status, customer_id, created_at DESC);

CREATE TRIGGER trg_sales_invoicing_handoffs_updated_at
  BEFORE UPDATE ON sales_invoicing_handoffs
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE sales_invoicing_handoffs ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_invoicing_handoffs FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_sales_invoicing_handoffs ON sales_invoicing_handoffs
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON sales_invoicing_handoffs TO erp_app_runtime;

CREATE TABLE sales_document_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_no BIGSERIAL NOT NULL,
  document_type VARCHAR(32) NOT NULL
    CHECK (document_type IN ('QUOTATION', 'SALES_ORDER', 'DELIVERY', 'SALES_RETURN')),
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

CREATE INDEX idx_sales_doc_events_lookup
  ON sales_document_events (organization_id, document_type, document_id, sequence_no DESC);

CREATE OR REPLACE FUNCTION app.enforce_sales_event_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Sales document history events are append-only and cannot be modified or deleted.'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_sales_document_events_immutable
  BEFORE UPDATE OR DELETE ON sales_document_events
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_sales_event_immutability();

ALTER TABLE sales_document_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_document_events FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_sales_document_events ON sales_document_events
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON sales_document_events TO erp_app_runtime;
GRANT USAGE, SELECT ON SEQUENCE sales_document_events_sequence_no_seq TO erp_app_runtime;

CREATE TABLE sales_idempotency_records (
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

ALTER TABLE sales_idempotency_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_idempotency_records FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_sales_idempotency_records ON sales_idempotency_records
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON sales_idempotency_records TO erp_app_runtime;

CREATE TABLE sales_sequence_counters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_key VARCHAR(48) NOT NULL,
  last_value INTEGER NOT NULL DEFAULT 0 CHECK (last_value >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, sequence_key)
);

CREATE TRIGGER trg_sales_sequence_counters_updated_at
  BEFORE UPDATE ON sales_sequence_counters
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE sales_sequence_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_sequence_counters FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_sales_sequence_counters ON sales_sequence_counters
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON sales_sequence_counters TO erp_app_runtime;
