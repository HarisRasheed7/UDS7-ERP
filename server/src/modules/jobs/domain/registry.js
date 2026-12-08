'use strict';

const { PERMISSIONS } = require('@platform/shared');
const { ValidationError } = require('../../../utils/errors');

/**
 * Declarative registry mapping job types to controlled least-privilege service identities,
 * execution authorization modes (`REQUESTER_SCOPED` vs `SCOPED_SERVICE_IDENTITY`),
 * queue routing, default retry/backoff policies, and safe execution handlers.
 *
 * Notice (`docs/26` Sec 144 & 147):
 * - Background workers NEVER execute as unrestricted tenant administrators.
 * - Export/Report workers use `REQUESTER_SCOPED`, re-verifying requester RBAC/ABAC grants at runtime.
 */
function createJobRegistry({
  notificationService = null,
  workflowService = null,
  documentsService = null,
  searchService = null,
  inventoryService = null,
  customHandlers = {}
} = {}) {
  const definitions = new Map();

  function register(definition) {
    if (!definition || !definition.jobType || typeof definition.handler !== 'function') {
      throw new ValidationError('Job registration requires jobType and handler function.');
    }

    definitions.set(definition.jobType, {
      jobType: definition.jobType,
      description: definition.description || definition.jobType,
      queueName: definition.queueName || 'DEFAULT',
      serviceIdentity: definition.serviceIdentity || 'MAINTENANCE_WORKER',
      executionIdentityMode: definition.executionIdentityMode || 'SCOPED_SERVICE_IDENTITY',
      requiredPermission: definition.requiredPermission || PERMISSIONS.JOBS_QUEUE_ENQUEUE,
      defaultMaxAttempts: Number(definition.defaultMaxAttempts || 3),
      backoffStrategy: definition.backoffStrategy || 'EXPONENTIAL',
      baseBackoffMs: Number(definition.baseBackoffMs || 1000),
      timeoutMs: Number(definition.timeoutMs || 30000),
      handler: definition.handler
    });
  }

  // 1. Notifications outbox & retry dispatch workers
  register({
    jobType: 'notifications.outbox.dispatch',
    description: 'Transforms pending transactional domain outbox events into tenant notifications',
    queueName: 'NOTIFICATIONS',
    serviceIdentity: 'NOTIFICATION_WORKER',
    executionIdentityMode: 'SCOPED_SERVICE_IDENTITY',
    requiredPermission: PERMISSIONS.NOTIFICATIONS_DISPATCH_EXECUTE,
    defaultMaxAttempts: 5,
    backoffStrategy: 'EXPONENTIAL',
    baseBackoffMs: 500,
    timeoutMs: 30000,
    handler: async (payload, ctx) => {
      await ctx.updateProgress(25, 'Scanning notification outbox events');
      if (
        notificationService &&
        typeof notificationService.processOutboxNotifications === 'function'
      ) {
        const result = await notificationService.processOutboxNotifications({
          pool: ctx.pool,
          tenantContext: ctx.tenantContext,
          channelRegistry: ctx.channelRegistry,
          streamBroker: ctx.streamBroker,
          context: ctx.context
        });
        await ctx.updateProgress(100, 'Notification outbox cycle finished');
        return result;
      }

      const referenceId = payload.sourceOutboxEventId || ctx.job.id;
      const eff = await ctx.recordEffectOnce(
        `notifications.outbox:${referenceId}`,
        {
          effectType: 'NOTIFICATION_OUTBOX_MARKED',
          referenceId,
          effectPayload: { eventType: payload.eventType || 'generic' }
        },
        async () => ({ processed: true, sourceOutboxEventId: referenceId })
      );
      await ctx.updateProgress(100, 'Notification outbox recorded cleanly');
      return { recordedEffect: eff.applied, skippedDuplicate: eff.skippedDuplicate, ...eff.value };
    }
  });

  register({
    jobType: 'notifications.deliveries.process',
    description: 'Retries pending or transient-failed external notification deliveries',
    queueName: 'NOTIFICATIONS',
    serviceIdentity: 'NOTIFICATION_WORKER',
    executionIdentityMode: 'SCOPED_SERVICE_IDENTITY',
    requiredPermission: PERMISSIONS.NOTIFICATIONS_DISPATCH_EXECUTE,
    defaultMaxAttempts: 4,
    backoffStrategy: 'EXPONENTIAL',
    baseBackoffMs: 1000,
    timeoutMs: 30000,
    handler: async (payload, ctx) => {
      await ctx.updateProgress(30, 'Processing pending notification deliveries');
      if (
        notificationService &&
        typeof notificationService.processPendingDeliveries === 'function'
      ) {
        const result = await notificationService.processPendingDeliveries({
          pool: ctx.pool,
          tenantContext: ctx.tenantContext,
          limit: payload.limit || 25,
          channelRegistry: ctx.channelRegistry,
          streamBroker: ctx.streamBroker
        });
        await ctx.updateProgress(100, 'Delivery retry batch complete');
        return result;
      }
      await ctx.updateProgress(100, 'Delivery retry noop (no external provider)');
      return { processed: 0 };
    }
  });

  // 2. Workflow SLA escalation scanner
  register({
    jobType: 'workflow.escalations.process',
    description: 'Processes overdue approval steps and escalations safely',
    queueName: 'WORKFLOW',
    serviceIdentity: 'WORKFLOW_WORKER',
    executionIdentityMode: 'SCOPED_SERVICE_IDENTITY',
    requiredPermission: PERMISSIONS.WORKFLOW_APPROVALS_ESCALATE,
    defaultMaxAttempts: 3,
    backoffStrategy: 'EXPONENTIAL',
    baseBackoffMs: 1000,
    timeoutMs: 30000,
    handler: async (payload, ctx) => {
      await ctx.updateProgress(25, 'Checking due workflow approval escalations');
      if (workflowService && typeof workflowService.processDueEscalations === 'function') {
        const result = await workflowService.processDueEscalations({
          pool: ctx.pool,
          tenantContext: ctx.tenantContext,
          context: ctx.context
        });
        await ctx.updateProgress(100, 'Workflow escalations processed');
        return result;
      }
      await ctx.updateProgress(100, 'Workflow escalation sweep checked');
      return { escalatedCount: 0 };
    }
  });

  // 3. Requester-scoped Export / Report generation worker (docs/26 Sec 147)
  register({
    jobType: 'exports.dataset.generate',
    description:
      'Generates tenant-scoped report/export datasets strictly under requester permissions',
    queueName: 'EXPORTS',
    serviceIdentity: 'EXPORT_WORKER',
    executionIdentityMode: 'REQUESTER_SCOPED',
    requiredPermission: PERMISSIONS.AUDIT_LOGS_EXPORT,
    defaultMaxAttempts: 3,
    backoffStrategy: 'EXPONENTIAL',
    baseBackoffMs: 500,
    timeoutMs: 60000,
    handler: async (payload, ctx) => {
      const exportRef = String(payload.exportId || ctx.job.id);
      await ctx.updateProgress(40, 'Validating requester authorization and compiling export');
      const eff = await ctx.recordEffectOnce(
        `export.generate:${exportRef}`,
        {
          effectType: 'DATASET_EXPORT_ARTIFACT',
          referenceId: exportRef,
          effectPayload: {
            dataset: payload.dataset || 'audit_logs',
            format: payload.format || 'CSV',
            companyId: ctx.tenantContext.companyId || null
          }
        },
        async () => ({
          exportId: exportRef,
          dataset: payload.dataset || 'audit_logs',
          format: payload.format || 'CSV',
          generatedByUserId: ctx.tenantContext.userId,
          generatedAt: new Date().toISOString()
        })
      );
      await ctx.updateProgress(100, 'Export artifact finalized');
      return { ...eff.value, skippedDuplicate: eff.skippedDuplicate };
    }
  });

  // 4. Document retention / storage health check worker
  register({
    jobType: 'documents.retention.audit',
    description: 'Reviews quarantined and retention-due tenant documents without privilege bypass',
    queueName: 'MAINTENANCE',
    serviceIdentity: 'REPORT_WORKER',
    executionIdentityMode: 'REQUESTER_SCOPED',
    requiredPermission: PERMISSIONS.DOCUMENTS_ADMIN_MANAGE,
    defaultMaxAttempts: 3,
    backoffStrategy: 'FIXED',
    baseBackoffMs: 2000,
    timeoutMs: 45000,
    handler: async (payload, ctx) => {
      await ctx.updateProgress(40, 'Inspecting tenant documents retention policy');
      let documentCount = 0;
      if (documentsService && typeof documentsService.listDocuments === 'function') {
        const listRes = await documentsService.listDocuments({
          pool: ctx.pool,
          tenantContext: ctx.tenantContext,
          query: { page: 1, pageSize: 10 }
        });
        documentCount = Number(listRes?.total ?? listRes?.items?.length ?? 0);
      } else {
        const countRes = await ctx.client.query(
          `SELECT COUNT(*)::int AS cnt FROM documents WHERE organization_id = $1 AND deleted_at IS NULL`,
          [ctx.tenantContext.organizationId]
        );
        documentCount = Number(countRes.rows[0]?.cnt || 0);
      }
      await ctx.updateProgress(100, 'Document retention audit completed');
      return { auditedDocuments: documentCount, batchTag: payload.batchTag || 'default' };
    }
  });

  // 5. Integration webhook/sync dispatch pattern
  register({
    jobType: 'integrations.webhook.sync',
    description: 'Idempotently dispatches or synchronizes external integration events',
    queueName: 'INTEGRATIONS',
    serviceIdentity: 'INTEGRATION_WORKER',
    executionIdentityMode: 'SCOPED_SERVICE_IDENTITY',
    requiredPermission: PERMISSIONS.JOBS_QUEUE_ENQUEUE,
    defaultMaxAttempts: 5,
    backoffStrategy: 'EXPONENTIAL',
    baseBackoffMs: 1000,
    timeoutMs: 30000,
    handler: async (payload, ctx) => {
      const syncKey = String(payload.syncKey || payload.sourceOutboxEventId || ctx.job.id);
      await ctx.updateProgress(50, 'Executing idempotent integration sync effect');
      const eff = await ctx.recordEffectOnce(
        `integration.sync:${syncKey}`,
        {
          effectType: 'INTEGRATION_SYNC_DISPATCHED',
          referenceId: syncKey,
          effectPayload: {
            target: payload.target || 'webhook',
            eventType: payload.eventType || 'sync'
          }
        },
        async () => ({ syncKey, syncedAt: new Date().toISOString() })
      );
      await ctx.updateProgress(100, 'Integration sync recorded');
      return { ...eff.value, skippedDuplicate: eff.skippedDuplicate };
    }
  });

  // 6. Data consistency anomaly check (docs/13 Sec 148)
  register({
    jobType: 'consistency.ledger.check',
    description: 'Scans tenant integrity invariants across workflow/outbox/job queues',
    queueName: 'MAINTENANCE',
    serviceIdentity: 'MAINTENANCE_WORKER',
    executionIdentityMode: 'SCOPED_SERVICE_IDENTITY',
    requiredPermission: PERMISSIONS.JOBS_QUEUE_VIEW,
    defaultMaxAttempts: 2,
    backoffStrategy: 'FIXED',
    baseBackoffMs: 1000,
    timeoutMs: 30000,
    handler: async (_payload, ctx) => {
      await ctx.updateProgress(50, 'Running tenant consistency invariants check');
      const outboxRes = await ctx.client.query(
        `SELECT COUNT(*)::int AS dead_outbox
         FROM domain_outbox_events
         WHERE organization_id = $1 AND status = 'DEAD_LETTER'`,
        [ctx.tenantContext.organizationId]
      );
      await ctx.updateProgress(100, 'Consistency check finished');
      return {
        deadOutboxCount: Number(outboxRes.rows[0]?.dead_outbox || 0),
        checkedAt: new Date().toISOString()
      };
    }
  });

  // 7. Search index incremental sync & full rebuild background jobs (Phase 20)
  register({
    jobType: 'search.index.sync',
    description: 'Reconciles pending outbox events cleanly into tenant search projections',
    queueName: 'MAINTENANCE',
    serviceIdentity: 'SYNC_WORKER',
    executionIdentityMode: 'SCOPED_SERVICE_IDENTITY',
    requiredPermission: PERMISSIONS.SEARCH_INDEX_MANAGE,
    defaultMaxAttempts: 3,
    backoffStrategy: 'EXPONENTIAL',
    baseBackoffMs: 500,
    timeoutMs: 60000,
    handler: async (payload, ctx) => {
      await ctx.updateProgress(25, 'Reconciling tenant search index outbox events');
      if (searchService && typeof searchService.syncOrRebuildIndex === 'function') {
        const res = await searchService.syncOrRebuildIndex({
          pool: ctx.pool,
          tenantContext: ctx.tenantContext,
          mode: 'INCREMENTAL',
          simulateFailure: Boolean(payload.simulateFailure),
          context: ctx.context
        });
        await ctx.updateProgress(100, 'Search index sync finished');
        return res;
      }
      return { skipped: true };
    }
  });

  register({
    jobType: 'search.index.rebuild',
    description: 'Rebuilds authoritative tenant search projections and removes stale orphans',
    queueName: 'MAINTENANCE',
    serviceIdentity: 'SYNC_WORKER',
    executionIdentityMode: 'SCOPED_SERVICE_IDENTITY',
    requiredPermission: PERMISSIONS.SEARCH_INDEX_MANAGE,
    defaultMaxAttempts: 3,
    backoffStrategy: 'FIXED',
    baseBackoffMs: 1000,
    timeoutMs: 120000,
    handler: async (_payload, ctx) => {
      await ctx.updateProgress(20, 'Rebuilding tenant search index projections');
      if (searchService && typeof searchService.syncOrRebuildIndex === 'function') {
        const res = await searchService.syncOrRebuildIndex({
          pool: ctx.pool,
          tenantContext: ctx.tenantContext,
          mode: 'REBUILD',
          context: ctx.context
        });
        await ctx.updateProgress(100, 'Search index rebuild finished');
        return res;
      }
      return { skipped: true };
    }
  });

  // 8. Inventory ledger-to-balance reconciliation worker (Phase 21)
  register({
    jobType: 'inventory.reconcile',
    description:
      'Verifies stock balances against immutable stock movements ledger and active reservations',
    queueName: 'MAINTENANCE',
    serviceIdentity: 'INVENTORY_RECONCILE_WORKER',
    executionIdentityMode: 'SCOPED_SERVICE_IDENTITY',
    requiredPermission: PERMISSIONS.INVENTORY_RECONCILE_EXECUTE,
    defaultMaxAttempts: 3,
    backoffStrategy: 'EXPONENTIAL',
    baseBackoffMs: 1000,
    timeoutMs: 120000,
    handler: async (payload, ctx) => {
      await ctx.updateProgress(25, 'Running inventory stock ledger reconciliation');
      if (inventoryService && typeof inventoryService.reconcileInventoryInTx === 'function') {
        const result = await ctx.withTenantTx((client) =>
          inventoryService.reconcileInventoryInTx(client, ctx.tenantContext, {
            repairBalances: Boolean(payload.repairBalances),
            context: ctx.context
          })
        );
        await ctx.updateProgress(100, 'Inventory reconciliation finished');
        return result;
      }
      return { skipped: true };
    }
  });

  // Allow dependency-injected custom or module-specific handlers cleanly
  for (const [key, def] of Object.entries(customHandlers || {})) {
    if (typeof def === 'function') {
      register({ jobType: key, handler: def });
    } else if (def && typeof def === 'object') {
      register({ jobType: key, ...def });
    }
  }

  return {
    register,
    has(jobType) {
      return definitions.has(jobType);
    },
    get(jobType) {
      return definitions.get(jobType) || null;
    },
    listMetadata() {
      return Array.from(definitions.values()).map((def) => ({
        jobType: def.jobType,
        description: def.description,
        queueName: def.queueName,
        serviceIdentity: def.serviceIdentity,
        executionIdentityMode: def.executionIdentityMode,
        requiredPermission: def.requiredPermission,
        defaultMaxAttempts: def.defaultMaxAttempts,
        backoffStrategy: def.backoffStrategy,
        baseBackoffMs: def.baseBackoffMs,
        timeoutMs: def.timeoutMs
      }));
    }
  };
}

module.exports = { createJobRegistry };
