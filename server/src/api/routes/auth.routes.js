'use strict';

const {
  registerAccountSchema,
  acceptInviteSchema,
  loginSchema,
  verifyEmailSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  changePasswordSchema,
  refreshSessionSchema,
  mfaCodeVerifySchema,
  mfaChallengeSchema,
  mfaDisableSchema,
  uuidParamSchema
} = require('@platform/shared');
const authService = require('../../auth');
const { ServiceUnavailableError } = require('../../utils/errors');
const { sendSuccess, sendCreated, sendAccepted } = require('../responses/envelope');
const {
  AUTH_COOKIES,
  authenticateRequest,
  setAuthCookies,
  clearAuthCookies,
  validateRequest,
  RATE_LIMIT_PRESETS
} = require('../../middleware');

function buildRequestMeta(request) {
  return {
    ip: request.ip || null,
    userAgent: request.headers['user-agent'] || null,
    requestId: request.id,
    correlationId: request.correlationId
  };
}

function ensurePool(pool) {
  if (!pool) {
    throw new ServiceUnavailableError('Authentication database is not configured.');
  }
  return pool;
}

/**
 * Registers REST authentication and account lifecycle routes under /api/v1/auth.
 * @param {import('fastify').FastifyInstance} fastify
 * @param {{ config: object, pool: import('pg').Pool | null, onAuthTokenIssued?: Function }} options
 */
