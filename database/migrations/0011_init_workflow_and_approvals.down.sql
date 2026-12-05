-- 0011_init_workflow_and_approvals.down.sql
-- Reverses Phase 17 Workflow and Approval Engine schema cleanly.

ALTER TABLE IF EXISTS workflow_definitions
  DROP CONSTRAINT IF EXISTS fk_workflow_defs_active_version;

DROP TABLE IF EXISTS workflow_action_executions CASCADE;
DROP TABLE IF EXISTS workflow_history_events CASCADE;
DROP TABLE IF EXISTS workflow_approval_requests CASCADE;
DROP TABLE IF EXISTS workflow_instances CASCADE;
DROP TABLE IF EXISTS approval_delegations CASCADE;
DROP TABLE IF EXISTS approval_authority_limits CASCADE;
DROP TABLE IF EXISTS workflow_versions CASCADE;
DROP TABLE IF EXISTS workflow_definitions CASCADE;

DELETE FROM role_permissions
WHERE permission_id IN (
  SELECT id FROM permissions WHERE module_slug = 'workflow'
);

DELETE FROM permissions
WHERE module_slug = 'workflow';
