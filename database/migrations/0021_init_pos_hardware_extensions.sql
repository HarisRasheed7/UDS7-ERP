-- 0021_init_pos_hardware_extensions.sql
-- Phase 27 POS Hardware and Operational Extensions:
-- Seeds 6 canonical Phase 27 pos.* permissions, backfills system roles, and creates
-- 7 FORCE ROW LEVEL SECURITY tables covering Hardware Profiles, Peripheral Devices,
-- Print Spooler Jobs & Fallbacks, Cash Drawer Kick Audit, Payment Terminal Intents,
-- Immutable Hardware Diagnostic Logs, and Store-Wide Multi-Register EOD Day Closes.

-- 1. Seed canonical Phase 27 POS hardware & store operations permissions
INSERT INTO permissions (code, module_slug, resource, action, description, is_sensitive)
VALUES
  ('pos.hardware.view', 'pos', 'hardware', 'view', 'View POS hardware profiles, attached devices, diagnostics, and print jobs', FALSE),
  ('pos.hardware.manage', 'pos', 'hardware', 'manage', 'Create, update, assign, and configure POS hardware profiles and devices', TRUE),
  ('pos.hardware.test', 'pos', 'hardware', 'test', 'Run peripheral self-tests, simulator failure checks, and drawer kick tests', TRUE),
  ('pos.print.execute', 'pos', 'print', 'execute', 'Dispatch receipt/report print jobs and trigger browser or email fallbacks', FALSE),
  ('pos.terminal_payment.execute', 'pos', 'terminal_payment', 'execute', 'Initiate, confirm, or cancel payment-terminal authorization intents', TRUE),
  ('pos.store_ops.reconcile', 'pos', 'store_ops', 'reconcile', 'Verify and reconcile multi-register store end-of-day (EOD) closes (SoD)', TRUE)
ON CONFLICT (code) DO NOTHING;

-- Backfill Phase 27 permissions across system roles cleanly
INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'pos.hardware.view',
  'pos.hardware.manage',
  'pos.hardware.test',
  'pos.print.execute',
  'pos.terminal_payment.execute',
  'pos.store_ops.reconcile'
)
WHERE r.is_system = TRUE AND r.code IN ('OWNER', 'ORG_ADMIN')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'pos.hardware.view',
  'pos.store_ops.reconcile'
)
WHERE r.is_system = TRUE AND r.code = 'FINANCE_MANAGER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'pos.hardware.view',
  'pos.hardware.test',
  'pos.print.execute',
  'pos.terminal_payment.execute'
)
WHERE r.is_system = TRUE AND r.code = 'INVENTORY_OPERATOR'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code = 'pos.hardware.view'
WHERE r.is_system = TRUE AND r.code = 'VIEWER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. POS Hardware Profiles (Store / Counter Configuration Templates)
-- ---------------------------------------------------------------------------

