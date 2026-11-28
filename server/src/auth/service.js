'use strict';

const crypto = require('crypto');
const { ERROR_CODES, HTTP_STATUS, USER_STATUSES } = require('@platform/shared');
const { withTransaction } = require('../database');
const {
  AppError,
  ValidationError,
  AuthenticationError,
  ForbiddenError,
  NotFoundError,
  ConflictError,
  BusinessRuleError
} = require('../utils/errors');
const {
  hashPassword,
  verifyPassword,
  generateOpaqueToken,
  hashOpaqueToken,
  timingSafeEqualHex,
  encryptSecret,
  decryptSecret,
  signAccessToken,
  maskEmail
} = require('./crypto');
const {
  generateTotpSecret,
  buildOtpAuthUri,
  verifyTotpCode,
  normalizeRecoveryCode,
  generateRecoveryCodes
} = require('./totp');
const { serializeUser, serializeSession } = require('./serializer');
const repo = require('./repository');

function futureDateFromSeconds(seconds) {
  return new Date(Date.now() + seconds * 1000);
}

function buildSecurityMeta(context = {}, extra = {}) {
  return {
    ipAddress: context.ip || null,
    userAgent: context.userAgent || null,
    requestId: context.requestId || null,
    correlationId: context.correlationId || null,
    ...extra
  };
}

/**
 * Issues a new session row inside an active DB transaction alongside a short-lived
 * JWT access token, opaque refresh secret, and session-bound CSRF token.
 */
async function issueSessionInTx(
  client,
  { user, activeOrganizationId = null, parentSessionId = null, tokenFamilyId, config, context }
) {
  const { rawToken: refreshToken, tokenHash: refreshTokenHash } = generateOpaqueToken(32);
  const { rawToken: csrfToken, tokenHash: csrfTokenHash } = generateOpaqueToken(24);
  const expiresAt = futureDateFromSeconds(config.AUTH_REFRESH_TOKEN_TTL_SECONDS);

  const session = await repo.createSession(client, {
    userId: user.id,
    activeOrganizationId,
    refreshTokenHash,
    tokenFamilyId: tokenFamilyId || crypto.randomUUID(),
    parentSessionId,
    csrfTokenHash,
    ipAddress: context && context.ip,
    userAgent: context && context.userAgent,
    expiresAt
  });

  const accessToken = signAccessToken(
    {
      userId: user.id,
      sessionId: session.id,
      tokenVersion: user.token_version,
      organizationId: activeOrganizationId
    },
    config
  );

  return {
    accessToken,
    refreshToken,
    csrfToken,
    expiresAt: session.expires_at,
    session: serializeSession(session, session.id),
    user: serializeUser(user)
  };
}

/**
 * Verifies a TOTP authenticator code or single-use recovery code against persisted MFA settings.
 */
async function verifyMfaCredentialInTx(client, { userId, code, config }) {
  const mfaRow = await repo.findMfaMethodByUserId(client, userId);
  if (!mfaRow || !mfaRow.verified_at || !mfaRow.totp_secret_encrypted) {
    return { verified: false, method: null };
  }

  const secret = decryptSecret(mfaRow.totp_secret_encrypted, config.SESSION_SECRET);
  if (verifyTotpCode(secret, code)) {
    return { verified: true, method: 'totp' };
  }

  const normalizedCandidate = normalizeRecoveryCode(code);
  const candidateHash = hashOpaqueToken(normalizedCandidate);
  const hashes = Array.isArray(mfaRow.recovery_codes_hashes) ? mfaRow.recovery_codes_hashes : [];
  const matchIdx = hashes.findIndex((storedHash) => timingSafeEqualHex(storedHash, candidateHash));

  if (matchIdx !== -1) {
    const remaining = hashes.filter((_, idx) => idx !== matchIdx);
    await repo.updateMfaRecoveryHashes(client, userId, remaining);
    return { verified: true, method: 'recovery_code' };
  }

  return { verified: false, method: null };
}

/**
 * Registers a new user identity using Argon2id and optionally issues an email verification token.
 */
