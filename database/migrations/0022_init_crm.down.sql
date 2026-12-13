-- 0022_init_crm.down.sql
-- Cleanly rolls back Phase 28 CRM schema and permissions.

DROP TABLE IF EXISTS crm_audit_events CASCADE;
DROP FUNCTION IF EXISTS app.enforce_crm_event_immutability() CASCADE;
DROP TABLE IF EXISTS crm_segment_memberships CASCADE;
DROP TABLE IF EXISTS crm_segments CASCADE;
DROP TABLE IF EXISTS crm_activities CASCADE;
DROP TABLE IF EXISTS crm_opportunities CASCADE;
DROP TABLE IF EXISTS crm_contacts CASCADE;
DROP TABLE IF EXISTS crm_leads CASCADE;
DROP TABLE IF EXISTS crm_sequence_counters CASCADE;

DELETE FROM role_permissions
WHERE permission_id IN (
  SELECT id FROM permissions WHERE module_slug = 'crm'
);

DELETE FROM permissions WHERE module_slug = 'crm';
