-- 0016_init_warehouse_and_location_management.sql
-- Phase 22 Warehouse and Location Management (Part III Core Business Modules):
-- Seeds canonical warehouse.* permissions, backfills system roles, creates 11 FORCE RLS tables
-- covering Warehouses (1:1 with locations), Hierarchical Storage Bins, Warehouse Access Grants,
-- Batch/Lot & Serial Traceability Registries, Bin Stock Balances, Multi-Step Warehouse Transfers,
-- Put-Away / Pick / Bin-Move Tasks, Immutable Traceability Timeline Events, and Counters.

-- 1. Seed canonical Phase 22 warehouse permissions
INSERT INTO permissions (code, module_slug, resource, action, description, is_sensitive)
VALUES
  ('warehouse.catalog.view', 'warehouse', 'catalog', 'view', 'View warehouses, capacities, configurations, and stock placement summaries', FALSE),
  ('warehouse.catalog.manage', 'warehouse', 'catalog', 'manage', 'Create, edit, configure, and archive physical warehouses', TRUE),
  ('warehouse.bins.view', 'warehouse', 'bins', 'view', 'View hierarchical warehouse zones, aisles, racks, shelves, and bins', FALSE),
  ('warehouse.bins.manage', 'warehouse', 'bins', 'manage', 'Create, edit, lock, and maintain storage bins and capacities', TRUE),
  ('warehouse.access.manage', 'warehouse', 'access', 'manage', 'Grant or revoke warehouse-level operator permissions cleanly', TRUE),
  ('warehouse.operations.execute', 'warehouse', 'operations', 'execute', 'Execute put-away, picking, and internal bin-to-bin transfers cleanly', FALSE),
  ('warehouse.transfers.manage', 'warehouse', 'transfers', 'manage', 'Create, submit, dispatch, receive, and cancel inter-warehouse transfers', FALSE),
  ('warehouse.transfers.approve', 'warehouse', 'transfers', 'approve', 'Approve or reject inter-warehouse stock transfer requests (SoD)', TRUE),
  ('warehouse.traceability.view', 'warehouse', 'traceability', 'view', 'Inspect lots, serial numbers, expiry dates, and traceability timelines', FALSE),
  ('warehouse.traceability.manage', 'warehouse', 'traceability', 'manage', 'Manage lot QC status (release/quarantine/recall) and serial holds', TRUE)
ON CONFLICT (code) DO NOTHING;

-- Backfill Phase 22 permissions cleanly across existing system roles
INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.module_slug = 'warehouse'
WHERE r.is_system = TRUE AND r.code IN ('OWNER', 'ORG_ADMIN')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'warehouse.catalog.view',
  'warehouse.bins.view',
  'warehouse.operations.execute',
  'warehouse.transfers.manage',
  'warehouse.traceability.view'
)
WHERE r.is_system = TRUE AND r.code = 'INVENTORY_OPERATOR'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'warehouse.catalog.view',
  'warehouse.bins.view',
  'warehouse.traceability.view'
)
WHERE r.is_system = TRUE AND r.code IN ('FINANCE_MANAGER', 'VIEWER')
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Warehouses (Bound 1:1 to locations so Inventory Engine remains single ledger)
-- ---------------------------------------------------------------------------

