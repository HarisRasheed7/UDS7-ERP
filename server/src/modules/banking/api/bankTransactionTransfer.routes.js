'use strict';

const {
  approvePostBankTransactionSchema,
  approvePostBankTransferSchema,
  bankTransactionListQuerySchema,
  createBankTransactionSchema,
  createBankTransferSchema,
  ingestProviderEventSchema,
  paginationQuerySchema,
  providerEventListQuerySchema,
  recoverProviderEventSchema,
  reverseBankTransactionSchema,
  reverseBankTransferSchema,
  uuidParamSchema
} = require('@platform/shared');
const { sendCreated, sendPaginated, sendSuccess } = require('../../../api/responses/envelope');
const {
  authenticateRequest,
  resolveTenantContext,
  validateRequest
} = require('../../../middleware');
const bankingService = require('../application/banking.service');
const {
  ensurePool,
  extractExpectedVersion,
  extractIdempotencyKey,
  formatEtag,
  requestMeta,
  toPageArgs
} = require('./bankingRouteHelpers');

async function registerBankTransactionTransferRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });

  fastify.get(
    '/banking/transactions',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: bankTransactionListQuerySchema })
      ]
    },
    async (request, reply) => {
      const result = await bankingService.listBankTransactions({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/banking/transactions',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: createBankTransactionSchema })
      ]
    },
    async (request, reply) => {
      const created = await bankingService.createBankTransaction({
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
    '/banking/transactions/:id',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const tx = await bankingService.getBankTransactionById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        txId: request.params.id
      });
      reply.header('ETag', formatEtag(tx.version));
      return sendSuccess(reply, request, tx);
    }
  );

  fastify.post(
    '/banking/transactions/:id/approve-post',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: approvePostBankTransactionSchema })
      ]
    },
    async (request, reply) => {
      const posted = await bankingService.approveAndPostBankTransaction({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        txId: request.params.id,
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
    '/banking/transactions/:id/reverse',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: reverseBankTransactionSchema })
      ]
    },
    async (request, reply) => {
      const reversed = await bankingService.reverseBankTransaction({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        txId: request.params.id,
        payload: { ...request.body, expectedVersion: extractExpectedVersion(request) },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(reversed.version));
      return sendSuccess(reply, request, reversed);
    }
  );

  fastify.get(
    '/banking/transfers',
    { preHandler: [requireAuth, requireTenant, validateRequest({ query: paginationQuerySchema })] },
    async (request, reply) => {
      const limit = Number(request.query.pageSize || 50);
      const offset = (Number(request.query.page || 1) - 1) * limit;
      const result = await bankingService.listBankTransfers({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: { limit, offset }
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/banking/transfers',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createBankTransferSchema })]
    },
    async (request, reply) => {
      const created = await bankingService.createBankTransfer({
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

  fastify.post(
    '/banking/transfers/:id/approve-post',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: approvePostBankTransferSchema })
      ]
    },
    async (request, reply) => {
      const posted = await bankingService.approveAndPostBankTransfer({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        transferId: request.params.id,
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
    '/banking/transfers/:id/reverse',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: reverseBankTransferSchema })
      ]
    },
    async (request, reply) => {
      const reversed = await bankingService.reverseBankTransfer({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        transferId: request.params.id,
        payload: { ...request.body, expectedVersion: extractExpectedVersion(request) },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(reversed.version));
      return sendSuccess(reply, request, reversed);
    }
  );

  fastify.get(
    '/banking/provider-events',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: providerEventListQuerySchema })
      ]
    },
    async (request, reply) => {
      const result = await bankingService.listProviderEvents({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/banking/provider-events',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: ingestProviderEventSchema })]
    },
    async (request, reply) => {
      const result = await bankingService.ingestProviderEvent({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: { ...request.body, idempotencyKey: extractIdempotencyKey(request) },
        context: requestMeta(request)
      });
      return result.replayed || result.processing_status === 'FAILED_RECOVERABLE'
        ? sendSuccess(reply, request, result)
        : sendCreated(reply, request, result);
    }
  );

  fastify.post(
    '/banking/provider-events/:id/recover',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: recoverProviderEventSchema })
      ]
    },
    async (request, reply) => {
      const result = await bankingService.recoverProviderEvent({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        eventId: request.params.id,
        payload: { ...request.body, expectedVersion: extractExpectedVersion(request) },
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, result);
    }
  );
}

module.exports = { registerBankTransactionTransferRoutes };
