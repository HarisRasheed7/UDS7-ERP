-- 0015_init_inventory_transaction_engine.sql
-- Phase 21 Inventory Transaction Engine (Part III Core Business Modules):
-- Granular inventory permissions & role backfills, scoped policies, period locks,
-- atomic transaction headers & lines, immutable trigger-protected stock movements ledger,
-- guard-protected concurrency-locked stock balances, stock reservations, idempotency deduplication,
-- sequence counters, and reconciliation snapshots with FORCE ROW LEVEL SECURITY.

-- 1. Seed additional Phase 21 inventory permissions cleanly alongside Phase 10 base permissions
INSERT INTO permissions (code, module_slug, resource, action, description, is_sensitive)
VALUES
  ('inventory.transactions.receive', 'inventory', 'transactions', 'receive', 'Post inventory receipts into warehouse/branch locations', FALSE),
  ('inventory.transactions.issue', 'inventory', 'transactions', 'issue', 'Post inventory issues and reservation fulfillments from locations', FALSE),
  ('inventory.transactions.transfer', 'inventory', 'transactions', 'transfer', 'Execute atomic inventory transfers between source and destination locations', FALSE),
  ('inventory.transactions.reverse', 'inventory', 'transactions', 'reverse', 'Reverse posted inventory transactions via offsetting contra movements', TRUE),
  ('inventory.reservations.manage', 'inventory', 'reservations', 'manage', 'Create, fulfill, and release stock reservations', FALSE),
  ('inventory.policies.manage', 'inventory', 'policies', 'manage', 'Configure inventory negative stock, backdating, approval, and period lock policies', TRUE),
  ('inventory.reconcile.execute', 'inventory', 'reconcile', 'execute', 'Run stock ledger-to-balance reconciliation checks and diagnostics', TRUE)
ON CONFLICT (code) DO NOTHING;

-- Backfill Phase 21 permissions across existing system roles cleanly
INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'inventory.transactions.receive',
  'inventory.transactions.issue',
  'inventory.transactions.transfer',
  'inventory.transactions.reverse',
  'inventory.reservations.manage',
  'inventory.policies.manage',
  'inventory.reconcile.execute'
)
WHERE r.is_system = TRUE AND r.code IN ('OWNER', 'ORG_ADMIN')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'inventory.transactions.receive',
  'inventory.transactions.issue',
  'inventory.transactions.transfer',
  'inventory.reservations.manage',
  'inventory.reconcile.execute'
)
WHERE r.is_system = TRUE AND r.code = 'INVENTORY_OPERATOR'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'inventory.stock.view',
  'inventory.reconcile.execute'
)
WHERE r.is_system = TRUE AND r.code = 'FINANCE_MANAGER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Scoped Inventory Policies (Negative Stock, Backdating, Approvals)
-- ---------------------------------------------------------------------------

CREATE TABLE inventory_policies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  scope_type VARCHAR(32) NOT NULL DEFAULT 'ORGANIZATION'
    CHECK (scope_type IN ('ORGANIZATION', 'COMPANY', 'BRANCH', 'LOCATION')),
  scope_id UUID NULL,
  allow_negative_stock BOOLEAN NOT NULL DEFAULT FALSE,
  allow_backdating BOOLEAN NOT NULL DEFAULT TRUE,
  max_backdate_days INTEGER NULL CHECK (max_backdate_days IS NULL OR (max_backdate_days >= 0 AND max_backdate_days <= 3650)),
  allow_future_posting BOOLEAN NOT NULL DEFAULT FALSE,
  require_adjustment_approval BOOLEAN NOT NULL DEFAULT TRUE,
  strict_period_lock BOOLEAN NOT NULL DEFAULT TRUE,
  default_allow_fractional BOOLEAN NOT NULL DEFAULT TRUE,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id)
);

