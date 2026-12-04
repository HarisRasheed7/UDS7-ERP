'use strict';

const { z } = require('zod');
const {
  API_HEADERS,
  PERMISSIONS,
  allocateNumberSchema,
  rollbackConfigEntrySchema,
  toggleModuleSchema,
  upsertConfigEntrySchema,
  upsertFeatureFlagSchema,
  upsertNumberingSeriesSchema,
  uuidParamSchema
} = require('@platform/shared');
const { sendCreated, sendSuccess } = require('../../../api/responses/envelope');
const {
  authenticateRequest,
  createAuthorizationGuard,
  resolveTenantContext,
  validateRequest
} = require('../../../middleware');
const { ServiceUnavailableError } = require('../../../utils/errors');
const configService = require('../application/configuration.service');

const moduleKeyParamsSchema = z.object({
  moduleKey: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z][A-Z0-9_]{1,60}$/)
});

const flagKeyParamsSchema = z.object({
  flagKey: z
    .string()
    .trim()
    .regex(/^[a-z0-9_]+(\.[a-z0-9_-]+)+$/)
});

function requestMeta(request) {
  return {
    ip: request.ip || null,
    requestId: request.id,
    correlationId: request.correlationId
  };
}

function ensurePool(pool, request) {
  const activePool = pool ?? request?.serverDbPool;
  if (!activePool) {
    throw new ServiceUnavailableError('Database pool is not configured for configuration registry.');
  }
  return activePool;
}

async function registerConfigurationRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });
  const requirePermission = createAuthorizationGuard({ pool, tenantCache });

  // 1. Scoped Configuration Inspector, Mutations, Validation & Rollback
  fastify.get(
    '/configuration/inspect',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.SYSTEM_SETTINGS_VIEW)
      ]
    },
    async (request, reply) => {
      const data = await configService.inspectConfiguration({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        query: request.query
      });
      return sendSuccess(reply, request, data);
    }
  );

  fastify.post(
    '/configuration/entries',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.SYSTEM_SETTINGS_EDIT),
        validateRequest({ body: upsertConfigEntrySchema })
      ]
    },
    async (request, reply) => {
      const result = await configService.upsertConfigurationEntry({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache: tenantCache ?? request.tenantCache ?? null,
        payload: request.body,
        ifMatch: request.headers[API_HEADERS.IF_MATCH] || null,
        context: requestMeta(request)
      });

      if (result.dryRun) {
        return sendSuccess(reply, request, result);
      }

      reply.header(API_HEADERS.ETAG, result.etag);
      const status = result.entry.version === 1 ? 201 : 200;
      if (status === 201) {
        return sendCreated(reply, request, { entry: result.entry, revision: result.revision });
      }
      return sendSuccess(reply, request, { entry: result.entry, revision: result.revision });
    }
  );

  fastify.get(
    '/configuration/entries/:id/revisions',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.SYSTEM_SETTINGS_VIEW),
        validateRequest({ params: uuidParamSchema })
      ]
    },
    async (request, reply) => {
      const result = await configService.listConfigurationRevisions({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        entryId: request.params.id
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendSuccess(reply, request, {
        entry: result.entry,
        revisions: result.revisions
      });
    }
  );

  fastify.post(
    '/configuration/entries/:id/rollback',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.SYSTEM_SETTINGS_ROLLBACK),
        validateRequest({ params: uuidParamSchema, body: rollbackConfigEntrySchema })
      ]
    },
    async (request, reply) => {
      const result = await configService.rollbackConfigurationEntry({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache: tenantCache ?? request.tenantCache ?? null,
        entryId: request.params.id,
        payload: request.body,
        ifMatch: request.headers[API_HEADERS.IF_MATCH],
        context: requestMeta(request)
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendSuccess(reply, request, { entry: result.entry, revision: result.revision });
    }
  );

  // 2. Module Registry & Dependency Checks
  fastify.get(
    '/configuration/modules',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.SYSTEM_SETTINGS_VIEW)
      ]
    },
    async (request, reply) => {
      const modules = await configService.listModules({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext
      });
      return sendSuccess(reply, request, { modules });
    }
  );

  fastify.put(
    '/configuration/modules/:moduleKey',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.SYSTEM_MODULES_MANAGE),
        validateRequest({ params: moduleKeyParamsSchema, body: toggleModuleSchema })
      ]
    },
    async (request, reply) => {
      const data = await configService.setModuleStatus({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache: tenantCache ?? request.tenantCache ?? null,
        moduleKey: request.params.moduleKey,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, data);
    }
  );

  // 3. Scoped Feature Flags
  fastify.get(
    '/configuration/feature-flags',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.SYSTEM_SETTINGS_VIEW)
      ]
    },
    async (request, reply) => {
      const featureFlags = await configService.listFeatureFlags({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        query: request.query
      });
      return sendSuccess(reply, request, { featureFlags });
    }
  );

  fastify.post(
    '/configuration/feature-flags',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.SYSTEM_FEATURES_MANAGE),
        validateRequest({ body: upsertFeatureFlagSchema })
      ]
    },
    async (request, reply) => {
      const featureFlag = await configService.upsertFeatureFlag({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache: tenantCache ?? request.tenantCache ?? null,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, { featureFlag });
    }
  );

  fastify.get(
    '/configuration/feature-flags/:flagKey/evaluate',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.SYSTEM_SETTINGS_VIEW),
        validateRequest({ params: flagKeyParamsSchema })
      ]
    },
    async (request, reply) => {
      const evaluation = await configService.evaluateFeatureFlag({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        flagKey: request.params.flagKey,
        context: {
          companyId: request.query?.companyId || request.tenantContext.companyId || null,
          branchId: request.query?.branchId || request.tenantContext.branchId || null,
          userId: request.query?.userId || request.tenantContext.userId || null
        }
      });
      return sendSuccess(reply, request, { evaluation });
    }
  );

  // 4. Scoped Numbering Series & Atomic Sequence Allocation
  fastify.get(
    '/configuration/numbering',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.SYSTEM_SETTINGS_VIEW)
      ]
    },
    async (request, reply) => {
      const series = await configService.listNumberingSeries({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext
      });
      return sendSuccess(reply, request, { series });
    }
  );

  fastify.post(
    '/configuration/numbering',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.SYSTEM_NUMBERING_MANAGE),
        validateRequest({ body: upsertNumberingSeriesSchema })
      ]
    },
    async (request, reply) => {
      const numberingSeries = await configService.upsertNumberingSeries({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache: tenantCache ?? request.tenantCache ?? null,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, { numberingSeries });
    }
  );

  fastify.post(
    '/configuration/numbering/allocate',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.SYSTEM_NUMBERING_MANAGE),
        validateRequest({ body: allocateNumberSchema })
      ]
    },
    async (request, reply) => {
      const allocation = await configService.allocateNextNumber({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache: tenantCache ?? request.tenantCache ?? null,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, { allocation });
    }
  );
}

module.exports = { registerConfigurationRoutes };
