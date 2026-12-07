'use strict';

const { AUDIT_OUTCOMES, PERMISSIONS } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { evaluateAuthorization } = require('../../../authorization');
const { recordAuditEvent } = require('../../../audit');
const { TenantOutboxRunner } = require('../../../tenancy');
const { ForbiddenError, NotFoundError } = require('../../../utils/errors');
const templatesDomain = require('../domain/templates');
const engine = require('../domain/engine');
const repo = require('../infrastructure/repositories/notification.repository');

async function executeChannelDelivery(
  client,
  organizationId,
  deliveryRow,
  { channelRegistry, emailInfo = null, payload, nowDate = new Date() }
) {
  try {
    const result = await channelRegistry.deliverViaChannel(deliveryRow.channel, {
      organizationId,
      notificationId: deliveryRow.notification_id,
      recipientId: deliveryRow.recipient_id,
      userId: deliveryRow.user_id,
      recipientEmail: emailInfo?.email || null,
      recipientName: emailInfo?.fullName || null,
      title: payload.title,
      summary: deliveryRow.channel === 'IN_APP' ? payload.summary : payload.safeExternalSummary,
      actionUrl: payload.actionUrl
    });

    if (result.status === 'SKIPPED_UNCONFIGURED') {
      return repo.updateDeliveryOutcome(client, organizationId, deliveryRow.id, {
        status: 'SKIPPED_UNCONFIGURED',
        provider: result.provider,
        failureReason: result.reason,
        failureCategory: 'UNCONFIGURED',
        nextRetryAt: null
      });
    }

    const nowIso = nowDate.toISOString();
    return repo.updateDeliveryOutcome(client, organizationId, deliveryRow.id, {
      status: result.status,
      provider: result.provider,
      attemptCount: Number(deliveryRow.attempt_count || 0) + 1,
      nextRetryAt: null,
      sentAt: nowIso,
      deliveredAt: result.status === 'DELIVERED' ? nowIso : null,
      providerMessageId: result.providerMessageId,
      failureReason: null,
      failureCategory: null
    });
  } catch (err) {
    const transition = engine.computeDeliveryFailureTransition({
      attemptCount: deliveryRow.attempt_count,
      maxAttempts: deliveryRow.max_attempts,
      error: err,
      nowDate
    });

    return repo.updateDeliveryOutcome(client, organizationId, deliveryRow.id, {
      status: transition.status,
      attemptCount: transition.attemptCount,
      nextRetryAt: transition.nextRetryAt,
      failedAt: nowDate.toISOString(),
      failureReason: err?.message || 'Channel delivery failure',
      failureCategory: transition.failureCategory
    });
  }
}

// ---------------------------------------------------------------------------
// 1. Templates, Rules & Preferences
// ---------------------------------------------------------------------------

async function listTemplates({ pool, tenantContext, query = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) =>
    repo.listTemplates(client, tenantContext.organizationId, {
      eventType: query.eventType || undefined,
      channel: query.channel || undefined
    })
  );
}

async function createTemplate({ pool, tenantContext, payload, context = {} }) {
  if (payload.actionPathTemplate) {
    templatesDomain.sanitizeNotificationActionUrl(payload.actionPathTemplate);
  }

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const created = await repo.insertTemplateVersion(client, tenantContext.organizationId, {
      ...payload,
      createdBy: tenantContext.userId,
      updatedBy: tenantContext.userId
    });

    await recordAuditEvent(client, tenantContext, {
      action: 'NOTIFICATION_TEMPLATE_CREATED',
      entityType: 'NOTIFICATION_TEMPLATE',
      entityId: created.id,
      outcome: AUDIT_OUTCOMES.SUCCESS,
      module: 'notifications',
      summary: `Created notification template ${created.template_key} (${created.channel} v${created.version})`,
      newState: created,
      ipAddress: context.ip || null
    });

    return created;
  });
}

async function listRules({ pool, tenantContext, query = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) =>
    repo.listRules(client, tenantContext.organizationId, {
      eventType: query.eventType || undefined
    })
  );
}

