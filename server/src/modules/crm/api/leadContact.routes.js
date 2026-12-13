'use strict';

const {
  assignCrmOwnerSchema,
  convertCrmLeadSchema,
  createCrmContactSchema,
  createCrmLeadSchema,
  crmListQuerySchema,
  updateCrmContactSchema,
  updateCrmLeadSchema,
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
const crmService = require('../application/crm.service');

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
    throw new ServiceUnavailableError('Database pool is not configured for CRM.');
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

async function registerLeadContactRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });

  fastify.get(
    '/crm/leads',
    { preHandler: [requireAuth, requireTenant, validateRequest({ query: crmListQuerySchema })] },
    async (request, reply) => {
      const result = await crmService.listLeads({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/crm/leads',
    { preHandler: [requireAuth, requireTenant, validateRequest({ body: createCrmLeadSchema })] },
    async (request, reply) => {
      const created = await crmService.createLead({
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
    '/crm/leads/:id',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const lead = await crmService.getLeadById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        leadId: request.params.id
      });
      reply.header('ETag', formatEtag(lead.version));
      return sendSuccess(reply, request, lead);
    }
  );

  fastify.patch(
    '/crm/leads/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: updateCrmLeadSchema })
      ]
    },
    async (request, reply) => {
      const updated = await crmService.updateLead({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        leadId: request.params.id,
        payload: { ...request.body, expectedVersion: extractExpectedVersion(request) },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(updated.version));
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/crm/leads/:id/assign',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: assignCrmOwnerSchema })
      ]
    },
    async (request, reply) => {
      const updated = await crmService.assignLeadOwner({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        leadId: request.params.id,
        payload: { ...request.body, expectedVersion: extractExpectedVersion(request) },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(updated.version));
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/crm/leads/:id/convert',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: convertCrmLeadSchema })
      ]
    },
    async (request, reply) => {
      const converted = await crmService.convertLead({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        leadId: request.params.id,
        payload: { ...request.body, expectedVersion: extractExpectedVersion(request) },
        context: requestMeta(request)
      });
      return sendCreated(reply, request, converted);
    }
  );

  fastify.get(
    '/crm/contacts',
    { preHandler: [requireAuth, requireTenant, validateRequest({ query: crmListQuerySchema })] },
    async (request, reply) => {
      const result = await crmService.listContacts({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/crm/contacts',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createCrmContactSchema })]
    },
    async (request, reply) => {
      const created = await crmService.createContact({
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
    '/crm/contacts/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: updateCrmContactSchema })
      ]
    },
    async (request, reply) => {
      const updated = await crmService.updateContact({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        contactId: request.params.id,
        payload: { ...request.body, expectedVersion: extractExpectedVersion(request) },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(updated.version));
      return sendSuccess(reply, request, updated);
    }
  );
}

module.exports = { registerLeadContactRoutes };
