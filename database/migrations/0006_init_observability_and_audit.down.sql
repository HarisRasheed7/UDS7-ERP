-- 0006_init_observability_and_audit.down.sql

REVOKE ALL ON TABLE audit_retention_policies FROM erp_app_runtime;
DROP TRIGGER IF EXISTS trg_audit_retention_policies_updated_at ON audit_retention_policies;
DROP POLICY IF EXISTS tenant_isolation_audit_retention_policies ON audit_retention_policies;
DROP TABLE IF EXISTS audit_retention_policies;

DROP INDEX IF EXISTS idx_audit_logs_org_correlation;
DROP INDEX IF EXISTS idx_audit_logs_org_actor;
DROP INDEX IF EXISTS idx_audit_logs_org_outcome;
DROP INDEX IF EXISTS idx_audit_logs_org_action;

ALTER TABLE audit_logs
  DROP COLUMN IF EXISTS metadata,
  DROP COLUMN IF EXISTS summary,
  DROP COLUMN IF EXISTS module,
  DROP COLUMN IF EXISTS outcome;
