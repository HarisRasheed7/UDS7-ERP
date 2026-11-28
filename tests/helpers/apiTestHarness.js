'use strict';

const assert = require('node:assert/strict');
const { loadServerConfig } = require('../../server/src/config/environment');
const { createServerApp } = require('../../server/src/app');

/**
 * Builds an isolated Fastify instance wired with full Phase 06 hardening,
 * validation, error envelopes, and optional v1 probe/feature routes.
 *
 * @param {{
 *   configOverrides?: Record<string, string | undefined>,
 *   dbPool?: import('pg').Pool | null,
 *   tenantCache?: object,
 *   onAuthTokenIssued?: Function,
 *   rateLimit?: boolean | object,
 *   checkDatabase?: Function,
 *   registerV1Routes?: (v1: import('fastify').FastifyInstance, ctx: { config: object }) => Promise<void> | void
 * }} [options]
 */
function createApiTestApp(options = {}) {
  const config = loadServerConfig({
    NODE_ENV: 'test',
    APP_PORT: '4000',
    ...(options.configOverrides || {})
  });

  return createServerApp({
    config,
    logger: false,
    dbPool: options.dbPool || null,
    tenantCache: options.tenantCache,
    onAuthTokenIssued: options.onAuthTokenIssued,
    rateLimit: options.rateLimit,
    checkDatabase: options.checkDatabase,
    registerV1Routes: options.registerV1Routes
  });
}

/**
 * Asserts standard request/correlation headers are present on every HTTP response.
 * @param {import('light-my-request').Response} response
 */
function assertTraceHeaders(response) {
  assert.ok(response.headers['x-request-id'], 'Expected X-Request-ID header');
  assert.ok(response.headers['x-correlation-id'], 'Expected X-Correlation-ID header');
}

/**
 * Asserts canonical error JSON envelope structure and status code.
 * @param {import('light-my-request').Response} response
 * @param {number} expectedStatus
 * @param {string} expectedCode
 */
function assertErrorContract(response, expectedStatus, expectedCode) {
  assert.equal(response.statusCode, expectedStatus);
  assertTraceHeaders(response);
  const body = response.json();
  assert.equal(body.success, false);
  assert.ok(body.error, 'Expected error object in envelope');
  assert.equal(body.error.code, expectedCode);
  assert.equal(typeof body.error.message, 'string');
  assert.equal(Array.isArray(body.error.details), true);
  assert.equal(body.requestId, response.headers['x-request-id']);
  return body;
}

module.exports = {
  createApiTestApp,
  assertTraceHeaders,
  assertErrorContract
};