async function registerAccount({
  pool,
  config,
  email,
  password,
  fullName,
  context = {},
  onAuthTokenIssued
}) {
  if (!config.AUTH_ALLOW_SELF_REGISTRATION) {
    throw new ForbiddenError('Self-registration is currently disabled.');
  }

  const normalizedEmail = email.trim().toLowerCase();
  const localPart = normalizedEmail.split('@')[0] || '';
  if (localPart.length >= 4 && password.toLowerCase().includes(localPart)) {
    throw new ValidationError('Password must not contain your email identifier.', [
      {
        field: 'password',
        code: 'WEAK_PASSWORD',
        message: 'Avoid including your email in password.'
      }
    ]);
  }

  const passwordHash = await hashPassword(password);
  const requiresVerification = Boolean(config.AUTH_REQUIRE_EMAIL_VERIFICATION);
  const initialStatus = requiresVerification
    ? USER_STATUSES.PENDING_VERIFICATION
    : USER_STATUSES.ACTIVE;

  const outcome = await withTransaction(pool, async (client) => {
    const existing = await repo.findUserByEmail(client, normalizedEmail);
    if (existing) {
      throw new ConflictError(
        'An account with this email address already exists.',
        ERROR_CODES.DUPLICATE_RESOURCE
      );
    }

    const user = await repo.createUser(client, {
      email: normalizedEmail,
      fullName: fullName.trim(),
      passwordHash,
      status: initialStatus,
      emailVerifiedAt: requiresVerification ? null : new Date()
    });

    let verificationToken = null;
    if (requiresVerification) {
      const generated = generateOpaqueToken(32);
      const expiresAt = futureDateFromSeconds(config.AUTH_EMAIL_VERIFY_TTL_SECONDS);
      await repo.insertAuthToken(client, {
        userId: user.id,
        tokenType: 'EMAIL_VERIFICATION',
        tokenHash: generated.tokenHash,
        expiresAt
      });
      verificationToken = { rawToken: generated.rawToken, expiresAt };
    }

    await repo.recordAuthSecurityEvent(client, {
      userId: user.id,
      emailMasked: maskEmail(normalizedEmail),
      eventType: 'USER_REGISTERED',
      outcome: 'SUCCESS',
      ...buildSecurityMeta(context, { details: { initialStatus } })
    });

    return { user, verificationToken };
  });

  if (outcome.verificationToken && typeof onAuthTokenIssued === 'function') {
    await onAuthTokenIssued({
      type: 'EMAIL_VERIFICATION',
      user: serializeUser(outcome.user),
      token: outcome.verificationToken.rawToken,
      expiresAt: outcome.verificationToken.expiresAt
    });
  }

  return {
    user: serializeUser(outcome.user),
    requiresEmailVerification: requiresVerification
  };
}

/**
 * Verifies a single-use cryptographic email verification token and activates the account.
 */
async function verifyEmail({ pool, rawToken, context = {} }) {
  const tokenHash = hashOpaqueToken(rawToken);

  const user = await withTransaction(pool, async (client) => {
    const consumed = await repo.consumeAuthToken(client, tokenHash, 'EMAIL_VERIFICATION');
    if (!consumed) {
      throw new AppError({
        statusCode: HTTP_STATUS.BAD_REQUEST,
        code: ERROR_CODES.INVALID_TOKEN,
        message: 'Verification token is invalid, expired, or already used.'
      });
    }

    const activated = await repo.activateVerifiedUser(client, consumed.user_id);
    if (!activated) {
      throw new BusinessRuleError('Account cannot be verified in its current state.');
    }

    await repo.recordAuthSecurityEvent(client, {
      userId: activated.id,
      emailMasked: maskEmail(activated.email),
      eventType: 'EMAIL_VERIFIED',
      outcome: 'SUCCESS',
      ...buildSecurityMeta(context)
    });

    return activated;
  });

  return { user: serializeUser(user) };
}

/**
 * Creates a pending invited user identity and issues a single-use invitation token.
 */
async function createInvitation({
  pool,
  email,
  fullName,
  expiresInSeconds = 259200,
  context = {},
  onAuthTokenIssued
}) {
  const normalizedEmail = email.trim().toLowerCase();
  // Unguessable random credential until invitee sets their own password
  const placeholderHash = await hashPassword(crypto.randomBytes(24).toString('base64url'));

  const outcome = await withTransaction(pool, async (client) => {
    const existing = await repo.findUserByEmail(client, normalizedEmail);
    if (existing) {
      throw new ConflictError(
        'An account with this email address already exists.',
        ERROR_CODES.DUPLICATE_RESOURCE
      );
    }

    const user = await repo.createUser(client, {
      email: normalizedEmail,
      fullName: fullName.trim(),
      passwordHash: placeholderHash,
      status: USER_STATUSES.PENDING_VERIFICATION,
      emailVerifiedAt: null
    });

    const generated = generateOpaqueToken(32);
    const expiresAt = futureDateFromSeconds(expiresInSeconds);
    await repo.insertAuthToken(client, {
      userId: user.id,
      tokenType: 'ACCOUNT_INVITATION',
      tokenHash: generated.tokenHash,
      expiresAt
    });

    await repo.recordAuthSecurityEvent(client, {
      userId: user.id,
      emailMasked: maskEmail(normalizedEmail),
      eventType: 'ACCOUNT_INVITED',
      outcome: 'SUCCESS',
      ...buildSecurityMeta(context)
    });

    return { user, rawToken: generated.rawToken, expiresAt };
  });

  if (typeof onAuthTokenIssued === 'function') {
    await onAuthTokenIssued({
      type: 'ACCOUNT_INVITATION',
      user: serializeUser(outcome.user),
      token: outcome.rawToken,
      expiresAt: outcome.expiresAt
    });
  }

  return { user: serializeUser(outcome.user), expiresAt: outcome.expiresAt };
}

