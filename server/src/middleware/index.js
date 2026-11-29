'use strict';

const {
  SAFE_TRACE_ID_RE,
  sanitizeTraceId,
  getLogRedactionPaths,
  registerRequestContext
} = require('./requestContext');
const { formatZodIssues, validateRequest } = require('./validation');
const { normalizeError, registerErrorHandling } = require('./errorHandler');
const { RATE_LIMIT_PRESETS, defaultAllowList, registerRateLimiting } = require('./rateLimit');
const {
  sortCanonicalValue,
  computeRequestHash,
  requireIdempotencyKey,
  executeIdempotent,
  sendIdempotentResponse
} = require('./idempotency');

const {
  AUTH_COOKIES,
  extractAccessCredential,
  verifyCsrfProtection,
  authenticateRequest,
  setAuthCookies,
  clearAuthCookies
} = require('./authentication');
const { resolveTenantContext, requireOrganizationOwner } = require('./tenantContext');
const { authorize, createAuthorizationGuard, assertMakerChecker } = require('./authorization');

module.exports = {
  AUTH_COOKIES,
  extractAccessCredential,
  verifyCsrfProtection,
  authenticateRequest,
  setAuthCookies,
  clearAuthCookies,
  resolveTenantContext,
  requireOrganizationOwner,
  authorize,
  createAuthorizationGuard,
  assertMakerChecker,
  SAFE_TRACE_ID_RE,
  sanitizeTraceId,
  getLogRedactionPaths,
  registerRequestContext,
  formatZodIssues,
  validateRequest,
  normalizeError,
  registerErrorHandling,
  RATE_LIMIT_PRESETS,
  defaultAllowList,
  registerRateLimiting,
  sortCanonicalValue,
  computeRequestHash,
  requireIdempotencyKey,
  executeIdempotent,
  sendIdempotentResponse
};