CREATE TABLE pos_hardware_profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  warehouse_id UUID NULL,
  profile_code VARCHAR(48) NOT NULL,
  name VARCHAR(160) NOT NULL,
  receipt_paper_width VARCHAR(16) NOT NULL DEFAULT '80MM'
    CHECK (receipt_paper_width IN ('80MM', '58MM')),
  printer_fallback_mode VARCHAR(24) NOT NULL DEFAULT 'BROWSER_PRINT'
    CHECK (printer_fallback_mode IN ('BROWSER_PRINT', 'EMAIL_RECEIPT', 'MANUAL_QUEUE')),
  auto_cut_receipt BOOLEAN NOT NULL DEFAULT TRUE,
  open_drawer_on_cash BOOLEAN NOT NULL DEFAULT TRUE,
  drawer_kick_pulse_ms INTEGER NOT NULL DEFAULT 120 CHECK (drawer_kick_pulse_ms BETWEEN 40 AND 500),
  barcode_prefix_strip VARCHAR(16) NULL,
  barcode_suffix_strip VARCHAR(16) NULL,
  enable_variable_weight_barcode BOOLEAN NOT NULL DEFAULT TRUE,
  weight_unit_default VARCHAR(16) NOT NULL DEFAULT 'KG',
  terminal_timeout_ms INTEGER NOT NULL DEFAULT 30000 CHECK (terminal_timeout_ms BETWEEN 1000 AND 120000),
  max_print_retries INTEGER NOT NULL DEFAULT 3 CHECK (max_print_retries BETWEEN 0 AND 10),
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
  FOREIGN KEY (organization_id, warehouse_id)
    REFERENCES warehouses(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_pos_hw_profiles_org_code_norm
  ON pos_hardware_profiles (organization_id, LOWER(TRIM(profile_code)));

CREATE TRIGGER trg_pos_hw_profiles_updated_at
  BEFORE UPDATE ON pos_hardware_profiles
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE pos_hardware_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_hardware_profiles FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_pos_hw_profiles ON pos_hardware_profiles
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON pos_hardware_profiles TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 3. POS Peripheral Devices Bound to Registers
-- ---------------------------------------------------------------------------

CREATE TABLE pos_hardware_devices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  register_id UUID NOT NULL,
  profile_id UUID NULL,
  device_code VARCHAR(48) NOT NULL,
  name VARCHAR(160) NOT NULL,
  device_type VARCHAR(32) NOT NULL
    CHECK (device_type IN (
      'RECEIPT_PRINTER',
      'BARCODE_SCANNER',
      'CASH_DRAWER',
      'PAYMENT_TERMINAL',
      'CUSTOMER_DISPLAY',
      'WEIGHT_SCALE'
    )),
  driver_protocol VARCHAR(32) NOT NULL
    CHECK (driver_protocol IN (
      'ESC_POS_NETWORK',
      'ESC_POS_USB',
      'BROWSER_PRINT',
      'HID_WEDGE',
      'SERIAL_SCALE',
      'SIMULATED_TERMINAL',
      'REST_TERMINAL_BRIDGE'
    )),
  endpoint_uri VARCHAR(255) NULL,
  simulator_mode VARCHAR(24) NOT NULL DEFAULT 'HEALTHY'
    CHECK (simulator_mode IN ('HEALTHY', 'OFFLINE', 'PAPER_OUT', 'JAMMED', 'TIMEOUT', 'DECLINED')),
  status VARCHAR(24) NOT NULL DEFAULT 'ONLINE'
    CHECK (status IN ('ONLINE', 'DEGRADED', 'OFFLINE', 'DISABLED')),
  is_primary BOOLEAN NOT NULL DEFAULT TRUE,
  capabilities JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_diagnostic_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_heartbeat_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, register_id)
    REFERENCES pos_registers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, profile_id)
    REFERENCES pos_hardware_profiles(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_pos_hw_devices_org_code_norm
  ON pos_hardware_devices (organization_id, LOWER(TRIM(device_code)));

CREATE INDEX idx_pos_hw_devices_org_reg_type
  ON pos_hardware_devices (organization_id, register_id, device_type);

CREATE TRIGGER trg_pos_hw_devices_updated_at
  BEFORE UPDATE ON pos_hardware_devices
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE pos_hardware_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_hardware_devices FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_pos_hw_devices ON pos_hardware_devices
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON pos_hardware_devices TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 4. Print Spooler Jobs & Fallback Recovery
-- ---------------------------------------------------------------------------

CREATE TABLE pos_print_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  register_id UUID NOT NULL,
  session_id UUID NULL,
  transaction_id UUID NULL,
  device_id UUID NULL,
  job_number VARCHAR(64) NOT NULL,
  document_type VARCHAR(32) NOT NULL
    CHECK (document_type IN (
      'SALE_RECEIPT',
      'RETURN_RECEIPT',
      'SHIFT_Z_REPORT',
      'STORE_EOD_REPORT',
      'DRAWER_AUDIT'
    )),
  payload_format VARCHAR(24) NOT NULL DEFAULT 'ESC_POS'
    CHECK (payload_format IN ('ESC_POS', 'HTML_80MM', 'HTML_58MM', 'TEXT_FALLBACK')),
  rendered_payload TEXT NOT NULL,
  fallback_html TEXT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'QUEUED'
    CHECK (status IN ('QUEUED', 'PRINTED', 'FAILED', 'FALLBACK_BROWSER', 'FALLBACK_EMAIL')),
  retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  max_retries INTEGER NOT NULL DEFAULT 3 CHECK (max_retries >= 0),
  fallback_channel VARCHAR(32) NULL,
  last_error TEXT NULL,
  idempotency_key VARCHAR(128) NULL,
  requested_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  printed_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, job_number),
  FOREIGN KEY (organization_id, register_id)
    REFERENCES pos_registers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, session_id)
    REFERENCES pos_sessions(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, transaction_id)
    REFERENCES pos_transactions(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, device_id)
    REFERENCES pos_hardware_devices(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_pos_print_jobs_org_idemp
  ON pos_print_jobs (organization_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX idx_pos_print_jobs_org_reg_created
  ON pos_print_jobs (organization_id, register_id, created_at DESC);

CREATE TRIGGER trg_pos_print_jobs_updated_at
  BEFORE UPDATE ON pos_print_jobs
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE pos_print_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_print_jobs FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_pos_print_jobs ON pos_print_jobs
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON pos_print_jobs TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 5. Cash Drawer Kick Audit Log
-- ---------------------------------------------------------------------------

CREATE TABLE pos_drawer_kicks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  register_id UUID NOT NULL,
  session_id UUID NULL,
  device_id UUID NULL,
  transaction_id UUID NULL,
  trigger_reason VARCHAR(32) NOT NULL
    CHECK (trigger_reason IN (
      'CASH_SALE',
      'CASH_REFUND',
      'NO_SALE',
      'PAY_IN',
      'SAFE_DROP',
      'DIAGNOSTIC_TEST'
    )),
  kick_status VARCHAR(24) NOT NULL DEFAULT 'OPENED'
    CHECK (kick_status IN ('OPENED', 'FAILED', 'FALLBACK_MANUAL')),
  audit_note TEXT NULL,
  failure_reason TEXT NULL,
  authorized_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (organization_id, register_id)
    REFERENCES pos_registers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, session_id)
    REFERENCES pos_sessions(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, device_id)
    REFERENCES pos_hardware_devices(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, transaction_id)
    REFERENCES pos_transactions(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_pos_drawer_kicks_org_reg
  ON pos_drawer_kicks (organization_id, register_id, occurred_at DESC);

ALTER TABLE pos_drawer_kicks ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_drawer_kicks FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_pos_drawer_kicks ON pos_drawer_kicks
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON pos_drawer_kicks TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 6. Payment Terminal Authorization Intents
-- ---------------------------------------------------------------------------

CREATE TABLE pos_payment_terminal_intents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  register_id UUID NOT NULL,
  session_id UUID NULL,
  device_id UUID NULL,
  transaction_id UUID NULL,
  intent_number VARCHAR(64) NOT NULL,
  intent_type VARCHAR(24) NOT NULL DEFAULT 'AUTH_CAPTURE'
    CHECK (intent_type IN ('AUTH_CAPTURE', 'REFUND', 'VOID')),
  requested_amount NUMERIC(20, 4) NOT NULL CHECK (requested_amount > 0),
  approved_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (approved_amount >= 0),
  currency_code CHAR(3) NOT NULL DEFAULT 'USD',
  status VARCHAR(24) NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'APPROVED', 'DECLINED', 'TIMEOUT', 'CANCELLED', 'SETTLED')),
  auth_code VARCHAR(48) NULL,
  card_brand VARCHAR(32) NULL,
  card_last4 VARCHAR(4) NULL,
  failure_reason TEXT NULL,
  idempotency_key VARCHAR(128) NULL,
  initiated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  processed_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, intent_number),
  FOREIGN KEY (organization_id, register_id)
    REFERENCES pos_registers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, session_id)
    REFERENCES pos_sessions(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, device_id)
    REFERENCES pos_hardware_devices(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, transaction_id)
    REFERENCES pos_transactions(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_pos_term_intents_org_idemp
  ON pos_payment_terminal_intents (organization_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX idx_pos_term_intents_org_reg
  ON pos_payment_terminal_intents (organization_id, register_id, created_at DESC);

CREATE TRIGGER trg_pos_term_intents_updated_at
  BEFORE UPDATE ON pos_payment_terminal_intents
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE pos_payment_terminal_intents ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_payment_terminal_intents FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_pos_term_intents ON pos_payment_terminal_intents
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON pos_payment_terminal_intents TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 7. Append-Only Immutable Hardware Diagnostic Logs
-- ---------------------------------------------------------------------------

CREATE TABLE pos_hardware_diagnostic_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_no BIGSERIAL NOT NULL,
  device_id UUID NULL,
  register_id UUID NOT NULL,
  device_type VARCHAR(32) NOT NULL,
  test_type VARCHAR(48) NOT NULL,
  outcome VARCHAR(24) NOT NULL CHECK (outcome IN ('PASS', 'DEGRADED', 'FAIL')),
  latency_ms INTEGER NOT NULL DEFAULT 0 CHECK (latency_ms >= 0),
  simulator_mode VARCHAR(24) NULL,
  summary TEXT NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  executed_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  executed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (organization_id, register_id)
    REFERENCES pos_registers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, device_id)
    REFERENCES pos_hardware_devices(organization_id, id) ON DELETE RESTRICT
);

