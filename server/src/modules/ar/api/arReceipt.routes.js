'use strict';

const {
  allocateArReceiptSchema,
  arReceiptListQuerySchema,
  createArReceiptSchema,
  postArReceiptSchema,
  reverseArReceiptSchema,
  uuidParamSchema
} = require('@platform/shared');
const { sendCreated, sendPaginated, sendSuccess } = require('../../../api/responses/envelope');
const {
  authenticateRequest,
  resolveTenantContext,
  validateRequest
} = require('../../../middleware');
const arService = require('../application/ar.service');
const {
  ensurePool,
  extractExpectedVersion,
  extractIdempotencyKey,
  formatEtag,
  requestMeta,
  toPageArgs
} = require('./arRouteHelpers');

async function registerArReceiptRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });

  fastify.get(
    '/ar/receipts',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ query: arReceiptListQuerySchema })]
    },
    async (request, reply) => {
      const result = await arService.listReceipts({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/ar/receipts',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createArReceiptSchema })]
    },
    async (request, reply) => {
      const created = await arService.createReceipt({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: { ...request.body, idempotencyKey: extractIdempotencyKey(request) },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(created.version));
      return created.replayed
        ? sendSuccess(reply, request, created)
        : sendCreated(reply, request, created);
    }
  );

  fastify.get(
    '/ar/receipts/:id',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const receipt = await arService.getReceiptById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        receiptId: request.params.id
      });
      reply.header('ETag', formatEtag(receipt.version));
      return sendSuccess(reply, request, receipt);
    }
  );

  fastify.post(
    '/ar/receipts/:id/post',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: postArReceiptSchema })
      ]
    },
    async (request, reply) => {
      const posted = await arService.postReceipt({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        receiptId: request.params.id,
        payload: {
          ...request.body,
          expectedVersion: extractExpectedVersion(request),
          idempotencyKey: extractIdempotencyKey(request)
        },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(posted.version));
      return sendSuccess(reply, request, posted);
    }
  );

  fastify.post(
    '/ar/receipts/:id/allocate',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: allocateArReceiptSchema })
      ]
    },
    async (request, reply) => {
      const allocated = await arService.allocateReceipt({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        receiptId: request.params.id,
        payload: {
          ...request.body,
          expectedVersion: extractExpectedVersion(request),
          idempotencyKey: extractIdempotencyKey(request)
        },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(allocated.version));
      return sendSuccess(reply, request, allocated);
    }
  );

  fastify.post(
    '/ar/receipts/:id/reverse',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: reverseArReceiptSchema })
      ]
    },
    async (request, reply) => {
      const reversed = await arService.reverseReceipt({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        receiptId: request.params.id,
        payload: {
          ...request.body,
          expectedVersion: extractExpectedVersion(request)
        },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(reversed.version));
      return sendSuccess(reply, request, reversed);
    }
  );
}

module.exports = { registerArReceiptRoutes };
