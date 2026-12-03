'use strict';

const { z } = require('zod');
const {
  API_HEADERS,
  DOCUMENT_ENTITY_TYPES,
  PERMISSIONS,
  attachDocumentLinkSchema,
  createDocumentFolderSchema,
  createSignedDownloadSchema,
  updateDocumentFolderSchema,
  updateDocumentMetadataSchema,
  uploadDocumentSchema,
  uploadDocumentVersionSchema,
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
const documentsService = require('../application/documents.service');

const entityAttachmentParamsSchema = z.object({
  entityType: z.enum(DOCUMENT_ENTITY_TYPES),
  entityId: z.string().uuid()
});

const documentLinkParamsSchema = z.object({
  id: z.string().uuid(),
  linkId: z.string().uuid()
});

const documentVersionParamsSchema = z.object({
  id: z.string().uuid(),
  versionNumber: z.coerce.number().int().min(1)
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
    throw new ServiceUnavailableError('Database pool is not configured for document management.');
  }
  return activePool;
}

async function registerDocumentRoutes(fastify, options = {}) {
  const {
    config = {},
    pool = null,
    tenantCache = null,
    storageProvider = null,
    malwareScanner = null
  } = options;

  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });
  const requirePermission = createAuthorizationGuard({ pool, tenantCache });

  // -------------------------------------------------------------------------
  // 1. Folders
  // -------------------------------------------------------------------------

  fastify.get(
    '/documents/folders',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.DOCUMENTS_FILE_VIEW)
      ]
    },
    async (request, reply) => {
      const folders = await documentsService.listFolders({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        query: request.query
      });
      return sendSuccess(reply, request, { folders });
    }
  );

  fastify.post(
    '/documents/folders',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.DOCUMENTS_FILE_UPLOAD),
        validateRequest({ body: createDocumentFolderSchema })
      ]
    },
    async (request, reply) => {
      const folder = await documentsService.createFolder({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache: tenantCache ?? request.tenantCache ?? null,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, { folder });
    }
  );

  fastify.patch(
    '/documents/folders/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.DOCUMENTS_FILE_EDIT),
        validateRequest({ params: uuidParamSchema, body: updateDocumentFolderSchema })
      ]
    },
    async (request, reply) => {
      const folder = await documentsService.updateFolder({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        folderId: request.params.id,
        payload: request.body,
        ifMatch: request.headers[API_HEADERS.IF_MATCH],
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, { folder });
    }
  );

  // -------------------------------------------------------------------------
  // 2. Record Attachment Queries (Product, Customer, Supplier, etc.)
  // -------------------------------------------------------------------------

  fastify.get(
    '/documents/links/:entityType/:entityId',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.DOCUMENTS_FILE_VIEW),
        validateRequest({ params: entityAttachmentParamsSchema })
      ]
    },
    async (request, reply) => {
      const attachments = await documentsService.listAttachmentsForRecord({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache: tenantCache ?? request.tenantCache ?? null,
        entityType: request.params.entityType,
        entityId: request.params.entityId
      });
      return sendSuccess(reply, request, { attachments });
    }
  );

  // -------------------------------------------------------------------------
  // 3. Document Library, Upload, Detail, Metadata & Versions
  // -------------------------------------------------------------------------

  fastify.get(
    '/documents',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.DOCUMENTS_FILE_VIEW)
      ]
    },
    async (request, reply) => {
      const result = await documentsService.listDocuments({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache: tenantCache ?? request.tenantCache ?? null,
        query: request.query
      });
      return sendSuccess(reply, request, { items: result.items }, 200, result.meta);
    }
  );

  fastify.post(
    '/documents',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.DOCUMENTS_FILE_UPLOAD),
        validateRequest({ body: uploadDocumentSchema })
      ]
    },
    async (request, reply) => {
      const result = await documentsService.uploadDocument({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache: tenantCache ?? request.tenantCache ?? null,
        config,
        payload: request.body,
        context: requestMeta(request),
        storageProvider,
        malwareScanner
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendCreated(reply, request, { document: result.document });
    }
  );

  fastify.get(
    '/documents/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.DOCUMENTS_FILE_VIEW),
        validateRequest({ params: uuidParamSchema })
      ]
    },
    async (request, reply) => {
      const result = await documentsService.getDocumentDetail({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache: tenantCache ?? request.tenantCache ?? null,
        documentId: request.params.id
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendSuccess(reply, request, { document: result.document });
    }
  );

  fastify.patch(
    '/documents/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.DOCUMENTS_FILE_EDIT),
        validateRequest({ params: uuidParamSchema, body: updateDocumentMetadataSchema })
      ]
    },
    async (request, reply) => {
      const result = await documentsService.updateDocumentMetadata({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache: tenantCache ?? request.tenantCache ?? null,
        documentId: request.params.id,
        payload: request.body,
        ifMatch: request.headers[API_HEADERS.IF_MATCH],
        context: requestMeta(request)
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendSuccess(reply, request, { document: result.document });
    }
  );

  fastify.post(
    '/documents/:id/versions',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.DOCUMENTS_FILE_UPLOAD),
        validateRequest({ params: uuidParamSchema, body: uploadDocumentVersionSchema })
      ]
    },
    async (request, reply) => {
      const result = await documentsService.uploadNewVersion({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache: tenantCache ?? request.tenantCache ?? null,
        config,
        documentId: request.params.id,
        payload: request.body,
        ifMatch: request.headers[API_HEADERS.IF_MATCH],
        context: requestMeta(request),
        storageProvider,
        malwareScanner
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendCreated(reply, request, { document: result.document });
    }
  );

  // -------------------------------------------------------------------------
  // 4. Archival, Restore & Purge
  // -------------------------------------------------------------------------

  fastify.post(
    '/documents/:id/archive',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.DOCUMENTS_FILE_ARCHIVE),
        validateRequest({ params: uuidParamSchema })
      ]
    },
    async (request, reply) => {
      const result = await documentsService.setDocumentArchiveState({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache: tenantCache ?? request.tenantCache ?? null,
        documentId: request.params.id,
        archive: true,
        ifMatch: request.headers[API_HEADERS.IF_MATCH],
        context: requestMeta(request)
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendSuccess(reply, request, { document: result.document });
    }
  );

  fastify.post(
    '/documents/:id/restore',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.DOCUMENTS_FILE_ARCHIVE),
        validateRequest({ params: uuidParamSchema })
      ]
    },
    async (request, reply) => {
      const result = await documentsService.setDocumentArchiveState({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache: tenantCache ?? request.tenantCache ?? null,
        documentId: request.params.id,
        archive: false,
        ifMatch: request.headers[API_HEADERS.IF_MATCH],
        context: requestMeta(request)
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendSuccess(reply, request, { document: result.document });
    }
  );

  fastify.delete(
    '/documents/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.DOCUMENTS_FILE_DELETE),
        validateRequest({ params: uuidParamSchema })
      ]
    },
    async (request, reply) => {
      const result = await documentsService.purgeArchivedDocument({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache: tenantCache ?? request.tenantCache ?? null,
        config,
        documentId: request.params.id,
        context: requestMeta(request),
        storageProvider
      });
      return sendSuccess(reply, request, result);
    }
  );

  // -------------------------------------------------------------------------
  // 5. Linking & Unlinking to Shared Business Entities
  // -------------------------------------------------------------------------

  fastify.post(
    '/documents/:id/links',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.DOCUMENTS_FILE_EDIT),
        validateRequest({ params: uuidParamSchema, body: attachDocumentLinkSchema })
      ]
    },
    async (request, reply) => {
      const link = await documentsService.attachDocumentToRecord({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache: tenantCache ?? request.tenantCache ?? null,
        documentId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, { link });
    }
  );

  fastify.delete(
    '/documents/:id/links/:linkId',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.DOCUMENTS_FILE_EDIT),
        validateRequest({ params: documentLinkParamsSchema })
      ]
    },
    async (request, reply) => {
      const result = await documentsService.detachDocumentLink({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache: tenantCache ?? request.tenantCache ?? null,
        documentId: request.params.id,
        linkId: request.params.linkId,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, result);
    }
  );

  // -------------------------------------------------------------------------
  // 6. Signed Download URL & Hardened Binary Retrieval
  // -------------------------------------------------------------------------

  fastify.post(
    '/documents/:id/signed-url',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.DOCUMENTS_FILE_DOWNLOAD),
        validateRequest({ params: uuidParamSchema, body: createSignedDownloadSchema })
      ]
    },
    async (request, reply) => {
      const signed = await documentsService.createSignedDownloadUrl({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache: tenantCache ?? request.tenantCache ?? null,
        config,
        documentId: request.params.id,
        versionNumber: request.body.versionNumber || null,
        ttlSeconds: request.body.ttlSeconds || 60,
        disposition: request.query?.disposition || 'attachment',
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, { signedDownload: signed });
    }
  );

  fastify.get(
    '/documents/:id/download',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.DOCUMENTS_FILE_DOWNLOAD),
        validateRequest({ params: uuidParamSchema })
      ]
    },
    async (request, reply) => {
      const result = await documentsService.downloadDocumentBinary({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache: tenantCache ?? request.tenantCache ?? null,
        config,
        documentId: request.params.id,
        versionNumber: request.query?.version ? Number(request.query.version) : null,
        signedToken: request.query?.token || null,
        disposition: request.query?.disposition || 'attachment',
        context: requestMeta(request),
        storageProvider
      });

      for (const [headerName, headerValue] of Object.entries(result.headers)) {
        reply.header(headerName, headerValue);
      }
      return reply.code(200).send(result.buffer);
    }
  );

  fastify.get(
    '/documents/:id/versions/:versionNumber/download',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.DOCUMENTS_FILE_DOWNLOAD),
        validateRequest({ params: documentVersionParamsSchema })
      ]
    },
    async (request, reply) => {
      const result = await documentsService.downloadDocumentBinary({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache: tenantCache ?? request.tenantCache ?? null,
        config,
        documentId: request.params.id,
        versionNumber: request.params.versionNumber,
        disposition: request.query?.disposition || 'attachment',
        context: requestMeta(request),
        storageProvider
      });

      for (const [headerName, headerValue] of Object.entries(result.headers)) {
        reply.header(headerName, headerValue);
      }
      return reply.code(200).send(result.buffer);
    }
  );
}

module.exports = { registerDocumentRoutes };
