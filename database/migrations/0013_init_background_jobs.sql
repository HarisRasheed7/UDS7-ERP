-- 0013_init_background_jobs.sql
-- Phase 19 Background Jobs & Reliable Asynchronous Work:
-- Seed canonical job permissions and role backfills, recurring schedules, durable job ledger,
-- immutable execution attempts, append-only idempotent business effect ledger, and dead-letter queue
-- strictly enforcing FORCE ROW LEVEL SECURITY across all tables.

-- 1. Seed canonical Phase 19 dot-notation permissions
INSERT INTO permissions (code, module_slug, resource, action, description, is_sensitive)
VALUES
  ('jobs.queue.view', 'jobs', 'queue', 'view', 'Inspect background job status, attempt logs, schedules, and queue health metrics', FALSE),
  ('jobs.queue.enqueue', 'jobs', 'queue', 'enqueue', 'Enqueue authorized background jobs and cancel active tenant jobs', FALSE),
  ('jobs.schedules.manage', 'jobs', 'schedules', 'manage', 'Create, pause, resume, and configure recurring tenant background job schedules', TRUE),
  ('jobs.worker.execute', 'jobs', 'worker', 'execute', 'Trigger worker processing loops, reclaim stale leases, and dispatch due schedules', TRUE),
  ('jobs.deadletter.manage', 'jobs', 'deadletter', 'manage', 'Inspect, retry, resolve, or discard failed and dead-lettered background jobs', TRUE)
ON CONFLICT (code) DO NOTHING;

-- Backfill Phase 19 permissions for existing system roles cleanly
INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.module_slug = 'jobs'
WHERE r.is_system = TRUE AND r.code IN ('OWNER', 'ORG_ADMIN')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'jobs.queue.view',
  'jobs.queue.enqueue'
)
WHERE r.is_system = TRUE AND r.code IN ('FINANCE_MANAGER', 'INVENTORY_OPERATOR')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code = 'jobs.queue.view'
WHERE r.is_system = TRUE AND r.code = 'VIEWER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Recurring Background Job Schedules
-- ---------------------------------------------------------------------------

CREATE TABLE background_job_schedules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  schedule_key VARCHAR(80) NOT NULL,
  name VARCHAR(160) NOT NULL,
  description TEXT NULL,
  job_type VARCHAR(120) NOT NULL,
  queue_name VARCHAR(48) NOT NULL DEFAULT 'DEFAULT'
    CHECK (queue_name IN ('DEFAULT', 'NOTIFICATIONS', 'WORKFLOW', 'EXPORTS', 'INTEGRATIONS', 'MAINTENANCE')),
  cron_expression VARCHAR(80) NULL,
  interval_seconds INTEGER NULL
    CHECK (interval_seconds IS NULL OR interval_seconds BETWEEN 10 AND 2592000),
  timezone VARCHAR(64) NOT NULL DEFAULT 'UTC',
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  priority INTEGER NOT NULL DEFAULT 50 CHECK (priority BETWEEN 1 AND 100),
  max_attempts INTEGER NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 20),
  service_identity VARCHAR(48) NOT NULL,
  execution_identity_mode VARCHAR(32) NOT NULL DEFAULT 'SCOPED_SERVICE_IDENTITY'
    CHECK (execution_identity_mode IN ('SCOPED_SERVICE_IDENTITY', 'REQUESTER_SCOPED')),
  required_permission VARCHAR(120) NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'PAUSED', 'ARCHIVED')),
  last_run_at TIMESTAMPTZ NULL,
  next_run_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_job_id UUID NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (cron_expression IS NOT NULL OR interval_seconds IS NOT NULL),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, schedule_key),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_bg_job_schedules_due
  ON background_job_schedules (organization_id, status, next_run_at)
  WHERE status = 'ACTIVE';

CREATE TRIGGER trg_background_job_schedules_updated_at
  BEFORE UPDATE ON background_job_schedules
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE background_job_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE background_job_schedules FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_background_job_schedules ON background_job_schedules
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON background_job_schedules TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 3. Durable Background Jobs Queue Ledger
-- ---------------------------------------------------------------------------

