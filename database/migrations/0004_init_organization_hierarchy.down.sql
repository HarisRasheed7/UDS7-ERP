-- 0004_init_organization_hierarchy.down.sql
-- Reverses Phase 08 organization hierarchy tables in strict dependency order.

DROP TABLE IF EXISTS organization_memberships CASCADE;
DROP TABLE IF EXISTS locations CASCADE;
DROP TABLE IF EXISTS departments CASCADE;
DROP TABLE IF EXISTS branches CASCADE;
DROP TABLE IF EXISTS companies CASCADE;
DROP TABLE IF EXISTS fiscal_years CASCADE;
DROP TABLE IF EXISTS organization_settings CASCADE;
