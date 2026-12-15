'use strict';

const {
  accountingListQuerySchema,
  createGlAccountSchema,
  createGlExchangeRateSchema,
  createGlFiscalPeriodSchema,
  createGlPostingRuleSchema,
  updateGlAccountSchema,
  updateGlPeriodStatusSchema,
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
const glService = require('../application/accounting.service');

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
    throw new ServiceUnavailableError('Database pool is not configured for Accounting.');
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

async function registerCoaPeriodRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });

  fastify.get(
    '/accounting/accounts',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: accountingListQuerySchema })
      ]
    },
    async (request, reply) => {
      const result = await glService.listAccounts({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/accounting/accounts',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createGlAccountSchema })]
    },
    async (request, reply) => {
      const created = await glService.createAccount({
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

  fastify.patch(
    '/accounting/accounts/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: updateGlAccountSchema })
      ]
    },
    async (request, reply) => {
      const updated = await glService.updateAccount({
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
    '/accounting/periods',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: accountingListQuerySchema })
      ]
    },
    async (request, reply) => {
      const result = await glService.listFiscalPeriods({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/accounting/periods',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: createGlFiscalPeriodSchema })
      ]
    },
    async (request, reply) => {
      const created = await glService.createFiscalPeriod({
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
    '/accounting/periods/:id/status',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: updateGlPeriodStatusSchema })
      ]
    },
    async (request, reply) => {
      const updated = await glService.updateFiscalPeriodStatus({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        periodId: request.params.id,
        payload: { ...request.body, expectedVersion: extractExpectedVersion(request) },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(updated.version));
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.get(
    '/accounting/exchange-rates',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: accountingListQuerySchema })
      ]
    },
    async (request, reply) => {
      const result = await glService.listExchangeRates({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/accounting/exchange-rates',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: createGlExchangeRateSchema })
      ]
    },
    async (request, reply) => {
      const saved = await glService.upsertExchangeRate({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, saved);
    }
  );

  fastify.get(
    '/accounting/posting-rules',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: accountingListQuerySchema })
      ]
    },
    async (request, reply) => {
      const result = await glService.listPostingRules({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/accounting/posting-rules',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createGlPostingRuleSchema })]
    },
    async (request, reply) => {
      const created = await glService.createPostingRule({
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
}

module.exports = { registerCoaPeriodRoutes };