/**
 * Completes account onboarding via single-use invitation token and sets the user's password.
 */
async function acceptInvitation({ pool, rawToken, password, fullName, context = {} }) {
  const tokenHash = hashOpaqueToken(rawToken);
  const passwordHash = await hashPassword(password);

  const user = await withTransaction(pool, async (client) => {
    const consumed = await repo.consumeAuthToken(client, tokenHash, 'ACCOUNT_INVITATION');
    if (!consumed) {
      throw new AppError({
        statusCode: HTTP_STATUS.BAD_REQUEST,
        code: ERROR_CODES.INVALID_TOKEN,
        message: 'Invitation token is invalid, expired, or already used.'
      });
    }

    const activated = await repo.activateInvitedUser(client, consumed.user_id, {
      passwordHash,
      fullName: fullName ? fullName.trim() : null
    });
    if (!activated) {
      throw new BusinessRuleError('Account invitation cannot be accepted in its current status.');
    }

    await repo.recordAuthSecurityEvent(client, {
      userId: activated.id,
      emailMasked: maskEmail(activated.email),
      eventType: 'INVITATION_ACCEPTED',
      outcome: 'SUCCESS',
      ...buildSecurityMeta(context)
    });

    return activated;
  });

  return { user: serializeUser(user) };
}

/**
 * Evaluates user credentials, account status, temporary brute-force lockouts,
 * optional MFA enforcement, and creates an isolated rotating session.
 */
