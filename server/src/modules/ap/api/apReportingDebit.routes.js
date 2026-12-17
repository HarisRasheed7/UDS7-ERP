'use strict';

const {
  apAgingQuerySchema,
  apDebitActionSchema,
  apDebitListQuerySchema,
  apReconciliationQuerySchema,
  apStatementQuerySchema,
  applyApDebitNoteSchema,
  createApDebitNoteSchema,
  reverseApDebitNoteSchema,
  uuidParamSchema
} = require('@platform/shared');
const { sendCreated, sendPaginated, sendSuccess } = require('../../../api/responses/envelope');
const {
  authenticateRequest,
  resolveTenantContext,
  validateRequest
} = require('../../../middleware');
const apService = require('../application/ap.service');
const {
  ensurePool,
  extractExpectedVersion,
  extractIdempotencyKey,
  formatEtag,
  requestMeta,
  toPageArgs
} = require('./apRouteHelpers');

async function registerApReportingDebitRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });

  fastify.get(
    '/ap/debit-notes',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ query: apDebitListQuerySchema })]
    },
    async (request, reply) => {
      const result = await apService.listDebitNotes({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/ap/debit-notes',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createApDebitNoteSchema })]
    },
    async (request, reply) => {
      const created = await apService.createDebitNote({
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
    '/ap/debit-notes/:id',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const dn = await apService.getDebitNoteById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        debitId: request.params.id
      });
      reply.header('ETag', formatEtag(dn.version));
      return sendSuccess(reply, request, dn);
    }
  );

  fastify.post(
    '/ap/debit-notes/:id/approve-post',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: apDebitActionSchema })
      ]
    },
    async (request, reply) => {
      const posted = await apService.approveAndPostDebitNote({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        debitId: request.params.id,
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
    '/ap/debit-notes/:id/apply',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: applyApDebitNoteSchema })
      ]
    },
    async (request, reply) => {
      const result = await apService.applyDebitNote({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        debitId: request.params.id,
        payload: {
          ...request.body,
          expectedVersion: extractExpectedVersion(request),
          idempotencyKey: extractIdempotencyKey(request)
        },
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, result);
    }
  );

  fastify.post(
    '/ap/debit-notes/:id/reverse',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: reverseApDebitNoteSchema })
      ]
    },
    async (request, reply) => {
      const reversed = await apService.reverseDebitNote({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        debitId: request.params.id,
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

  fastify.get(
    '/ap/aging',
    { preHandler: [requireAuth, requireTenant, validateRequest({ query: apAgingQuerySchema })] },
    async (request, reply) => {
      const report = await apService.getAgingReport({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendSuccess(reply, request, report);
    }
  );

  fastify.get(
    '/ap/suppliers/:id/statement',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, query: apStatementQuerySchema })
      ]
    },
    async (request, reply) => {
      const statement = await apService.getSupplierStatement({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        supplierId: request.params.id,
        query: request.query
      });
      return sendSuccess(reply, request, statement);
    }
  );

  fastify.get(
    '/ap/reconcile',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: apReconciliationQuerySchema })
      ]
    },
    async (request, reply) => {
      const report = await apService.reconcileSubledgerToGl({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, report);
    }
  );
}

module.exports = { registerApReportingDebitRoutes };
