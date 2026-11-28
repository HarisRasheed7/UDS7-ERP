-- 0003_init_auth_identity.down.sql
-- Reverses Phase 07 authentication tables in strict dependency order.

DROP TABLE IF EXISTS auth_security_events CASCADE;
DROP TABLE IF EXISTS user_mfa_methods CASCADE;
DROP TABLE IF EXISTS auth_tokens CASCADE;
DROP TABLE IF EXISTS user_sessions CASCADE;
DROP TABLE IF EXISTS users CASCADE;
