'use strict';

const { z } = require('zod');
const {
  addSupplierComplianceDocSchema,
  attachSupplierAddressSchema,
  attachSupplierContactSchema,
  createSupplierPerformanceReviewSchema,
  duplicateSupplierCheckSchema,
  supplierApprovalDecisionSchema,
  supplierListQuerySchema,
  upsertSupplierCatalogItemSchema,
  upsertSupplierGovernanceSchema,
  uuidParamSchema,
  verifySupplierComplianceDocSchema
} = require('@platform/shared');
const { sendCreated, sendPaginated, sendSuccess } = require('../../../api/responses/envelope');
const {
  authenticateRequest,
  resolveTenantContext,
  validateRequest
} = require('../../../middleware');
const { ServiceUnavailableError } = require('../../../utils/errors');
const suppliersService = require('../application/suppliers.service');

const supplierAndDocParamSchema = z.object({
  id: z.string().uuid(),
  docId: z.string().uuid()
});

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
    throw new ServiceUnavailableError('Database pool is not configured for suppliers.');
  }
  return activePool;
}

/**
 * Registers Phase 24 Supplier Management APIs extending canonical 0007 supplier identities:
 * lifecycle approvals, credit limits/holds, restricted settlement banking, catalog contracts,
 * compliance documents, live procurement KPIs, duplicate checks, and immutable change history.
 */
async function registerSupplierRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });

  fastify.get(
    '/suppliers',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ query: supplierListQuerySchema })]
    },
    async (request, reply) => {
      const result = await suppliersService.listSuppliersGovernance({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, {
        items: result.items,
        page: result.meta.page,
        pageSize: result.meta.pageSize,
        total: result.meta.totalItems
      });
    }
  );

  fastify.post(
    '/suppliers/duplicate-check',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: duplicateSupplierCheckSchema })
      ]
    },
    async (request, reply) => {
      const result = await suppliersService.checkSupplierDuplicates({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body
      });
      return sendSuccess(reply, request, result);
    }
  );

  fastify.get(
    '/suppliers/:id',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const detail = await suppliersService.getSupplierDetail({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        supplierId: request.params.id
      });
      return sendSuccess(reply, request, detail);
    }
  );

  fastify.put(
    '/suppliers/:id/governance',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: upsertSupplierGovernanceSchema })
      ]
    },
    async (request, reply) => {
      const updated = await suppliersService.upsertSupplierGovernance({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        supplierId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/suppliers/:id/submit',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const updated = await suppliersService.submitSupplierForApproval({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        supplierId: request.params.id,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/suppliers/:id/decision',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: supplierApprovalDecisionSchema })
      ]
    },
    async (request, reply) => {
      const updated = await suppliersService.decideSupplierApproval({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        supplierId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/suppliers/:id/contacts',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: attachSupplierContactSchema })
      ]
    },
    async (request, reply) => {
      const contact = await suppliersService.attachSupplierContact({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        supplierId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, contact);
    }
  );

  fastify.post(
    '/suppliers/:id/addresses',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: attachSupplierAddressSchema })
      ]
    },
    async (request, reply) => {
      const addr = await suppliersService.attachSupplierAddress({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        supplierId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, addr);
    }
  );

  fastify.put(
    '/suppliers/:id/catalog-items',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: upsertSupplierCatalogItemSchema })
      ]
    },
    async (request, reply) => {
      const item = await suppliersService.upsertSupplierCatalogItem({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        supplierId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, item);
    }
  );

  fastify.post(
    '/suppliers/:id/compliance-documents',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: addSupplierComplianceDocSchema })
      ]
    },
    async (request, reply) => {
      const doc = await suppliersService.addSupplierComplianceDoc({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        supplierId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, doc);
    }
  );

  fastify.patch(
    '/suppliers/:id/compliance-documents/:docId',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({
          params: supplierAndDocParamSchema,
          body: verifySupplierComplianceDocSchema
        })
      ]
    },
    async (request, reply) => {
      const doc = await suppliersService.verifySupplierComplianceDoc({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        supplierId: request.params.id,
        docId: request.params.docId,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, doc);
    }
  );

  fastify.get(
    '/suppliers/:id/performance',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const report = await suppliersService.getSupplierPerformanceReport({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        supplierId: request.params.id
      });
      return sendSuccess(reply, request, report);
    }
  );

  fastify.post(
    '/suppliers/:id/performance-reviews',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: createSupplierPerformanceReviewSchema })
      ]
    },
    async (request, reply) => {
      const review = await suppliersService.createSupplierPerformanceReview({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        supplierId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, review);
    }
  );
}

module.exports = {
  registerSupplierRoutes
};
