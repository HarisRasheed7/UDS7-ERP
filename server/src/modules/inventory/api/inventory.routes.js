'use strict';

const {
  PERMISSIONS,
  createAdjustmentSchema,
  createInventoryPeriodLockSchema,
  createIssueSchema,
  createReceiptSchema,
  createReservationSchema,
  createTransferSchema,
  decideAdjustmentSchema,
  fulfillReservationSchema,
  inventoryBalanceQuerySchema,
  inventoryMovementQuerySchema,
  inventoryReservationQuerySchema,
  inventoryTransactionQuerySchema,
  releaseReservationSchema,
  reverseTransactionSchema,
  runReconciliationSchema,
  updatePeriodLockStatusSchema,
  upsertInventoryPolicySchema,
  uuidParamSchema
} = require('@platform/shared');
const { sendCreated, sendPaginated, sendSuccess } = require('../../../api/responses/envelope');
const {
  authenticateRequest,
  createAuthorizationGuard,
  resolveTenantContext,
  validateRequest
} = require('../../../middleware');
const { ServiceUnavailableError } = require('../../../utils/errors');
const inventoryService = require('../application/inventory.service');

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
    throw new ServiceUnavailableError('Database pool is not configured for inventory.');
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

function sendCollection(reply, request, result) {
  return sendPaginated(reply, request, {
    items: result.items || [],
    page: result.meta?.page || 1,
    pageSize: result.meta?.pageSize || 25,
    total: result.meta?.totalItems || 0
  });
}

function sendIdempotentCommandResult(reply, request, result) {
  if (result.replayed) {
    reply.header('X-Idempotent-Replayed', 'true');
    return sendSuccess(reply, request, result.body, 200);
  }
  return sendSuccess(reply, request, result.body, result.status || 201);
}

/**
 * Registers Phase 21 Inventory Transaction Engine APIs under `/api/v1/inventory`.
 */