async function login({ pool, config, email, password, totpCode, context = {} }) {
  const normalizedEmail = email.trim().toLowerCase();
  const user = await repo.findUserByEmail(pool, normalizedEmail);

  // Unknown email -> constant-cost dummy Argon2 check prevents timing enumeration
  if (!user) {
    await verifyPassword(null, password);
    await repo.recordAuthSecurityEvent(pool, {
      userId: null,
      emailMasked: maskEmail(normalizedEmail),
      eventType: 'LOGIN_FAILED',
      outcome: 'FAILURE',
      ...buildSecurityMeta(context, { details: { reason: 'INVALID_CREDENTIALS' } })
    });
    throw new AuthenticationError('Invalid email or password.');
  }

  // Enforce active temporary lockout prior to checking password again
  if (user.locked_until && new Date(user.locked_until).getTime() > Date.now()) {
    const retrySeconds = Math.max(
      1,
      Math.ceil((new Date(user.locked_until).getTime() - Date.now()) / 1000)
    );
    await repo.recordAuthSecurityEvent(pool, {
      userId: user.id,
      emailMasked: maskEmail(user.email),
      eventType: 'LOGIN_BLOCKED_LOCKED',
      outcome: 'BLOCKED',
      ...buildSecurityMeta(context, { details: { retrySeconds } })
    });
    throw new AppError({
      statusCode: HTTP_STATUS.TOO_MANY_REQUESTS,
      code: ERROR_CODES.ACCOUNT_LOCKED,
      message: 'Account is temporarily locked due to repeated failed login attempts.',
      headers: { 'Retry-After': String(retrySeconds) }
    });
  }

  const passwordValid = await verifyPassword(user.password_hash, password);
  if (!passwordValid) {
    const attemptState = await repo.recordFailedLoginAttempt(pool, user.id, {
      threshold: config.AUTH_LOCKOUT_THRESHOLD,
      lockoutSeconds: config.AUTH_LOCKOUT_DURATION_SECONDS
    });
    const isNowLocked = Boolean(
      attemptState &&
      attemptState.locked_until &&
      new Date(attemptState.locked_until).getTime() > Date.now()
    );

    await repo.recordAuthSecurityEvent(pool, {
      userId: user.id,
      emailMasked: maskEmail(user.email),
      eventType: isNowLocked ? 'ACCOUNT_LOCKED' : 'LOGIN_FAILED',
      outcome: isNowLocked ? 'BLOCKED' : 'FAILURE',
      ...buildSecurityMeta(context, {
        details: { failedAttempts: attemptState && attemptState.failed_login_attempts }
      })
    });
    throw new AuthenticationError('Invalid email or password.');
  }

  // Evaluate account lifecycle status ONLY after verifying valid credential ownership
  if (user.status === USER_STATUSES.PENDING_VERIFICATION) {
    await repo.recordAuthSecurityEvent(pool, {
      userId: user.id,
      emailMasked: maskEmail(user.email),
      eventType: 'LOGIN_BLOCKED_UNVERIFIED',
      outcome: 'BLOCKED',
      ...buildSecurityMeta(context)
    });
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.EMAIL_NOT_VERIFIED,
      message: 'Email address verification is required before signing in.'
    });
  }

  if (user.status === USER_STATUSES.LOCKED) {
    await repo.recordAuthSecurityEvent(pool, {
      userId: user.id,
      emailMasked: maskEmail(user.email),
      eventType: 'LOGIN_BLOCKED_ADMIN_LOCK',
      outcome: 'BLOCKED',
      ...buildSecurityMeta(context)
    });
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.ACCOUNT_LOCKED,
      message: 'Account is locked. Contact an administrator.'
    });
  }

  if (user.status !== USER_STATUSES.ACTIVE) {
    await repo.recordAuthSecurityEvent(pool, {
      userId: user.id,
      emailMasked: maskEmail(user.email),
      eventType: 'LOGIN_BLOCKED_STATUS',
      outcome: 'BLOCKED',
      ...buildSecurityMeta(context, { details: { status: user.status } })
    });
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.ACCOUNT_DISABLED,
      message: 'Account is disabled or unavailable.'
    });
  }

  // Enforce MFA when enabled on user profile
  if (user.mfa_enabled) {
    if (!totpCode) {
      const challenge = generateOpaqueToken(32);
      const expiresAt = futureDateFromSeconds(300);
      await withTransaction(pool, async (client) => {
        await repo.invalidateUnusedTokens(client, user.id, 'MFA_CHALLENGE');
        await repo.insertAuthToken(client, {
          userId: user.id,
          tokenType: 'MFA_CHALLENGE',
          tokenHash: challenge.tokenHash,
          expiresAt
        });
        await repo.recordAuthSecurityEvent(client, {
          userId: user.id,
          emailMasked: maskEmail(user.email),
          eventType: 'LOGIN_MFA_CHALLENGE_ISSUED',
          outcome: 'SUCCESS',
          ...buildSecurityMeta(context)
        });
      });

      return {
        mfaRequired: true,
        mfaToken: challenge.rawToken,
        expiresAt
      };
    }

    const mfaOutcome = await withTransaction(pool, async (client) => {
      const check = await verifyMfaCredentialInTx(client, {
        userId: user.id,
        code: totpCode,
        config
      });
      if (!check.verified) {
        return { verified: false };
      }
      const updatedUser = await repo.clearFailedLoginAndTouchLastLogin(client, user.id);
      const sessionBundle = await issueSessionInTx(client, { user: updatedUser, config, context });
      await repo.recordAuthSecurityEvent(client, {
        userId: user.id,
        emailMasked: maskEmail(user.email),
        eventType:
          check.method === 'recovery_code' ? 'LOGIN_MFA_RECOVERY_SUCCEEDED' : 'LOGIN_SUCCEEDED',
        outcome: 'SUCCESS',
        ...buildSecurityMeta(context, { details: { mfaMethod: check.method } })
      });
      return { verified: true, sessionBundle };
    });

    if (!mfaOutcome.verified) {
      await repo.recordFailedLoginAttempt(pool, user.id, {
        threshold: config.AUTH_LOCKOUT_THRESHOLD,
        lockoutSeconds: config.AUTH_LOCKOUT_DURATION_SECONDS
      });
      await repo.recordAuthSecurityEvent(pool, {
        userId: user.id,
        emailMasked: maskEmail(user.email),
        eventType: 'LOGIN_MFA_FAILED',
        outcome: 'FAILURE',
        ...buildSecurityMeta(context)
      });
      throw new AuthenticationError('Invalid MFA verification code.');
    }

    return {
      mfaRequired: false,
      ...mfaOutcome.sessionBundle
    };
  }

  const sessionBundle = await withTransaction(pool, async (client) => {
    const updatedUser = await repo.clearFailedLoginAndTouchLastLogin(client, user.id);
    const issued = await issueSessionInTx(client, { user: updatedUser, config, context });
    await repo.recordAuthSecurityEvent(client, {
      userId: user.id,
      emailMasked: maskEmail(user.email),
      eventType: 'LOGIN_SUCCEEDED',
      outcome: 'SUCCESS',
      ...buildSecurityMeta(context)
    });
    return issued;
  });

  return {
    mfaRequired: false,
    ...sessionBundle
  };
}

