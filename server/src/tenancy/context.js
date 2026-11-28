'use strict';

const { ERROR_CODES } = require('@platform/shared');
const { UUID_RE } = require('../database');
const { ForbiddenError, ValidationError } = require('../utils/errors');

/**
 * Ensures tenantContext carries a valid organization UUID; fails closed otherwise.
 * @param {unknown} tenantOrId
 * @returns {string}
 */
function assertValidOrganizationId(tenantOrId) {
  const organizationId =
    typeof tenantOrId === 'string'
      ? tenantOrId
      : tenantOrId && typeof tenantOrId === 'object'
        ? tenantOrId.organizationId
        : null;

  if (typeof organizationId !== 'string' || !UUID_RE.test(organizationId)) {
    throw new ForbiddenError('Valid server-verified organization context is required.');
  }
  return organizationId;
}

/**
 * Constructs an immutable, server-verified tenantContext object propagated across
 * HTTP requests, application services, repositories, jobs, files, caches, search, and exports.
 *
 * @param {{
 *   organizationId: string,
 *   userId?: string | null,
 *   sessionId?: string | null,
 *   membershipId?: string | null,
 *   isOwner?: boolean,
 *   actorType?: 'USER' | 'SYSTEM_JOB' | 'INTEGRATION_WEBHOOK' | 'AI_TOOL',
 *   requestId?: string | null,
 *   correlationId?: string | null,
 *   companyId?: string | null,
 *   branchId?: string | null,
 *   defaultCurrency?: string,
 *   timezone?: string,
 *   locale?: string
 * }} input
 */
function createTenantContext(input) {
  const organizationId = assertValidOrganizationId(input && input.organizationId);

  return Object.freeze({
    organizationId,
    userId: input.userId || null,
    sessionId: input.sessionId || null,
    membershipId: input.membershipId || null,
    isOwner: Boolean(input.isOwner),
    actorType: input.actorType || 'USER',
    requestId: input.requestId || null,
    correlationId: input.correlationId || null,
    companyId: input.companyId || null,
    branchId: input.branchId || null,
    defaultCurrency: input.defaultCurrency || 'USD',
    timezone: input.timezone || 'UTC',
    locale: input.locale || 'en-US'
  });
}

/**
 * Builds a strictly tenant-isolated cache key (`org:<orgId>:...`).
 * Prevents cross-tenant key collision or bare unprefixed tenant cache writes.
 */
function buildOrgCacheKey(tenantContext, ...segments) {
  const organizationId = assertValidOrganizationId(tenantContext);
  if (!Array.isArray(segments) || segments.length === 0) {
    throw new ValidationError('At least one cache key segment is required.');
  }

  const cleanSegments = segments.map((seg) => {
    const str = String(seg || '').trim();
    if (!str || /[\r\n\s]/.test(str)) {
      throw new ValidationError('Cache key segment contains invalid characters.');
    }
    return str;
  });

  return `org:${organizationId}:${cleanSegments.join(':')}`;
}

/**
 * Builds an explicit non-tenant global platform cache key (`platform:...`).
 */
function buildPlatformCacheKey(...segments) {
  return `platform:${segments.map((s) => String(s).trim()).join(':')}`;
}

/**
 * Builds a partitioned storage key (`orgs/<orgId>/<module>/<entityId>/<filename>`)
 * blocking directory traversal and unauthorized cross-tenant path access.
 */
function buildOrgStoragePath(tenantContext, moduleSlug, entityId, filename) {
  const organizationId = assertValidOrganizationId(tenantContext);
  const parts = [moduleSlug, entityId, filename].map((part) => {
    const val = String(part || '').trim();
    if (
      !val ||
      val.includes('..') ||
      val.includes('/') ||
      val.includes('\\') ||
      val.includes('\0')
    ) {
      throw new ValidationError('Unsafe or empty path segment in tenant storage key.', [
        {
          field: 'storagePath',
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'Invalid path segment.'
        }
      ]);
    }
    return val;
  });

  return `orgs/${organizationId}/${parts.join('/')}`;
}

/**
 * Constructs a canonical outbox/background job envelope preserving tenant identity.
 */
function buildTenantJobEnvelope(
  tenantContext,
  { jobType, aggregateType, aggregateId, payload = {} }
) {
  const organizationId = assertValidOrganizationId(tenantContext);
  return Object.freeze({
    organizationId,
    companyId: tenantContext.companyId || null,
    branchId: tenantContext.branchId || null,
    actorUserId: tenantContext.userId || null,
    actorType: tenantContext.actorType || 'USER',
    correlationId: tenantContext.correlationId || null,
    requestId: tenantContext.requestId || null,
    jobType,
    aggregateType,
    aggregateId,
    payload
  });
}

module.exports = {
  assertValidOrganizationId,
  createTenantContext,
  buildOrgCacheKey,
  buildPlatformCacheKey,
  buildOrgStoragePath,
  buildTenantJobEnvelope
};
