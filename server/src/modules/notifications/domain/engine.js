'use strict';

const { isWithinQuietHours } = require('./templates');

const PERMANENT_FAILURE_RE =
  /(?:invalid.?email|bounce|mailbox.?unavailable|revoked|unsubscribed|permanent|unsupported)/i;

/**
 * Builds deterministic deduplication identity scoped by event/entity and optional cooldown window.
 */
function buildDedupKey({
  explicitKey = null,
  eventType,
  entityType = null,
  entityId = null,
  cooldownSeconds = 0,
  nowMs = Date.now()
}) {
  if (explicitKey) {
    return String(explicitKey).trim().slice(0, 200);
  }
  if (!cooldownSeconds || cooldownSeconds <= 0) {
    return null;
  }
  const bucket = Math.floor(nowMs / (Number(cooldownSeconds) * 1000));
  return `${eventType}:${entityType || 'SYSTEM'}:${entityId || 'GLOBAL'}:w${bucket}`.slice(0, 200);
}

/**
 * Resolves per-recipient channel delivery plan merging organization mandatory rules,
 * user channel preferences, digest mode, and quiet hours.
 */
function resolveRecipientChannelPlan({
  requestedChannels = ['IN_APP'],
  userPreferences = [],
  category = 'SYSTEM',
  priority = 'NORMAL',
  isMandatory = false,
  nowDate = new Date()
}) {
  const prefByChannel = new Map(
    (userPreferences || []).filter((p) => p.category === category).map((p) => [p.channel, p])
  );

  const isCriticalPriority = priority === 'CRITICAL' || priority === 'URGENT';
  const uniqueChannels = Array.from(new Set((requestedChannels || ['IN_APP']).filter(Boolean)));

  return uniqueChannels.map((channel) => {
    const pref = prefByChannel.get(channel);

    // Mandatory org compliance/security policies cannot be suppressed by user opt-out
    if (isMandatory) {
      return { channel, action: 'DELIVER', reason: 'MANDATORY_POLICY' };
    }

    if (pref && pref.is_enabled === false) {
      return { channel, action: 'SUPPRESS', reason: 'USER_DISABLED' };
    }

    if (
      channel !== 'IN_APP' &&
      !isCriticalPriority &&
      pref &&
      isWithinQuietHours(
        { quietHoursStart: pref.quiet_hours_start, quietHoursEnd: pref.quiet_hours_end },
        nowDate
      )
    ) {
      return { channel, action: 'DELAY_QUIET_HOURS', reason: 'QUIET_HOURS' };
    }

    return { channel, action: 'DELIVER', reason: 'ENABLED' };
  });
}

function classifyFailureCategory(error) {
  const msg = typeof error === 'string' ? error : error?.message || '';
  if (error?.permanent === true || PERMANENT_FAILURE_RE.test(msg)) {
    return 'PERMANENT';
  }
  return 'TRANSIENT';
}

/**
 * Computes exponential backoff retry scheduling or transitions exhausted/permanent failures to DEAD_LETTER.
 */
function computeDeliveryFailureTransition({
  attemptCount,
  maxAttempts = 3,
  error,
  nowDate = new Date()
}) {
  const category = classifyFailureCategory(error);
  const nextAttempts = Number(attemptCount || 0) + 1;

  if (category === 'PERMANENT' || nextAttempts >= Number(maxAttempts || 3)) {
    return {
      attemptCount: nextAttempts,
      failureCategory: category,
      status: 'DEAD_LETTER',
      nextRetryAt: null
    };
  }

  const delaySeconds = Math.min(3600, Math.pow(2, nextAttempts) * 30);
  return {
    attemptCount: nextAttempts,
    failureCategory: category,
    status: 'FAILED',
    nextRetryAt: new Date(nowDate.getTime() + delaySeconds * 1000).toISOString()
  };
}

/**
 * Formats default notification title/summary/actionUrl from known ERP domain outbox events
 * when no custom tenant rule/template override is configured.
 */
function mapDomainOutboxEventToNotificationSpec(outboxRow) {
  const eventType = String(outboxRow?.event_type || 'system.event');
  const payload = outboxRow?.payload || {};

  if (eventType === 'approval.requested') {
    return {
      category: 'APPROVALS',
      severity: 'INFO',
      priority: 'HIGH',
      title: `Approval Required (${payload.entityType || 'Record'})`,
      summary: `Workflow approval checkpoint requested (${payload.stepKey || payload.ruleKey || 'review'}).`,
      actionUrl: '/workflows',
      requiredPermission: 'workflow.approvals.view',
      channels: ['IN_APP'],
      entityType: payload.entityType || outboxRow.aggregate_type,
      entityId: payload.entityId || outboxRow.aggregate_id
    };
  }
  if (eventType === 'approval.escalated') {
    return {
      category: 'APPROVALS',
      severity: 'WARNING',
      priority: 'URGENT',
      title: 'Overdue Approval Escalated',
      summary: `Approval checkpoint escalated to level ${payload.escalationLevel || 1} after SLA timeout.`,
      actionUrl: '/workflows',
      requiredPermission: 'workflow.approvals.view',
      channels: ['IN_APP'],
      isMandatory: true,
      entityType: outboxRow.aggregate_type,
      entityId: outboxRow.aggregate_id
    };
  }
  if (eventType === 'approval.rejected' || eventType === 'approval.returned') {
    return {
      category: 'APPROVALS',
      severity: 'WARNING',
      priority: 'HIGH',
      title: eventType === 'approval.rejected' ? 'Approval Rejected' : 'Returned for Correction',
      summary: `Workflow moved to ${payload.currentState || eventType}. Review comments in Workflows.`,
      actionUrl: '/workflows',
      requiredPermission: 'workflow.instances.view',
      channels: ['IN_APP'],
      entityType: outboxRow.aggregate_type,
      entityId: outboxRow.aggregate_id
    };
  }
  if (eventType === 'workflow.completed') {
    return {
      category: 'APPROVALS',
      severity: 'INFO',
      priority: 'NORMAL',
      title: 'Workflow Approved & Completed',
      summary: `Process completed cleanly in state ${payload.state || 'APPROVED'}.`,
      actionUrl: '/workflows',
      requiredPermission: 'workflow.instances.view',
      channels: ['IN_APP'],
      entityType: payload.entityType || outboxRow.aggregate_type,
      entityId: payload.entityId || outboxRow.aggregate_id
    };
  }
  if (eventType.startsWith('auth.') || eventType.startsWith('security.')) {
    return {
      category: 'SECURITY',
      severity: 'CRITICAL',
      priority: 'CRITICAL',
      title: 'Security Alert',
      summary: 'A security-sensitive account or access event occurred.',
      actionUrl: '/settings/security',
      sensitivityLevel: 'HIGH',
      isMandatory: true,
      channels: ['IN_APP'],
      entityType: outboxRow.aggregate_type,
      entityId: outboxRow.aggregate_id
    };
  }

  return {
    category: 'SYSTEM',
    severity: 'INFO',
    priority: 'NORMAL',
    title: `Platform Event: ${eventType}`,
    summary: `System event ${eventType} recorded for ${outboxRow.aggregate_type}.`,
    actionUrl: '/audit-logs',
    channels: ['IN_APP'],
    entityType: outboxRow.aggregate_type,
    entityId: outboxRow.aggregate_id
  };
}

module.exports = {
  buildDedupKey,
  resolveRecipientChannelPlan,
  classifyFailureCategory,
  computeDeliveryFailureTransition,
  mapDomainOutboxEventToNotificationSpec
};
