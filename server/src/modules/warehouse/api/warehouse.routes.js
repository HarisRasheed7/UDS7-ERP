'use strict';

const {
  createWarehouseBinSchema,
  createWarehouseSchema,
  createWarehouseTransferSchema,
  decideWarehouseTransferSchema,
  dispatchWarehouseTransferSchema,
  executeWarehouseBinMoveSchema,
  pickSuggestionQuerySchema,
  receiveWarehouseTransferSchema,
  revokeWarehouseAccessSchema,
  traceabilityQuerySchema,
  updateLotQcStatusSchema,
  updateWarehouseBinSchema,
  updateWarehouseSchema,
  upsertLotSchema,
  upsertWarehouseAccessSchema,
  uuidParamSchema,
  warehousePickAndIssueSchema,
  warehouseQuerySchema,
  warehouseReceivePutawaySchema
} = require('@platform/shared');
const { sendCreated, sendPaginated, sendSuccess } = require('../../../api/responses/envelope');
const {
  authenticateRequest,
  resolveTenantContext,
  validateRequest
} = require('../../../middleware');
const { ServiceUnavailableError } = require('../../../utils/errors');
const warehouseService = require('../application/warehouse.service');
const { z } = require('zod');

const warehouseAndBinParamSchema = z.object({
  id: z.string().uuid(),
  binId: z.string().uuid()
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
    throw new ServiceUnavailableError('Database pool is not configured for warehouse.');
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
 * Registers Phase 22 Warehouse, Hierarchical Bins, Access Controls, Put-Away/Pick Tasks,
 * Controlled Inter-Warehouse Transfers, and Lot/Serial/Expiry Traceability APIs.
 */
async function registerWarehouseRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });

  // 1. Warehouse Catalog & Configuration
  fastify.get(
    '/warehouses',
    { preHandler: [requireAuth, requireTenant, validateRequest({ query: warehouseQuerySchema })] },
    async (request, reply) => {
      const result = await warehouseService.listWarehouses({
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
    '/warehouses',
    { preHandler: [requireAuth, requireTenant, validateRequest({ body: createWarehouseSchema })] },
    async (request, reply) => {
      const created = await warehouseService.createWarehouse({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, created);
    }
  );

  // Place literal traceability/transfer collection routes BEFORE /warehouses/:id
  fastify.get(
    '/warehouses/traceability',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ query: traceabilityQuerySchema })]
    },
    async (request, reply) => {
      const data = await warehouseService.getTraceabilityOverview({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendSuccess(reply, request, data);
    }
  );

  fastify.post(
    '/warehouses/lots',
    { preHandler: [requireAuth, requireTenant, validateRequest({ body: upsertLotSchema })] },
    async (request, reply) => {
      const lot = await warehouseService.upsertLot({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, lot);
    }
  );

  fastify.patch(
    '/warehouses/lots/:id/qc-status',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: updateLotQcStatusSchema })
      ]
    },
    async (request, reply) => {
      const updated = await warehouseService.updateLotQcStatus({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        lotId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.get(
    '/warehouses/transfers',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const result = await warehouseService.listWarehouseTransfers({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query || {}
      });
      return sendSuccess(reply, request, result);
    }
  );

  fastify.post(
    '/warehouses/transfers',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: createWarehouseTransferSchema })
      ]
    },
    async (request, reply) => {
      const created = await warehouseService.createWarehouseTransfer({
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
    '/warehouses/transfers/:id',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const trf = await warehouseService.getWarehouseTransferById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        transferId: request.params.id
      });
      return sendSuccess(reply, request, trf);
    }
  );

  fastify.post(
    '/warehouses/transfers/:id/decision',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: decideWarehouseTransferSchema })
      ]
    },
    async (request, reply) => {
      const updated = await warehouseService.decideWarehouseTransfer({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        transferId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/warehouses/transfers/:id/dispatch',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: dispatchWarehouseTransferSchema })
      ]
    },
    async (request, reply) => {
      const updated = await warehouseService.dispatchWarehouseTransfer({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        transferId: request.params.id,
        payload: request.body,
        idempotencyKey: extractIdempotencyKey(request),
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/warehouses/transfers/:id/receive',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: receiveWarehouseTransferSchema })
      ]
    },
    async (request, reply) => {
      const updated = await warehouseService.receiveWarehouseTransfer({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        transferId: request.params.id,
        payload: request.body,
        idempotencyKey: extractIdempotencyKey(request),
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, updated);
    }
  );

  // 2. Single Warehouse Detail, Bins, Access & Operations
  fastify.get(
    '/warehouses/:id',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const detail = await warehouseService.getWarehouseById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        warehouseId: request.params.id
      });
      return sendSuccess(reply, request, detail);
    }
  );

  fastify.patch(
    '/warehouses/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: updateWarehouseSchema })
      ]
    },
    async (request, reply) => {
      const updated = await warehouseService.updateWarehouse({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        warehouseId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.get(
    '/warehouses/:id/bins',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const result = await warehouseService.listBins({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        warehouseId: request.params.id
      });
      return sendSuccess(reply, request, result);
    }
  );

  fastify.post(
    '/warehouses/:id/bins',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: createWarehouseBinSchema })
      ]
    },
    async (request, reply) => {
      const created = await warehouseService.createBin({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        warehouseId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, created);
    }
  );

  fastify.patch(
    '/warehouses/:id/bins/:binId',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: warehouseAndBinParamSchema, body: updateWarehouseBinSchema })
      ]
    },
    async (request, reply) => {
      const updated = await warehouseService.updateBin({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        warehouseId: request.params.id,
        binId: request.params.binId,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.put(
    '/warehouses/:id/access',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: upsertWarehouseAccessSchema })
      ]
    },
    async (request, reply) => {
      const grant = await warehouseService.upsertAccessGrant({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        warehouseId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, grant);
    }
  );

  fastify.post(
    '/warehouses/:id/access/revoke',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: revokeWarehouseAccessSchema })
      ]
    },
    async (request, reply) => {
      const grant = await warehouseService.revokeAccessGrant({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        warehouseId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, grant);
    }
  );

  fastify.post(
    '/warehouses/:id/receive',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: warehouseReceivePutawaySchema })
      ]
    },
    async (request, reply) => {
      const result = await warehouseService.receiveIntoWarehouse({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        warehouseId: request.params.id,
        payload: request.body,
        idempotencyKey: extractIdempotencyKey(request),
        context: requestMeta(request)
      });
      if (result.replayed) {
        reply.header('X-Idempotent-Replayed', 'true');
        return sendSuccess(reply, request, result, 200);
      }
      return sendCreated(reply, request, result);
    }
  );

  fastify.post(
    '/warehouses/:id/operations',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: executeWarehouseBinMoveSchema })
      ]
    },
    async (request, reply) => {
      const task = await warehouseService.executeBinOperation({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        warehouseId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, task);
    }
  );

  fastify.post(
    '/warehouses/:id/pick-and-issue',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: warehousePickAndIssueSchema })
      ]
    },
    async (request, reply) => {
      const result = await warehouseService.pickAndIssueFromWarehouse({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        warehouseId: request.params.id,
        payload: request.body,
        idempotencyKey: extractIdempotencyKey(request),
        context: requestMeta(request)
      });
      if (result.replayed) {
        reply.header('X-Idempotent-Replayed', 'true');
        return sendSuccess(reply, request, result, 200);
      }
      return sendCreated(reply, request, result);
    }
  );

  fastify.get(
    '/warehouses/:id/pick-suggestions',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, query: pickSuggestionQuerySchema })
      ]
    },
    async (request, reply) => {
      const plan = await warehouseService.suggestPickAllocation({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        warehouseId: request.params.id,
        query: request.query
      });
      return sendSuccess(reply, request, plan);
    }
  );

  fastify.get(
    '/warehouses/:id/tasks',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const result = await warehouseService.listTasks({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        warehouseId: request.params.id
      });
      return sendSuccess(reply, request, result);
    }
  );

  fastify.get(
    '/warehouses/:id/reconcile',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const report = await warehouseService.reconcileWarehouseBins({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        warehouseId: request.params.id
      });
      return sendSuccess(reply, request, report);
    }
  );
}

module.exports = { registerWarehouseRoutes };