CREATE OR REPLACE FUNCTION app.enforce_pos_hw_diag_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'POS hardware diagnostic logs are append-only and cannot be modified or deleted.'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_pos_hw_diag_logs_immutable
  BEFORE UPDATE OR DELETE ON pos_hardware_diagnostic_logs
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_pos_hw_diag_immutability();

ALTER TABLE pos_hardware_diagnostic_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_hardware_diagnostic_logs FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_pos_hw_diag_logs ON pos_hardware_diagnostic_logs
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON pos_hardware_diagnostic_logs TO erp_app_runtime;
GRANT USAGE, SELECT ON SEQUENCE pos_hardware_diagnostic_logs_sequence_no_seq TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 8. Store-Wide Multi-Register End-of-Day (EOD) Consolidation & Reconciliation
-- ---------------------------------------------------------------------------

CREATE TABLE pos_store_day_closes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  warehouse_id UUID NULL,
  store_close_number VARCHAR(64) NOT NULL,
  business_date DATE NOT NULL,
  register_count INTEGER NOT NULL DEFAULT 0 CHECK (register_count >= 0),
  session_count INTEGER NOT NULL DEFAULT 0 CHECK (session_count >= 0),
  open_session_count INTEGER NOT NULL DEFAULT 0 CHECK (open_session_count >= 0),
  total_sales_gross NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (total_sales_gross >= 0),
  total_refunds_gross NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (total_refunds_gross >= 0),
  expected_cash_total NUMERIC(20, 4) NOT NULL DEFAULT 0,
  counted_cash_total NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (counted_cash_total >= 0),
  variance_total NUMERIC(20, 4) NOT NULL DEFAULT 0,
  tender_breakdown_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  session_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  status VARCHAR(24) NOT NULL DEFAULT 'SUBMITTED'
    CHECK (status IN ('DRAFT', 'SUBMITTED', 'RECONCILED')),
  notes TEXT NULL,
  reconciliation_notes TEXT NULL,
  submitted_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reconciled_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  reconciled_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, store_close_number),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, warehouse_id)
    REFERENCES warehouses(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_pos_store_day_closes_org_date
  ON pos_store_day_closes (organization_id, business_date DESC);

CREATE TRIGGER trg_pos_store_day_closes_updated_at
  BEFORE UPDATE ON pos_store_day_closes
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE pos_store_day_closes ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_store_day_closes FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_pos_store_day_closes ON pos_store_day_closes
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON pos_store_day_closes TO erp_app_runtime;
