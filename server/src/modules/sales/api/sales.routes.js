'use strict';

const {
  cancelSalesOrderSchema,
  confirmSalesOrderSchema,
  convertQuotationToOrderSchema,
  createSalesOrderSchema,
  createSalesQuotationSchema,
  salesListQuerySchema,
  salesOrderDecisionSchema,
  updateSalesOrderSchema,
  updateSalesQuotationStatusSchema,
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
const salesService = require('../application/sales.service');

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
    throw new ServiceUnavailableError('Database pool is not configured for sales.');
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

async function registerSalesRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });

  // 1. Sales Quotations
  fastify.get(
    '/sales/quotations',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ query: salesListQuerySchema })]
    },
    async (request, reply) => {
      const result = await salesService.listQuotations({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/sales/quotations',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createSalesQuotationSchema })]
    },
    async (request, reply) => {
      const created = await salesService.createQuotation({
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
    '/sales/quotations/:id',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const quotation = await salesService.getQuotationById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        quotationId: request.params.id
      });
      reply.header('ETag', formatEtag(quotation.version));
      return sendSuccess(reply, request, quotation);
    }
  );

  fastify.post(
    '/sales/quotations/:id/status',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: updateSalesQuotationStatusSchema })
      ]
    },
    async (request, reply) => {
      const updated = await salesService.updateQuotationStatus({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        quotationId: request.params.id,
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

  fastify.post(
    '/sales/quotations/:id/convert',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: convertQuotationToOrderSchema })
      ]
    },
    async (request, reply) => {
      const createdOrder = await salesService.convertQuotationToOrder({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        quotationId: request.params.id,
        payload: {
          ...request.body,
          expectedVersion: extractExpectedVersion(request)
        },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(createdOrder.version));
      return sendCreated(reply, request, createdOrder);
    }
  );

  // 2. Sales Orders
  fastify.get(
    '/sales/orders',
    { preHandler: [requireAuth, requireTenant, validateRequest({ query: salesListQuerySchema })] },
    async (request, reply) => {
      const result = await salesService.listSalesOrders({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/sales/orders',
    { preHandler: [requireAuth, requireTenant, validateRequest({ body: createSalesOrderSchema })] },
    async (request, reply) => {
      const created = await salesService.createSalesOrder({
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
    '/sales/orders/:id',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const order = await salesService.getSalesOrderById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        salesOrderId: request.params.id
      });
      reply.header('ETag', formatEtag(order.version));
      return sendSuccess(reply, request, order);
    }
  );

  fastify.patch(
    '/sales/orders/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: updateSalesOrderSchema })
      ]
    },
    async (request, reply) => {
      const updated = await salesService.updateSalesOrder({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        salesOrderId: request.params.id,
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

  fastify.post(
    '/sales/orders/:id/decision',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: salesOrderDecisionSchema })
      ]
    },
    async (request, reply) => {
      const updated = await salesService.decideSalesOrderApproval({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        salesOrderId: request.params.id,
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

  fastify.post(
    '/sales/orders/:id/confirm',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: confirmSalesOrderSchema })
      ]
    },
    async (request, reply) => {
      const confirmed = await salesService.confirmSalesOrder({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        salesOrderId: request.params.id,
        payload: {
          ...request.body,
          expectedVersion: extractExpectedVersion(request)
        },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(confirmed.version));
      return sendSuccess(reply, request, confirmed);
    }
  );

  fastify.post(
    '/sales/orders/:id/cancel',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: cancelSalesOrderSchema })
      ]
    },
    async (request, reply) => {
      const cancelled = await salesService.cancelSalesOrder({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        salesOrderId: request.params.id,
        payload: {
          ...request.body,
          expectedVersion: extractExpectedVersion(request)
        },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(cancelled.version));
      return sendSuccess(reply, request, cancelled);
    }
  );
}

module.exports = { registerSalesRoutes };