async function createRule({ pool, tenantContext, payload, context = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const created = await repo.insertRule(client, tenantContext.organizationId, {
      ...payload,
      createdBy: tenantContext.userId,
      updatedBy: tenantContext.userId
    });

    await recordAuditEvent(client, tenantContext, {
      action: 'NOTIFICATION_RULE_CREATED',
      entityType: 'NOTIFICATION_RULE',
      entityId: created.id,
      outcome: AUDIT_OUTCOMES.SUCCESS,
      module: 'notifications',
      summary: `Created notification rule ${created.rule_key} for event ${created.event_type}`,
      newState: created,
      ipAddress: context.ip || null
    });

    return created;
  });
}

async function getMyPreferences({ pool, tenantContext }) {
  return withTenantTransaction(pool, tenantContext, async (client) =>
    repo.listUserPreferences(client, tenantContext.organizationId, tenantContext.userId)
  );
}

async function upsertMyPreference({ pool, tenantContext, payload, context = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const saved = await repo.upsertUserPreference(
      client,
      tenantContext.organizationId,
      tenantContext.userId,
      payload
    );

    await recordAuditEvent(client, tenantContext, {
      action: 'NOTIFICATION_PREFERENCE_UPDATED',
      entityType: 'NOTIFICATION_PREFERENCE',
      entityId: saved.id,
      outcome: AUDIT_OUTCOMES.SUCCESS,
      module: 'notifications',
      summary: `Updated ${saved.category}/${saved.channel} notification preference (enabled=${saved.is_enabled})`,
      newState: saved,
      ipAddress: context.ip || null
    });

    return saved;
  });
}

// ---------------------------------------------------------------------------
// 2. Centralized Permission-Aware Dispatch & Deduplication
// ---------------------------------------------------------------------------

