'use strict';

/**
 * Parameterized PostgreSQL repository for platform identity, sessions,
 * cryptographic auth tokens, encrypted MFA secrets, and immutable security telemetry.
 */

async function findUserByEmail(db, email) {
  const res = await db.query('SELECT * FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1', [email]);
  return res.rows[0] || null;
}

async function findUserById(db, userId) {
  const res = await db.query('SELECT * FROM users WHERE id = $1 LIMIT 1', [userId]);
  return res.rows[0] || null;
}

async function createUser(db, { email, fullName, passwordHash, status, emailVerifiedAt = null }) {
  const res = await db.query(
    `INSERT INTO users (email, full_name, password_hash, status, email_verified_at)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING *`,
    [email, fullName, passwordHash, status, emailVerifiedAt]
  );
  return res.rows[0];
}

async function activateVerifiedUser(db, userId) {
  const res = await db.query(
    `UPDATE users
     SET status = 'ACTIVE',
         email_verified_at = COALESCE(email_verified_at, NOW()),
         version = version + 1
     WHERE id = $1
       AND status IN ('PENDING_VERIFICATION', 'ACTIVE')
     RETURNING *`,
    [userId]
  );
  return res.rows[0] || null;
}

async function activateInvitedUser(db, userId, { passwordHash, fullName }) {
  const res = await db.query(
    `UPDATE users
     SET password_hash = $2,
         full_name = COALESCE($3, full_name),
         status = 'ACTIVE',
         email_verified_at = COALESCE(email_verified_at, NOW()),
         password_changed_at = NOW(),
         token_version = token_version + 1,
         version = version + 1
     WHERE id = $1
       AND status IN ('PENDING_VERIFICATION', 'ACTIVE')
     RETURNING *`,
    [userId, passwordHash, fullName || null]
  );
  return res.rows[0] || null;
}

async function recordFailedLoginAttempt(db, userId, { threshold, lockoutSeconds }) {
  const res = await db.query(
    `UPDATE users
     SET failed_login_attempts = CASE
           WHEN locked_until IS NOT NULL AND locked_until <= NOW() THEN 1
           ELSE failed_login_attempts + 1
         END,
         locked_until = CASE
           WHEN (
             CASE
               WHEN locked_until IS NOT NULL AND locked_until <= NOW() THEN 1
               ELSE failed_login_attempts + 1
             END
           ) >= $2 THEN NOW() + ($3 * INTERVAL '1 second')
           ELSE locked_until
         END,
         version = version + 1
     WHERE id = $1
     RETURNING failed_login_attempts, locked_until`,
    [userId, threshold, lockoutSeconds]
  );
  return res.rows[0] || null;
}

async function clearFailedLoginAndTouchLastLogin(db, userId) {
  const res = await db.query(
    `UPDATE users
     SET failed_login_attempts = 0,
         locked_until = NULL,
         last_login_at = NOW(),
         version = version + 1
     WHERE id = $1
     RETURNING *`,
    [userId]
  );
  return res.rows[0] || null;
}

async function updatePasswordAndBumpTokenVersion(db, userId, newPasswordHash) {
  const res = await db.query(
    `UPDATE users
     SET password_hash = $2,
         password_changed_at = NOW(),
         failed_login_attempts = 0,
         locked_until = NULL,
         token_version = token_version + 1,
         version = version + 1
     WHERE id = $1
     RETURNING *`,
    [userId, newPasswordHash]
  );
  return res.rows[0] || null;
}

async function setUserAccountStatus(db, userId, status) {
  const res = await db.query(
    `UPDATE users
     SET status = $2,
         token_version = token_version + 1,
         version = version + 1
     WHERE id = $1
     RETURNING *`,
    [userId, status]
  );
  return res.rows[0] || null;
}

async function setUserMfaEnabled(db, userId, enabled) {
  const res = await db.query(
    `UPDATE users
     SET mfa_enabled = $2,
         version = version + 1
     WHERE id = $1
     RETURNING *`,
    [userId, enabled]
  );
  return res.rows[0] || null;
}

// ---------------------------------------------------------------------------

