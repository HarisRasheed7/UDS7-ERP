-- 0011_init_workflow_and_approvals.sql
-- Phase 17 Workflow and Approval Engine Foundation:
-- Seed canonical workflow/approval permissions and roles backfill, immutable workflow
-- definition versions, approval authority limits, time-bounded delegations, version-pinned
-- workflow instances, multi-mode approval requests, immutable history events, and
-- idempotent action executions with strict FORCE ROW LEVEL SECURITY.

-- 1. Seed canonical Phase 17 dot-notation permissions
INSERT INTO permissions (code, module_slug, resource, action, description, is_sensitive)
VALUES
  ('workflow.definitions.view', 'workflow', 'definitions', 'view', 'Inspect workflow definitions, versions, states, and transitions', FALSE),
  ('workflow.definitions.manage', 'workflow', 'definitions', 'manage', 'Create and edit draft workflow definitions, transitions, and approval rules', TRUE),
  ('workflow.definitions.publish', 'workflow', 'definitions', 'publish', 'Publish workflow definition versions for active tenant execution', TRUE),
  ('workflow.instances.view', 'workflow', 'instances', 'view', 'Inspect workflow instances, execution timelines, and pending checkpoints', FALSE),
  ('workflow.instances.start', 'workflow', 'instances', 'start', 'Start workflow instances and submit authorized business records', FALSE),
  ('workflow.instances.transition', 'workflow', 'instances', 'transition', 'Execute authorized state transitions and resubmit returned workflows', FALSE),
  ('workflow.instances.cancel', 'workflow', 'instances', 'cancel', 'Cancel or withdraw workflow instances cleanly while preserving history', TRUE),
  ('workflow.instances.migrate', 'workflow', 'instances', 'migrate', 'Explicitly migrate active workflow instances between compatible versions', TRUE),
  ('workflow.approvals.view', 'workflow', 'approvals', 'view', 'View approval inbox tasks, quorum status, and decision evidence', FALSE),
  ('workflow.approvals.decide', 'workflow', 'approvals', 'decide', 'Approve, reject, or return pending approval checkpoints within authority limits', TRUE),
  ('workflow.approvals.delegate', 'workflow', 'approvals', 'delegate', 'Configure time-bounded approval delegations within own scope and limits', TRUE),
  ('workflow.approvals.escalate', 'workflow', 'approvals', 'escalate', 'Trigger overdue SLA escalation and timeout processing sweeps', TRUE),
  ('workflow.approvals.override', 'workflow', 'approvals', 'override', 'Emergency administrative workflow override requiring justification and full audit', TRUE),
  ('workflow.limits.manage', 'workflow', 'limits', 'manage', 'Configure role and user monetary approval authority thresholds', TRUE)
ON CONFLICT (code) DO NOTHING;

-- Backfill Phase 17 permissions for existing system roles cleanly
INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.module_slug = 'workflow'
WHERE r.is_system = TRUE AND r.code = 'OWNER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'workflow.definitions.view',
  'workflow.definitions.manage',
  'workflow.definitions.publish',
  'workflow.instances.view',
  'workflow.instances.start',
  'workflow.instances.transition',
  'workflow.instances.cancel',
  'workflow.instances.migrate',
  'workflow.approvals.view',
  'workflow.approvals.decide',
  'workflow.approvals.delegate',
  'workflow.approvals.escalate',
  'workflow.limits.manage'
)
WHERE r.is_system = TRUE AND r.code = 'ORG_ADMIN'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'workflow.definitions.view',
  'workflow.instances.view',
  'workflow.instances.start',
  'workflow.instances.transition',
  'workflow.approvals.view',
  'workflow.approvals.decide',
  'workflow.approvals.delegate'
)
WHERE r.is_system = TRUE AND r.code = 'FINANCE_MANAGER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'workflow.definitions.view',
  'workflow.instances.view',
  'workflow.instances.start',
  'workflow.instances.transition',
  'workflow.approvals.view'
)
WHERE r.is_system = TRUE AND r.code = 'INVENTORY_OPERATOR'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'workflow.definitions.view',
  'workflow.instances.view',
  'workflow.approvals.view'
)
WHERE r.is_system = TRUE AND r.code = 'VIEWER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Workflow Definitions & Immutable Versions
-- ---------------------------------------------------------------------------

