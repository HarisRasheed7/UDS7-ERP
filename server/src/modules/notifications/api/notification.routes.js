'use strict';

const {
  PERMISSIONS,
  createNotificationRuleSchema,
  createNotificationTemplateSchema,
  dispatchNotificationSchema,
  markNotificationsBatchSchema,
  updateNotificationPreferenceSchema,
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
const {
  createNotificationChannelRegistry
} = require('../infrastructure/providers/channelRegistry');
const { NotificationStreamBroker } = require('../infrastructure/realtime/streamBroker');
const notificationService = require('../application/notification.service');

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
    throw new ServiceUnavailableError('Database pool is not configured for notifications.');
  }
  return activePool;
}

async function registerNotificationRoutes(fastify, options = {}) {
  const {
    config = {},
    pool = null,
    tenantCache = null,
    notificationProviders = null,
    streamBroker = new NotificationStreamBroker()
  } = options;

  const channelRegistry = createNotificationChannelRegistry({
    providers: notificationProviders || {}
  });
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });
  const requirePermission = createAuthorizationGuard({ pool, tenantCache });

  // 1. User Notification Inbox, Unread Count & Read/Dismiss State
  fastify.get(
    '/notifications',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.NOTIFICATIONS_INBOX_VIEW)
      ]
    },
    async (request, reply) => {
      const result = await notificationService.listMyNotifications({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        query: request.query
      });
      return sendSuccess(reply, request, result);
    }
  );

  fastify.get(
    '/notifications/unread-count',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.NOTIFICATIONS_INBOX_VIEW)
      ]
    },
    async (request, reply) => {
      const result = await notificationService.getUnreadCount({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext
      });
      return sendSuccess(reply, request, result);
    }
  );

  // Real-Time Server-Sent Events Stream (with graceful disconnect cleanup)
  fastify.get(
    '/notifications/stream',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.NOTIFICATIONS_INBOX_VIEW)
      ]
    },
    async (request, reply) => {
      reply.hijack();
      reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no'
      });

      const sendEvent = (eventName, data) => {
        if (reply.raw.destroyed || reply.raw.writableEnded) return;
        reply.raw.write(`event: ${eventName}\n`);
        reply.raw.write(`data: ${JSON.stringify(data)}\n\n`);
      };

      const initial = await notificationService.getUnreadCount({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext
      });
      sendEvent('unread.updated', initial);

      const unsubscribe = streamBroker.subscribe(
        request.tenantContext.organizationId,
        request.tenantContext.userId,
        sendEvent
      );
      const keepalive = setInterval(() => {
        if (!reply.raw.destroyed && !reply.raw.writableEnded) {
          reply.raw.write(': keepalive\n\n');
        }
      }, 25000);

      request.raw.on('close', () => {
        clearInterval(keepalive);
        unsubscribe();
      });
    }
  );

  fastify.get(
    '/notifications/deliveries/failures',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.NOTIFICATIONS_ADMIN_VIEW)
      ]
    },
    async (request, reply) => {
      const deliveries = await notificationService.listDeliveryFailures({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        query: request.query
      });
      return sendSuccess(reply, request, { deliveries });
    }
  );

  fastify.get(
    '/notifications/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.NOTIFICATIONS_INBOX_VIEW),
        validateRequest({ params: uuidParamSchema })
      ]
    },
    async (request, reply) => {
      const notification = await notificationService.getNotificationDetail({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache: tenantCache ?? request.tenantCache ?? null,
        id: request.params.id
      });
      return sendSuccess(reply, request, { notification });
    }
  );

  fastify.post(
    '/notifications/:id/read',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.NOTIFICATIONS_INBOX_MANAGE),
        validateRequest({ params: uuidParamSchema })
      ]
    },
    async (request, reply) => {
      const result = await notificationService.markRead({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        streamBroker,
        id: request.params.id
      });
      return sendSuccess(reply, request, result);
    }
  );

  fastify.post(
    '/notifications/read-all',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.NOTIFICATIONS_INBOX_MANAGE),
        validateRequest({ body: markNotificationsBatchSchema })
      ]
    },
    async (request, reply) => {
      const result = await notificationService.markAllRead({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        streamBroker,
        payload: request.body
      });
      return sendSuccess(reply, request, result);
    }
  );

  fastify.post(
    '/notifications/:id/dismiss',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.NOTIFICATIONS_INBOX_MANAGE),
        validateRequest({ params: uuidParamSchema })
      ]
    },
    async (request, reply) => {
      const result = await notificationService.dismissNotification({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        streamBroker,
        id: request.params.id
      });
      return sendSuccess(reply, request, result);
    }
  );

  // 2. User Preferences
  fastify.get(
    '/notification-preferences',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.NOTIFICATIONS_INBOX_VIEW)
      ]
    },
    async (request, reply) => {
      const preferences = await notificationService.getMyPreferences({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext
      });
      return sendSuccess(reply, request, { preferences });
    }
  );

  fastify.put(
    '/notification-preferences',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.NOTIFICATIONS_INBOX_MANAGE),
        validateRequest({ body: updateNotificationPreferenceSchema })
      ]
    },
    async (request, reply) => {
      const preference = await notificationService.upsertMyPreference({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, { preference });
    }
  );

  // 3. Versioned Templates & Event Trigger Rules
  fastify.get(
    '/notification-templates',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.NOTIFICATIONS_TEMPLATES_VIEW)
      ]
    },
    async (request, reply) => {
      const templates = await notificationService.listTemplates({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        query: request.query
      });
      return sendSuccess(reply, request, { templates });
    }
  );

  fastify.post(
    '/notification-templates',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.NOTIFICATIONS_TEMPLATES_MANAGE),
        validateRequest({ body: createNotificationTemplateSchema })
      ]
    },
    async (request, reply) => {
      const template = await notificationService.createTemplate({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, { template });
    }
  );

  fastify.get(
    '/notification-rules',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.NOTIFICATIONS_TEMPLATES_VIEW)
      ]
    },
    async (request, reply) => {
      const rules = await notificationService.listRules({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        query: request.query
      });
      return sendSuccess(reply, request, { rules });
    }
  );

  fastify.post(
    '/notification-rules',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.NOTIFICATIONS_RULES_MANAGE),
        validateRequest({ body: createNotificationRuleSchema })
      ]
    },
    async (request, reply) => {
      const rule = await notificationService.createRule({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, { rule });
    }
  );

  // 4. Dispatch, Outbox Consumption, Retry Sweep & Manual Dead-Letter Retry
  fastify.post(
    '/notifications/dispatch',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.NOTIFICATIONS_DISPATCH_EXECUTE),
        validateRequest({ body: dispatchNotificationSchema })
      ]
    },
    async (request, reply) => {
      const result = await notificationService.dispatchNotification({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache: tenantCache ?? request.tenantCache ?? null,
        channelRegistry,
        streamBroker,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, result);
    }
  );

  fastify.post(
    '/notifications/outbox/process',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.NOTIFICATIONS_DISPATCH_EXECUTE)
      ]
    },
    async (request, reply) => {
      const result = await notificationService.processOutboxNotifications({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache: tenantCache ?? request.tenantCache ?? null,
        channelRegistry,
        streamBroker,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, result);
    }
  );

  fastify.post(
    '/notifications/deliveries/process',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.NOTIFICATIONS_DISPATCH_EXECUTE)
      ]
    },
    async (request, reply) => {
      const result = await notificationService.processPendingDeliveries({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        channelRegistry,
        asOfIso: request.body?.asOfIso || null
      });
      return sendSuccess(reply, request, result);
    }
  );

  fastify.post(
    '/notifications/deliveries/:id/retry',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.NOTIFICATIONS_DISPATCH_EXECUTE),
        validateRequest({ params: uuidParamSchema })
      ]
    },
    async (request, reply) => {
      const delivery = await notificationService.retryDeliveryById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        channelRegistry,
        deliveryId: request.params.id
      });
      return sendSuccess(reply, request, { delivery });
    }
  );
}

module.exports = { registerNotificationRoutes };
