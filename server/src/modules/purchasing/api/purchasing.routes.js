'use strict';

const {
  cancelDocumentSchema,
  convertRequisitionToPoSchema,
  createGoodsReceiptSchema,
  createPurchaseOrderSchema,
  createPurchaseReturnSchema,
  createRequisitionSchema,
  decideDocumentSchema,
  postPurchaseReturnSchema,
  purchasingListQuerySchema,
  updateApHandoffStatusSchema,
  updatePurchaseOrderSchema,
  uuidParamSchema
} = require('@platform/shared');
const { sendCreated, sendPaginated, sendSuccess } = require('../../../api/responses/envelope');
const { parseIfMatchHeader, formatEtag } = require('../../../utils/concurrency');
const {
  authenticateRequest,
  resolveTenantContext,
  validateRequest
} = require('../../../middleware');
const { ServiceUnavailableError } = require('../../../utils/errors');
const purchasingService = require('../application/purchasing.service');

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
    throw new ServiceUnavailableError('Database pool is not configured for purchasing.');
  }
  return activePool;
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

/**
 * Registers Phase 23 Purchasing & Procurement APIs:
 * Requisitions, POs, Supplier Terms, Approvals, Partial/Discrepancy Goods Receipts,
 * Purchase Returns, Document History, Commitments & AP Handoffs.
 */