CREATE UNIQUE INDEX idx_inventory_policies_unique_scope
  ON inventory_policies (
    organization_id,
    scope_type,
    COALESCE(scope_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );

CREATE TRIGGER trg_inventory_policies_updated_at
  BEFORE UPDATE ON inventory_policies
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE inventory_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_policies FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_inventory_policies ON inventory_policies
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON inventory_policies TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 3. Inventory Posting Period Locks
-- ---------------------------------------------------------------------------

CREATE TABLE inventory_period_locks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  scope_type VARCHAR(32) NOT NULL DEFAULT 'ORGANIZATION'
    CHECK (scope_type IN ('ORGANIZATION', 'COMPANY', 'BRANCH', 'LOCATION')),
  scope_id UUID NULL,
  period_name VARCHAR(120) NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL CHECK (end_date >= start_date),
  lock_status VARCHAR(24) NOT NULL DEFAULT 'LOCKED'
    CHECK (lock_status IN ('OPEN', 'SOFT_LOCKED', 'LOCKED')),
  allow_reversal_into_locked BOOLEAN NOT NULL DEFAULT FALSE,
  reason TEXT NULL,
  locked_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  locked_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id)
);

CREATE INDEX idx_inventory_period_locks_dates
  ON inventory_period_locks (organization_id, lock_status, start_date, end_date);

CREATE TRIGGER trg_inventory_period_locks_updated_at
  BEFORE UPDATE ON inventory_period_locks
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE inventory_period_locks ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_period_locks FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_inventory_period_locks ON inventory_period_locks
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON inventory_period_locks TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 4. Atomic Sequence Counters for Inventory Document Numbers
-- ---------------------------------------------------------------------------

CREATE TABLE inventory_sequence_counters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_key VARCHAR(48) NOT NULL,
  last_value INTEGER NOT NULL DEFAULT 0 CHECK (last_value >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, sequence_key)
);

CREATE TRIGGER trg_inventory_sequence_counters_updated_at
  BEFORE UPDATE ON inventory_sequence_counters
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE inventory_sequence_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_sequence_counters FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_inventory_sequence_counters ON inventory_sequence_counters
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON inventory_sequence_counters TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 5. Inventory Transactions (Headers & Validated Lines)
-- ---------------------------------------------------------------------------