async function createSession(
  db,
  {
    userId,
    activeOrganizationId = null,
    refreshTokenHash,
    tokenFamilyId,
    parentSessionId = null,
    csrfTokenHash,
    ipAddress = null,
    userAgent = null,
    expiresAt
  }
) {
  const res = await db.query(
    `INSERT INTO user_sessions
       (user_id, active_organization_id, refresh_token_hash, token_family_id,
        parent_session_id, csrf_token_hash, ip_address, user_agent, expires_at)
     VALUES
       ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING *`,
    [
      userId,
      activeOrganizationId,
      refreshTokenHash,
      tokenFamilyId,
      parentSessionId,
      csrfTokenHash,
      ipAddress,
      userAgent ? String(userAgent).slice(0, 512) : null,
      expiresAt
    ]
  );
  return res.rows[0];
}

async function findSessionByRefreshHash(db, refreshTokenHash) {
  const res = await db.query('SELECT * FROM user_sessions WHERE refresh_token_hash = $1 LIMIT 1', [
    refreshTokenHash
  ]);
  return res.rows[0] || null;
}

async function findSessionWithUserById(db, sessionId) {
  const res = await db.query(
    `SELECT
       s.id AS session_id,
       s.user_id AS session_user_id,
       s.active_organization_id AS session_active_organization_id,
       s.csrf_token_hash AS session_csrf_token_hash,
       s.expires_at AS session_expires_at,
       s.rotated_at AS session_rotated_at,
       s.revoked_at AS session_revoked_at,
       u.*
     FROM user_sessions s
     INNER JOIN users u ON u.id = s.user_id
     WHERE s.id = $1
     LIMIT 1`,
    [sessionId]
  );
  return res.rows[0] || null;
}

async function listUserActiveSessions(db, userId) {
  const res = await db.query(
    `SELECT *
     FROM user_sessions
     WHERE user_id = $1
       AND revoked_at IS NULL
       AND rotated_at IS NULL
       AND expires_at > NOW()
     ORDER BY created_at DESC`,
    [userId]
  );
  return res.rows;
}

async function markSessionRotated(db, sessionId) {
  const res = await db.query(
    `UPDATE user_sessions
     SET rotated_at = NOW(),
         last_activity_at = NOW()
     WHERE id = $1
       AND rotated_at IS NULL
       AND revoked_at IS NULL
     RETURNING *`,
    [sessionId]
  );
  return res.rows[0] || null;
}

async function revokeSessionById(db, sessionId, userId, reason = 'USER_LOGOUT') {
  const res = await db.query(
    `UPDATE user_sessions
     SET revoked_at = COALESCE(revoked_at, NOW()),
         revoked_reason = COALESCE(revoked_reason, $3)
     WHERE id = $1
       AND user_id = $2
       AND revoked_at IS NULL
     RETURNING *`,
    [sessionId, userId, reason]
  );
  return res.rows[0] || null;
}

async function revokeSessionFamily(db, tokenFamilyId, reason = 'FAMILY_REVOKED') {
  const res = await db.query(
    `UPDATE user_sessions
     SET revoked_at = COALESCE(revoked_at, NOW()),
         revoked_reason = COALESCE(revoked_reason, $2)
     WHERE token_family_id = $1
       AND revoked_at IS NULL`,
    [tokenFamilyId, reason]
  );
  return res.rowCount;
}

async function revokeAllUserSessions(
  db,
  userId,
  reason = 'ALL_SESSIONS_REVOKED',
  excludeSessionId
) {
  const res = await db.query(
    `UPDATE user_sessions
     SET revoked_at = COALESCE(revoked_at, NOW()),
         revoked_reason = COALESCE(revoked_reason, $2)
     WHERE user_id = $1
       AND revoked_at IS NULL
       AND ($3::uuid IS NULL OR id <> $3)`,
    [userId, reason, excludeSessionId || null]
  );
  return res.rowCount;
}

// ---------------------------------------------------------------------------

async function invalidateUnusedTokens(db, userId, tokenType) {
  await db.query(
    `UPDATE auth_tokens
     SET used_at = NOW()
     WHERE user_id = $1
       AND token_type = $2
       AND used_at IS NULL`,
    [userId, tokenType]
  );
}

