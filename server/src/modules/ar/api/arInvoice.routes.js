'use strict';

const {
  arInvoiceListQuerySchema,
  createArInvoiceFromHandoffSchema,
  createArInvoiceSchema,
  postArInvoiceSchema,
  upsertArControlSettingsSchema,
  uuidParamSchema,
  voidArInvoiceSchema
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

async function registerArInvoiceRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });

  fastify.get(
    '/ar/control-settings',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const settings = await arService.getControlSettings({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache
      });
      if (settings?.version) reply.header('ETag', formatEtag(settings.version));
      return sendSuccess(reply, request, settings);
    }
  );

  fastify.put(
    '/ar/control-settings',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: upsertArControlSettingsSchema })
      ]
    },
    async (request, reply) => {
      const saved = await arService.upsertControlSettings({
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
    '/ar/invoices',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ query: arInvoiceListQuerySchema })]
    },
    async (request, reply) => {
      const result = await arService.listInvoices({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/ar/invoices',
    { preHandler: [requireAuth, requireTenant, validateRequest({ body: createArInvoiceSchema })] },
    async (request, reply) => {
      const created = await arService.createInvoice({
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
    '/ar/invoices/from-handoff',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: createArInvoiceFromHandoffSchema })
      ]
    },
    async (request, reply) => {
      const created = await arService.createInvoiceFromSalesHandoff({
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
    '/ar/invoices/:id',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const invoice = await arService.getInvoiceById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        invoiceId: request.params.id
      });
      reply.header('ETag', formatEtag(invoice.version));
      return sendSuccess(reply, request, invoice);
    }
  );

  fastify.post(
    '/ar/invoices/:id/post',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: postArInvoiceSchema })
      ]
    },
    async (request, reply) => {
      const posted = await arService.postInvoice({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        invoiceId: request.params.id,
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
    '/ar/invoices/:id/void',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: voidArInvoiceSchema })
      ]
    },
    async (request, reply) => {
      const voided = await arService.voidInvoice({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        invoiceId: request.params.id,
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

module.exports = { registerArInvoiceRoutes };
