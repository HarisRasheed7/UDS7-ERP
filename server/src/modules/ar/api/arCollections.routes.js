'use strict';

const {
  applyArCreditNoteSchema,
  arAgingQuerySchema,
  arCreditListQuerySchema,
  arDisputeListQuerySchema,
  arReconciliationQuerySchema,
  arReminderListQuerySchema,
  arStatementQuerySchema,
  createArCreditNoteSchema,
  createArDisputeSchema,
  createArReminderSchema,
  creditActionSchema,
  reverseArCreditNoteSchema,
  updateArDisputeSchema,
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

async function registerArCollectionsRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });

  fastify.get(
    '/ar/credit-notes',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ query: arCreditListQuerySchema })]
    },
    async (request, reply) => {
      const result = await arService.listCreditNotes({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/ar/credit-notes',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createArCreditNoteSchema })]
    },
    async (request, reply) => {
      const created = await arService.createCreditNote({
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
    '/ar/credit-notes/:id',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const cn = await arService.getCreditNoteById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        creditId: request.params.id
      });
      reply.header('ETag', formatEtag(cn.version));
      return sendSuccess(reply, request, cn);
    }
  );

  fastify.post(
    '/ar/credit-notes/:id/approve-post',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: creditActionSchema })
      ]
    },
    async (request, reply) => {
      const posted = await arService.approveAndPostCreditNote({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        creditId: request.params.id,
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
    '/ar/credit-notes/:id/apply',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: applyArCreditNoteSchema })
      ]
    },
    async (request, reply) => {
      const result = await arService.applyCreditNote({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        creditId: request.params.id,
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
    '/ar/credit-notes/:id/reverse',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: reverseArCreditNoteSchema })
      ]
    },
    async (request, reply) => {
      const reversed = await arService.reverseCreditNote({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        creditId: request.params.id,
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
    '/ar/disputes',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ query: arDisputeListQuerySchema })]
    },
    async (request, reply) => {
      const result = await arService.listDisputes({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/ar/disputes',
    { preHandler: [requireAuth, requireTenant, validateRequest({ body: createArDisputeSchema })] },
    async (request, reply) => {
      const created = await arService.createDispute({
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
    '/ar/disputes/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: updateArDisputeSchema })
      ]
    },
    async (request, reply) => {
      const updated = await arService.updateDispute({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        disputeId: request.params.id,
        payload: { ...request.body, expectedVersion: extractExpectedVersion(request) },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(updated.version));
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.get(
    '/ar/reminders',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: arReminderListQuerySchema })
      ]
    },
    async (request, reply) => {
      const result = await arService.listReminders({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/ar/reminders',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createArReminderSchema })]
    },
    async (request, reply) => {
      const created = await arService.createReminder({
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
    '/ar/aging',
    { preHandler: [requireAuth, requireTenant, validateRequest({ query: arAgingQuerySchema })] },
    async (request, reply) => {
      const report = await arService.getAgingReport({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendSuccess(reply, request, report);
    }
  );

  fastify.get(
    '/ar/customers/:id/statement',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, query: arStatementQuerySchema })
      ]
    },
    async (request, reply) => {
      const statement = await arService.getCustomerStatement({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        customerId: request.params.id,
        query: request.query
      });
      return sendSuccess(reply, request, statement);
    }
  );

  fastify.get(
    '/ar/reconcile',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: arReconciliationQuerySchema })
      ]
    },
    async (request, reply) => {
      const report = await arService.reconcileSubledgerToGl({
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

module.exports = { registerArCollectionsRoutes };