CREATE TABLE workflow_definitions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  workflow_key VARCHAR(80) NOT NULL,
  name VARCHAR(160) NOT NULL,
  description TEXT NULL,
  entity_type VARCHAR(48) NOT NULL
    CHECK (entity_type IN (
      'PURCHASE_ORDER',
      'PURCHASE_REQUEST',
      'JOURNAL_ENTRY',
      'PAYMENT',
      'SALES_ORDER',
      'INVOICE',
      'EXPENSE_CLAIM',
      'STOCK_ADJUSTMENT',
      'SUPPLIER',
      'CUSTOMER',
      'PRODUCT',
      'DOCUMENT',
      'CONTRACT',
      'BUDGET',
      'CUSTOM_ENTITY'
    )),
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'SUSPENDED', 'ARCHIVED')),
  active_version_id UUID NULL,
  active_version_number INTEGER NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, workflow_key)
);

CREATE INDEX idx_workflow_definitions_org_entity
  ON workflow_definitions (organization_id, entity_type, status);

CREATE TRIGGER trg_workflow_definitions_updated_at
  BEFORE UPDATE ON workflow_definitions
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE workflow_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE workflow_definitions FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_workflow_definitions ON workflow_definitions
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON workflow_definitions TO erp_app_runtime;

CREATE TABLE workflow_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  workflow_definition_id UUID NOT NULL,
  version_number INTEGER NOT NULL CHECK (version_number >= 1),
  lifecycle_status VARCHAR(24) NOT NULL DEFAULT 'DRAFT'
    CHECK (lifecycle_status IN ('DRAFT', 'PUBLISHED', 'RETIRED')),
  initial_state VARCHAR(64) NOT NULL DEFAULT 'DRAFT',
  states JSONB NOT NULL DEFAULT '[]'::jsonb,
  transitions JSONB NOT NULL DEFAULT '[]'::jsonb,
  approval_rules JSONB NOT NULL DEFAULT '[]'::jsonb,
  trigger_config JSONB NOT NULL DEFAULT '{}'::jsonb,
  sla_policy JSONB NOT NULL DEFAULT '{}'::jsonb,
  enforce_maker_checker BOOLEAN NOT NULL DEFAULT TRUE,
  allow_duplicate_approver BOOLEAN NOT NULL DEFAULT FALSE,
  change_note VARCHAR(500) NULL,
  published_at TIMESTAMPTZ NULL,
  published_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, workflow_definition_id, version_number),
  FOREIGN KEY (organization_id, workflow_definition_id)
    REFERENCES workflow_definitions(organization_id, id) ON DELETE RESTRICT
);

ALTER TABLE workflow_definitions
  ADD CONSTRAINT fk_workflow_defs_active_version
  FOREIGN KEY (organization_id, active_version_id)
  REFERENCES workflow_versions(organization_id, id) ON DELETE SET NULL;

CREATE INDEX idx_workflow_versions_def
  ON workflow_versions (organization_id, workflow_definition_id, version_number DESC);

CREATE TRIGGER trg_workflow_versions_updated_at
  BEFORE UPDATE ON workflow_versions
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE workflow_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE workflow_versions FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_workflow_versions ON workflow_versions
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON workflow_versions TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 3. Approval Authority Limits & Time-Bounded Delegations
-- ---------------------------------------------------------------------------

CREATE TABLE approval_authority_limits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  subject_type VARCHAR(16) NOT NULL CHECK (subject_type IN ('USER', 'ROLE')),
  user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  role_code VARCHAR(80) NULL,
  entity_type VARCHAR(48) NOT NULL DEFAULT 'ALL',
  company_id UUID NULL,
  branch_id UUID NULL,
  department_id UUID NULL,
  currency CHAR(3) NOT NULL DEFAULT 'USD',
  max_amount NUMERIC(20, 4) NOT NULL CHECK (max_amount >= 0),
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DISABLED')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (
    (subject_type = 'USER' AND user_id IS NOT NULL)
    OR (subject_type = 'ROLE' AND role_code IS NOT NULL)
  ),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, department_id)
    REFERENCES departments(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_approval_limits_lookup
  ON approval_authority_limits (organization_id, subject_type, status, entity_type);

CREATE TRIGGER trg_approval_authority_limits_updated_at
  BEFORE UPDATE ON approval_authority_limits
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE approval_authority_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE approval_authority_limits FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_approval_authority_limits ON approval_authority_limits
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON approval_authority_limits TO erp_app_runtime;

CREATE TABLE approval_delegations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  delegator_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  delegate_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  scope_type VARCHAR(32) NOT NULL DEFAULT 'ORGANIZATION'
    CHECK (scope_type IN ('ORGANIZATION', 'COMPANY', 'BRANCH', 'DEPARTMENT')),
  scope_id UUID NULL,
  entity_types JSONB NOT NULL DEFAULT '[]'::jsonb,
  max_amount NUMERIC(20, 4) NULL CHECK (max_amount IS NULL OR max_amount >= 0),
  currency CHAR(3) NOT NULL DEFAULT 'USD',
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  reason VARCHAR(400) NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'REVOKED', 'EXPIRED')),
  revoked_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  revoked_at TIMESTAMPTZ NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (delegator_user_id <> delegate_user_id),
  CHECK (ends_at > starts_at),
  UNIQUE (organization_id, id)
);