CREATE TABLE inventory_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  transaction_number VARCHAR(64) NOT NULL,
  transaction_type VARCHAR(24) NOT NULL
    CHECK (transaction_type IN ('RECEIPT', 'ISSUE', 'TRANSFER', 'ADJUSTMENT', 'REVERSAL')),
  status VARCHAR(24) NOT NULL DEFAULT 'POSTED'
    CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'POSTED', 'REJECTED', 'REVERSED')),
  company_id UUID NULL,
  branch_id UUID NULL,
  source_location_id UUID NULL,
  destination_location_id UUID NULL,
  effective_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  posted_at TIMESTAMPTZ NULL,
  reference_type VARCHAR(64) NULL,
  reference_id UUID NULL,
  reference_code VARCHAR(120) NULL,
  reason_code VARCHAR(64) NULL,
  notes TEXT NULL,
  idempotency_key VARCHAR(160) NULL,
  request_hash VARCHAR(64) NULL,
  reversed_transaction_id UUID NULL,
  reversed_by_transaction_id UUID NULL,
  reversal_reason TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  submitted_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ NULL,
  rejected_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  rejected_at TIMESTAMPTZ NULL,
  rejection_reason TEXT NULL,
  posted_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, transaction_number),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, source_location_id)
    REFERENCES locations(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, destination_location_id)
    REFERENCES locations(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, reversed_transaction_id)
    REFERENCES inventory_transactions(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, reversed_by_transaction_id)
    REFERENCES inventory_transactions(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_inv_transactions_idempotency
  ON inventory_transactions (organization_id, transaction_type, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX idx_inv_transactions_lookup
  ON inventory_transactions (organization_id, transaction_type, status, effective_at DESC);

CREATE TRIGGER trg_inventory_transactions_updated_at
  BEFORE UPDATE ON inventory_transactions
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE inventory_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_transactions FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_inventory_transactions ON inventory_transactions
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON inventory_transactions TO erp_app_runtime;

CREATE TABLE inventory_transaction_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  transaction_id UUID NOT NULL,
  line_number INTEGER NOT NULL CHECK (line_number >= 1),
  product_id UUID NOT NULL,
  variant_id UUID NULL,
  source_location_id UUID NULL,
  destination_location_id UUID NULL,
  entered_quantity NUMERIC(20, 4) NOT NULL CHECK (entered_quantity > 0),
  entered_uom_id UUID NOT NULL,
  conversion_factor NUMERIC(18, 6) NOT NULL DEFAULT 1.000000 CHECK (conversion_factor > 0),
  base_quantity NUMERIC(20, 4) NOT NULL CHECK (base_quantity > 0),
  base_uom_id UUID NOT NULL,
  direction_sign SMALLINT NOT NULL CHECK (direction_sign IN (-1, 0, 1)),
  unit_cost NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (unit_cost >= 0),
  total_cost NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (total_cost >= 0),
  batch_number VARCHAR(120) NULL,
  serial_numbers JSONB NOT NULL DEFAULT '[]'::jsonb,
  expiry_date DATE NULL,
  reservation_id UUID NULL,
  notes TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, transaction_id, line_number),
  FOREIGN KEY (organization_id, transaction_id)
    REFERENCES inventory_transactions(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, variant_id)
    REFERENCES product_variants(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, source_location_id)
    REFERENCES locations(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, destination_location_id)
    REFERENCES locations(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, entered_uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, base_uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_inv_transaction_lines_tx
  ON inventory_transaction_lines (organization_id, transaction_id, line_number);

ALTER TABLE inventory_transaction_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_transaction_lines FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_inventory_transaction_lines ON inventory_transaction_lines
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON inventory_transaction_lines TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 6. Immutable Stock Movements Ledger + PostgreSQL Immutability Trigger
-- ---------------------------------------------------------------------------

CREATE TABLE inventory_stock_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  transaction_id UUID NOT NULL,
  transaction_line_id UUID NOT NULL,
  sequence_no BIGSERIAL NOT NULL,
  movement_type VARCHAR(32) NOT NULL
    CHECK (movement_type IN ('RECEIPT', 'ISSUE', 'TRANSFER_OUT', 'TRANSFER_IN', 'ADJUSTMENT_IN', 'ADJUSTMENT_OUT', 'REVERSAL')),
  company_id UUID NULL,
  branch_id UUID NULL,
  location_id UUID NOT NULL,
  product_id UUID NOT NULL,
  variant_id UUID NULL,
  tracking_key VARCHAR(160) NOT NULL DEFAULT 'STANDARD',
  batch_number VARCHAR(120) NULL,
  serial_number VARCHAR(120) NULL,
  expiry_date DATE NULL,
  entered_quantity NUMERIC(20, 4) NOT NULL CHECK (entered_quantity > 0),
  entered_uom_id UUID NOT NULL,
  conversion_factor NUMERIC(18, 6) NOT NULL CHECK (conversion_factor > 0),
  base_uom_id UUID NOT NULL,
  quantity_delta NUMERIC(20, 4) NOT NULL CHECK (quantity_delta <> 0),
  balance_before NUMERIC(20, 4) NOT NULL,
  balance_after NUMERIC(20, 4) NOT NULL,
  unit_cost NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (unit_cost >= 0),
  total_cost_delta NUMERIC(20, 4) NOT NULL DEFAULT 0.0000,
  effective_at TIMESTAMPTZ NOT NULL,
  posted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reversed_movement_id UUID NULL,
  is_reversed BOOLEAN NOT NULL DEFAULT FALSE,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, transaction_id)
    REFERENCES inventory_transactions(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, transaction_line_id)
    REFERENCES inventory_transaction_lines(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, location_id)
    REFERENCES locations(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, variant_id)
    REFERENCES product_variants(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, entered_uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, base_uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, reversed_movement_id)
    REFERENCES inventory_stock_movements(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_inv_stock_movements_ledger
  ON inventory_stock_movements (organization_id, location_id, product_id, effective_at DESC, sequence_no DESC);

CREATE INDEX idx_inv_stock_movements_tx
  ON inventory_stock_movements (organization_id, transaction_id);

CREATE OR REPLACE FUNCTION app.enforce_inventory_movement_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Inventory stock movements are immutable and cannot be deleted.'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.is_reversed = FALSE
       AND NEW.is_reversed = TRUE
       AND NEW.id = OLD.id
       AND NEW.organization_id = OLD.organization_id
       AND NEW.transaction_id = OLD.transaction_id
       AND NEW.transaction_line_id = OLD.transaction_line_id
       AND NEW.sequence_no = OLD.sequence_no
       AND NEW.movement_type = OLD.movement_type
       AND NEW.location_id = OLD.location_id
       AND NEW.product_id = OLD.product_id
       AND NEW.variant_id IS NOT DISTINCT FROM OLD.variant_id
       AND NEW.tracking_key = OLD.tracking_key
       AND NEW.entered_quantity = OLD.entered_quantity
       AND NEW.quantity_delta = OLD.quantity_delta
       AND NEW.balance_before = OLD.balance_before
       AND NEW.balance_after = OLD.balance_after
       AND NEW.unit_cost = OLD.unit_cost
       AND NEW.total_cost_delta = OLD.total_cost_delta
       AND NEW.effective_at = OLD.effective_at
       AND NEW.posted_at = OLD.posted_at THEN
      RETURN NEW;
    END IF;

    RAISE EXCEPTION 'Inventory stock movements are immutable; only reversals may be recorded via new contra movements.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_inventory_movements_immutable
  BEFORE UPDATE OR DELETE ON inventory_stock_movements
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_inventory_movement_immutability();

ALTER TABLE inventory_stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_stock_movements FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_inventory_stock_movements ON inventory_stock_movements
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON inventory_stock_movements TO erp_app_runtime;
GRANT USAGE, SELECT ON SEQUENCE inventory_stock_movements_sequence_no_seq TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 7. Authoritative Guard-Protected Stock Balances Projection
-- ---------------------------------------------------------------------------

CREATE TABLE inventory_stock_balances (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  location_id UUID NOT NULL,
  product_id UUID NOT NULL,
  variant_id UUID NULL,
  tracking_key VARCHAR(160) NOT NULL DEFAULT 'STANDARD',
  batch_number VARCHAR(120) NULL,
  serial_number VARCHAR(120) NULL,
  expiry_date DATE NULL,
  base_uom_id UUID NOT NULL,
  on_hand_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000,
  reserved_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (reserved_qty >= 0),
  available_qty NUMERIC(20, 4) GENERATED ALWAYS AS (on_hand_qty - reserved_qty) STORED,
  valuation_cost NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (valuation_cost >= 0),
  last_movement_id UUID NULL,
  last_movement_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, location_id)
    REFERENCES locations(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, variant_id)
    REFERENCES product_variants(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, base_uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, last_movement_id)
    REFERENCES inventory_stock_movements(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_inv_stock_balances_tuple
  ON inventory_stock_balances (
    organization_id,
    location_id,
    product_id,
    COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid),
    tracking_key
  );

CREATE INDEX idx_inv_stock_balances_lookup
  ON inventory_stock_balances (organization_id, product_id, location_id);

CREATE OR REPLACE FUNCTION app.enforce_inventory_balance_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Direct deletion of inventory stock balances is forbidden.'
      USING ERRCODE = '42501';
  END IF;

  IF COALESCE(current_setting('app.inventory_engine_write', true), '') <> 'allowed' THEN
    RAISE EXCEPTION 'Direct arbitrary edits to inventory stock balances are forbidden; post through the inventory transaction engine.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_inventory_balances_guard
  BEFORE INSERT OR UPDATE OR DELETE ON inventory_stock_balances
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_inventory_balance_guard();

CREATE TRIGGER trg_inventory_stock_balances_updated_at
  BEFORE UPDATE ON inventory_stock_balances
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE inventory_stock_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_stock_balances FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_inventory_stock_balances ON inventory_stock_balances
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON inventory_stock_balances TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 8. Stock Reservations Lifecycle
-- ---------------------------------------------------------------------------

CREATE TABLE inventory_stock_reservations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  reservation_number VARCHAR(64) NOT NULL,
  location_id UUID NOT NULL,
  product_id UUID NOT NULL,
  variant_id UUID NULL,
  tracking_key VARCHAR(160) NOT NULL DEFAULT 'STANDARD',
  entered_quantity NUMERIC(20, 4) NOT NULL CHECK (entered_quantity > 0),
  entered_uom_id UUID NOT NULL,
  conversion_factor NUMERIC(18, 6) NOT NULL CHECK (conversion_factor > 0),
  base_uom_id UUID NOT NULL,
  reserved_base_qty NUMERIC(20, 4) NOT NULL CHECK (reserved_base_qty > 0),
  fulfilled_base_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (fulfilled_base_qty >= 0),
  released_base_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (released_base_qty >= 0),
  CHECK (fulfilled_base_qty + released_base_qty <= reserved_base_qty),
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'PARTIALLY_FULFILLED', 'FULFILLED', 'RELEASED', 'EXPIRED')),
  reference_type VARCHAR(64) NULL,
  reference_id UUID NULL,
  reference_code VARCHAR(120) NULL,
  expires_at TIMESTAMPTZ NULL,
  notes TEXT NULL,
  idempotency_key VARCHAR(160) NULL,
  request_hash VARCHAR(64) NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, reservation_number),
  FOREIGN KEY (organization_id, location_id)
    REFERENCES locations(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, variant_id)
    REFERENCES product_variants(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, entered_uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, base_uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_inv_reservations_idempotency
  ON inventory_stock_reservations (organization_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX idx_inv_reservations_lookup
  ON inventory_stock_reservations (organization_id, status, location_id, product_id);

CREATE TRIGGER trg_inventory_stock_reservations_updated_at
  BEFORE UPDATE ON inventory_stock_reservations
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE inventory_stock_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_stock_reservations FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_inventory_stock_reservations ON inventory_stock_reservations
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON inventory_stock_reservations TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 9. Idempotency Deduplication & Reconciliation Run Audit History
-- ---------------------------------------------------------------------------

CREATE TABLE inventory_idempotency_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  operation_type VARCHAR(64) NOT NULL,
  idempotency_key VARCHAR(160) NOT NULL,
  request_hash VARCHAR(64) NOT NULL,
  response_status INTEGER NOT NULL,
  response_body JSONB NOT NULL,
  transaction_id UUID NULL,
  reservation_id UUID NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, operation_type, idempotency_key),
  FOREIGN KEY (organization_id, transaction_id)
    REFERENCES inventory_transactions(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, reservation_id)
    REFERENCES inventory_stock_reservations(organization_id, id) ON DELETE RESTRICT
);

ALTER TABLE inventory_idempotency_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_idempotency_records FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_inventory_idempotency_records ON inventory_idempotency_records
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON inventory_idempotency_records TO erp_app_runtime;

CREATE TABLE inventory_reconciliation_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  status VARCHAR(32) NOT NULL CHECK (status IN ('MATCHED', 'DISCREPANCY_FOUND', 'REPAIRED')),
  total_balances_checked INTEGER NOT NULL DEFAULT 0 CHECK (total_balances_checked >= 0),
  discrepancy_count INTEGER NOT NULL DEFAULT 0 CHECK (discrepancy_count >= 0),
  discrepancies_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  repaired BOOLEAN NOT NULL DEFAULT FALSE,
  executed_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_inv_reconciliation_runs_org
  ON inventory_reconciliation_runs (organization_id, created_at DESC);

ALTER TABLE inventory_reconciliation_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_reconciliation_runs FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_inventory_reconciliation_runs ON inventory_reconciliation_runs
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON inventory_reconciliation_runs TO erp_app_runtime;