async function dispatchCoreInTransaction(
  client,
  {
    pool,
    tenantContext,
    tenantCache = null,
    channelRegistry,
    streamBroker = null,
    payload,
    sourceEventId = null,
    context = {}
  }
) {
  const actionUrl = templatesDomain.sanitizeNotificationActionUrl(payload.actionUrl);
  const nowDate = new Date();
  const dedupKey = engine.buildDedupKey({
    explicitKey: payload.dedupKey,
    eventType: payload.eventType,
    entityType: payload.entityType,
    entityId: payload.entityId,
    cooldownSeconds: payload.cooldownSeconds,
    nowMs: nowDate.getTime()
  });

  // Cooldown / Event Deduplication short-circuit
  if (dedupKey) {
    const existing = await repo.findExistingNotificationByDedup(
      client,
      tenantContext.organizationId,
      dedupKey
    );
    if (existing) {
      return { notification: existing, deduplicated: true, recipientCount: 0, deliveries: [] };
    }
  }

  // Render versioned IN_APP template if available or use payload/fallback text
  const templateRow = await repo.findActiveTemplate(client, tenantContext.organizationId, {
    templateKey: payload.templateKey,
    eventType: payload.eventType,
    channel: 'IN_APP'
  });

  const variables = {
    ...(payload.variables || {}),
    entityType: payload.entityType || '',
    entityId: payload.entityId || '',
    eventType: payload.eventType
  };

  const title = templateRow
    ? templatesDomain.renderTemplateString(templateRow.title_template, variables, {
        escapeValues: false
      })
    : payload.title || `Event: ${payload.eventType}`;
  const summary = templateRow
    ? templatesDomain.renderTemplateString(templateRow.body_template, variables, {
        escapeValues: true
      })
    : payload.summary || payload.title || `Notification for ${payload.eventType}`;
  const resolvedActionUrl =
    actionUrl ||
    (templateRow?.action_path_template
      ? templatesDomain.sanitizeNotificationActionUrl(
          templatesDomain.renderTemplateString(templateRow.action_path_template, variables, {
            escapeValues: false
          })
        )
      : null);

  const sensitivityLevel = payload.sensitivityLevel || templateRow?.sensitivity_level || 'NORMAL';
  const requiredPermission = payload.requiredPermission || templateRow?.required_permission || null;
  const isMandatory = Boolean(payload.isMandatory || templateRow?.is_mandatory);

  const safeExternalSummary = templatesDomain.buildSafeExternalSummary({
    title,
    summary,
    sensitivityLevel,
    actionUrl: resolvedActionUrl
  });

  // Resolve candidate recipients from explicit IDs and/or roles
  const roleUserIds = await repo.listActiveUserIdsByRoleCodes(
    client,
    tenantContext.organizationId,
    payload.recipientRoleCodes || []
  );
  const candidateIds = Array.from(
    new Set([...(payload.recipientUserIds || []), ...roleUserIds].filter(Boolean))
  );

  // Filter strictly by tenant membership, permission, and company/branch scope!
  const authorizedUserIds = [];
  const excludedUnauthorizedIds = [];
  const permissionToCheck = requiredPermission || PERMISSIONS.NOTIFICATIONS_INBOX_VIEW;

  for (const candidateUserId of candidateIds) {
    const decision = await evaluateAuthorization({
      pool,
      tenantContext: { ...tenantContext, userId: candidateUserId },
      permissionCode: permissionToCheck,
      scope: {
        companyId: payload.companyId || undefined,
        branchId: payload.branchId || undefined
      },
      tenantCache
    });
    if (decision.allowed) {
      authorizedUserIds.push(candidateUserId);
    } else {
      excludedUnauthorizedIds.push(candidateUserId);
    }
  }

  const notification = await repo.insertNotificationRecord(client, tenantContext.organizationId, {
    sourceEventId,
    eventType: payload.eventType,
    category: payload.category || templateRow?.category || 'SYSTEM',
    severity: payload.severity || 'INFO',
    priority: payload.priority || 'NORMAL',
    entityType: payload.entityType,
    entityId: payload.entityId,
    companyId: payload.companyId,
    branchId: payload.branchId,
    templateId: templateRow?.id || null,
    templateVersion: templateRow?.version || null,
    title,
    summary,
    safeExternalSummary,
    actionUrl: resolvedActionUrl,
    sensitivityLevel,
    requiredPermission,
    isMandatory,
    groupKey: payload.groupKey || null,
    dedupKey,
    metadata: {
      ...(payload.metadata || {}),
      excludedUnauthorizedCount: excludedUnauthorizedIds.length
    },
    expiresAt: payload.expiresAt || null,
    createdBy: tenantContext.userId || null
  });

  if (!notification) {
    const conflictExisting = await repo.findExistingNotificationByDedup(
      client,
      tenantContext.organizationId,
      dedupKey
    );
    return {
      notification: conflictExisting,
      deduplicated: true,
      recipientCount: 0,
      deliveries: []
    };
  }

  const emailMap = await repo.listUserEmailsMap(
    client,
    tenantContext.organizationId,
    authorizedUserIds
  );
  const deliveries = [];

  for (const recipientUserId of authorizedUserIds) {
    const recipient = await repo.insertRecipientRecord(client, tenantContext.organizationId, {
      notificationId: notification.id,
      userId: recipientUserId,
      requiredPermission,
      dedupKey
    });
    if (!recipient) continue;

    const userPrefs = await repo.listUserPreferences(
      client,
      tenantContext.organizationId,
      recipientUserId
    );
    const channelPlan = engine.resolveRecipientChannelPlan({
      requestedChannels: payload.channels || ['IN_APP'],
      userPreferences: userPrefs,
      category: notification.category,
      priority: notification.priority,
      isMandatory,
      nowDate
    });

    for (const planItem of channelPlan) {
      if (planItem.action === 'SUPPRESS') {
        const suppressed = await repo.insertDeliveryRecord(client, tenantContext.organizationId, {
          notificationId: notification.id,
          recipientId: recipient.id,
          userId: recipientUserId,
          channel: planItem.channel,
          provider: 'preference_filter',
          status: 'SUPPRESSED_BY_PREFERENCE',
          maxAttempts: payload.maxAttempts || 3,
          failureReason: planItem.reason
        });
        if (suppressed) deliveries.push(suppressed);
        continue;
      }

      if (planItem.action === 'DELAY_QUIET_HOURS') {
        const delayed = await repo.insertDeliveryRecord(client, tenantContext.organizationId, {
          notificationId: notification.id,
          recipientId: recipient.id,
          userId: recipientUserId,
          channel: planItem.channel,
          provider: 'quiet_hours_scheduler',
          status: 'DELAYED_QUIET_HOURS',
          maxAttempts: payload.maxAttempts || 3,
          failureReason: planItem.reason
        });
        if (delayed) deliveries.push(delayed);
        continue;
      }

      const queued = await repo.insertDeliveryRecord(client, tenantContext.organizationId, {
        notificationId: notification.id,
        recipientId: recipient.id,
        userId: recipientUserId,
        channel: planItem.channel,
        provider: planItem.channel.toLowerCase(),
        status: 'QUEUED',
        maxAttempts: payload.maxAttempts || 3,
        idempotencyKey: `${notification.id}:${recipient.id}:${planItem.channel}`,
        payloadSnapshot: {
          title: notification.title,
          summary:
            planItem.channel === 'IN_APP'
              ? notification.summary
              : notification.safe_external_summary,
          actionUrl: notification.action_url
        }
      });

      if (queued) {
        const updatedDel = await executeChannelDelivery(
          client,
          tenantContext.organizationId,
          queued,
          {
            channelRegistry,
            emailInfo: emailMap.get(recipientUserId) || null,
            payload: {
              title: notification.title,
              summary: notification.summary,
              safeExternalSummary: notification.safe_external_summary,
              actionUrl: notification.action_url
            },
            nowDate
          }
        );
        deliveries.push(updatedDel);
      }
    }

    if (streamBroker) {
      streamBroker.publishToUser(
        tenantContext.organizationId,
        recipientUserId,
        'notification.created',
        {
          id: notification.id,
          recipientId: recipient.id,
          title: notification.title,
          category: notification.category,
          severity: notification.severity
        }
      );
    }
  }

  await recordAuditEvent(client, tenantContext, {
    action: 'NOTIFICATION_DISPATCHED',
    entityType: 'NOTIFICATION',
    entityId: notification.id,
    outcome: AUDIT_OUTCOMES.SUCCESS,
    module: 'notifications',
    summary: `Dispatched ${notification.event_type} to ${authorizedUserIds.length} authorized user(s) (${excludedUnauthorizedIds.length} unauthorized excluded)`,
    newState: {
      category: notification.category,
      recipientCount: authorizedUserIds.length,
      excludedUnauthorizedCount: excludedUnauthorizedIds.length
    },
    ipAddress: context.ip || null
  });

  return {
    notification,
    deduplicated: false,
    recipientCount: authorizedUserIds.length,
    excludedUnauthorizedCount: excludedUnauthorizedIds.length,
    deliveries
  };
}