/**
 * Completes a two-step MFA challenge issued during login.
 */
async function completeMfaChallenge({ pool, config, mfaToken, code, context = {} }) {
  const tokenHash = hashOpaqueToken(mfaToken);

  const outcome = await withTransaction(pool, async (client) => {
    const challenge = await repo.consumeAuthToken(client, tokenHash, 'MFA_CHALLENGE');
    if (!challenge) {
      throw new AuthenticationError('MFA challenge token is invalid or expired.');
    }

    const user = await repo.findUserById(client, challenge.user_id);
    if (!user || user.status !== USER_STATUSES.ACTIVE) {
      throw new AuthenticationError('Account is unavailable.');
    }

    const check = await verifyMfaCredentialInTx(client, { userId: user.id, code, config });
    if (!check.verified) {
      return { verified: false, user };
    }

    const updatedUser = await repo.clearFailedLoginAndTouchLastLogin(client, user.id);
    const sessionBundle = await issueSessionInTx(client, { user: updatedUser, config, context });
    await repo.recordAuthSecurityEvent(client, {
      userId: user.id,
      emailMasked: maskEmail(user.email),
      eventType:
        check.method === 'recovery_code' ? 'LOGIN_MFA_RECOVERY_SUCCEEDED' : 'LOGIN_SUCCEEDED',
      outcome: 'SUCCESS',
      ...buildSecurityMeta(context, { details: { mfaMethod: check.method } })
    });
    return { verified: true, sessionBundle };
  });

  if (!outcome.verified) {
    await repo.recordFailedLoginAttempt(pool, outcome.user.id, {
      threshold: config.AUTH_LOCKOUT_THRESHOLD,
      lockoutSeconds: config.AUTH_LOCKOUT_DURATION_SECONDS
    });
    await repo.recordAuthSecurityEvent(pool, {
      userId: outcome.user.id,
      emailMasked: maskEmail(outcome.user.email),
      eventType: 'LOGIN_MFA_FAILED',
      outcome: 'FAILURE',
      ...buildSecurityMeta(context)
    });
    throw new AuthenticationError('Invalid MFA or recovery code.');
  }

  return outcome.sessionBundle;
}

/**
 * Rotates a refresh token within its token_family_id, automatically revoking the entire
 * token family if reuse of an already-rotated or revoked token is detected.
 */
