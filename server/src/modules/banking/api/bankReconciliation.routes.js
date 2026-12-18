'use strict';

const {
  bankCashPositionQuerySchema,
  completeBankReconciliationSchema,
  createFeeAdjustmentFromStatementLineSchema,
  importBankStatementSchema,
  matchStatementLineSchema,
  paginationQuerySchema,
  reverseBankReconciliationSchema,
  startBankReconciliationSchema,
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

async function registerBankReconciliationRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });

  fastify.get(
    '/banking/statements',
    { preHandler: [requireAuth, requireTenant, validateRequest({ query: paginationQuerySchema })] },
    async (request, reply) => {
      const limit = Number(request.query.pageSize || 50);
      const offset = (Number(request.query.page || 1) - 1) * limit;
      const result = await bankingService.listBankStatements({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: { limit, offset }
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/banking/statements',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: importBankStatementSchema })]
    },
    async (request, reply) => {
      const created = await bankingService.importBankStatement({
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
    '/banking/statements/:id',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const statement = await bankingService.getBankStatementById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        statementId: request.params.id
      });
      reply.header('ETag', formatEtag(statement.version));
      return sendSuccess(reply, request, statement);
    }
  );

  fastify.post(
    '/banking/statements/:id/match',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: matchStatementLineSchema })
      ]
    },
    async (request, reply) => {
      const updated = await bankingService.matchStatementLine({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        statementId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/banking/statements/:id/fee-adjustment',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({
          params: uuidParamSchema,
          body: createFeeAdjustmentFromStatementLineSchema
        })
      ]
    },
    async (request, reply) => {
      const result = await bankingService.createFeeAdjustmentFromStatementLine({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        statementId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, result);
    }
  );

  fastify.get(
    '/banking/reconciliations',
    { preHandler: [requireAuth, requireTenant, validateRequest({ query: paginationQuerySchema })] },
    async (request, reply) => {
      const limit = Number(request.query.pageSize || 50);
      const offset = (Number(request.query.page || 1) - 1) * limit;
      const result = await bankingService.listBankReconciliations({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: { limit, offset }
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/banking/reconciliations',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: startBankReconciliationSchema })
      ]
    },
    async (request, reply) => {
      const created = await bankingService.startBankReconciliation({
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
    '/banking/reconciliations/:id',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const recon = await bankingService.getBankReconciliationById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        reconId: request.params.id
      });
      reply.header('ETag', formatEtag(recon.version));
      return sendSuccess(reply, request, recon);
    }
  );

  fastify.post(
    '/banking/reconciliations/:id/complete',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: completeBankReconciliationSchema })
      ]
    },
    async (request, reply) => {
      const completed = await bankingService.completeBankReconciliation({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        reconId: request.params.id,
        payload: { ...request.body, expectedVersion: extractExpectedVersion(request) },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(completed.version));
      return sendSuccess(reply, request, completed);
    }
  );

  fastify.post(
    '/banking/reconciliations/:id/reverse',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: reverseBankReconciliationSchema })
      ]
    },
    async (request, reply) => {
      const reversed = await bankingService.reverseBankReconciliation({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        reconId: request.params.id,
        payload: { ...request.body, expectedVersion: extractExpectedVersion(request) },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(reversed.version));
      return sendSuccess(reply, request, reversed);
    }
  );

  fastify.get(
    '/banking/cash-position',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: bankCashPositionQuerySchema })
      ]
    },
    async (request, reply) => {
      const report = await bankingService.getCashPositionAndGlReconciliation({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendSuccess(reply, request, report);
    }
  );
}

module.exports = { registerBankReconciliationRoutes };