async function dispatchNotification({
  pool,
  tenantContext,
  tenantCache = null,
  channelRegistry,
  streamBroker = null,
  payload,
  context = {}
}) {
  return withTenantTransaction(pool, tenantContext, async (client) =>
    dispatchCoreInTransaction(client, {
      pool,
      tenantContext,
      tenantCache,
      channelRegistry,
      streamBroker,
      payload,
      context
    })
  );
}

/**
 * Consumes pending `domain_outbox_events` strictly inside PostgreSQL RLS for active org,
 * resolving configured `notification_rules` or default event formatting into authorized user alerts.
 */
async function processOutboxNotifications({
  pool,
  tenantContext,
  tenantCache = null,
  channelRegistry,
  streamBroker = null,
  context = {}
}) {
  const dispatched = [];
  const res = await TenantOutboxRunner.processPendingForOrganization(
    pool,
    tenantContext.organizationId,
    async (outboxRow, jobContext, client) => {
      const rules = await repo.findActiveRulesForEvent(
        client,
        tenantContext.organizationId,
        outboxRow.event_type
      );

      if (rules.length > 0) {
        for (const rule of rules) {
          const out = await dispatchCoreInTransaction(client, {
            pool,
            tenantContext: jobContext,
            tenantCache,
            channelRegistry,
            streamBroker,
            sourceEventId: outboxRow.id,
            payload: {
              eventType: outboxRow.event_type,
              templateKey: rule.template_key,
              ruleKey: rule.rule_key,
              category: rule.category,
              severity: rule.severity,
              priority: rule.priority,
              channels: rule.channels || ['IN_APP'],
              recipientRoleCodes: rule.recipient_roles || [],
              recipientUserIds:
                rule.recipient_strategy === 'ACTOR' && jobContext.userId ? [jobContext.userId] : [],
              requiredPermission: rule.required_permission || null,
              sensitivityLevel: rule.sensitivity_level || 'NORMAL',
              isMandatory: rule.is_mandatory,
              cooldownSeconds: rule.cooldown_seconds || 0,
              entityType: outboxRow.aggregate_type,
              entityId: outboxRow.aggregate_id,
              companyId: outboxRow.payload?.companyId || jobContext.companyId || null,
              branchId: outboxRow.payload?.branchId || jobContext.branchId || null,
              dedupKey: `outbox:${outboxRow.id}:${rule.rule_key}`,
              variables: outboxRow.payload || {}
            },
            context
          });
          dispatched.push(out);
        }
      } else if (
        outboxRow.event_type.startsWith('approval.') ||
        outboxRow.event_type.startsWith('workflow.') ||
        outboxRow.event_type.startsWith('auth.')
      ) {
        const mapped = engine.mapDomainOutboxEventToNotificationSpec(outboxRow);
        const admins = ['OWNER', 'ORG_ADMIN'];
        const out = await dispatchCoreInTransaction(client, {
          pool,
          tenantContext: jobContext,
          tenantCache,
          channelRegistry,
          streamBroker,
          sourceEventId: outboxRow.id,
          payload: {
            ...mapped,
            eventType: outboxRow.event_type,
            recipientRoleCodes:
              mapped.category === 'SECURITY' ? admins : ['FINANCE_MANAGER', 'ORG_ADMIN', 'OWNER'],
            recipientUserIds: jobContext.userId ? [jobContext.userId] : [],
            dedupKey: `outbox:${outboxRow.id}:default`
          },
          context
        });
        dispatched.push(out);
      }
    }
  );

  return {
    outboxProcessedCount: res.processedCount,
    notificationsGenerated: dispatched.filter((d) => !d.deduplicated && d.recipientCount > 0).length
  };
}

