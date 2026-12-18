'use strict';

const {
  bankAccountListQuerySchema,
  createBankAccountSchema,
  createPaymentInstrumentSchema,
  paymentInstrumentListQuerySchema,
  transitionPaymentInstrumentSchema,
  updateBankAccountSchema,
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
  formatEtag,
  requestMeta,
  toPageArgs
} = require('./bankingRouteHelpers');

async function registerBankAccountInstrumentRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });

  fastify.get(
    '/banking/accounts',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: bankAccountListQuerySchema })
      ]
    },
    async (request, reply) => {
      const result = await bankingService.listBankAccounts({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/banking/accounts',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createBankAccountSchema })]
    },
    async (request, reply) => {
      const created = await bankingService.createBankAccount({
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
    '/banking/accounts/:id',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const account = await bankingService.getBankAccountById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        accountId: request.params.id
      });
      reply.header('ETag', formatEtag(account.version));
      return sendSuccess(reply, request, account);
    }
  );

  fastify.patch(
    '/banking/accounts/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: updateBankAccountSchema })
      ]
    },
    async (request, reply) => {
      const updated = await bankingService.updateBankAccount({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        accountId: request.params.id,
        payload: { ...request.body, expectedVersion: extractExpectedVersion(request) },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(updated.version));
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.get(
    '/banking/instruments',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: paymentInstrumentListQuerySchema })
      ]
    },
    async (request, reply) => {
      const result = await bankingService.listPaymentInstruments({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/banking/instruments',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: createPaymentInstrumentSchema })
      ]
    },
    async (request, reply) => {
      const created = await bankingService.createPaymentInstrument({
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

  fastify.post(
    '/banking/instruments/:id/transition',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: transitionPaymentInstrumentSchema })
      ]
    },
    async (request, reply) => {
      const updated = await bankingService.transitionPaymentInstrument({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        instrumentId: request.params.id,
        payload: { ...request.body, expectedVersion: extractExpectedVersion(request) },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(updated.version));
      return sendSuccess(reply, request, updated);
    }
  );
}

module.exports = { registerBankAccountInstrumentRoutes };
