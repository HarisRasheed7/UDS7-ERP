'use strict';

const {
  PERMISSIONS,
  auditLogQuerySchema,
  auditLogExportQuerySchema,
  updateAuditRetentionSchema
} = require('@platform/shared');
const auditService = require('../../audit');
const { ServiceUnavailableError } = require('../../utils/errors');
const { sendSuccess } = require('../responses/envelope');
const {
  authenticateRequest,
  resolveTenantContext,
  createAuthorizationGuard,
  validateRequest
} = require('../../middleware');

function requestMeta(request) {
  return {
    ip: request.ip || null,
    requestId: request.id,
    correlationId: request.correlationId
  };
}

function ensurePool(pool) {
  if (!pool) {
    throw new ServiceUnavailableError('Database pool is not configured for audit queries.');
  }
  return pool;
}

/**
 * Registers Phase 12 tenant-isolated, RBAC-guarded immutable audit query, export,
 * and retention configuration routes under /api/v1.
 */
async function registerAuditRoutes(fastify, options) {
  const { config, pool, tenantCache } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });
  const requirePermission = createAuthorizationGuard({ pool, tenantCache });

  fastify.get(
    '/audit-logs',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.AUDIT_LOGS_VIEW),
        validateRequest({ query: auditLogQuerySchema })
      ]
    },
    async (request, reply) => {
      const result = await auditService.listAuditLogs({
        pool: ensurePool(pool),
        tenantContext: request.tenantContext,
        query: request.query
      });
      return sendSuccess(reply, request, {
        auditLogs: result.auditLogs,
        pagination: result.pagination
      });
    }
  );

  fastify.get(
    '/audit-logs/export',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.AUDIT_LOGS_EXPORT),
        validateRequest({ query: auditLogExportQuerySchema })
      ]
    },
    async (request, reply) => {
      const exported = await auditService.exportAuditLogs({
        pool: ensurePool(pool),
        tenantContext: request.tenantContext,
        query: request.query,
        context: requestMeta(request)
      });

      if (exported.format === 'csv') {
        reply.header('Content-Type', exported.contentType);
        reply.header('Content-Disposition', `attachment; filename="${exported.filename}"`);
        return reply.code(200).send(exported.body);
      }

      return sendSuccess(reply, request, exported.snapshot);
    }
  );

  fastify.get(
    '/audit-logs/retention',
    {
      preHandler: [requireAuth, requireTenant, requirePermission(PERMISSIONS.AUDIT_LOGS_VIEW)]
    },
    async (request, reply) => {
      const policy = await auditService.getAuditRetention({
        pool: ensurePool(pool),
        tenantContext: request.tenantContext
      });
      return sendSuccess(reply, request, { policy });
    }
  );

  fastify.put(
    '/audit-logs/retention',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.ORGANIZATION_SETTINGS_MANAGE),
        validateRequest({ body: updateAuditRetentionSchema })
      ]
    },
    async (request, reply) => {
      const policy = await auditService.updateAuditRetention({
        pool: ensurePool(pool),
        tenantContext: request.tenantContext,
        patch: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, { policy });
    }
  );
}

module.exports = { registerAuditRoutes };