async function refreshSession({ pool, config, rawRefreshToken, context = {} }) {
  if (!rawRefreshToken) {
    throw new AuthenticationError('Refresh token is missing.');
  }

  const refreshHash = hashOpaqueToken(rawRefreshToken);

  const result = await withTransaction(pool, async (client) => {
    const rowRes = await client.query(
      `SELECT
         s.*,
         u.email AS user_email,
         u.full_name AS user_full_name,
         u.status AS user_status,
         u.email_verified_at AS user_email_verified_at,
         u.mfa_enabled AS user_mfa_enabled,
         u.token_version AS user_token_version,
         u.last_login_at AS user_last_login_at,
         u.created_at AS user_created_at
       FROM user_sessions s
       INNER JOIN users u ON u.id = s.user_id
       WHERE s.refresh_token_hash = $1
       FOR UPDATE`,
      [refreshHash]
    );

    if (rowRes.rowCount === 0) {
      await repo.recordAuthSecurityEvent(client, {
        eventType: 'REFRESH_INVALID_TOKEN',
        outcome: 'FAILURE',
        ...buildSecurityMeta(context)
      });
      return { errorType: 'INVALID' };
    }

    const row = rowRes.rows[0];

    // Token reuse / theft detection -> permanently commit entire family revocation!
    if (row.rotated_at !== null || row.revoked_at !== null) {
      await repo.revokeSessionFamily(client, row.token_family_id, 'REFRESH_REPLAY_DETECTED');
      await repo.recordAuthSecurityEvent(client, {
        userId: row.user_id,
        emailMasked: maskEmail(row.user_email),
        eventType: 'REFRESH_REPLAY_DETECTED',
        outcome: 'BLOCKED',
        ...buildSecurityMeta(context, { details: { tokenFamilyId: row.token_family_id } })
      });
      return { errorType: 'REPLAY' };
    }

    if (new Date(row.expires_at).getTime() <= Date.now()) {
      await repo.revokeSessionById(client, row.id, row.user_id, 'SESSION_EXPIRED');
      await repo.recordAuthSecurityEvent(client, {
        userId: row.user_id,
        emailMasked: maskEmail(row.user_email),
        eventType: 'SESSION_EXPIRED',
        outcome: 'FAILURE',
        ...buildSecurityMeta(context)
      });
      return { errorType: 'EXPIRED' };
    }

    if (row.user_status !== USER_STATUSES.ACTIVE) {
      await repo.revokeSessionFamily(client, row.token_family_id, 'ACCOUNT_INACTIVE');
      return { errorType: 'INACTIVE' };
    }

    await repo.markSessionRotated(client, row.id);

    const userRow = {
      id: row.user_id,
      email: row.user_email,
      full_name: row.user_full_name,
      status: row.user_status,
      email_verified_at: row.user_email_verified_at,
      mfa_enabled: row.user_mfa_enabled,
      token_version: row.user_token_version,
      last_login_at: row.user_last_login_at,
      created_at: row.user_created_at
    };

    const issued = await issueSessionInTx(client, {
      user: userRow,
      activeOrganizationId: row.active_organization_id,
      parentSessionId: row.id,
      tokenFamilyId: row.token_family_id,
      config,
      context
    });

    await repo.recordAuthSecurityEvent(client, {
      userId: row.user_id,
      emailMasked: maskEmail(row.user_email),
      eventType: 'SESSION_REFRESHED',
      outcome: 'SUCCESS',
      ...buildSecurityMeta(context)
    });

    return { errorType: null, issued };
  });

  if (result.errorType === 'EXPIRED') {
    throw new AppError({
      statusCode: HTTP_STATUS.UNAUTHORIZED,
      code: ERROR_CODES.TOKEN_EXPIRED,
      message: 'Session has expired. Please sign in again.'
    });
  }

  if (result.errorType) {
    throw new AuthenticationError('Session refresh is invalid or has been revoked.');
  }

  return result.issued;
}

async function logoutSession({ pool, userId, sessionId, context = {} }) {
  await withTransaction(pool, async (client) => {
    await repo.revokeSessionById(client, sessionId, userId, 'USER_LOGOUT');
    await repo.recordAuthSecurityEvent(client, {
      userId,
      eventType: 'USER_LOGOUT',
      outcome: 'SUCCESS',
      ...buildSecurityMeta(context, { details: { sessionId } })
    });
  });
}

async function listSessions({ pool, userId, currentSessionId }) {
  const rows = await repo.listUserActiveSessions(pool, userId);
  return rows.map((row) => serializeSession(row, currentSessionId));
}

async function revokeOwnedSession({ pool, userId, targetSessionId, context = {} }) {
  const revoked = await withTransaction(pool, async (client) => {
    const row = await repo.revokeSessionById(
      client,
      targetSessionId,
      userId,
      'USER_REVOKED_SESSION'
    );
    if (!row) {
      throw new NotFoundError('Active session was not found.');
    }
    await repo.recordAuthSecurityEvent(client, {
      userId,
      eventType: 'SESSION_REVOKED',
      outcome: 'SUCCESS',
      ...buildSecurityMeta(context, { details: { targetSessionId } })
    });
    return row;
  });
  return serializeSession(revoked);
}

/**
 * Accepts password reset request without leaking whether an email exists.
 */