async function registerInventoryRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;

  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });
  const requirePermission = createAuthorizationGuard({ pool, tenantCache });

  // 1. Read Stock Balances, Ledger Movements & Transactions
  fastify.get(
    '/inventory/balances',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.INVENTORY_STOCK_VIEW),
        validateRequest({ query: inventoryBalanceQuerySchema })
      ]
    },
    async (request, reply) => {
      const result = await inventoryService.listBalances({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendCollection(reply, request, result);
    }
  );

  fastify.get(
    '/inventory/movements',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.INVENTORY_STOCK_VIEW),
        validateRequest({ query: inventoryMovementQuerySchema })
      ]
    },
    async (request, reply) => {
      const result = await inventoryService.listMovements({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendCollection(reply, request, result);
    }
  );

  fastify.get(
    '/inventory/transactions',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.INVENTORY_STOCK_VIEW),
        validateRequest({ query: inventoryTransactionQuerySchema })
      ]
    },
    async (request, reply) => {
      const result = await inventoryService.listTransactions({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendCollection(reply, request, result);
    }
  );

  fastify.get(
    '/inventory/transactions/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.INVENTORY_STOCK_VIEW),
        validateRequest({ params: uuidParamSchema })
      ]
    },
    async (request, reply) => {
      const tx = await inventoryService.getTransactionById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        transactionId: request.params.id
      });
      return sendSuccess(reply, request, tx);
    }
  );

  // 2. Atomic Transaction Commands (Receipt, Issue, Transfer, Adjustment, Reversal)
  fastify.post(
    '/inventory/transactions/receipt',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.INVENTORY_TRANSACTIONS_RECEIVE),
        validateRequest({ body: createReceiptSchema })
      ]
    },
    async (request, reply) => {
      const result = await inventoryService.postReceipt({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        idempotencyKey: extractIdempotencyKey(request),
        context: requestMeta(request)
      });
      return sendIdempotentCommandResult(reply, request, result);
    }
  );

  fastify.post(
    '/inventory/transactions/issue',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.INVENTORY_TRANSACTIONS_ISSUE),
        validateRequest({ body: createIssueSchema })
      ]
    },
    async (request, reply) => {
      const result = await inventoryService.postIssue({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        idempotencyKey: extractIdempotencyKey(request),
        context: requestMeta(request)
      });
      return sendIdempotentCommandResult(reply, request, result);
    }
  );

  fastify.post(
    '/inventory/transactions/transfer',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.INVENTORY_TRANSACTIONS_TRANSFER),
        validateRequest({ body: createTransferSchema })
      ]
    },
    async (request, reply) => {
      const result = await inventoryService.postTransfer({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        idempotencyKey: extractIdempotencyKey(request),
        context: requestMeta(request)
      });
      return sendIdempotentCommandResult(reply, request, result);
    }
  );

  fastify.post(
    '/inventory/transactions/adjustment',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.INVENTORY_STOCK_ADJUST),
        validateRequest({ body: createAdjustmentSchema })
      ]
    },
    async (request, reply) => {
      const result = await inventoryService.createAdjustment({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        idempotencyKey: extractIdempotencyKey(request),
        context: requestMeta(request)
      });
      return sendIdempotentCommandResult(reply, request, result);
    }
  );

  fastify.post(
    '/inventory/transactions/:id/decision',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.INVENTORY_ADJUSTMENT_APPROVE),
        validateRequest({ params: uuidParamSchema, body: decideAdjustmentSchema })
      ]
    },
    async (request, reply) => {
      const updated = await inventoryService.decideAdjustment({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        transactionId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/inventory/transactions/:id/reverse',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.INVENTORY_TRANSACTIONS_REVERSE),
        validateRequest({ params: uuidParamSchema, body: reverseTransactionSchema })
      ]
    },
    async (request, reply) => {
      const result = await inventoryService.reverseTransaction({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        transactionId: request.params.id,
        payload: request.body,
        idempotencyKey: extractIdempotencyKey(request),
        context: requestMeta(request)
      });
      return sendIdempotentCommandResult(reply, request, result);
    }
  );

  // 3. Stock Reservations Lifecycle
  fastify.get(
    '/inventory/reservations',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.INVENTORY_STOCK_VIEW),
        validateRequest({ query: inventoryReservationQuerySchema })
      ]
    },
    async (request, reply) => {
      const result = await inventoryService.listReservations({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendCollection(reply, request, result);
    }
  );

  fastify.post(
    '/inventory/reservations',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.INVENTORY_RESERVATIONS_MANAGE),
        validateRequest({ body: createReservationSchema })
      ]
    },
    async (request, reply) => {
      const result = await inventoryService.createReservation({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        idempotencyKey: extractIdempotencyKey(request),
        context: requestMeta(request)
      });
      return sendIdempotentCommandResult(reply, request, result);
    }
  );

  fastify.post(
    '/inventory/reservations/:id/fulfill',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.INVENTORY_TRANSACTIONS_ISSUE),
        validateRequest({ params: uuidParamSchema, body: fulfillReservationSchema })
      ]
    },
    async (request, reply) => {
      const result = await inventoryService.fulfillReservation({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        reservationId: request.params.id,
        payload: request.body,
        idempotencyKey: extractIdempotencyKey(request),
        context: requestMeta(request)
      });
      return sendIdempotentCommandResult(reply, request, result);
    }
  );

  fastify.post(
    '/inventory/reservations/:id/release',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.INVENTORY_RESERVATIONS_MANAGE),
        validateRequest({ params: uuidParamSchema, body: releaseReservationSchema })
      ]
    },
    async (request, reply) => {
      const updated = await inventoryService.releaseReservation({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        reservationId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, updated);
    }
  );

  // 4. Negative Stock, Backdating, Period Locks & Policy Governance
  fastify.get(
    '/inventory/policies',
    {
      preHandler: [requireAuth, requireTenant, requirePermission(PERMISSIONS.INVENTORY_STOCK_VIEW)]
    },
    async (request, reply) => {
      const result = await inventoryService.inspectPolicies({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query || {}
      });
      return sendSuccess(reply, request, result);
    }
  );

  fastify.put(
    '/inventory/policies',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.INVENTORY_POLICIES_MANAGE),
        validateRequest({ body: upsertInventoryPolicySchema })
      ]
    },
    async (request, reply) => {
      const policy = await inventoryService.upsertPolicy({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, policy);
    }
  );

  fastify.post(
    '/inventory/period-locks',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.INVENTORY_POLICIES_MANAGE),
        validateRequest({ body: createInventoryPeriodLockSchema })
      ]
    },
    async (request, reply) => {
      const lock = await inventoryService.createPeriodLock({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, lock);
    }
  );

  fastify.patch(
    '/inventory/period-locks/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.INVENTORY_POLICIES_MANAGE),
        validateRequest({ params: uuidParamSchema, body: updatePeriodLockStatusSchema })
      ]
    },
    async (request, reply) => {
      const lock = await inventoryService.updatePeriodLockStatus({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        lockId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, lock);
    }
  );

  // 5. Stock Reconciliation & Audit Verification
  fastify.post(
    '/inventory/reconcile',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.INVENTORY_RECONCILE_EXECUTE),
        validateRequest({ body: runReconciliationSchema })
      ]
    },
    async (request, reply) => {
      const run = await inventoryService.reconcileInventory({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, run);
    }
  );

  fastify.get(
    '/inventory/reconcile/runs',
    {
      preHandler: [requireAuth, requireTenant, requirePermission(PERMISSIONS.INVENTORY_STOCK_VIEW)]
    },
    async (request, reply) => {
      const runs = await inventoryService.listReconciliationRuns({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache
      });
      return sendSuccess(reply, request, runs);
    }
  );
}

module.exports = { registerInventoryRoutes };