async function insertAuthToken(db, { userId, tokenType, tokenHash, expiresAt, metadata = null }) {
  const res = await db.query(
    `INSERT INTO auth_tokens (user_id, token_type, token_hash, expires_at, metadata)
     VALUES ($1, $2, $3, $4, $5::jsonb)
     RETURNING *`,
    [userId, tokenType, tokenHash, expiresAt, metadata ? JSON.stringify(metadata) : null]
  );
  return res.rows[0];
}

async function consumeAuthToken(db, tokenHash, tokenType) {
  const res = await db.query(
    `UPDATE auth_tokens
     SET used_at = NOW()
     WHERE token_hash = $1
       AND token_type = $2
       AND used_at IS NULL
       AND expires_at > NOW()
     RETURNING *`,
    [tokenHash, tokenType]
  );
  return res.rows[0] || null;
}

// ---------------------------------------------------------------------------

async function upsertMfaMethod(db, { userId, totpSecretEncrypted, recoveryCodesHashes }) {
  const res = await db.query(
    `INSERT INTO user_mfa_methods (user_id, totp_secret_encrypted, recovery_codes_hashes, verified_at)
     VALUES ($1, $2, $3::jsonb, NULL)
     ON CONFLICT (user_id)
     DO UPDATE SET
       totp_secret_encrypted = EXCLUDED.totp_secret_encrypted,
       recovery_codes_hashes = EXCLUDED.recovery_codes_hashes,
       verified_at = NULL
     RETURNING *`,
    [userId, totpSecretEncrypted, JSON.stringify(recoveryCodesHashes || [])]
  );
  return res.rows[0];
}

async function findMfaMethodByUserId(db, userId) {
  const res = await db.query('SELECT * FROM user_mfa_methods WHERE user_id = $1 LIMIT 1', [userId]);
  return res.rows[0] || null;
}

async function markMfaVerified(db, userId, recoveryCodesHashes) {
  const res = await db.query(
    `UPDATE user_mfa_methods
     SET verified_at = NOW(),
         recovery_codes_hashes = $2::jsonb
     WHERE user_id = $1
     RETURNING *`,
    [userId, JSON.stringify(recoveryCodesHashes || [])]
  );
  return res.rows[0] || null;
}

async function updateMfaRecoveryHashes(db, userId, remainingHashes) {
  const res = await db.query(
    `UPDATE user_mfa_methods
     SET recovery_codes_hashes = $2::jsonb
     WHERE user_id = $1
     RETURNING *`,
    [userId, JSON.stringify(remainingHashes)]
  );
  return res.rows[0] || null;
}

async function clearMfaMethod(db, userId) {
  await db.query(
    `UPDATE user_mfa_methods
     SET verified_at = NULL,
         recovery_codes_hashes = '[]'::jsonb
     WHERE user_id = $1`,
    [userId]
  );
}

// ---------------------------------------------------------------------------

async function recordAuthSecurityEvent(
  db,
  {
    userId = null,
    emailMasked = null,
    eventType,
    outcome,
    ipAddress = null,
    userAgent = null,
    requestId = null,
    correlationId = null,
    details = null
  }
) {
  const res = await db.query(
    `INSERT INTO auth_security_events
       (user_id, email_masked, event_type, outcome, ip_address, user_agent, request_id, correlation_id, details)
     VALUES
       ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
     RETURNING id`,
    [
      userId,
      emailMasked,
      eventType,
      outcome,
      ipAddress,
      userAgent ? String(userAgent).slice(0, 512) : null,
      requestId,
      correlationId,
      details ? JSON.stringify(details) : null
    ]
  );
  return res.rows[0];
}

module.exports = {
  findUserByEmail,
  findUserById,
  createUser,
  activateVerifiedUser,
  activateInvitedUser,
  recordFailedLoginAttempt,
  clearFailedLoginAndTouchLastLogin,
  updatePasswordAndBumpTokenVersion,
  setUserAccountStatus,
  setUserMfaEnabled,
  createSession,
  findSessionByRefreshHash,
  findSessionWithUserById,
  listUserActiveSessions,
  markSessionRotated,
  revokeSessionById,
  revokeSessionFamily,
  revokeAllUserSessions,
  invalidateUnusedTokens,
  insertAuthToken,
  consumeAuthToken,
  upsertMfaMethod,
  findMfaMethodByUserId,
  markMfaVerified,
  updateMfaRecoveryHashes,
  clearMfaMethod,
  recordAuthSecurityEvent
};
