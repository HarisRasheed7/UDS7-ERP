-- 0003_init_auth_identity.sql
-- Phase 07 Authentication & Account Lifecycle: Platform Identity, Rotating Sessions,
-- Single-Use Cryptographic Auth Tokens, Encrypted TOTP/Recovery MFA, and Immutable Auth Events.

CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email VARCHAR(255) NOT NULL,
  full_name VARCHAR(200) NOT NULL,
  password_hash TEXT NOT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'PENDING_VERIFICATION'
    CHECK (status IN ('ACTIVE', 'PENDING_VERIFICATION', 'SUSPENDED', 'LOCKED', 'DISABLED', 'ARCHIVED')),
  email_verified_at TIMESTAMPTZ NULL,
  failed_login_attempts INTEGER NOT NULL DEFAULT 0 CHECK (failed_login_attempts >= 0),
  locked_until TIMESTAMPTZ NULL,
  mfa_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  token_version INTEGER NOT NULL DEFAULT 1 CHECK (token_version >= 1),
  password_changed_at TIMESTAMPTZ NULL,
  last_login_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX idx_users_email_lower
  ON users (LOWER(email));

CREATE INDEX idx_users_status
  ON users (status);

CREATE TRIGGER trg_users_updated_at
  BEFORE UPDATE ON users
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

GRANT SELECT, INSERT, UPDATE ON users TO erp_app_runtime;

-- ---------------------------------------------------------------------------

CREATE TABLE user_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  active_organization_id UUID NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  refresh_token_hash VARCHAR(64) NOT NULL UNIQUE,
  token_family_id UUID NOT NULL,
  parent_session_id UUID NULL REFERENCES user_sessions(id) ON DELETE RESTRICT,
  csrf_token_hash VARCHAR(64) NOT NULL,
  ip_address INET NULL,
  user_agent VARCHAR(512) NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  last_activity_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  rotated_at TIMESTAMPTZ NULL,
  revoked_at TIMESTAMPTZ NULL,
  revoked_reason VARCHAR(64) NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_user_sessions_user_active
  ON user_sessions (user_id, revoked_at, expires_at);

CREATE INDEX idx_user_sessions_family
  ON user_sessions (token_family_id);

GRANT SELECT, INSERT, UPDATE ON user_sessions TO erp_app_runtime;

-- ---------------------------------------------------------------------------

CREATE TABLE auth_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  token_type VARCHAR(32) NOT NULL
    CHECK (token_type IN ('EMAIL_VERIFICATION', 'PASSWORD_RESET', 'ACCOUNT_INVITATION', 'MFA_CHALLENGE')),
  token_hash VARCHAR(64) NOT NULL UNIQUE,
  metadata JSONB NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_auth_tokens_user_type
  ON auth_tokens (user_id, token_type, used_at);

CREATE INDEX idx_auth_tokens_expires
  ON auth_tokens (expires_at);

GRANT SELECT, INSERT, UPDATE ON auth_tokens TO erp_app_runtime;

-- ---------------------------------------------------------------------------

CREATE TABLE user_mfa_methods (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE RESTRICT,
  totp_secret_encrypted TEXT NOT NULL,
  recovery_codes_hashes JSONB NOT NULL DEFAULT '[]'::jsonb,
  verified_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_user_mfa_methods_updated_at
  BEFORE UPDATE ON user_mfa_methods
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

GRANT SELECT, INSERT, UPDATE ON user_mfa_methods TO erp_app_runtime;

-- ---------------------------------------------------------------------------

CREATE TABLE auth_security_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  email_masked VARCHAR(255) NULL,
  event_type VARCHAR(64) NOT NULL,
  outcome VARCHAR(32) NOT NULL CHECK (outcome IN ('SUCCESS', 'FAILURE', 'BLOCKED')),
  ip_address INET NULL,
  user_agent VARCHAR(512) NULL,
  request_id VARCHAR(128) NULL,
  correlation_id VARCHAR(128) NULL,
  details JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_auth_security_events_user_created
  ON auth_security_events (user_id, created_at DESC);

CREATE INDEX idx_auth_security_events_type_created
  ON auth_security_events (event_type, created_at DESC);

CREATE TRIGGER trg_auth_security_events_immutable
  BEFORE UPDATE OR DELETE ON auth_security_events
  FOR EACH ROW
  EXECUTE FUNCTION app.prevent_immutable_mutation();

GRANT SELECT, INSERT ON auth_security_events TO erp_app_runtime;
