'use strict';

/**
 * Serializes a persisted user row into safe public API fields.
 * Strictly strips password_hash, token_version, failed_login_attempts, and lockouts.
 *
 * @param {object | null} row
 * @returns {object | null}
 */
function serializeUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    fullName: row.full_name,
    status: row.status,
    emailVerified: Boolean(row.email_verified_at),
    mfaEnabled: Boolean(row.mfa_enabled),
    lastLoginAt: row.last_login_at || null,
    createdAt: row.created_at
  };
}

/**
 * Serializes a persisted user_sessions row without leaking refresh or CSRF hashes.
 *
 * @param {object} row
 * @param {string} [currentSessionId]
 * @returns {object}
 */
function serializeSession(row, currentSessionId) {
  return {
    id: row.id,
    activeOrganizationId: row.active_organization_id || null,
    ipAddress: row.ip_address || null,
    userAgent: row.user_agent || null,
    expiresAt: row.expires_at,
    lastActivityAt: row.last_activity_at,
    createdAt: row.created_at,
    isCurrent: Boolean(currentSessionId && row.id === currentSessionId)
  };
}

module.exports = {
  serializeUser,
  serializeSession
};