CREATE TABLE warehouses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  location_id UUID NOT NULL,
  code VARCHAR(64) NOT NULL,
  name VARCHAR(200) NOT NULL,
  warehouse_type VARCHAR(32) NOT NULL DEFAULT 'FULFILLMENT'
    CHECK (warehouse_type IN ('FULFILLMENT', 'DISTRIBUTION', 'COLD_STORAGE', 'MANUFACTURING', 'RETAIL_BACKROOM', 'QUARANTINE')),
  picking_strategy VARCHAR(16) NOT NULL DEFAULT 'FEFO'
    CHECK (picking_strategy IN ('FEFO', 'FIFO', 'MANUAL')),
  restrict_to_assigned_users BOOLEAN NOT NULL DEFAULT FALSE,
  allow_partial_transfers BOOLEAN NOT NULL DEFAULT TRUE,
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'INACTIVE', 'MAINTENANCE', 'ARCHIVED')),
  settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, location_id),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, location_id)
    REFERENCES locations(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_warehouses_org_code_norm
  ON warehouses (organization_id, LOWER(TRIM(code)));

CREATE INDEX idx_warehouses_org_status
  ON warehouses (organization_id, status, branch_id);

CREATE TRIGGER trg_warehouses_updated_at
  BEFORE UPDATE ON warehouses
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE warehouses ENABLE ROW LEVEL SECURITY;
ALTER TABLE warehouses FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_warehouses ON warehouses
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON warehouses TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 3. Hierarchical Storage Locations / Bins (Zones -> Aisles -> Racks -> Shelves -> Bins)
-- ---------------------------------------------------------------------------

CREATE TABLE warehouse_bins (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  warehouse_id UUID NOT NULL,
  parent_bin_id UUID NULL,
  code VARCHAR(64) NOT NULL,
  name VARCHAR(200) NOT NULL,
  bin_level VARCHAR(24) NOT NULL DEFAULT 'BIN'
    CHECK (bin_level IN ('ZONE', 'AISLE', 'RACK', 'SHELF', 'BIN', 'RECEIVING_DOCK', 'STAGING', 'PACKING', 'DISPATCH', 'QUARANTINE', 'DAMAGED')),
  barcode VARCHAR(128) NULL,
  max_capacity_qty NUMERIC(20, 4) NULL CHECK (max_capacity_qty IS NULL OR max_capacity_qty > 0),
  pick_priority INTEGER NOT NULL DEFAULT 100 CHECK (pick_priority BETWEEN 1 AND 10000),
  is_pickable BOOLEAN NOT NULL DEFAULT TRUE,
  is_receivable BOOLEAN NOT NULL DEFAULT TRUE,
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'LOCKED', 'FULL', 'ARCHIVED')),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (parent_bin_id IS NULL OR parent_bin_id <> id),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, warehouse_id, id),
  FOREIGN KEY (organization_id, warehouse_id)
    REFERENCES warehouses(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, warehouse_id, parent_bin_id)
    REFERENCES warehouse_bins(organization_id, warehouse_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_warehouse_bins_code_norm
  ON warehouse_bins (organization_id, warehouse_id, LOWER(TRIM(code)));

CREATE INDEX idx_warehouse_bins_hierarchy
  ON warehouse_bins (organization_id, warehouse_id, parent_bin_id, status, pick_priority);

CREATE TRIGGER trg_warehouse_bins_updated_at
  BEFORE UPDATE ON warehouse_bins
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE warehouse_bins ENABLE ROW LEVEL SECURITY;
ALTER TABLE warehouse_bins FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_warehouse_bins ON warehouse_bins
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON warehouse_bins TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 4. Explicit Per-Warehouse User Access Controls
-- ---------------------------------------------------------------------------

CREATE TABLE warehouse_access_grants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  warehouse_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  can_view BOOLEAN NOT NULL DEFAULT TRUE,
  can_manage_bins BOOLEAN NOT NULL DEFAULT FALSE,
  can_putaway BOOLEAN NOT NULL DEFAULT FALSE,
  can_pick BOOLEAN NOT NULL DEFAULT FALSE,
  can_transfer_out BOOLEAN NOT NULL DEFAULT FALSE,
  can_transfer_in BOOLEAN NOT NULL DEFAULT FALSE,
  can_manage_traceability BOOLEAN NOT NULL DEFAULT FALSE,
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'REVOKED')),
  expires_at TIMESTAMPTZ NULL,
  granted_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  revoked_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  revoked_at TIMESTAMPTZ NULL,
  notes TEXT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, warehouse_id, user_id),
  FOREIGN KEY (organization_id, warehouse_id)
    REFERENCES warehouses(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_wh_access_grants_lookup
  ON warehouse_access_grants (organization_id, user_id, warehouse_id, status);

CREATE TRIGGER trg_warehouse_access_grants_updated_at
  BEFORE UPDATE ON warehouse_access_grants
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE warehouse_access_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE warehouse_access_grants FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_warehouse_access_grants ON warehouse_access_grants
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON warehouse_access_grants TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 5. Batch/Lot & Serial Traceability Registries
-- ---------------------------------------------------------------------------

CREATE TABLE warehouse_lots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  product_id UUID NOT NULL,
  variant_id UUID NULL,
  batch_number VARCHAR(120) NOT NULL,
  manufacture_date DATE NULL,
  expiry_date DATE NULL,
  supplier_id UUID NULL,
  qc_status VARCHAR(24) NOT NULL DEFAULT 'RELEASED'
    CHECK (qc_status IN ('RELEASED', 'QUARANTINED', 'EXPIRED', 'RECALLED')),
  qc_notes TEXT NULL,
  qc_updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  qc_updated_at TIMESTAMPTZ NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, product_id, batch_number),
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, variant_id)
    REFERENCES product_variants(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, supplier_id)
    REFERENCES suppliers(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_warehouse_lots_fefo
  ON warehouse_lots (organization_id, product_id, qc_status, expiry_date ASC NULLS LAST, created_at ASC);

CREATE TRIGGER trg_warehouse_lots_updated_at
  BEFORE UPDATE ON warehouse_lots
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE warehouse_lots ENABLE ROW LEVEL SECURITY;
ALTER TABLE warehouse_lots FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_warehouse_lots ON warehouse_lots
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON warehouse_lots TO erp_app_runtime;

CREATE TABLE warehouse_serials (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  product_id UUID NOT NULL,
  variant_id UUID NULL,
  serial_number VARCHAR(120) NOT NULL,
  lot_id UUID NULL,
  current_warehouse_id UUID NULL,
  current_bin_id UUID NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'IN_STOCK'
    CHECK (status IN ('IN_STOCK', 'RESERVED', 'IN_TRANSIT', 'ISSUED', 'QUARANTINED', 'SCRAPPED')),
  last_transaction_id UUID NULL,
  notes TEXT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, product_id, serial_number),
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, variant_id)
    REFERENCES product_variants(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, lot_id)
    REFERENCES warehouse_lots(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, current_warehouse_id)
    REFERENCES warehouses(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, current_bin_id)
    REFERENCES warehouse_bins(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, last_transaction_id)
    REFERENCES inventory_transactions(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_warehouse_serials_lookup
  ON warehouse_serials (organization_id, current_warehouse_id, status, product_id);

CREATE TRIGGER trg_warehouse_serials_updated_at
  BEFORE UPDATE ON warehouse_serials
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE warehouse_serials ENABLE ROW LEVEL SECURITY;
ALTER TABLE warehouse_serials FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_warehouse_serials ON warehouse_serials
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON warehouse_serials TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 6. Bin Stock Allocations Projection (Reconcilable Against Warehouse Inventory Balance)
-- ---------------------------------------------------------------------------

CREATE TABLE warehouse_bin_balances (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  warehouse_id UUID NOT NULL,
  bin_id UUID NOT NULL,
  product_id UUID NOT NULL,
  variant_id UUID NULL,
  lot_id UUID NULL,
  base_uom_id UUID NOT NULL,
  on_hand_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (on_hand_qty >= 0),
  reserved_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (reserved_qty >= 0),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, warehouse_id)
    REFERENCES warehouses(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, warehouse_id, bin_id)
    REFERENCES warehouse_bins(organization_id, warehouse_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, variant_id)
    REFERENCES product_variants(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, lot_id)
    REFERENCES warehouse_lots(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, base_uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_wh_bin_balances_tuple
  ON warehouse_bin_balances (
    organization_id,
    bin_id,
    product_id,
    COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid),
    COALESCE(lot_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );

CREATE INDEX idx_wh_bin_balances_wh_prod
  ON warehouse_bin_balances (organization_id, warehouse_id, product_id);

CREATE TRIGGER trg_warehouse_bin_balances_updated_at
  BEFORE UPDATE ON warehouse_bin_balances
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE warehouse_bin_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE warehouse_bin_balances FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_warehouse_bin_balances ON warehouse_bin_balances
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON warehouse_bin_balances TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 7. Controlled Inter-Warehouse Transfer Workflows & Lines
-- ---------------------------------------------------------------------------

CREATE TABLE warehouse_transfers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  transfer_number VARCHAR(64) NOT NULL,
  source_warehouse_id UUID NOT NULL,
  destination_warehouse_id UUID NOT NULL,
  transfer_mode VARCHAR(16) NOT NULL DEFAULT 'TWO_STEP'
    CHECK (transfer_mode IN ('TWO_STEP', 'DIRECT')),
  status VARCHAR(24) NOT NULL DEFAULT 'REQUESTED'
    CHECK (status IN ('DRAFT', 'REQUESTED', 'APPROVED', 'REJECTED', 'DISPATCHED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED')),
  priority VARCHAR(16) NOT NULL DEFAULT 'NORMAL'
    CHECK (priority IN ('LOW', 'NORMAL', 'HIGH', 'URGENT')),
  expected_delivery_at TIMESTAMPTZ NULL,
  requested_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  requested_at TIMESTAMPTZ NULL,
  approved_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ NULL,
  rejected_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  rejected_at TIMESTAMPTZ NULL,
  rejection_reason TEXT NULL,
  dispatched_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  dispatched_at TIMESTAMPTZ NULL,
  dispatch_inventory_tx_id UUID NULL,
  received_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  received_at TIMESTAMPTZ NULL,
  notes TEXT NULL,
  idempotency_key VARCHAR(160) NULL,
  request_hash VARCHAR(64) NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (source_warehouse_id <> destination_warehouse_id),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, transfer_number),
  FOREIGN KEY (organization_id, source_warehouse_id)
    REFERENCES warehouses(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, destination_warehouse_id)
    REFERENCES warehouses(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, dispatch_inventory_tx_id)
    REFERENCES inventory_transactions(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_wh_transfers_lookup
  ON warehouse_transfers (organization_id, status, source_warehouse_id, destination_warehouse_id, created_at DESC);

CREATE TRIGGER trg_warehouse_transfers_updated_at
  BEFORE UPDATE ON warehouse_transfers
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE warehouse_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE warehouse_transfers FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_warehouse_transfers ON warehouse_transfers
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON warehouse_transfers TO erp_app_runtime;

CREATE TABLE warehouse_transfer_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  transfer_id UUID NOT NULL,
  line_number INTEGER NOT NULL CHECK (line_number >= 1),
  product_id UUID NOT NULL,
  variant_id UUID NULL,
  uom_id UUID NOT NULL,
  requested_qty NUMERIC(20, 4) NOT NULL CHECK (requested_qty > 0),
  dispatched_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (dispatched_qty >= 0),
  received_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (received_qty >= 0),
  CHECK (received_qty <= dispatched_qty OR dispatched_qty = 0),
  source_bin_id UUID NULL,
  destination_bin_id UUID NULL,
  lot_id UUID NULL,
  batch_number VARCHAR(120) NULL,
  serial_numbers JSONB NOT NULL DEFAULT '[]'::jsonb,
  expiry_date DATE NULL,
  notes TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, transfer_id, line_number),
  FOREIGN KEY (organization_id, transfer_id)
    REFERENCES warehouse_transfers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, variant_id)
    REFERENCES product_variants(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, source_bin_id)
    REFERENCES warehouse_bins(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, destination_bin_id)
    REFERENCES warehouse_bins(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, lot_id)
    REFERENCES warehouse_lots(organization_id, id) ON DELETE RESTRICT
);

