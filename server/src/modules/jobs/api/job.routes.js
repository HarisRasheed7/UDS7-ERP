'use strict';

const {
  API_HEADERS,
  PERMISSIONS,
  cancelBackgroundJobSchema,
  createJobScheduleSchema,
  enqueueBackgroundJobSchema,
  processJobsWorkerSchema,
  resolveDeadLetterSchema,
  updateJobScheduleStatusSchema,
  uuidParamSchema
} = require('@platform/shared');
const {
  sendAccepted,
  sendCreated,
  sendPaginated,
  sendSuccess
} = require('../../../api/responses/envelope');
const {
  authenticateRequest,
  createAuthorizationGuard,
  resolveTenantContext,
  validateRequest
} = require('../../../middleware');
const { ServiceUnavailableError } = require('../../../utils/errors');
const { createNotificationChannelRegistry, notificationService } = require('../../notifications');
const { workflowService } = require('../../workflow');
const { documentsService } = require('../../documents');
const { searchService } = require('../../search');
const { inventoryService } = require('../../inventory');
const { createJobRegistry } = require('../domain/registry');
const { createQueueAdapterRegistry } = require('../infrastructure/queue/queueAdapter');
const jobService = require('../application/job.service');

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
    throw new ServiceUnavailableError('Database pool is not configured for background jobs.');
  }
  return activePool;
}

/**
 * Registers Phase 19 Background Jobs, Schedules, Worker Processing, Metrics & DLQ APIs.
 */
async function registerJobRoutes(fastify, options = {}) {
  const {
    config = {},
    pool = null,
    tenantCache = null,
    jobRegistry = null,
    customJobHandlers = null,
    jobQueueAdapter = null,
    notificationProviders = null
  } = options;

  const channelRegistry = createNotificationChannelRegistry({
    providers: notificationProviders || {}
  });

  const registry =
    jobRegistry ||
    createJobRegistry({
      notificationService,
      workflowService,
      documentsService,
      searchService,
      inventoryService,
      customHandlers: customJobHandlers || {}
    });
  const queueAdapter = createQueueAdapterRegistry({ externalAdapter: jobQueueAdapter });

  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });
  const requirePermission = createAuthorizationGuard({ pool, tenantCache });

  // 1. Operational Metrics, Registered Workloads & Queue Adapter Mode
  fastify.get(
    '/jobs/metrics',
    {
      preHandler: [requireAuth, requireTenant, requirePermission(PERMISSIONS.JOBS_QUEUE_VIEW)]
    },
    async (request, reply) => {
      const metrics = await jobService.getQueueMetrics({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext
      });
      return sendSuccess(reply, request, {
        ...metrics,
        transportMode: queueAdapter.mode,
        isExternalBrokerConfigured: queueAdapter.isExternalConfigured
      });
    }
  );

  fastify.get(
    '/jobs/registry',
    {
      preHandler: [requireAuth, requireTenant, requirePermission(PERMISSIONS.JOBS_QUEUE_VIEW)]
    },
    async (request, reply) =>
      sendSuccess(reply, request, {
        items: registry.listMetadata(),
        transportMode: queueAdapter.mode
      })
  );

  // 2. Dead-Letter Queue Inspection & Triage
  fastify.get(
    '/jobs/dead-letters',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.JOBS_DEADLETTER_MANAGE)
      ]
    },
    async (request, reply) => {
      const result = await jobService.listDeadLetters({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        query: request.query
      });
      return sendPaginated(reply, request, result);
    }
  );

  fastify.post(
    '/jobs/dead-letters/:id/resolve',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.JOBS_DEADLETTER_MANAGE),
        validateRequest({ params: uuidParamSchema, body: resolveDeadLetterSchema })
      ]
    },
    async (request, reply) => {
      const result = await jobService.resolveDeadLetter({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        deadLetterId: request.params.id,
        action: request.body.action,
        note: request.body.note,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, result);
    }
  );

  // 3. Worker Processing Trigger (Reclaims Stale Leases, Fires Due Schedules & Runs Jobs)
  fastify.post(
    '/jobs/worker/process',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.JOBS_WORKER_EXECUTE),
        validateRequest({ body: processJobsWorkerSchema })
      ]
    },
    async (request, reply) => {
      const result = await jobService.processPendingJobs({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        registry,
        channelRegistry,
        options: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, result);
    }
  );

  // 4. Jobs List, 202 Accepted Enqueue, Detail Status, Cancel & Manual Retry
  fastify.get(
    '/jobs',
    {
      preHandler: [requireAuth, requireTenant, requirePermission(PERMISSIONS.JOBS_QUEUE_VIEW)]
    },
    async (request, reply) => {
      const result = await jobService.listJobs({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        query: request.query
      });
      return sendPaginated(reply, request, result);
    }
  );

  fastify.post(
    '/jobs',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.JOBS_QUEUE_ENQUEUE),
        validateRequest({ body: enqueueBackgroundJobSchema })
      ]
    },
    async (request, reply) => {
      const headerIdempotencyKey = request.headers[API_HEADERS.IDEMPOTENCY_KEY] || null;
      const result = await jobService.enqueueJob({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        registry,
        queueAdapter,
        payload: request.body,
        idempotencyKey:
          typeof headerIdempotencyKey === 'string' && headerIdempotencyKey.trim()
            ? headerIdempotencyKey.trim()
            : null,
        context: requestMeta(request)
      });
      return sendAccepted(reply, request, result);
    }
  );

  fastify.get(
    '/jobs/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.JOBS_QUEUE_VIEW),
        validateRequest({ params: uuidParamSchema })
      ]
    },
    async (request, reply) => {
      const result = await jobService.getJobDetail({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        jobId: request.params.id
      });
      return sendSuccess(reply, request, result);
    }
  );

  fastify.post(
    '/jobs/:id/cancel',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.JOBS_QUEUE_ENQUEUE),
        validateRequest({ params: uuidParamSchema, body: cancelBackgroundJobSchema })
      ]
    },
    async (request, reply) => {
      const result = await jobService.cancelJob({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        jobId: request.params.id,
        reason: request.body.reason,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, result);
    }
  );

  fastify.post(
    '/jobs/:id/retry',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.JOBS_DEADLETTER_MANAGE),
        validateRequest({ params: uuidParamSchema })
      ]
    },
    async (request, reply) => {
      const result = await jobService.retryJob({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        jobId: request.params.id,
        note: request.body?.note || null,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, result);
    }
  );

  // 5. Recurring Schedules Management
  fastify.get(
    '/job-schedules',
    {
      preHandler: [requireAuth, requireTenant, requirePermission(PERMISSIONS.JOBS_QUEUE_VIEW)]
    },
    async (request, reply) => {
      const items = await jobService.listSchedules({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext
      });
      return sendSuccess(reply, request, { items });
    }
  );

  fastify.post(
    '/job-schedules',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.JOBS_SCHEDULES_MANAGE),
        validateRequest({ body: createJobScheduleSchema })
      ]
    },
    async (request, reply) => {
      const schedule = await jobService.createSchedule({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        registry,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, { schedule });
    }
  );

  fastify.patch(
    '/job-schedules/:id/status',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.JOBS_SCHEDULES_MANAGE),
        validateRequest({ params: uuidParamSchema, body: updateJobScheduleStatusSchema })
      ]
    },
    async (request, reply) => {
      const schedule = await jobService.updateScheduleStatus({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        scheduleId: request.params.id,
        status: request.body.status,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, { schedule });
    }
  );
}

module.exports = { registerJobRoutes };
