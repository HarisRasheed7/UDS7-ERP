'use strict';

const { z } = require('zod');
const {
  API_HEADERS,
  CUSTOM_FIELD_ENTITY_TYPES,
  PERMISSIONS,
  createCustomFieldSchema,
  updateCustomFieldSchema,
  upsertEntityCustomValuesSchema,
  upsertFormLayoutSchema,
  uuidParamSchema
} = require('@platform/shared');
const { sendCreated, sendSuccess } = require('../../../api/responses/envelope');
const {
  authenticateRequest,
  createAuthorizationGuard,
  resolveTenantContext,
  validateRequest
} = require('../../../middleware');
const { ServiceUnavailableError } = require('../../../utils/errors');
const customizationService = require('../application/customization.service');

const entityValuesParamsSchema = z.object({
  entityType: z.enum(CUSTOM_FIELD_ENTITY_TYPES),
  entityId: z.string().uuid()
});

const formulaPreviewBodySchema = z.object({
  formulaExpression: z.string().trim().min(1).max(500),
  sampleValues: z.record(z.string(), z.unknown()).default({})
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
    throw new ServiceUnavailableError('Database pool is not configured for customization.');
  }
  return activePool;
}

async function registerCustomizationRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });
  const requirePermission = createAuthorizationGuard({ pool, tenantCache });

  // 1. Custom Field Definitions & Lifecycle
  fastify.get(
    '/customization/fields',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.CUSTOMIZATION_FIELDS_VIEW)
      ]
    },
    async (request, reply) => {
      const fields = await customizationService.listCustomFields({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache: tenantCache ?? request.tenantCache ?? null,
        query: request.query
      });
      return sendSuccess(reply, request, { fields });
    }
  );

  fastify.post(
    '/customization/fields',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.CUSTOMIZATION_FIELDS_MANAGE),
        validateRequest({ body: createCustomFieldSchema })
      ]
    },
    async (request, reply) => {
      const result = await customizationService.createCustomField({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        payload: request.body,
        context: requestMeta(request)
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendCreated(reply, request, { field: result.field });
    }
  );

  fastify.patch(
    '/customization/fields/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.CUSTOMIZATION_FIELDS_MANAGE),
        validateRequest({ params: uuidParamSchema, body: updateCustomFieldSchema })
      ]
    },
    async (request, reply) => {
      const result = await customizationService.updateCustomField({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        fieldId: request.params.id,
        payload: request.body,
        ifMatch: request.headers[API_HEADERS.IF_MATCH],
        context: requestMeta(request)
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendSuccess(reply, request, { field: result.field });
    }
  );

  fastify.post(
    '/customization/fields/:id/archive',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.CUSTOMIZATION_FIELDS_ARCHIVE),
        validateRequest({ params: uuidParamSchema })
      ]
    },
    async (request, reply) => {
      const result = await customizationService.setCustomFieldArchiveState({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        fieldId: request.params.id,
        archive: true,
        ifMatch: request.headers[API_HEADERS.IF_MATCH],
        context: requestMeta(request)
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendSuccess(reply, request, { field: result.field });
    }
  );

  fastify.post(
    '/customization/fields/:id/restore',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.CUSTOMIZATION_FIELDS_ARCHIVE),
        validateRequest({ params: uuidParamSchema })
      ]
    },
    async (request, reply) => {
      const result = await customizationService.setCustomFieldArchiveState({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        fieldId: request.params.id,
        archive: false,
        ifMatch: request.headers[API_HEADERS.IF_MATCH],
        context: requestMeta(request)
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendSuccess(reply, request, { field: result.field });
    }
  );

  // 2. Formula Sandbox Dry-Run Validation
  fastify.post(
    '/customization/formulas/preview',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.CUSTOMIZATION_FIELDS_MANAGE),
        validateRequest({ body: formulaPreviewBodySchema })
      ]
    },
    async (request, reply) => {
      const preview = customizationService.previewSafeFormula(request.body);
      return sendSuccess(reply, request, preview);
    }
  );

  // 3. Metadata Form Layouts & Versions
  fastify.get(
    '/customization/forms',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.CUSTOMIZATION_FIELDS_VIEW)
      ]
    },
    async (request, reply) => {
      const forms = await customizationService.listFormLayouts({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        query: request.query
      });
      return sendSuccess(reply, request, { forms });
    }
  );

  fastify.post(
    '/customization/forms',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.CUSTOMIZATION_FORMS_MANAGE),
        validateRequest({ body: upsertFormLayoutSchema })
      ]
    },
    async (request, reply) => {
      const form = await customizationService.upsertFormLayout({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, { form });
    }
  );

  // 4. Entity Runtime Custom Values, Search & Permission-Aware Export
  fastify.get(
    '/customization/search',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.CUSTOMIZATION_FIELDS_VIEW)
      ]
    },
    async (request, reply) => {
      const results = await customizationService.searchEntityCustomFields({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache: tenantCache ?? request.tenantCache ?? null,
        query: request.query
      });
      return sendSuccess(reply, request, results);
    }
  );

  fastify.get(
    '/customization/export',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.CUSTOMIZATION_VALUES_EXPORT)
      ]
    },
    async (request, reply) => {
      const entityType = String(request.query?.entityType || 'PRODUCT').toUpperCase();
      const format = request.query?.format === 'csv' ? 'csv' : 'json';
      const exported = await customizationService.exportEntityCustomFields({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache: tenantCache ?? request.tenantCache ?? null,
        entityType,
        format,
        context: requestMeta(request)
      });

      if (exported.format === 'csv') {
        for (const [h, v] of Object.entries(exported.headers)) {
          reply.header(h, v);
        }
        return reply.code(200).send(exported.csv);
      }
      return sendSuccess(reply, request, exported);
    }
  );

  fastify.get(
    '/customization/values/:entityType/:entityId',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.CUSTOMIZATION_FIELDS_VIEW),
        validateRequest({ params: entityValuesParamsSchema })
      ]
    },
    async (request, reply) => {
      const data = await customizationService.getEntityCustomFields({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache: tenantCache ?? request.tenantCache ?? null,
        entityType: request.params.entityType,
        entityId: request.params.entityId,
        companyId: request.query?.companyId || null,
        branchId: request.query?.branchId || null
      });
      return sendSuccess(reply, request, data);
    }
  );

  fastify.put(
    '/customization/values/:entityType/:entityId',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.CUSTOMIZATION_VALUES_EDIT),
        validateRequest({ params: entityValuesParamsSchema, body: upsertEntityCustomValuesSchema })
      ]
    },
    async (request, reply) => {
      const data = await customizationService.upsertEntityCustomFields({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache: tenantCache ?? request.tenantCache ?? null,
        entityType: request.params.entityType,
        entityId: request.params.entityId,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, data);
    }
  );
}

module.exports = { registerCustomizationRoutes };