ALTER TABLE warehouse_transfer_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE warehouse_transfer_lines FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_warehouse_transfer_lines ON warehouse_transfer_lines
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON warehouse_transfer_lines TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 8. Put-Away, Pick & Internal Bin Movement Tasks
-- ---------------------------------------------------------------------------

CREATE TABLE warehouse_tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  task_number VARCHAR(64) NOT NULL,
  warehouse_id UUID NOT NULL,
  task_type VARCHAR(24) NOT NULL CHECK (task_type IN ('PUTAWAY', 'PICK', 'BIN_TRANSFER')),
  status VARCHAR(24) NOT NULL DEFAULT 'COMPLETED'
    CHECK (status IN ('OPEN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED')),
  product_id UUID NOT NULL,
  variant_id UUID NULL,
  uom_id UUID NOT NULL,
  planned_qty NUMERIC(20, 4) NOT NULL CHECK (planned_qty > 0),
  completed_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (completed_qty >= 0),
  source_bin_id UUID NULL,
  destination_bin_id UUID NULL,
  lot_id UUID NULL,
  serial_numbers JSONB NOT NULL DEFAULT '[]'::jsonb,
  reference_type VARCHAR(64) NULL,
  reference_id UUID NULL,
  reference_code VARCHAR(120) NULL,
  assigned_to_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  inventory_tx_id UUID NULL,
  completed_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  completed_at TIMESTAMPTZ NULL,
  notes TEXT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, task_number),
  FOREIGN KEY (organization_id, warehouse_id)
    REFERENCES warehouses(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, variant_id)
    REFERENCES product_variants(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, source_bin_id)
    REFERENCES warehouse_bins(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, destination_bin_id)
    REFERENCES warehouse_bins(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, lot_id)
    REFERENCES warehouse_lots(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, inventory_tx_id)
    REFERENCES inventory_transactions(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_warehouse_tasks_lookup
  ON warehouse_tasks (organization_id, warehouse_id, task_type, status, created_at DESC);

CREATE TRIGGER trg_warehouse_tasks_updated_at
  BEFORE UPDATE ON warehouse_tasks
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE warehouse_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE warehouse_tasks FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_warehouse_tasks ON warehouse_tasks
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON warehouse_tasks TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 9. Immutable Lot & Serial Traceability Timeline Events + Sequence Counters
-- ---------------------------------------------------------------------------

CREATE TABLE warehouse_trace_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_no BIGSERIAL NOT NULL,
  product_id UUID NOT NULL,
  variant_id UUID NULL,
  lot_id UUID NULL,
  serial_id UUID NULL,
  warehouse_id UUID NULL,
  bin_id UUID NULL,
  event_type VARCHAR(40) NOT NULL,
  quantity_delta NUMERIC(20, 4) NULL,
  uom_id UUID NULL,
  inventory_tx_id UUID NULL,
  transfer_id UUID NULL,
  task_id UUID NULL,
  actor_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  notes TEXT NULL,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, variant_id)
    REFERENCES product_variants(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, lot_id)
    REFERENCES warehouse_lots(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, serial_id)
    REFERENCES warehouse_serials(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, warehouse_id)
    REFERENCES warehouses(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, bin_id)
    REFERENCES warehouse_bins(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, inventory_tx_id)
    REFERENCES inventory_transactions(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, transfer_id)
    REFERENCES warehouse_transfers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, task_id)
    REFERENCES warehouse_tasks(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_wh_trace_events_query
  ON warehouse_trace_events (organization_id, product_id, lot_id, serial_id, sequence_no DESC);

CREATE OR REPLACE FUNCTION app.enforce_warehouse_trace_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Warehouse traceability events are append-only and cannot be modified or deleted.'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_warehouse_trace_events_immutable
  BEFORE UPDATE OR DELETE ON warehouse_trace_events
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_warehouse_trace_immutability();

ALTER TABLE warehouse_trace_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE warehouse_trace_events FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_warehouse_trace_events ON warehouse_trace_events
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON warehouse_trace_events TO erp_app_runtime;
GRANT USAGE, SELECT ON SEQUENCE warehouse_trace_events_sequence_no_seq TO erp_app_runtime;

CREATE TABLE warehouse_sequence_counters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_key VARCHAR(48) NOT NULL,
  last_value INTEGER NOT NULL DEFAULT 0 CHECK (last_value >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, sequence_key)
);

CREATE TRIGGER trg_warehouse_sequence_counters_updated_at
  BEFORE UPDATE ON warehouse_sequence_counters
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE warehouse_sequence_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE warehouse_sequence_counters FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_warehouse_sequence_counters ON warehouse_sequence_counters
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON warehouse_sequence_counters TO erp_app_runtime;
