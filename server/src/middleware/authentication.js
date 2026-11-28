'use strict';

const { ERROR_CODES, HTTP_STATUS, USER_STATUSES } = require('@platform/shared');
const { verifyAccessToken, hashOpaqueToken, timingSafeEqualHex } = require('../auth/crypto');
const { serializeUser } = require('../auth/serializer');
const { findSessionWithUserById } = require('../auth/repository');
const { AppError, AuthenticationError, ServiceUnavailableError } = require('../utils/errors');

const AUTH_COOKIES = Object.freeze({
  ACCESS_TOKEN: 'erp_access_token',
  REFRESH_TOKEN: 'erp_refresh_token',
  CSRF_TOKEN: 'erp_csrf_token'
});

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Extracts access JWT from Authorization Bearer header or HttpOnly session cookie.
 * @param {import('fastify').FastifyRequest} request
 * @returns {{ token: string, authMethod: 'bearer' | 'cookie' } | null}
 */
function extractAccessCredential(request) {
  const authHeader = request.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token.length > 0) {
      return { token, authMethod: 'bearer' };
    }
  }

  const cookieToken = request.cookies && request.cookies[AUTH_COOKIES.ACCESS_TOKEN];
  if (typeof cookieToken === 'string' && cookieToken.trim().length > 0) {
    return { token: cookieToken.trim(), authMethod: 'cookie' };
  }

  return null;
}

/**
 * Validates Origin/Referer allowlist and double-submit X-CSRF-Token on
 * cookie-authenticated mutating HTTP requests.
 *
 * @param {import('fastify').FastifyRequest} request
 * @param {object} config
 * @param {string} sessionCsrfHash
 */
function verifyCsrfProtection(request, config, sessionCsrfHash) {
  if (!STATE_CHANGING_METHODS.has(request.method)) {
    return;
  }

  const origin = request.headers.origin;
  if (origin && Array.isArray(config.corsOriginsList) && !config.corsOriginsList.includes(origin)) {
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.CSRF_VALIDATION_FAILED,
      message: 'Cross-origin request blocked by CSRF origin policy.'
    });
  }

  const headerCsrf = request.headers['x-csrf-token'];
  if (
    typeof headerCsrf !== 'string' ||
    !timingSafeEqualHex(hashOpaqueToken(headerCsrf.trim()), sessionCsrfHash)
  ) {
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.CSRF_VALIDATION_FAILED,
      message: 'Missing or invalid CSRF token for cookie-authenticated request.'
    });
  }
}

/**
 * Fastify preHandler enforcing authenticated, unrevoked, non-expired user sessions.
 * Strictly evaluates WHO the user is (authentication); route-level RBAC/tenant authorization
 * stays cleanly decoupled in Phase 08–09 middleware.
 *
 * @param {{ pool: import('pg').Pool | null, config: object }} options
 */
function authenticateRequest({ pool, config }) {
  return async function authenticationPreHandler(request) {
    if (!pool) {
      throw new ServiceUnavailableError('Authentication database is unavailable.');
    }

    const extracted = extractAccessCredential(request);
    if (!extracted) {
      throw new AuthenticationError('Authentication credentials are required.');
    }

    const claims = verifyAccessToken(extracted.token, config);
    const sessionUserRow = await findSessionWithUserById(pool, claims.sid);

    if (!sessionUserRow) {
      throw new AuthenticationError('Session is invalid or has ended.');
    }

    if (
      sessionUserRow.session_revoked_at !== null ||
      sessionUserRow.session_rotated_at !== null ||
      new Date(sessionUserRow.session_expires_at).getTime() <= Date.now()
    ) {
      throw new AuthenticationError('Session has expired or been revoked.');
    }

    if (Number(sessionUserRow.token_version) !== Number(claims.ver)) {
      throw new AuthenticationError('Session credentials are no longer valid.');
    }

    if (sessionUserRow.status !== USER_STATUSES.ACTIVE) {
      throw new AuthenticationError('User account is not active.');
    }

    if (extracted.authMethod === 'cookie') {
      verifyCsrfProtection(request, config, sessionUserRow.session_csrf_token_hash);
    }

    request.user = Object.freeze(serializeUser(sessionUserRow));
    request.session = Object.freeze({
      id: sessionUserRow.session_id,
      userId: sessionUserRow.session_user_id,
      activeOrganizationId: sessionUserRow.session_active_organization_id || null,
      expiresAt: sessionUserRow.session_expires_at,
      authMethod: extracted.authMethod
    });
  };
}

/**
 * Applies HttpOnly auth cookies and non-HttpOnly X-CSRF cookie metadata cleanly.
 */
function setAuthCookies(reply, config, { accessToken, refreshToken, csrfToken }) {
  const isSecure = config.NODE_ENV === 'production' || config.NODE_ENV === 'staging';

  reply.setCookie(AUTH_COOKIES.ACCESS_TOKEN, accessToken, {
    path: '/api/v1',
    httpOnly: true,
    secure: isSecure,
    sameSite: 'lax',
    maxAge: config.AUTH_ACCESS_TOKEN_TTL_SECONDS
  });

  reply.setCookie(AUTH_COOKIES.REFRESH_TOKEN, refreshToken, {
    path: '/api/v1/auth',
    httpOnly: true,
    secure: isSecure,
    sameSite: 'lax',
    maxAge: config.AUTH_REFRESH_TOKEN_TTL_SECONDS
  });

  reply.setCookie(AUTH_COOKIES.CSRF_TOKEN, csrfToken, {
    path: '/',
    httpOnly: false,
    secure: isSecure,
    sameSite: 'lax',
    maxAge: config.AUTH_REFRESH_TOKEN_TTL_SECONDS
  });
}

function clearAuthCookies(reply, config) {
  const isSecure = config.NODE_ENV === 'production' || config.NODE_ENV === 'staging';
  reply.clearCookie(AUTH_COOKIES.ACCESS_TOKEN, {
    path: '/api/v1',
    secure: isSecure,
    sameSite: 'lax'
  });
  reply.clearCookie(AUTH_COOKIES.REFRESH_TOKEN, {
    path: '/api/v1/auth',
    secure: isSecure,
    sameSite: 'lax'
  });
  reply.clearCookie(AUTH_COOKIES.CSRF_TOKEN, { path: '/', secure: isSecure, sameSite: 'lax' });
}

module.exports = {
  AUTH_COOKIES,
  extractAccessCredential,
  verifyCsrfProtection,
  authenticateRequest,
  setAuthCookies,
  clearAuthCookies
};