async function requestPasswordReset({ pool, config, email, context = {}, onAuthTokenIssued }) {
  const normalizedEmail = email.trim().toLowerCase();

  const issuedToken = await withTransaction(pool, async (client) => {
    const user = await repo.findUserByEmail(client, normalizedEmail);
    if (!user || user.status === USER_STATUSES.DISABLED || user.status === USER_STATUSES.ARCHIVED) {
      await repo.recordAuthSecurityEvent(client, {
        userId: user ? user.id : null,
        emailMasked: maskEmail(normalizedEmail),
        eventType: 'PASSWORD_RESET_REQUESTED_NOOP',
        outcome: 'SUCCESS',
        ...buildSecurityMeta(context)
      });
      return null;
    }

    await repo.invalidateUnusedTokens(client, user.id, 'PASSWORD_RESET');
    const generated = generateOpaqueToken(32);
    const expiresAt = futureDateFromSeconds(config.AUTH_PASSWORD_RESET_TTL_SECONDS);
    await repo.insertAuthToken(client, {
      userId: user.id,
      tokenType: 'PASSWORD_RESET',
      tokenHash: generated.tokenHash,
      expiresAt
    });

    await repo.recordAuthSecurityEvent(client, {
      userId: user.id,
      emailMasked: maskEmail(user.email),
      eventType: 'PASSWORD_RESET_REQUESTED',
      outcome: 'SUCCESS',
      ...buildSecurityMeta(context)
    });

    return { user: serializeUser(user), rawToken: generated.rawToken, expiresAt };
  });

  if (issuedToken && typeof onAuthTokenIssued === 'function') {
    await onAuthTokenIssued({
      type: 'PASSWORD_RESET',
      user: issuedToken.user,
      token: issuedToken.rawToken,
      expiresAt: issuedToken.expiresAt
    });
  }

  return {
    message: 'If an account matches that email, password reset instructions have been issued.'
  };
}

/**
 * Consumes a single-use password reset token, updates password, bumps token_version,
 * and revokes all active sessions.
 */
async function confirmPasswordReset({ pool, rawToken, newPassword, context = {} }) {
  const tokenHash = hashOpaqueToken(rawToken);
  const newPasswordHash = await hashPassword(newPassword);

  await withTransaction(pool, async (client) => {
    const consumed = await repo.consumeAuthToken(client, tokenHash, 'PASSWORD_RESET');
    if (!consumed) {
      throw new AppError({
        statusCode: HTTP_STATUS.BAD_REQUEST,
        code: ERROR_CODES.INVALID_TOKEN,
        message: 'Password reset token is invalid, expired, or already used.'
      });
    }

    const updated = await repo.updatePasswordAndBumpTokenVersion(
      client,
      consumed.user_id,
      newPasswordHash
    );
    await repo.revokeAllUserSessions(client, consumed.user_id, 'PASSWORD_RESET');

    await repo.recordAuthSecurityEvent(client, {
      userId: consumed.user_id,
      emailMasked: updated ? maskEmail(updated.email) : null,
      eventType: 'PASSWORD_RESET_COMPLETED',
      outcome: 'SUCCESS',
      ...buildSecurityMeta(context)
    });
  });

  return { reset: true };
}

/**
 * Step-up password change requiring valid current password; rotates credentials & sessions.
 */
async function changePassword({
  pool,
  config,
  userId,
  currentPassword,
  newPassword,
  context = {}
}) {
  if (currentPassword === newPassword) {
    throw new BusinessRuleError('New password must be different from current password.');
  }

  const user = await repo.findUserById(pool, userId);
  if (!user || !(await verifyPassword(user.password_hash, currentPassword))) {
    await repo.recordAuthSecurityEvent(pool, {
      userId,
      eventType: 'PASSWORD_CHANGE_FAILED',
      outcome: 'FAILURE',
      ...buildSecurityMeta(context)
    });
    throw new AuthenticationError('Current password is incorrect.');
  }

  const newPasswordHash = await hashPassword(newPassword);

  return withTransaction(pool, async (client) => {
    const updatedUser = await repo.updatePasswordAndBumpTokenVersion(
      client,
      userId,
      newPasswordHash
    );
    await repo.revokeAllUserSessions(client, userId, 'PASSWORD_CHANGED');
    const freshSession = await issueSessionInTx(client, { user: updatedUser, config, context });

    await repo.recordAuthSecurityEvent(client, {
      userId,
      emailMasked: maskEmail(updatedUser.email),
      eventType: 'PASSWORD_CHANGED',
      outcome: 'SUCCESS',
      ...buildSecurityMeta(context)
    });

    return freshSession;
  });
}

/**
 * Begins TOTP MFA setup by storing an encrypted TOTP secret prior to verification.
 */
async function beginMfaSetup({ pool, config, userId }) {
  const user = await repo.findUserById(pool, userId);
  if (!user) {
    throw new NotFoundError('User account not found.');
  }
  if (user.mfa_enabled) {
    throw new ConflictError('Multi-factor authentication is already enabled on this account.');
  }

  const secret = generateTotpSecret(20);
  const encryptedSecret = encryptSecret(secret, config.SESSION_SECRET);

  await repo.upsertMfaMethod(pool, {
    userId,
    totpSecretEncrypted: encryptedSecret,
    recoveryCodesHashes: []
  });

  return {
    secret,
    otpauthUri: buildOtpAuthUri({ secret, email: user.email })
  };
}

