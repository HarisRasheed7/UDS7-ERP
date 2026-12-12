'use strict';

const {
  cancelPaymentTerminalIntentSchema,
  createHardwareDeviceSchema,
  createHardwareProfileSchema,
  createPaymentTerminalIntentSchema,
  dispatchPrintJobSchema,
  kickCashDrawerSchema,
  parseBarcodeScanSchema,
  posHardwareListQuerySchema,
  reconcileStoreDayCloseSchema,
  retryOrFallbackPrintJobSchema,
  runDeviceDiagnosticSchema,
  submitStoreDayCloseSchema,
  updateHardwareDeviceSchema,
  updateHardwareProfileSchema,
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
const hwService = require('../application/posHardware.service');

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
    throw new ServiceUnavailableError('Database pool is not configured for POS hardware.');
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

function extractIdempotencyKey(request) {
  const headerVal = request.headers && request.headers['idempotency-key'];
  if (typeof headerVal === 'string' && headerVal.trim()) {
    return headerVal.trim();
  }
  return request.body && request.body.idempotencyKey
    ? String(request.body.idempotencyKey).trim()
    : null;
}

function toPageArgs(result) {
  return {
    items: result.items,
    page: Math.floor(result.offset / result.limit) + 1,
    pageSize: result.limit,
    total: result.total
  };
}

async function registerPosHardwareRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });

  // 1. Hardware Profiles
  fastify.get(
    '/pos/hardware/profiles',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: posHardwareListQuerySchema })
      ]
    },
    async (request, reply) => {
      const result = await hwService.listProfiles({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/pos/hardware/profiles',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: createHardwareProfileSchema })
      ]
    },
    async (request, reply) => {
      const created = await hwService.createProfile({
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
    '/pos/hardware/profiles/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: updateHardwareProfileSchema })
      ]
    },
    async (request, reply) => {
      const updated = await hwService.updateProfile({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        profileId: request.params.id,
        payload: { ...request.body, expectedVersion: extractExpectedVersion(request) },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(updated.version));
      return sendSuccess(reply, request, updated);
    }
  );

  // 2. Peripheral Devices & Diagnostics
  fastify.get(
    '/pos/hardware/devices',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: posHardwareListQuerySchema })
      ]
    },
    async (request, reply) => {
      const result = await hwService.listDevices({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/pos/hardware/devices',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: createHardwareDeviceSchema })
      ]
    },
    async (request, reply) => {
      const created = await hwService.createDevice({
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
    '/pos/hardware/devices/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: updateHardwareDeviceSchema })
      ]
    },
    async (request, reply) => {
      const updated = await hwService.updateDevice({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        deviceId: request.params.id,
        payload: { ...request.body, expectedVersion: extractExpectedVersion(request) },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(updated.version));
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/pos/hardware/devices/:id/diagnostics',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: runDeviceDiagnosticSchema })
      ]
    },
    async (request, reply) => {
      const result = await hwService.runDeviceDiagnostic({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        deviceId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, result);
    }
  );

  fastify.get(
    '/pos/hardware/diagnostics',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: posHardwareListQuerySchema })
      ]
    },
    async (request, reply) => {
      const result = await hwService.listDiagnosticLogs({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  // 3. Barcode Scanner Wedge & Variable Weight Parser
  fastify.post(
    '/pos/hardware/barcode/parse',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: parseBarcodeScanSchema })]
    },
    async (request, reply) => {
      const parsed = await hwService.parseBarcodeScan({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body
      });
      return sendSuccess(reply, request, parsed);
    }
  );

  // 4. Print Spooler Jobs & Fallback Actions
  fastify.get(
    '/pos/hardware/print-jobs',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: posHardwareListQuerySchema })
      ]
    },
    async (request, reply) => {
      const result = await hwService.listPrintJobs({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/pos/hardware/print-jobs',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: dispatchPrintJobSchema })]
    },
    async (request, reply) => {
      const created = await hwService.dispatchPrintJob({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: { ...request.body, idempotencyKey: extractIdempotencyKey(request) },
        context: requestMeta(request)
      });
      return sendCreated(reply, request, created);
    }
  );

  fastify.post(
    '/pos/hardware/print-jobs/:id/resolve',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: retryOrFallbackPrintJobSchema })
      ]
    },
    async (request, reply) => {
      const updated = await hwService.retryOrFallbackPrintJob({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        jobId: request.params.id,
        payload: { ...request.body, expectedVersion: extractExpectedVersion(request) },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(updated.version));
      return sendSuccess(reply, request, updated);
    }
  );

  // 5. Cash Drawer Kick & Audit Trail
  fastify.get(
    '/pos/hardware/drawer-kicks',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: posHardwareListQuerySchema })
      ]
    },
    async (request, reply) => {
      const result = await hwService.listDrawerKicks({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/pos/hardware/drawer-kicks',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: kickCashDrawerSchema })]
    },
    async (request, reply) => {
      const recorded = await hwService.kickCashDrawer({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, recorded);
    }
  );

  // 6. Payment Terminal Authorization Intents
  fastify.get(
    '/pos/hardware/terminal-intents',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: posHardwareListQuerySchema })
      ]
    },
    async (request, reply) => {
      const result = await hwService.listTerminalIntents({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/pos/hardware/terminal-intents',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: createPaymentTerminalIntentSchema })
      ]
    },
    async (request, reply) => {
      const created = await hwService.createTerminalIntent({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: { ...request.body, idempotencyKey: extractIdempotencyKey(request) },
        context: requestMeta(request)
      });
      return sendCreated(reply, request, created);
    }
  );

  fastify.post(
    '/pos/hardware/terminal-intents/:id/cancel',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: cancelPaymentTerminalIntentSchema })
      ]
    },
    async (request, reply) => {
      const cancelled = await hwService.cancelTerminalIntent({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        intentId: request.params.id,
        payload: { ...request.body, expectedVersion: extractExpectedVersion(request) },
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, cancelled);
    }
  );

  // 7. Store-Wide Multi-Register End-of-Day Consolidation & SoD Reconciliation
  fastify.get(
    '/pos/store-closes',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: posHardwareListQuerySchema })
      ]
    },
    async (request, reply) => {
      const result = await hwService.listStoreDayCloses({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/pos/store-closes',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: submitStoreDayCloseSchema })]
    },
    async (request, reply) => {
      const created = await hwService.submitStoreDayClose({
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

  fastify.post(
    '/pos/store-closes/:id/reconcile',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: reconcileStoreDayCloseSchema })
      ]
    },
    async (request, reply) => {
      const reconciled = await hwService.reconcileStoreDayClose({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        closeId: request.params.id,
        payload: { ...request.body, expectedVersion: extractExpectedVersion(request) },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(reconciled.version));
      return sendSuccess(reply, request, reconciled);
    }
  );
}

module.exports = { registerPosHardwareRoutes };