async function registerAuthRoutes(fastify, options) {
  const { config, pool, onAuthTokenIssued } = options;
  const requireAuth = authenticateRequest({ pool, config });

  const strictRateLimitConfig = { rateLimit: RATE_LIMIT_PRESETS.AUTH_STRICT };

  fastify.post(
    '/auth/register',
    {
      config: strictRateLimitConfig,
      preHandler: validateRequest({ body: registerAccountSchema })
    },
    async (request, reply) => {
      const result = await authService.registerAccount({
        pool: ensurePool(pool),
        config,
        ...request.body,
        context: buildRequestMeta(request),
        onAuthTokenIssued
      });
      return sendCreated(reply, request, result);
    }
  );

  fastify.post(
    '/auth/verify-email',
    {
      config: strictRateLimitConfig,
      preHandler: validateRequest({ body: verifyEmailSchema })
    },
    async (request, reply) => {
      const result = await authService.verifyEmail({
        pool: ensurePool(pool),
        rawToken: request.body.token,
        context: buildRequestMeta(request)
      });
      return sendSuccess(reply, request, result);
    }
  );

  fastify.post(
    '/auth/accept-invite',
    {
      config: strictRateLimitConfig,
      preHandler: validateRequest({ body: acceptInviteSchema })
    },
    async (request, reply) => {
      const result = await authService.acceptInvitation({
        pool: ensurePool(pool),
        rawToken: request.body.token,
        password: request.body.password,
        fullName: request.body.fullName,
        context: buildRequestMeta(request)
      });
      return sendSuccess(reply, request, result);
    }
  );

  fastify.post(
    '/auth/login',
    {
      config: strictRateLimitConfig,
      preHandler: validateRequest({ body: loginSchema })
    },
    async (request, reply) => {
      const result = await authService.login({
        pool: ensurePool(pool),
        config,
        email: request.body.email,
        password: request.body.password,
        totpCode: request.body.totpCode,
        context: buildRequestMeta(request)
      });

      if (result.mfaRequired) {
        return sendAccepted(reply, request, {
          mfaRequired: true,
          mfaToken: result.mfaToken,
          expiresAt: result.expiresAt
        });
      }

      setAuthCookies(reply, config, {
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
        csrfToken: result.csrfToken
      });

      return sendSuccess(reply, request, {
        mfaRequired: false,
        user: result.user,
        session: result.session,
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
        csrfToken: result.csrfToken
      });
    }
  );

  fastify.post(
    '/auth/mfa/challenge',
    {
      config: strictRateLimitConfig,
      preHandler: validateRequest({ body: mfaChallengeSchema })
    },
    async (request, reply) => {
      const result = await authService.completeMfaChallenge({
        pool: ensurePool(pool),
        config,
        mfaToken: request.body.mfaToken,
        code: request.body.code,
        context: buildRequestMeta(request)
      });

      setAuthCookies(reply, config, {
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
        csrfToken: result.csrfToken
      });

      return sendSuccess(reply, request, {
        mfaRequired: false,
        user: result.user,
        session: result.session,
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
        csrfToken: result.csrfToken
      });
    }
  );

  fastify.post(
    '/auth/refresh',
    {
      config: strictRateLimitConfig,
      preHandler: validateRequest({ body: refreshSessionSchema })
    },
    async (request, reply) => {
      const rawRefreshToken =
        (request.cookies && request.cookies[AUTH_COOKIES.REFRESH_TOKEN]) ||
        (request.body && request.body.refreshToken);

      const result = await authService.refreshSession({
        pool: ensurePool(pool),
        config,
        rawRefreshToken,
        context: buildRequestMeta(request)
      });

      setAuthCookies(reply, config, {
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
        csrfToken: result.csrfToken
      });

      return sendSuccess(reply, request, {
        user: result.user,
        session: result.session,
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
        csrfToken: result.csrfToken
      });
    }
  );

  fastify.post(
    '/auth/password/forgot',
    {
      config: strictRateLimitConfig,
      preHandler: validateRequest({ body: forgotPasswordSchema })
    },
    async (request, reply) => {
      const result = await authService.requestPasswordReset({
        pool: ensurePool(pool),
        config,
        email: request.body.email,
        context: buildRequestMeta(request),
        onAuthTokenIssued
      });
      return sendSuccess(reply, request, result);
    }
  );

  fastify.post(
    '/auth/password/reset',
    {
      config: strictRateLimitConfig,
      preHandler: validateRequest({ body: resetPasswordSchema })
    },
    async (request, reply) => {
      const result = await authService.confirmPasswordReset({
        pool: ensurePool(pool),
        rawToken: request.body.token,
        newPassword: request.body.newPassword,
        context: buildRequestMeta(request)
      });
      clearAuthCookies(reply, config);
      return sendSuccess(reply, request, result);
    }
  );

  // Authenticated Account & Session Management Routes
  fastify.get('/auth/me', { preHandler: [requireAuth] }, async (request, reply) => {
    return sendSuccess(reply, request, {
      user: request.user,
      session: request.session
    });
  });

  fastify.post('/auth/logout', { preHandler: [requireAuth] }, async (request, reply) => {
    await authService.logoutSession({
      pool: ensurePool(pool),
      userId: request.user.id,
      sessionId: request.session.id,
      context: buildRequestMeta(request)
    });
    clearAuthCookies(reply, config);
    return sendSuccess(reply, request, { loggedOut: true });
  });

  fastify.get('/auth/sessions', { preHandler: [requireAuth] }, async (request, reply) => {
    const sessions = await authService.listSessions({
      pool: ensurePool(pool),
      userId: request.user.id,
      currentSessionId: request.session.id
    });
    return sendSuccess(reply, request, { sessions });
  });

  fastify.delete(
    '/auth/sessions/:id',
    { preHandler: [requireAuth, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const revoked = await authService.revokeOwnedSession({
        pool: ensurePool(pool),
        userId: request.user.id,
        targetSessionId: request.params.id,
        context: buildRequestMeta(request)
      });
      if (request.params.id === request.session.id) {
        clearAuthCookies(reply, config);
      }
      return sendSuccess(reply, request, { revoked: true, session: revoked });
    }
  );

  fastify.post(
    '/auth/password/change',
    { preHandler: [requireAuth, validateRequest({ body: changePasswordSchema })] },
    async (request, reply) => {
      const freshSession = await authService.changePassword({
        pool: ensurePool(pool),
        config,
        userId: request.user.id,
        currentPassword: request.body.currentPassword,
        newPassword: request.body.newPassword,
        context: buildRequestMeta(request)
      });

      setAuthCookies(reply, config, {
        accessToken: freshSession.accessToken,
        refreshToken: freshSession.refreshToken,
        csrfToken: freshSession.csrfToken
      });

      return sendSuccess(reply, request, {
        passwordChanged: true,
        user: freshSession.user,
        session: freshSession.session,
        accessToken: freshSession.accessToken,
        refreshToken: freshSession.refreshToken,
        csrfToken: freshSession.csrfToken
      });
    }
  );

  fastify.post('/auth/mfa/setup', { preHandler: [requireAuth] }, async (request, reply) => {
    const result = await authService.beginMfaSetup({
      pool: ensurePool(pool),
      config,
      userId: request.user.id
    });
    return sendSuccess(reply, request, result);
  });

  fastify.post(
    '/auth/mfa/enable',
    { preHandler: [requireAuth, validateRequest({ body: mfaCodeVerifySchema })] },
    async (request, reply) => {
      const result = await authService.enableMfa({
        pool: ensurePool(pool),
        config,
        userId: request.user.id,
        code: request.body.code,
        context: buildRequestMeta(request)
      });
      return sendSuccess(reply, request, result);
    }
  );

  fastify.post(
    '/auth/mfa/disable',
    { preHandler: [requireAuth, validateRequest({ body: mfaDisableSchema })] },
    async (request, reply) => {
      const result = await authService.disableMfa({
        pool: ensurePool(pool),
        config,
        userId: request.user.id,
        currentPassword: request.body.currentPassword,
        code: request.body.code,
        context: buildRequestMeta(request)
      });
      return sendSuccess(reply, request, result);
    }
  );
}

module.exports = { registerAuthRoutes };
