'use strict';

const {
  closePosSessionSchema,
  createPosCashMovementSchema,
  createPosRegisterSchema,
  offlineSyncBatchSchema,
  openPosSessionSchema,
  posCatalogLookupQuerySchema,
  posCheckoutSchema,
  posListQuerySchema,
  reconcilePosSessionSchema,
  refundPosTransactionSchema,
  suspendPosCartSchema,
  updatePosRegisterSchema,
  uuidParamSchema,
  voidPosTransactionSchema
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
const { registerPosHardwareRoutes } = require('./posHardware.routes');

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

function extractIdempotencyKey(request) {
  const headerVal = request.headers && request.headers['idempotency-key'];
  if (typeof headerVal === 'string' && headerVal.trim()) {
    return headerVal.trim();
  }
  return request.body && request.body.idempotencyKey
    ? String(request.body.idempotencyKey).trim()
    : null;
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
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createPosRegisterSchema })]
    },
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

  // 3. Suspended / Held Carts
  fastify.get(
    '/pos/carts',
    { preHandler: [requireAuth, requireTenant, validateRequest({ query: posListQuerySchema })] },
    async (request, reply) => {
      const result = await posService.listCarts({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/pos/carts',
    { preHandler: [requireAuth, requireTenant, validateRequest({ body: suspendPosCartSchema })] },
    async (request, reply) => {
      const created = await posService.suspendCart({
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
    '/pos/carts/:id',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const cart = await posService.getCartById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        cartId: request.params.id
      });
      return sendSuccess(reply, request, cart);
    }
  );

  fastify.post(
    '/pos/carts/:id/abandon',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const abandoned = await posService.abandonCart({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        cartId: request.params.id,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, abandoned);
    }
  );

  // 4. POS Checkout, Offline Sync, Voids & Bounded Refunds
  fastify.get(
    '/pos/transactions',
    { preHandler: [requireAuth, requireTenant, validateRequest({ query: posListQuerySchema })] },
    async (request, reply) => {
      const result = await posService.listTransactions({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/pos/transactions/checkout',
    { preHandler: [requireAuth, requireTenant, validateRequest({ body: posCheckoutSchema })] },
    async (request, reply) => {
      const result = await posService.checkoutTransaction({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        idempotencyKey: extractIdempotencyKey(request),
        context: requestMeta(request)
      });
      const body = result.body || result;
      if (body.version) {
        reply.header('ETag', formatEtag(body.version));
      }
      if (result.status === 200) {
        return sendSuccess(reply, request, body);
      }
      return sendCreated(reply, request, body);
    }
  );

  fastify.post(
    '/pos/transactions/offline-sync',
    { preHandler: [requireAuth, requireTenant, validateRequest({ body: offlineSyncBatchSchema })] },
    async (request, reply) => {
      const report = await posService.syncOfflineBatch({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, report);
    }
  );

  fastify.get(
    '/pos/transactions/:id',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const tx = await posService.getTransactionById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        transactionId: request.params.id
      });
      reply.header('ETag', formatEtag(tx.version));
      return sendSuccess(reply, request, tx);
    }
  );

  fastify.post(
    '/pos/transactions/:id/void',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: voidPosTransactionSchema })
      ]
    },
    async (request, reply) => {
      const voided = await posService.voidTransaction({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        transactionId: request.params.id,
        payload: {
          ...request.body,
          expectedVersion: extractExpectedVersion(request)
        },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(voided.version));
      return sendSuccess(reply, request, voided);
    }
  );

  fastify.post(
    '/pos/transactions/:id/refund',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: refundPosTransactionSchema })
      ]
    },
    async (request, reply) => {
      const refunded = await posService.refundTransaction({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        transactionId: request.params.id,
        payload: {
          ...request.body,
          expectedVersion: extractExpectedVersion(request)
        },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(refunded.version));
      return sendCreated(reply, request, refunded);
    }
  );

  // 5. Financial Journal & Settlement Handoffs
  fastify.get(
    '/pos/financial-handoffs',
    { preHandler: [requireAuth, requireTenant, validateRequest({ query: posListQuerySchema })] },
    async (request, reply) => {
      const result = await posService.listFinancialHandoffs({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  await registerPosHardwareRoutes(fastify, options);
}

module.exports = { registerPosRoutes };