/**
 * Verifies the initial TOTP code, enables MFA on the account, and returns one-time recovery codes.
 */
async function enableMfa({ pool, config, userId, code, context = {} }) {
  const mfaRow = await repo.findMfaMethodByUserId(pool, userId);
  if (!mfaRow || !mfaRow.totp_secret_encrypted) {
    throw new BusinessRuleError('MFA setup has not been initialized.');
  }
  if (mfaRow.verified_at) {
    throw new ConflictError('Multi-factor authentication is already enabled on this account.');
  }

  const secret = decryptSecret(mfaRow.totp_secret_encrypted, config.SESSION_SECRET);
  if (!verifyTotpCode(secret, code)) {
    throw new ValidationError('Invalid TOTP verification code.', [
      {
        field: 'code',
        code: 'INVALID_MFA_CODE',
        message: 'Enter the current 6-digit authenticator code.'
      }
    ]);
  }

  const { plainCodes, hashedCodes } = generateRecoveryCodes(8);

  const user = await withTransaction(pool, async (client) => {
    await repo.markMfaVerified(client, userId, hashedCodes);
    const updatedUser = await repo.setUserMfaEnabled(client, userId, true);
    await repo.recordAuthSecurityEvent(client, {
      userId,
      emailMasked: maskEmail(updatedUser.email),
      eventType: 'MFA_ENABLED',
      outcome: 'SUCCESS',
      ...buildSecurityMeta(context)
    });
    return updatedUser;
  });

  return {
    user: serializeUser(user),
    recoveryCodes: plainCodes
  };
}

/**
 * Step-up MFA deactivation requiring BOTH valid current password AND active TOTP/recovery code.
 */
async function disableMfa({ pool, config, userId, currentPassword, code, context = {} }) {
  const user = await repo.findUserById(pool, userId);
  if (!user || !user.mfa_enabled) {
    throw new BusinessRuleError('Multi-factor authentication is not currently enabled.');
  }

  if (!(await verifyPassword(user.password_hash, currentPassword))) {
    throw new AuthenticationError('Current password is incorrect.');
  }

  const updated = await withTransaction(pool, async (client) => {
    const check = await verifyMfaCredentialInTx(client, { userId, code, config });
    if (!check.verified) {
      throw new AuthenticationError('Invalid MFA or recovery code.');
    }

    await repo.clearMfaMethod(client, userId);
    const savedUser = await repo.setUserMfaEnabled(client, userId, false);
    await repo.recordAuthSecurityEvent(client, {
      userId,
      emailMasked: maskEmail(savedUser.email),
      eventType: 'MFA_DISABLED',
      outcome: 'SUCCESS',
      ...buildSecurityMeta(context)
    });
    return savedUser;
  });

  return { user: serializeUser(updated) };
}

/**
 * Transitions user account lifecycle state and immediately revokes sessions when restricted.
 */
async function setAccountStatus({
  pool,
  userId,
  status,
  reason = 'ADMIN_STATUS_CHANGE',
  context = {}
}) {
  const validStatuses = new Set(Object.values(USER_STATUSES));
  if (!validStatuses.has(status)) {
    throw new ValidationError(`Unsupported account status "${status}".`);
  }

  const updated = await withTransaction(pool, async (client) => {
    const user = await repo.setUserAccountStatus(client, userId, status);
    if (!user) {
      throw new NotFoundError('User account not found.');
    }

    if (status !== USER_STATUSES.ACTIVE) {
      await repo.revokeAllUserSessions(client, userId, reason);
    }

    await repo.recordAuthSecurityEvent(client, {
      userId,
      emailMasked: maskEmail(user.email),
      eventType: 'ACCOUNT_STATUS_CHANGED',
      outcome: 'SUCCESS',
      ...buildSecurityMeta(context, { details: { status, reason } })
    });

    return user;
  });

  return serializeUser(updated);
}

module.exports = {
  registerAccount,
  verifyEmail,
  createInvitation,
  acceptInvitation,
  login,
  completeMfaChallenge,
  refreshSession,
  logoutSession,
  listSessions,
  revokeOwnedSession,
  requestPasswordReset,
  confirmPasswordReset,
  changePassword,
  beginMfaSetup,
  enableMfa,
  disableMfa,
  setAccountStatus
};