CREATE INDEX idx_approval_delegations_active
  ON approval_delegations (organization_id, delegator_user_id, status, starts_at, ends_at);

CREATE TRIGGER trg_approval_delegations_updated_at
  BEFORE UPDATE ON approval_delegations
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE approval_delegations ENABLE ROW LEVEL SECURITY;
ALTER TABLE approval_delegations FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_approval_delegations ON approval_delegations
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON approval_delegations TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 4. Workflow Instances, Approval Requests, Immutable History & Actions
-- ---------------------------------------------------------------------------

CREATE TABLE workflow_instances (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  workflow_definition_id UUID NOT NULL,
  workflow_version_id UUID NOT NULL,
  workflow_key VARCHAR(80) NOT NULL,
  version_number INTEGER NOT NULL CHECK (version_number >= 1),
  entity_type VARCHAR(48) NOT NULL,
  entity_id UUID NOT NULL,
  reference_code VARCHAR(120) NULL,
  title VARCHAR(240) NULL,
  company_id UUID NULL,
  branch_id UUID NULL,
  department_id UUID NULL,
  initiator_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  amount NUMERIC(20, 4) NULL,
  currency CHAR(3) NOT NULL DEFAULT 'USD',
  normalized_amount NUMERIC(20, 4) NULL,
  base_currency CHAR(3) NOT NULL DEFAULT 'USD',
  exchange_rate_used NUMERIC(20, 8) NOT NULL DEFAULT 1,
  current_state VARCHAR(64) NOT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN (
      'ACTIVE',
      'PENDING_APPROVAL',
      'RETURNED',
      'COMPLETED',
      'REJECTED',
      'CANCELLED',
      'WITHDRAWN',
      'FAILED',
      'EXPIRED'
    )),
  context_data JSONB NOT NULL DEFAULT '{}'::jsonb,
  cycle_number INTEGER NOT NULL DEFAULT 1 CHECK (cycle_number >= 1),
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ NULL,
  cancelled_at TIMESTAMPTZ NULL,
  cancel_reason VARCHAR(500) NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, workflow_definition_id)
    REFERENCES workflow_definitions(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, workflow_version_id)
    REFERENCES workflow_versions(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, department_id)
    REFERENCES departments(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_workflow_instances_open_record
  ON workflow_instances (organization_id, entity_type, entity_id)
  WHERE status IN ('ACTIVE', 'PENDING_APPROVAL', 'RETURNED');

CREATE INDEX idx_workflow_instances_org_status
  ON workflow_instances (organization_id, status, entity_type, created_at DESC);

CREATE TRIGGER trg_workflow_instances_updated_at
  BEFORE UPDATE ON workflow_instances
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE workflow_instances ENABLE ROW LEVEL SECURITY;
ALTER TABLE workflow_instances FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_workflow_instances ON workflow_instances
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON workflow_instances TO erp_app_runtime;

CREATE TABLE workflow_approval_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  workflow_instance_id UUID NOT NULL,
  workflow_version_id UUID NOT NULL,
  cycle_number INTEGER NOT NULL DEFAULT 1 CHECK (cycle_number >= 1),
  rule_key VARCHAR(80) NOT NULL,
  step_key VARCHAR(80) NOT NULL,
  step_order INTEGER NOT NULL DEFAULT 1 CHECK (step_order >= 1),
  level_number INTEGER NOT NULL DEFAULT 1 CHECK (level_number >= 1),
  approval_mode VARCHAR(24) NOT NULL DEFAULT 'SINGLE'
    CHECK (approval_mode IN ('SINGLE', 'SEQUENTIAL', 'PARALLEL', 'QUORUM', 'MAJORITY')),
  quorum_required INTEGER NOT NULL DEFAULT 1 CHECK (quorum_required >= 1),
  assigned_type VARCHAR(24) NOT NULL DEFAULT 'USER'
    CHECK (assigned_type IN ('USER', 'ROLE', 'DELEGATE', 'ESCALATION')),
  assigned_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  assigned_role_code VARCHAR(80) NULL,
  delegated_from_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  delegation_id UUID NULL,
  required_permission VARCHAR(120) NULL,
  threshold_amount NUMERIC(20, 4) NULL,
  threshold_currency CHAR(3) NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'PENDING'
    CHECK (status IN (
      'PENDING',
      'WAITING',
      'APPROVED',
      'REJECTED',
      'RETURNED',
      'DELEGATED',
      'CANCELLED',
      'EXPIRED',
      'SKIPPED',
      'WITHDRAWN'
    )),
  decision VARCHAR(24) NULL
    CHECK (decision IN ('APPROVED', 'REJECTED', 'RETURNED', 'OVERRIDE_APPROVED')),
  decision_by_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  decision_reason VARCHAR(500) NULL,
  decision_comment TEXT NULL,
  evidence_document_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  escalate_to_role_code VARCHAR(80) NULL,
  escalate_to_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  timeout_action VARCHAR(32) NOT NULL DEFAULT 'ESCALATE'
    CHECK (timeout_action IN ('ESCALATE', 'AUTO_RETURN', 'AUTO_CANCEL', 'MARK_EXPIRED')),
  due_at TIMESTAMPTZ NULL,
  escalated_at TIMESTAMPTZ NULL,
  escalation_level INTEGER NOT NULL DEFAULT 0 CHECK (escalation_level >= 0),
  decided_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, workflow_instance_id)
    REFERENCES workflow_instances(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, workflow_version_id)
    REFERENCES workflow_versions(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, delegation_id)
    REFERENCES approval_delegations(organization_id, id) ON DELETE SET NULL
);

