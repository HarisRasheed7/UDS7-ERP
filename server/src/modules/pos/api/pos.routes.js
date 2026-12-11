'use strict';

const {
  closePosSessionSchema,
  createPosCashMovementSchema,
  createPosRegisterSchema,
  openPosSessionSchema,
  posCatalogLookupQuerySchema,
  posListQuerySchema,
  reconcilePosSessionSchema,
  updatePosRegisterSchema,
  uuidParamSchema
} = require('@platform/shared');
const { sendCreated, sendPaginated, sendSuccess } = require('../../../api/responses/envelope');
const { formatEtag, parseIfMatchHeader } = require('../../../utils/concurrency');
const {
  authenticateRequest,
  resolveTenantContext,
  validateRequest
} = require('../../../middleware');
const { ServiceUnavailableError } = require('../../../utils/errors');
const posService = require('../application/pos.service');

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
    throw new ServiceUnavailableError('Database pool is not configured for POS.');
  }
  return activePool;
}

function extractExpectedVersion(request) {
  if (request.body && request.body.expectedVersion !== undefined) {
    return request.body.expectedVersion;
  }
  const ifMatch = request.headers && request.headers['if-match'];
  return ifMatch ? parseIfMatchHeader(ifMatch) : undefined;
}

function toPageArgs(result) {
  return {
    items: result.items,
    page: Math.floor(result.offset / result.limit) + 1,
    pageSize: result.limit,
    total: result.total
  };
}

async function registerPosRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });

  // 1. Registers & Product/Barcode Lookup
  fastify.get(
    '/pos/registers',
    { preHandler: [requireAuth, requireTenant, validateRequest({ query: posListQuerySchema })] },
    async (request, reply) => {
      const result = await posService.listRegisters({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/pos/registers',
    { preHandler: [requireAuth, requireTenant, validateRequest({ body: createPosRegisterSchema })] },
    async (request, reply) => {
      const created = await posService.createRegister({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(created.version));
      return sendCreated(reply, request, created);
    }
  );

  fastify.get(
    '/pos/registers/:id',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const reg = await posService.getRegisterById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        registerId: request.params.id
      });
      reply.header('ETag', formatEtag(reg.version));
      return sendSuccess(reply, request, reg);
    }
  );

  fastify.patch(
    '/pos/registers/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: updatePosRegisterSchema })
      ]
    },
    async (request, reply) => {
      const updated = await posService.updateRegister({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        registerId: request.params.id,
        payload: {
          ...request.body,
          expectedVersion: extractExpectedVersion(request)
        },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(updated.version));
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.get(
    '/pos/catalog/lookup',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: posCatalogLookupQuerySchema })
      ]
    },
    async (request, reply) => {
      const items = await posService.lookupCatalog({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendSuccess(reply, request, { items });
    }
  );

  // 2. Cashier Shift Sessions & Drawer Movements
  fastify.get(
    '/pos/sessions',
    { preHandler: [requireAuth, requireTenant, validateRequest({ query: posListQuerySchema })] },
    async (request, reply) => {
      const result = await posService.listSessions({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/pos/sessions',
    { preHandler: [requireAuth, requireTenant, validateRequest({ body: openPosSessionSchema })] },
    async (request, reply) => {
      const created = await posService.openSession({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(created.version));
      return sendCreated(reply, request, created);
    }
  );

  fastify.get(
    '/pos/sessions/:id',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const session = await posService.getSessionById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        sessionId: request.params.id
      });
      reply.header('ETag', formatEtag(session.version));
      return sendSuccess(reply, request, session);
    }
  );

  fastify.post(
    '/pos/sessions/:id/cash-movements',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: createPosCashMovementSchema })
      ]
    },
    async (request, reply) => {
      const updated = await posService.addCashMovement({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        sessionId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(updated.version));
      return sendCreated(reply, request, updated);
    }
  );

  fastify.post(
    '/pos/sessions/:id/close',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: closePosSessionSchema })
      ]
    },
    async (request, reply) => {
      const closed = await posService.closeSession({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        sessionId: request.params.id,
        payload: {
          ...request.body,
          expectedVersion: extractExpectedVersion(request)
        },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(closed.version));
      return sendSuccess(reply, request, closed);
    }
  );

  fastify.post(
    '/pos/sessions/:id/reconcile',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: reconcilePosSessionSchema })
      ]
    },
    async (request, reply) => {
      const reconciled = await posService.reconcileSession({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        sessionId: request.params.id,
        payload: {
          ...request.body,
          expectedVersion: extractExpectedVersion(request)
        },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(reconciled.version));
      return sendSuccess(reply, request, reconciled);
    }
  );
}

module.exports = { registerPosRoutes };
