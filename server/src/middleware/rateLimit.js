'use strict';

const rateLimit = require('@fastify/rate-limit');
const { RateLimitError } = require('../utils/errors');

const HEALTH_PROBE_PATHS = new Set([
  '/api/v1/health',
  '/api/v1/health/live',
  '/api/v1/health/ready'
]);

/**
 * Standard route-level rate limit presets aligned with docs/development/06-api-rules.md Sec 98.
 */
const RATE_LIMIT_PRESETS = Object.freeze({
  AUTH_STRICT: Object.freeze({ max: 10, timeWindow: 60000 }),
  SEARCH: Object.freeze({ max: 60, timeWindow: 60000 }),
  EXPORT: Object.freeze({ max: 20, timeWindow: 60000 }),
  DEFAULT: Object.freeze({ max: 120, timeWindow: 60000 })
});

/**
 * Exempts platform health probes from global API throttling so infrastructure checks remain reliable.
 * @param {import('fastify').FastifyRequest} req
 * @returns {boolean}
 */
function defaultAllowList(req) {
  const path = String(req.url || '').split('?')[0];
  return HEALTH_PROBE_PATHS.has(path);
}

/**
 * Registers Fastify rate limiting returning the standardized API error envelope (429 RATE_LIMIT_EXCEEDED).
 * Designed with store compatibility for Redis replacement in Phase 19.
 *
 * @param {import('fastify').FastifyInstance} app
 * @param {object} config
 * @param {boolean | object} [rateLimitOptions]
 */
function registerRateLimiting(app, config, rateLimitOptions = {}) {
  if (rateLimitOptions === false) {
    return;
  }

  const opts =
    typeof rateLimitOptions === 'object' && rateLimitOptions !== null ? rateLimitOptions : {};

  app.register(rateLimit, {
    global: true,
    max: opts.max ?? config.API_RATE_LIMIT_MAX ?? RATE_LIMIT_PRESETS.DEFAULT.max,
    timeWindow:
      opts.timeWindow ?? config.API_RATE_LIMIT_WINDOW_MS ?? RATE_LIMIT_PRESETS.DEFAULT.timeWindow,
    allowList: opts.allowList ?? defaultAllowList,
    keyGenerator:
      opts.keyGenerator ??
      ((req) => (req.user && req.user.id ? `user:${req.user.id}` : req.ip || '127.0.0.1')),
    errorResponseBuilder: (_req, context) => {
      const retryAfterSeconds = Math.max(1, Math.ceil((context.ttl || 60000) / 1000));
      return new RateLimitError('Rate limit exceeded. Please retry later.', retryAfterSeconds);
    }
  });
}

module.exports = {
  RATE_LIMIT_PRESETS,
  defaultAllowList,
  registerRateLimiting
};