CREATE INDEX idx_workflow_approvals_inbox
  ON workflow_approval_requests (organization_id, status, due_at, workflow_instance_id);

CREATE TRIGGER trg_workflow_approval_requests_updated_at
  BEFORE UPDATE ON workflow_approval_requests
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE workflow_approval_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE workflow_approval_requests FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_workflow_approval_requests ON workflow_approval_requests
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON workflow_approval_requests TO erp_app_runtime;

CREATE TABLE workflow_history_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  workflow_instance_id UUID NOT NULL,
  workflow_version_id UUID NULL,
  approval_request_id UUID NULL,
  event_type VARCHAR(64) NOT NULL,
  actor_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  from_state VARCHAR(64) NULL,
  to_state VARCHAR(64) NULL,
  decision VARCHAR(32) NULL,
  reason VARCHAR(500) NULL,
  comment TEXT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  correlation_id VARCHAR(128) NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (organization_id, workflow_instance_id)
    REFERENCES workflow_instances(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, approval_request_id)
    REFERENCES workflow_approval_requests(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_workflow_history_instance
  ON workflow_history_events (organization_id, workflow_instance_id, created_at ASC);

ALTER TABLE workflow_history_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE workflow_history_events FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_workflow_history_events ON workflow_history_events
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

-- Append-only ledger: runtime role cannot UPDATE or DELETE history events
GRANT SELECT, INSERT ON workflow_history_events TO erp_app_runtime;

CREATE TABLE workflow_action_executions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  workflow_instance_id UUID NOT NULL,
  event_key VARCHAR(80) NOT NULL,
  action_type VARCHAR(64) NOT NULL,
  target_module VARCHAR(64) NOT NULL DEFAULT 'workflow',
  idempotency_key VARCHAR(160) NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'COMPLETED', 'FAILED')),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  result_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_message TEXT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  executed_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, workflow_instance_id)
    REFERENCES workflow_instances(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_workflow_action_idempotency
  ON workflow_action_executions (organization_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX idx_workflow_actions_instance
  ON workflow_action_executions (organization_id, workflow_instance_id, status);

CREATE TRIGGER trg_workflow_action_executions_updated_at
  BEFORE UPDATE ON workflow_action_executions
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE workflow_action_executions ENABLE ROW LEVEL SECURITY;
ALTER TABLE workflow_action_executions FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_workflow_action_executions ON workflow_action_executions
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON workflow_action_executions TO erp_app_runtime;
