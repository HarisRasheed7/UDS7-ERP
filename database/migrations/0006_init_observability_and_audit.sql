-- 0006_init_observability_and_audit.sql
-- Phase 12 Observability, Audit Trail & Retention Foundation
-- Extends immutable business audit logs cleanly with outcome, module, summary,
-- correlation indexes, and adds tenant-isolated audit_retention_policies.

ALTER TABLE audit_logs
  ADD COLUMN IF NOT EXISTS outcome VARCHAR(32) NOT NULL DEFAULT 'SUCCESS'
    CHECK (outcome IN ('SUCCESS', 'FAILURE', 'DENIED')),
  ADD COLUMN IF NOT EXISTS module VARCHAR(64) NOT NULL DEFAULT 'core',
  ADD COLUMN IF NOT EXISTS summary VARCHAR(500) NULL,
  ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS idx_audit_logs_org_action
  ON audit_logs (organization_id, action, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_org_outcome
  ON audit_logs (organization_id, outcome, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_org_actor
  ON audit_logs (organization_id, actor_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_org_correlation
  ON audit_logs (organization_id, correlation_id);

-- Ensure UPDATE/DELETE immutability protection and least-privilege grants stay enforced
GRANT SELECT, INSERT ON audit_logs TO erp_app_runtime;

-- ---------------------------------------------------------------------------

CREATE TABLE audit_retention_policies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL UNIQUE REFERENCES organizations(id) ON DELETE RESTRICT,
  retention_days INTEGER NOT NULL DEFAULT 2555
    CHECK (retention_days BETWEEN 30 AND 3650),
  archive_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  redact_ip_addresses BOOLEAN NOT NULL DEFAULT FALSE,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_audit_retention_policies_updated_at
  BEFORE UPDATE ON audit_retention_policies
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE audit_retention_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_retention_policies FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_audit_retention_policies ON audit_retention_policies
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON audit_retention_policies TO erp_app_runtime;
