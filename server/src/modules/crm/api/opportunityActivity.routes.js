'use strict';

const {
  addCrmSegmentMemberSchema,
  assignCrmOwnerSchema,
  completeCrmActivitySchema,
  convertOpportunityToQuotationSchema,
  createCrmActivitySchema,
  createCrmOpportunitySchema,
  createCrmSegmentSchema,
  crmListQuerySchema,
  updateCrmOpportunitySchema,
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

async function registerOpportunityActivityRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });

  fastify.get(
    '/crm/opportunities',
    { preHandler: [requireAuth, requireTenant, validateRequest({ query: crmListQuerySchema })] },
    async (request, reply) => {
      const result = await crmService.listOpportunities({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/crm/opportunities',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: createCrmOpportunitySchema })
      ]
    },
    async (request, reply) => {
      const created = await crmService.createOpportunity({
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
    '/crm/opportunities/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: updateCrmOpportunitySchema })
      ]
    },
    async (request, reply) => {
      const updated = await crmService.updateOpportunity({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        opportunityId: request.params.id,
        payload: { ...request.body, expectedVersion: extractExpectedVersion(request) },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(updated.version));
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/crm/opportunities/:id/assign',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: assignCrmOwnerSchema })
      ]
    },
    async (request, reply) => {
      const updated = await crmService.assignOpportunityOwner({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        opportunityId: request.params.id,
        payload: { ...request.body, expectedVersion: extractExpectedVersion(request) },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(updated.version));
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/crm/opportunities/:id/convert-to-quote',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: convertOpportunityToQuotationSchema })
      ]
    },
    async (request, reply) => {
      const result = await crmService.convertOpportunityToQuotation({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        opportunityId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, result);
    }
  );

  fastify.get(
    '/crm/activities',
    { preHandler: [requireAuth, requireTenant, validateRequest({ query: crmListQuerySchema })] },
    async (request, reply) => {
      const result = await crmService.listActivities({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/crm/activities',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createCrmActivitySchema })]
    },
    async (request, reply) => {
      const created = await crmService.createActivity({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, created);
    }
  );

  fastify.post(
    '/crm/activities/:id/complete',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: completeCrmActivitySchema })
      ]
    },
    async (request, reply) => {
      const updated = await crmService.completeActivity({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        activityId: request.params.id,
        payload: { ...request.body, expectedVersion: extractExpectedVersion(request) },
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.get(
    '/crm/segments',
    { preHandler: [requireAuth, requireTenant, validateRequest({ query: crmListQuerySchema })] },
    async (request, reply) => {
      const result = await crmService.listSegments({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/crm/segments',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createCrmSegmentSchema })]
    },
    async (request, reply) => {
      const created = await crmService.createSegment({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, created);
    }
  );

  fastify.post(
    '/crm/segments/:id/members',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: addCrmSegmentMemberSchema })
      ]
    },
    async (request, reply) => {
      const member = await crmService.addSegmentMember({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        segmentId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, member);
    }
  );

  fastify.get(
    '/crm/customers/:id/history',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const history = await crmService.getCustomerHistory360({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        customerId: request.params.id
      });
      return sendSuccess(reply, request, history);
    }
  );
}

module.exports = { registerOpportunityActivityRoutes };
