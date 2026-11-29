-- 0005_init_rbac_authorization.down.sql
-- Reverses Phase 09 RBAC, ABAC, and SoD tables cleanly.

DROP TABLE IF EXISTS sod_policies CASCADE;
DROP TABLE IF EXISTS user_role_assignments CASCADE;
DROP TABLE IF EXISTS role_permissions CASCADE;
DROP TABLE IF EXISTS roles CASCADE;

ALTER TABLE organization_memberships
  DROP COLUMN IF EXISTS permission_version;

DROP TABLE IF EXISTS permissions CASCADE;