// ---------------------------------------------------------------------------
// 3. Recipient Inbox & Delivery Retry / Dead-Letter Administration
// ---------------------------------------------------------------------------

async function listMyNotifications({ pool, tenantContext, query = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const items = await repo.listUserInbox(
      client,
      tenantContext.organizationId,
      tenantContext.userId,
      {
        unreadOnly: query.unread === 'true' || query.unread === true,
        category: query.category || undefined,
        severity: query.severity || undefined,
        search: query.search || undefined,
        page: query.page,
        pageSize: query.pageSize
      }
    );
    const unreadCount = await repo.getUserUnreadCount(
      client,
      tenantContext.organizationId,
      tenantContext.userId
    );

    return { notifications: items, unreadCount };
  });
}

async function getUnreadCount({ pool, tenantContext }) {
  return withTenantTransaction(pool, tenantContext, async (client) => ({
    unreadCount: await repo.getUserUnreadCount(
      client,
      tenantContext.organizationId,
      tenantContext.userId
    )
  }));
}

async function getNotificationDetail({ pool, tenantContext, tenantCache = null, id }) {
  const row = await withTenantTransaction(pool, tenantContext, async (client) =>
    repo.findUserNotificationById(client, tenantContext.organizationId, tenantContext.userId, id)
  );
  if (!row) {
    throw new NotFoundError('Notification not found for current user.');
  }

  // Re-verify live entity permission on open
  if (row.required_permission) {
    const decision = await evaluateAuthorization({
      pool,
      tenantContext,
      permissionCode: row.required_permission,
      scope: { companyId: row.company_id || undefined, branchId: row.branch_id || undefined },
      tenantCache
    });
    if (!decision.allowed) {
      throw new ForbiddenError(
        'Access unavailable: your permissions no longer permit viewing this notification record.'
      );
    }
  }

  return row;
}

async function markRead({ pool, tenantContext, streamBroker = null, id }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const updated = await repo.markUserNotificationRead(
      client,
      tenantContext.organizationId,
      tenantContext.userId,
      id
    );
    if (!updated) {
      throw new NotFoundError('Notification not found for current user.');
    }
    const unreadCount = await repo.getUserUnreadCount(
      client,
      tenantContext.organizationId,
      tenantContext.userId
    );
    if (streamBroker) {
      streamBroker.publishToUser(
        tenantContext.organizationId,
        tenantContext.userId,
        'unread.updated',
        {
          unreadCount
        }
      );
    }
    return { recipient: updated, unreadCount };
  });
}

