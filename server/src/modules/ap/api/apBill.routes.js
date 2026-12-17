'use strict';

const {
  apBillListQuerySchema,
  approvePostApBillSchema,
  createApBillFromHandoffSchema,
  createApBillSchema,
  setApBillHoldSchema,
  upsertApControlSettingsSchema,
  uuidParamSchema,
  voidApBillSchema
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

async function registerApBillRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });

  fastify.get(
    '/ap/control-settings',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const settings = await apService.getControlSettings({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache
      });
      if (settings?.version) reply.header('ETag', formatEtag(settings.version));
      return sendSuccess(reply, request, settings);
    }
  );

  fastify.put(
    '/ap/control-settings',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: upsertApControlSettingsSchema })
      ]
    },
    async (request, reply) => {
      const saved = await apService.upsertControlSettings({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: { ...request.body, expectedVersion: extractExpectedVersion(request) },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(saved.version));
      return sendSuccess(reply, request, saved);
    }
  );

  fastify.get(
    '/ap/bills',
    { preHandler: [requireAuth, requireTenant, validateRequest({ query: apBillListQuerySchema })] },
    async (request, reply) => {
      const result = await apService.listBills({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/ap/bills',
    { preHandler: [requireAuth, requireTenant, validateRequest({ body: createApBillSchema })] },
    async (request, reply) => {
      const created = await apService.createBill({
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
    '/ap/bills/from-handoff',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: createApBillFromHandoffSchema })
      ]
    },
    async (request, reply) => {
      const created = await apService.createBillFromHandoff({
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
    '/ap/bills/:id',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const bill = await apService.getBillById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        billId: request.params.id
      });
      reply.header('ETag', formatEtag(bill.version));
      return sendSuccess(reply, request, bill);
    }
  );

  fastify.post(
    '/ap/bills/:id/approve-post',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: approvePostApBillSchema })
      ]
    },
    async (request, reply) => {
      const posted = await apService.approveAndPostBill({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        billId: request.params.id,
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
    '/ap/bills/:id/hold',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: setApBillHoldSchema })
      ]
    },
    async (request, reply) => {
      const updated = await apService.setBillPaymentHold({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        billId: request.params.id,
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
    '/ap/bills/:id/void',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: voidApBillSchema })
      ]
    },
    async (request, reply) => {
      const voided = await apService.voidBill({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        billId: request.params.id,
        payload: {
          ...request.body,
          expectedVersion: extractExpectedVersion(request)
        },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(voided.version));
      return sendSuccess(reply, request, voided);
    }
  );
}

module.exports = { registerApBillRoutes };
