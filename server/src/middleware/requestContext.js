'use strict';

const crypto = require('crypto');
const { API_HEADERS } = require('@platform/shared');

const SAFE_TRACE_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;

/**
 * Validates and sanitizes client-supplied Request/Correlation IDs to prevent
 * header injection and unbounded log payloads. Falls back to a server UUID.
 *
 * @param {unknown} rawValue
 * @param {'req' | 'corr'} prefix
 * @returns {string}
 */
function sanitizeTraceId(rawValue, prefix) {
  if (typeof rawValue === 'string') {
    const trimmed = rawValue.trim();
    if (SAFE_TRACE_ID_RE.test(trimmed)) {
      return trimmed;
    }
  }
  return `${prefix}_${crypto.randomUUID()}`;
}

/**
 * Central Pino log redaction configuration preventing leakage of credentials,
 * auth headers, tokens, or sensitive personal/payment fields.
 * @returns {string[]}
 */
function getLogRedactionPaths() {
  return [
    'req.headers.authorization',
    'req.headers.cookie',
    'req.headers["x-api-key"]',
    'req.headers["x-csrf-token"]',
    'res.headers["set-cookie"]',
    '*.password',
    '*.passwordHash',
    '*.currentPassword',
    '*.newPassword',
    '*.token',
    '*.accessToken',
    '*.refreshToken',
    '*.mfaToken',
    '*.totpCode',
    '*.totpSecret',
    '*.secret',
    '*.sessionSecret',
    '*.apiKey',
    '*.creditCard',
    '*.cardNumber',
    '*.cvv',
    '*.databaseUrl',
    '*.DATABASE_URL'
  ];
}

/**
 * Attaches sanitized X-Request-ID and X-Correlation-ID propagation and immutable
 * transport request metadata to every incoming Fastify request.
 *
 * Note: Any incoming X-Organization-Id header is recorded only as an unverified
 * hint until Phase 08 organization membership & status verification runs.
 *
 * @param {import('fastify').FastifyInstance} app
 */
function registerRequestContext(app) {
  app.addHook('onRequest', async (request, reply) => {
    const correlationId = sanitizeTraceId(request.headers[API_HEADERS.CORRELATION_ID], 'corr');
    const rawOrgHeader = request.headers[API_HEADERS.ORGANIZATION_ID];
    const requestedOrganizationId =
      typeof rawOrgHeader === 'string' && rawOrgHeader.trim().length > 0
        ? rawOrgHeader.trim()
        : null;

    request.correlationId = correlationId;
    request.requestContext = Object.freeze({
      requestId: request.id,
      correlationId,
      method: request.method,
      path: request.url,
      ip: request.ip,
      requestedOrganizationId
    });

    reply.header('X-Request-ID', request.id);
    reply.header('X-Correlation-ID', correlationId);
  });
}

module.exports = {
  SAFE_TRACE_ID_RE,
  sanitizeTraceId,
  getLogRedactionPaths,
  registerRequestContext
};