CREATE TABLE background_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  schedule_id UUID NULL,
  job_type VARCHAR(120) NOT NULL,
  queue_name VARCHAR(48) NOT NULL DEFAULT 'DEFAULT'
    CHECK (queue_name IN ('DEFAULT', 'NOTIFICATIONS', 'WORKFLOW', 'EXPORTS', 'INTEGRATIONS', 'MAINTENANCE')),
  priority INTEGER NOT NULL DEFAULT 50 CHECK (priority BETWEEN 1 AND 100),
  status VARCHAR(32) NOT NULL DEFAULT 'QUEUED'
    CHECK (status IN (
      'QUEUED',
      'RUNNING',
      'RETRY_SCHEDULED',
      'COMPLETED',
      'FAILED',
      'CANCELLED',
      'DEAD_LETTER'
    )),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  result JSONB NULL,
  idempotency_key VARCHAR(200) NULL,
  request_hash VARCHAR(64) NULL,
  correlation_id VARCHAR(128) NULL,
  request_id VARCHAR(128) NULL,
  requested_by_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  service_identity VARCHAR(48) NOT NULL,
  execution_identity_mode VARCHAR(32) NOT NULL DEFAULT 'SCOPED_SERVICE_IDENTITY'
    CHECK (execution_identity_mode IN ('SCOPED_SERVICE_IDENTITY', 'REQUESTER_SCOPED')),
  required_permission VARCHAR(120) NULL,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 20),
  backoff_strategy VARCHAR(24) NOT NULL DEFAULT 'EXPONENTIAL'
    CHECK (backoff_strategy IN ('EXPONENTIAL', 'FIXED')),
  base_backoff_ms INTEGER NOT NULL DEFAULT 1000 CHECK (base_backoff_ms BETWEEN 10 AND 3600000),
  timeout_ms INTEGER NOT NULL DEFAULT 30000 CHECK (timeout_ms BETWEEN 500 AND 3600000),
  available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at TIMESTAMPTZ NULL,
  completed_at TIMESTAMPTZ NULL,
  failed_at TIMESTAMPTZ NULL,
  cancelled_at TIMESTAMPTZ NULL,
  cancelled_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  cancel_requested BOOLEAN NOT NULL DEFAULT FALSE,
  cancel_reason VARCHAR(300) NULL,
  locked_by VARCHAR(120) NULL,
  locked_at TIMESTAMPTZ NULL,
  lock_expires_at TIMESTAMPTZ NULL,
  progress_percent INTEGER NOT NULL DEFAULT 0 CHECK (progress_percent BETWEEN 0 AND 100),
  progress_message VARCHAR(240) NULL,
  last_error_code VARCHAR(80) NULL,
  last_error_message TEXT NULL,
  last_error_category VARCHAR(32) NULL
    CHECK (last_error_category IS NULL OR last_error_category IN (
      'TRANSIENT',
      'PERMANENT',
      'AUTHORIZATION',
      'TIMEOUT',
      'CANCELLED'
    )),
  outbox_event_id UUID NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, schedule_id)
    REFERENCES background_job_schedules(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_bg_jobs_idempotency
  ON background_jobs (organization_id, job_type, idempotency_key)
  WHERE idempotency_key IS NOT NULL AND status <> 'CANCELLED';

CREATE UNIQUE INDEX idx_bg_jobs_outbox_event
  ON background_jobs (organization_id, outbox_event_id)
  WHERE outbox_event_id IS NOT NULL;

CREATE INDEX idx_bg_jobs_claim
  ON background_jobs (organization_id, queue_name, status, available_at, priority DESC, created_at ASC)
  WHERE status IN ('QUEUED', 'RETRY_SCHEDULED');

CREATE INDEX idx_bg_jobs_running_lease
  ON background_jobs (organization_id, lock_expires_at)
  WHERE status = 'RUNNING';

CREATE INDEX idx_bg_jobs_org_created
  ON background_jobs (organization_id, created_at DESC);

CREATE TRIGGER trg_background_jobs_updated_at
  BEFORE UPDATE ON background_jobs
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE background_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE background_jobs FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_background_jobs ON background_jobs
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON background_jobs TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 4. Execution Attempts Log (Traceability & Metrics)
-- ---------------------------------------------------------------------------

CREATE TABLE background_job_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  job_id UUID NOT NULL,
  attempt_number INTEGER NOT NULL CHECK (attempt_number >= 1),
  worker_id VARCHAR(120) NOT NULL,
  status VARCHAR(24) NOT NULL
    CHECK (status IN ('STARTED', 'SUCCEEDED', 'FAILED', 'TIMED_OUT', 'CANCELLED')),
  error_code VARCHAR(80) NULL,
  error_message TEXT NULL,
  error_category VARCHAR(32) NULL
    CHECK (error_category IS NULL OR error_category IN (
      'TRANSIENT',
      'PERMANENT',
      'AUTHORIZATION',
      'TIMEOUT',
      'CANCELLED'
    )),
  duration_ms INTEGER NULL CHECK (duration_ms IS NULL OR duration_ms >= 0),
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, job_id)
    REFERENCES background_jobs(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_bg_job_attempts_job
  ON background_job_attempts (organization_id, job_id, attempt_number DESC);

ALTER TABLE background_job_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE background_job_attempts FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_background_job_attempts ON background_job_attempts
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON background_job_attempts TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 5. Append-Only Business Effect Idempotency Ledger
-- ---------------------------------------------------------------------------
-- Prevents duplicate stock, financial, billing, or external side effects across retries/requeues.

CREATE TABLE background_job_effects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  job_id UUID NOT NULL,
  effect_key VARCHAR(200) NOT NULL,
  effect_type VARCHAR(80) NOT NULL,
  reference_id VARCHAR(160) NULL,
  effect_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, effect_key),
  FOREIGN KEY (organization_id, job_id)
    REFERENCES background_jobs(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_bg_job_effects_job
  ON background_job_effects (organization_id, job_id);

CREATE TRIGGER trg_background_job_effects_immutable
  BEFORE UPDATE OR DELETE ON background_job_effects
  FOR EACH ROW
  EXECUTE FUNCTION app.prevent_immutable_mutation();

ALTER TABLE background_job_effects ENABLE ROW LEVEL SECURITY;
ALTER TABLE background_job_effects FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_background_job_effects ON background_job_effects
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON background_job_effects TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 6. Dead-Letter Queue Triage & Replay Ledger
-- ---------------------------------------------------------------------------

CREATE TABLE background_job_dead_letters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  job_id UUID NOT NULL,
  job_type VARCHAR(120) NOT NULL,
  queue_name VARCHAR(48) NOT NULL,
  failure_category VARCHAR(32) NOT NULL,
  failure_reason TEXT NOT NULL,
  attempt_count INTEGER NOT NULL CHECK (attempt_count >= 1),
  payload_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  status VARCHAR(24) NOT NULL DEFAULT 'OPEN'
    CHECK (status IN ('OPEN', 'REQUEUED', 'RESOLVED', 'DISCARDED')),
  resolved_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  resolution_note TEXT NULL,
  dead_lettered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, job_id),
  FOREIGN KEY (organization_id, job_id)
    REFERENCES background_jobs(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_bg_job_dlq_status
  ON background_job_dead_letters (organization_id, status, dead_lettered_at DESC);

CREATE TRIGGER trg_background_job_dead_letters_updated_at
  BEFORE UPDATE ON background_job_dead_letters
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE background_job_dead_letters ENABLE ROW LEVEL SECURITY;
ALTER TABLE background_job_dead_letters FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_background_job_dead_letters ON background_job_dead_letters
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON background_job_dead_letters TO erp_app_runtime;