async function markAllRead({ pool, tenantContext, streamBroker = null, payload = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const markedCount = await repo.markAllUserRead(
      client,
      tenantContext.organizationId,
      tenantContext.userId,
      payload
    );
    const unreadCount = await repo.getUserUnreadCount(
      client,
      tenantContext.organizationId,
      tenantContext.userId
    );
    if (streamBroker) {
      streamBroker.publishToUser(
        tenantContext.organizationId,
        tenantContext.userId,
        'unread.updated',
        {
          unreadCount
        }
      );
    }
    return { markedCount, unreadCount };
  });
}

async function dismissNotification({ pool, tenantContext, streamBroker = null, id }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const updated = await repo.dismissUserNotification(
      client,
      tenantContext.organizationId,
      tenantContext.userId,
      id
    );
    if (!updated) {
      throw new NotFoundError('Notification not found for current user.');
    }
    const unreadCount = await repo.getUserUnreadCount(
      client,
      tenantContext.organizationId,
      tenantContext.userId
    );
    if (streamBroker) {
      streamBroker.publishToUser(
        tenantContext.organizationId,
        tenantContext.userId,
        'unread.updated',
        {
          unreadCount
        }
      );
    }
    return { recipient: updated, unreadCount };
  });
}

async function processPendingDeliveries({ pool, tenantContext, channelRegistry, asOfIso = null }) {
  const effectiveNow = asOfIso ? new Date(asOfIso) : new Date();

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const due = await repo.listDueRetryDeliveries(
      client,
      tenantContext.organizationId,
      effectiveNow.toISOString()
    );
    const emailMap = await repo.listUserEmailsMap(
      client,
      tenantContext.organizationId,
      Array.from(new Set(due.map((d) => d.user_id)))
    );

    const processed = [];
    for (const delRow of due) {
      const updated = await executeChannelDelivery(client, tenantContext.organizationId, delRow, {
        channelRegistry,
        emailInfo: emailMap.get(delRow.user_id) || null,
        payload: {
          title: delRow.title,
          summary: delRow.summary,
          safeExternalSummary: delRow.safe_external_summary,
          actionUrl: delRow.action_url
        },
        nowDate: effectiveNow
      });
      processed.push(updated);
    }
    return { processedCount: processed.length, deliveries: processed };
  });
}

async function retryDeliveryById({ pool, tenantContext, channelRegistry, deliveryId }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const delRow = await repo.findDeliveryById(client, tenantContext.organizationId, deliveryId);
    if (!delRow) {
      throw new NotFoundError('Notification delivery record not found.');
    }
    const emailMap = await repo.listUserEmailsMap(client, tenantContext.organizationId, [
      delRow.user_id
    ]);
    const resetAttempts =
      delRow.status === 'DEAD_LETTER' ? { ...delRow, attempt_count: 0 } : delRow;

    const updated = await executeChannelDelivery(
      client,
      tenantContext.organizationId,
      resetAttempts,
      {
        channelRegistry,
        emailInfo: emailMap.get(delRow.user_id) || null,
        payload: {
          title: delRow.title,
          summary: delRow.summary,
          safeExternalSummary: delRow.safe_external_summary,
          actionUrl: delRow.action_url
        }
      }
    );
    return updated;
  });
}

async function listDeliveryFailures({ pool, tenantContext, query = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) =>
    repo.listDeliveryFailures(client, tenantContext.organizationId, {
      status: query.status || undefined
    })
  );
}

module.exports = {
  listTemplates,
  createTemplate,
  listRules,
  createRule,
  getMyPreferences,
  upsertMyPreference,
  dispatchNotification,
  processOutboxNotifications,
  listMyNotifications,
  getUnreadCount,
  getNotificationDetail,
  markRead,
  markAllRead,
  dismissNotification,
  processPendingDeliveries,
  retryDeliveryById,
  listDeliveryFailures
};