async function registerPurchasingRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });

  // 1. Purchase Requisitions
  fastify.get(
    '/purchasing/requisitions',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: purchasingListQuerySchema })
      ]
    },
    async (request, reply) => {
      const result = await purchasingService.listRequisitions({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, {
        items: result.items,
        page: result.meta.page,
        pageSize: result.meta.pageSize,
        total: result.meta.totalItems
      });
    }
  );

  fastify.post(
    '/purchasing/requisitions',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createRequisitionSchema })]
    },
    async (request, reply) => {
      const created = await purchasingService.createRequisition({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, created);
    }
  );

  fastify.get(
    '/purchasing/requisitions/:id',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const pr = await purchasingService.getRequisitionById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        requisitionId: request.params.id
      });
      reply.header('ETag', formatEtag(pr.version));
      return sendSuccess(reply, request, pr);
    }
  );

  fastify.post(
    '/purchasing/requisitions/:id/submit',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const updated = await purchasingService.submitRequisition({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        requisitionId: request.params.id,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/purchasing/requisitions/:id/decision',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: decideDocumentSchema })
      ]
    },
    async (request, reply) => {
      const updated = await purchasingService.decideRequisition({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        requisitionId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/purchasing/requisitions/:id/cancel',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: cancelDocumentSchema })
      ]
    },
    async (request, reply) => {
      const updated = await purchasingService.cancelRequisition({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        requisitionId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/purchasing/requisitions/:id/convert-to-po',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: convertRequisitionToPoSchema })
      ]
    },
    async (request, reply) => {
      const po = await purchasingService.convertRequisitionToPurchaseOrder({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        requisitionId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, po);
    }
  );

  // 2. Purchase Orders
  fastify.get(
    '/purchasing/purchase-orders',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: purchasingListQuerySchema })
      ]
    },
    async (request, reply) => {
      const result = await purchasingService.listPurchaseOrders({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, {
        items: result.items,
        page: result.meta.page,
        pageSize: result.meta.pageSize,
        total: result.meta.totalItems
      });
    }
  );

  fastify.post(
    '/purchasing/purchase-orders',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createPurchaseOrderSchema })]
    },
    async (request, reply) => {
      const po = await purchasingService.createPurchaseOrder({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(po.version));
      return sendCreated(reply, request, po);
    }
  );

  fastify.get(
    '/purchasing/purchase-orders/:id',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const po = await purchasingService.getPurchaseOrderById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        purchaseOrderId: request.params.id
      });
      reply.header('ETag', formatEtag(po.version));
      return sendSuccess(reply, request, po);
    }
  );

  fastify.patch(
    '/purchasing/purchase-orders/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: updatePurchaseOrderSchema })
      ]
    },
    async (request, reply) => {
      const ifMatchVer = request.headers['if-match']
        ? parseIfMatchHeader(request.headers['if-match'])
        : null;
      const updated = await purchasingService.updatePurchaseOrder({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        purchaseOrderId: request.params.id,
        payload: request.body,
        expectedVersion: ifMatchVer ?? request.body.expectedVersion,
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(updated.version));
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/purchasing/purchase-orders/:id/submit',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const updated = await purchasingService.submitPurchaseOrder({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        purchaseOrderId: request.params.id,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/purchasing/purchase-orders/:id/decision',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: decideDocumentSchema })
      ]
    },
    async (request, reply) => {
      const updated = await purchasingService.decidePurchaseOrder({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        purchaseOrderId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/purchasing/purchase-orders/:id/cancel',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: cancelDocumentSchema })
      ]
    },
    async (request, reply) => {
      const updated = await purchasingService.cancelPurchaseOrder({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        purchaseOrderId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/purchasing/purchase-orders/:id/close',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: cancelDocumentSchema })
      ]
    },
    async (request, reply) => {
      const updated = await purchasingService.closePurchaseOrder({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        purchaseOrderId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, updated);
    }
  );

  // 3. Goods Receipts
  fastify.get(
    '/purchasing/receipts',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: purchasingListQuerySchema })
      ]
    },
    async (request, reply) => {
      const result = await purchasingService.listGoodsReceipts({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, {
        items: result.items,
        page: result.meta.page,
        pageSize: result.meta.pageSize,
        total: result.meta.totalItems
      });
    }
  );

  fastify.get(
    '/purchasing/receipts/:id',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const grn = await purchasingService.getGoodsReceiptById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        receiptId: request.params.id
      });
      return sendSuccess(reply, request, grn);
    }
  );

  fastify.post(
    '/purchasing/purchase-orders/:id/receipts',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: createGoodsReceiptSchema })
      ]
    },
    async (request, reply) => {
      const res = await purchasingService.postGoodsReceipt({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        purchaseOrderId: request.params.id,
        payload: request.body,
        idempotencyKey: extractIdempotencyKey(request),
        context: requestMeta(request)
      });
      return res.replayed
        ? reply.status(res.status || 201).send({
            success: true,
            data: res.body,
            requestId: request.id
          })
        : sendCreated(reply, request, res.body);
    }
  );

  // 4. Purchase Returns
  fastify.get(
    '/purchasing/returns',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: purchasingListQuerySchema })
      ]
    },
    async (request, reply) => {
      const result = await purchasingService.listPurchaseReturns({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, {
        items: result.items,
        page: result.meta.page,
        pageSize: result.meta.pageSize,
        total: result.meta.totalItems
      });
    }
  );

  fastify.post(
    '/purchasing/returns',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: createPurchaseReturnSchema })
      ]
    },
    async (request, reply) => {
      const created = await purchasingService.createPurchaseReturn({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, created);
    }
  );

  fastify.get(
    '/purchasing/returns/:id',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const prt = await purchasingService.getPurchaseReturnById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        returnId: request.params.id
      });
      return sendSuccess(reply, request, prt);
    }
  );

  fastify.post(
    '/purchasing/returns/:id/submit',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const updated = await purchasingService.submitPurchaseReturn({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        returnId: request.params.id,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/purchasing/returns/:id/decision',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: decideDocumentSchema })
      ]
    },
    async (request, reply) => {
      const updated = await purchasingService.decidePurchaseReturn({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        returnId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/purchasing/returns/:id/post',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: postPurchaseReturnSchema })
      ]
    },
    async (request, reply) => {
      const res = await purchasingService.postPurchaseReturn({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        returnId: request.params.id,
        payload: request.body,
        idempotencyKey: extractIdempotencyKey(request),
        context: requestMeta(request)
      });
      return res.replayed
        ? reply.status(res.status || 201).send({
            success: true,
            data: res.body,
            requestId: request.id
          })
        : sendCreated(reply, request, res.body);
    }
  );

  // 5. Commitments & AP Handoff Contracts
  fastify.get(
    '/purchasing/commitments',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: purchasingListQuerySchema })
      ]
    },
    async (request, reply) => {
      const result = await purchasingService.listCommitments({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, {
        items: result.items,
        page: result.meta.page,
        pageSize: result.meta.pageSize,
        total: result.meta.totalItems
      });
    }
  );

  fastify.get(
    '/purchasing/ap-handoffs',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: purchasingListQuerySchema })
      ]
    },
    async (request, reply) => {
      const result = await purchasingService.listApHandoffs({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, {
        items: result.items,
        page: result.meta.page,
        pageSize: result.meta.pageSize,
        total: result.meta.totalItems
      });
    }
  );

  fastify.patch(
    '/purchasing/ap-handoffs/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: updateApHandoffStatusSchema })
      ]
    },
    async (request, reply) => {
      const updated = await purchasingService.updateApHandoffStatus({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        handoffId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, updated);
    }
  );
}

module.exports = {
  registerPurchasingRoutes
};
