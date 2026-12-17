'use strict';

const {
  allocateApPaymentSchema,
  apPaymentListQuerySchema,
  apScheduleListQuerySchema,
  approvePostApPaymentSchema,
  createApPaymentScheduleSchema,
  createApPaymentSchema,
  reverseApPaymentSchema,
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

async function registerApPaymentRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });

  fastify.get(
    '/ap/schedules',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: apScheduleListQuerySchema })
      ]
    },
    async (request, reply) => {
      const result = await apService.listPaymentSchedules({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/ap/schedules',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: createApPaymentScheduleSchema })
      ]
    },
    async (request, reply) => {
      const created = await apService.createPaymentSchedule({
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
    '/ap/payments',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ query: apPaymentListQuerySchema })]
    },
    async (request, reply) => {
      const result = await apService.listPayments({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/ap/payments',
    { preHandler: [requireAuth, requireTenant, validateRequest({ body: createApPaymentSchema })] },
    async (request, reply) => {
      const created = await apService.createPayment({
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
    '/ap/payments/:id',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const payment = await apService.getPaymentById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        paymentId: request.params.id
      });
      reply.header('ETag', formatEtag(payment.version));
      return sendSuccess(reply, request, payment);
    }
  );

  fastify.post(
    '/ap/payments/:id/approve-post',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: approvePostApPaymentSchema })
      ]
    },
    async (request, reply) => {
      const posted = await apService.approveAndPostPayment({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        paymentId: request.params.id,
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
    '/ap/payments/:id/allocate',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: allocateApPaymentSchema })
      ]
    },
    async (request, reply) => {
      const allocated = await apService.allocatePayment({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        paymentId: request.params.id,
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
    '/ap/payments/:id/reverse',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: reverseApPaymentSchema })
      ]
    },
    async (request, reply) => {
      const reversed = await apService.reversePayment({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        paymentId: request.params.id,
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

module.exports = { registerApPaymentRoutes };
