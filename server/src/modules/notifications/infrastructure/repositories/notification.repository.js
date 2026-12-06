'use strict';

const { ConflictError } = require('../../../../utils/errors');

// ---------------------------------------------------------------------------
// Templates & Rules
// ---------------------------------------------------------------------------

async function listTemplates(client, organizationId, filters = {}) {
  const params = [organizationId];
  const conds = ['organization_id = $1'];
  if (filters.eventType) {
    params.push(filters.eventType);
    conds.push(`event_type = $${params.length}`);
  }
  if (filters.channel) {
    params.push(filters.channel);
    conds.push(`channel = $${params.length}`);
  }
  const res = await client.query(
    `SELECT * FROM notification_templates
     WHERE ${conds.join(' AND ')}
     ORDER BY template_key ASC, channel ASC, version DESC`,
    params
  );
  return res.rows;
}

async function findActiveTemplate(
  client,
  organizationId,
  { templateKey, eventType, channel, language = 'en' }
) {
  if (templateKey) {
    const res = await client.query(
      `SELECT * FROM notification_templates
       WHERE organization_id = $1
         AND template_key = $2
         AND channel = $3
         AND status = 'ACTIVE'
       ORDER BY (CASE WHEN language = $4 THEN 0 ELSE 1 END), version DESC
       LIMIT 1`,
      [organizationId, templateKey, channel, language]
    );
    return res.rows[0] || null;
  }

  if (eventType) {
    const res = await client.query(
      `SELECT * FROM notification_templates
       WHERE organization_id = $1
         AND event_type = $2
         AND channel = $3
         AND status = 'ACTIVE'
       ORDER BY (CASE WHEN language = $4 THEN 0 ELSE 1 END), version DESC
       LIMIT 1`,
      [organizationId, eventType, channel, language]
    );
    return res.rows[0] || null;
  }
  return null;
}

async function insertTemplateVersion(client, organizationId, data) {
  const verRes = await client.query(
    `SELECT COALESCE(MAX(version), 0) AS max_ver
     FROM notification_templates
     WHERE organization_id = $1 AND template_key = $2 AND channel = $3 AND language = $4`,
    [organizationId, data.templateKey, data.channel, data.language || 'en']
  );
  const nextVer = Number(verRes.rows[0].max_ver || 0) + 1;

  const res = await client.query(
    `INSERT INTO notification_templates (
       organization_id, template_key, name, category, event_type, channel, language,
       subject_template, title_template, body_template, action_path_template,
       required_permission, sensitivity_level, is_mandatory, version, status,
       created_by, updated_by
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, 'ACTIVE', $16, $17)
     RETURNING *`,
    [
      organizationId,
      data.templateKey,
      data.name,
      data.category,
      data.eventType,
      data.channel,
      data.language || 'en',
      data.subjectTemplate || null,
      data.titleTemplate,
      data.bodyTemplate,
      data.actionPathTemplate || null,
      data.requiredPermission || null,
      data.sensitivityLevel || 'NORMAL',
      Boolean(data.isMandatory),
      nextVer,
      data.createdBy || null,
      data.updatedBy || null
    ]
  );
  return res.rows[0];
}

async function listRules(client, organizationId, filters = {}) {
  const params = [organizationId];
  const conds = ['organization_id = $1'];
  if (filters.eventType) {
    params.push(filters.eventType);
    conds.push(`event_type = $${params.length}`);
  }
  const res = await client.query(
    `SELECT * FROM notification_rules WHERE ${conds.join(' AND ')} ORDER BY event_type ASC, rule_key ASC`,
    params
  );
  return res.rows;
}

async function findActiveRulesForEvent(client, organizationId, eventType, ruleKey = null) {
  if (ruleKey) {
    const res = await client.query(
      `SELECT * FROM notification_rules
       WHERE organization_id = $1 AND rule_key = $2 AND status = 'ACTIVE'`,
      [organizationId, ruleKey]
    );
    return res.rows;
  }
  const res = await client.query(
    `SELECT * FROM notification_rules
     WHERE organization_id = $1 AND event_type = $2 AND status = 'ACTIVE'
     ORDER BY rule_key ASC`,
    [organizationId, eventType]
  );
  return res.rows;
}

async function insertRule(client, organizationId, data) {
  try {
    const res = await client.query(
      `INSERT INTO notification_rules (
         organization_id, rule_key, name, event_type, template_key, category, severity, priority,
         channels, recipient_strategy, recipient_roles, required_permission, cooldown_seconds,
         group_window_seconds, sensitivity_level, is_mandatory, status, created_by, updated_by
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11::jsonb, $12, $13, $14, $15, $16, 'ACTIVE', $17, $18)
       RETURNING *`,
      [
        organizationId,
        data.ruleKey,
        data.name,
        data.eventType,
        data.templateKey,
        data.category,
        data.severity,
        data.priority,
        JSON.stringify(data.channels || ['IN_APP']),
        data.recipientStrategy || 'ROLE',
        JSON.stringify(data.recipientRoles || []),
        data.requiredPermission || null,
        data.cooldownSeconds || 0,
        data.groupWindowSeconds || 0,
        data.sensitivityLevel || 'NORMAL',
        Boolean(data.isMandatory),
        data.createdBy || null,
        data.updatedBy || null
      ]
    );
    return res.rows[0];
  } catch (err) {
    if (err && err.code === '23505') {
      throw new ConflictError(`Notification rule "${data.ruleKey}" already exists.`);
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Preferences & Member Lookups
// ---------------------------------------------------------------------------

async function listUserPreferences(client, organizationId, userId) {
  const res = await client.query(
    `SELECT * FROM notification_preferences
     WHERE organization_id = $1 AND user_id = $2
     ORDER BY category ASC, channel ASC`,
    [organizationId, userId]
  );
  return res.rows;
}

async function upsertUserPreference(client, organizationId, userId, data) {
  const res = await client.query(
    `INSERT INTO notification_preferences (
       organization_id, user_id, category, channel, is_enabled, digest_mode,
       quiet_hours_start, quiet_hours_end, timezone
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (organization_id, user_id, category, channel)
     DO UPDATE SET
       is_enabled = EXCLUDED.is_enabled,
       digest_mode = EXCLUDED.digest_mode,
       quiet_hours_start = EXCLUDED.quiet_hours_start,
       quiet_hours_end = EXCLUDED.quiet_hours_end,
       timezone = EXCLUDED.timezone
     RETURNING *`,
    [
      organizationId,
      userId,
      data.category,
      data.channel,
      Boolean(data.isEnabled),
      data.digestMode || 'IMMEDIATE',
      data.quietHoursStart || null,
      data.quietHoursEnd || null,
      data.timezone || 'UTC'
    ]
  );
  return res.rows[0];
}

async function listActiveUserIdsByRoleCodes(client, organizationId, roleCodes = []) {
  if (!roleCodes || roleCodes.length === 0) return [];
  const res = await client.query(
    `SELECT DISTINCT ura.user_id
     FROM user_role_assignments ura
     INNER JOIN roles r ON r.organization_id = ura.organization_id AND r.id = ura.role_id
     INNER JOIN organization_memberships om
       ON om.organization_id = ura.organization_id AND om.user_id = ura.user_id
     WHERE ura.organization_id = $1
       AND r.code = ANY($2::text[])
       AND ura.status = 'ACTIVE'
       AND r.status = 'ACTIVE'
       AND om.status = 'ACTIVE'`,
    [organizationId, roleCodes]
  );
  return res.rows.map((r) => r.user_id);
}

async function listUserEmailsMap(client, organizationId, userIds = []) {
  if (!userIds || userIds.length === 0) return new Map();
  const res = await client.query(
    `SELECT u.id, u.email, u.full_name
     FROM users u
     INNER JOIN organization_memberships om
       ON om.organization_id = $1 AND om.user_id = u.id
     WHERE u.id = ANY($2::uuid[]) AND om.status = 'ACTIVE'`,
    [organizationId, userIds]
  );
  return new Map(res.rows.map((u) => [u.id, { email: u.email, fullName: u.full_name }]));
}

// ---------------------------------------------------------------------------
// Notifications, Deduplicated Recipients & Channel Deliveries
// ---------------------------------------------------------------------------

async function findExistingNotificationByDedup(client, organizationId, dedupKey) {
  if (!dedupKey) return null;
  const res = await client.query(
    `SELECT * FROM notifications WHERE organization_id = $1 AND dedup_key = $2`,
    [organizationId, dedupKey]
  );
  return res.rows[0] || null;
}

async function insertNotificationRecord(client, organizationId, data) {
  const res = await client.query(
    `INSERT INTO notifications (
       organization_id, source_event_id, event_type, category, severity, priority,
       entity_type, entity_id, company_id, branch_id, template_id, template_version,
       title, summary, safe_external_summary, action_url, sensitivity_level,
       required_permission, is_mandatory, group_key, dedup_key, metadata, expires_at, created_by
     )
     VALUES (
       $1, $2, $3, $4, $5, $6,
       $7, $8, $9, $10, $11, $12,
       $13, $14, $15, $16, $17,
       $18, $19, $20, $21, $22::jsonb, $23, $24
     )
     ON CONFLICT (organization_id, dedup_key) WHERE dedup_key IS NOT NULL DO NOTHING
     RETURNING *`,
    [
      organizationId,
      data.sourceEventId || null,
      data.eventType,
      data.category,
      data.severity,
      data.priority,
      data.entityType || null,
      data.entityId || null,
      data.companyId || null,
      data.branchId || null,
      data.templateId || null,
      data.templateVersion || null,
      data.title,
      data.summary,
      data.safeExternalSummary,
      data.actionUrl || null,
      data.sensitivityLevel || 'NORMAL',
      data.requiredPermission || null,
      Boolean(data.isMandatory),
      data.groupKey || null,
      data.dedupKey || null,
      JSON.stringify(data.metadata || {}),
      data.expiresAt || null,
      data.createdBy || null
    ]
  );
  return res.rows[0] || null;
}

async function insertRecipientRecord(client, organizationId, data) {
  const res = await client.query(
    `INSERT INTO notification_recipients (
       organization_id, notification_id, user_id, required_permission, dedup_key
     )
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (organization_id, user_id, dedup_key) WHERE dedup_key IS NOT NULL DO NOTHING
     RETURNING *`,
    [
      organizationId,
      data.notificationId,
      data.userId,
      data.requiredPermission || null,
      data.dedupKey || null
    ]
  );
  return res.rows[0] || null;
}

async function insertDeliveryRecord(client, organizationId, data) {
  const res = await client.query(
    `INSERT INTO notification_deliveries (
       organization_id, notification_id, recipient_id, user_id, channel, provider,
       status, attempt_count, max_attempts, next_retry_at, sent_at, delivered_at,
       failed_at, failure_reason, failure_category, provider_message_id, idempotency_key, payload_snapshot
     )
     VALUES (
       $1, $2, $3, $4, $5, $6,
       $7, $8, $9, $10, $11, $12,
       $13, $14, $15, $16, $17, $18::jsonb
     )
     ON CONFLICT (organization_id, recipient_id, channel) DO NOTHING
     RETURNING *`,
    [
      organizationId,
      data.notificationId,
      data.recipientId,
      data.userId,
      data.channel,
      data.provider || 'in_app',
      data.status || 'QUEUED',
      data.attemptCount || 0,
      data.maxAttempts || 3,
      data.nextRetryAt || null,
      data.sentAt || null,
      data.deliveredAt || null,
      data.failedAt || null,
      data.failureReason || null,
      data.failureCategory || null,
      data.providerMessageId || null,
      data.idempotencyKey || null,
      JSON.stringify(data.payloadSnapshot || {})
    ]
  );
  return res.rows[0] || null;
}

async function listUserInbox(client, organizationId, userId, filters = {}) {
  const params = [organizationId, userId];
  const conds = [
    'r.organization_id = $1',
    'r.user_id = $2',
    'r.is_dismissed = FALSE',
    '(n.expires_at IS NULL OR n.expires_at > NOW())'
  ];

  if (filters.unreadOnly) {
    conds.push('r.is_read = FALSE');
  }
  if (filters.category) {
    params.push(filters.category);
    conds.push(`n.category = $${params.length}`);
  }
  if (filters.severity) {
    params.push(filters.severity);
    conds.push(`n.severity = $${params.length}`);
  }
  if (filters.search) {
    params.push(`%${String(filters.search).trim()}%`);
    conds.push(`(n.title ILIKE $${params.length} OR n.summary ILIKE $${params.length})`);
  }

  const limit = Math.min(100, Math.max(1, Number(filters.pageSize || 30)));
  const offset = Math.max(0, (Math.max(1, Number(filters.page || 1)) - 1) * limit);
  params.push(limit, offset);

  const res = await client.query(
    `SELECT r.id AS recipient_id,
            r.is_read,
            r.read_at,
            r.is_dismissed,
            r.created_at AS delivered_at,
            n.id,
            n.event_type,
            n.category,
            n.severity,
            n.priority,
            n.entity_type,
            n.entity_id,
            n.company_id,
            n.branch_id,
            n.title,
            n.summary,
            n.action_url,
            n.sensitivity_level,
            n.required_permission,
            n.is_mandatory,
            n.group_key,
            n.metadata,
            n.created_at
     FROM notification_recipients r
     INNER JOIN notifications n
       ON n.organization_id = r.organization_id AND n.id = r.notification_id
     WHERE ${conds.join(' AND ')}
     ORDER BY r.is_read ASC, n.created_at DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );

  return res.rows;
}

async function getUserUnreadCount(client, organizationId, userId) {
  const res = await client.query(
    `SELECT COUNT(*)::int AS unread_count
     FROM notification_recipients r
     INNER JOIN notifications n
       ON n.organization_id = r.organization_id AND n.id = r.notification_id
     WHERE r.organization_id = $1
       AND r.user_id = $2
       AND r.is_read = FALSE
       AND r.is_dismissed = FALSE
       AND (n.expires_at IS NULL OR n.expires_at > NOW())`,
    [organizationId, userId]
  );
  return res.rows[0]?.unread_count || 0;
}

async function findUserNotificationById(client, organizationId, userId, idOrRecipientId) {
  const res = await client.query(
    `SELECT r.id AS recipient_id,
            r.user_id,
            r.is_read,
            r.read_at,
            r.is_dismissed,
            n.*
     FROM notification_recipients r
     INNER JOIN notifications n
       ON n.organization_id = r.organization_id AND n.id = r.notification_id
     WHERE r.organization_id = $1
       AND r.user_id = $2
       AND (r.id = $3 OR n.id = $3)
     LIMIT 1`,
    [organizationId, userId, idOrRecipientId]
  );
  return res.rows[0] || null;
}

async function markUserNotificationRead(client, organizationId, userId, idOrRecipientId) {
  const res = await client.query(
    `UPDATE notification_recipients
     SET is_read = TRUE,
         read_at = COALESCE(read_at, NOW())
     WHERE organization_id = $1
       AND user_id = $2
       AND (id = $3 OR notification_id = $3)
     RETURNING *`,
    [organizationId, userId, idOrRecipientId]
  );
  return res.rows[0] || null;
}

async function markAllUserRead(
  client,
  organizationId,
  userId,
  { category = null, recipientIds = null } = {}
) {
  const params = [organizationId, userId];
  const conds = ['r.organization_id = $1', 'r.user_id = $2', 'r.is_read = FALSE'];
  if (recipientIds && recipientIds.length > 0) {
    params.push(recipientIds);
    conds.push(`r.id = ANY($${params.length}::uuid[])`);
  }
  if (category) {
    params.push(category);
    conds.push(
      `EXISTS (SELECT 1 FROM notifications n WHERE n.organization_id = r.organization_id AND n.id = r.notification_id AND n.category = $${params.length})`
    );
  }
  const res = await client.query(
    `UPDATE notification_recipients r
     SET is_read = TRUE,
         read_at = COALESCE(read_at, NOW())
     WHERE ${conds.join(' AND ')}
     RETURNING r.id`,
    params
  );
  return res.rowCount || 0;
}

async function dismissUserNotification(client, organizationId, userId, idOrRecipientId) {
  const res = await client.query(
    `UPDATE notification_recipients
     SET is_dismissed = TRUE,
         dismissed_at = COALESCE(dismissed_at, NOW()),
         is_read = TRUE,
         read_at = COALESCE(read_at, NOW())
     WHERE organization_id = $1
       AND user_id = $2
       AND (id = $3 OR notification_id = $3)
     RETURNING *`,
    [organizationId, userId, idOrRecipientId]
  );
  return res.rows[0] || null;
}

async function listDueRetryDeliveries(client, organizationId, nowIso) {
  const res = await client.query(
    `SELECT d.*, n.title, n.summary, n.safe_external_summary, n.action_url, n.sensitivity_level
     FROM notification_deliveries d
     INNER JOIN notifications n
       ON n.organization_id = d.organization_id AND n.id = d.notification_id
     WHERE d.organization_id = $1
       AND (
         d.status = 'QUEUED'
         OR (d.status = 'FAILED' AND d.next_retry_at IS NOT NULL AND d.next_retry_at <= $2::timestamptz)
       )
     ORDER BY d.created_at ASC
     LIMIT 50
     FOR UPDATE OF d SKIP LOCKED`,
    [organizationId, nowIso]
  );
  return res.rows;
}

async function findDeliveryById(client, organizationId, deliveryId) {
  const res = await client.query(
    `SELECT d.*, n.title, n.summary, n.safe_external_summary, n.action_url, n.sensitivity_level
     FROM notification_deliveries d
     INNER JOIN notifications n
       ON n.organization_id = d.organization_id AND n.id = d.notification_id
     WHERE d.organization_id = $1 AND d.id = $2
     FOR UPDATE OF d`,
    [organizationId, deliveryId]
  );
  return res.rows[0] || null;
}

async function updateDeliveryOutcome(client, organizationId, deliveryId, patch) {
  const res = await client.query(
    `UPDATE notification_deliveries
     SET status = COALESCE($3, status),
         provider = COALESCE($4, provider),
         attempt_count = COALESCE($5, attempt_count),
         next_retry_at = $6,
         sent_at = COALESCE($7, sent_at),
         delivered_at = COALESCE($8, delivered_at),
         failed_at = COALESCE($9, failed_at),
         failure_reason = $10,
         failure_category = $11,
         provider_message_id = COALESCE($12, provider_message_id)
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      deliveryId,
      patch.status ?? null,
      patch.provider ?? null,
      patch.attemptCount ?? null,
      patch.nextRetryAt !== undefined ? patch.nextRetryAt : null,
      patch.sentAt ?? null,
      patch.deliveredAt ?? null,
      patch.failedAt ?? null,
      patch.failureReason !== undefined ? patch.failureReason : null,
      patch.failureCategory !== undefined ? patch.failureCategory : null,
      patch.providerMessageId ?? null
    ]
  );
  return res.rows[0] || null;
}

async function listDeliveryFailures(client, organizationId, filters = {}) {
  const params = [organizationId];
  const conds = ['d.organization_id = $1'];
  if (filters.status) {
    params.push(filters.status);
    conds.push(`d.status = $${params.length}`);
  } else {
    conds.push(
      `d.status IN ('FAILED', 'BOUNCED', 'DEAD_LETTER', 'SKIPPED_UNCONFIGURED', 'SENT', 'DELIVERED')`
    );
  }

  const res = await client.query(
    `SELECT d.*, n.event_type, n.category, n.title
     FROM notification_deliveries d
     INNER JOIN notifications n
       ON n.organization_id = d.organization_id AND n.id = d.notification_id
     WHERE ${conds.join(' AND ')}
     ORDER BY d.updated_at DESC
     LIMIT 100`,
    params
  );
  return res.rows;
}

module.exports = {
  listTemplates,
  findActiveTemplate,
  insertTemplateVersion,
  listRules,
  findActiveRulesForEvent,
  insertRule,
  listUserPreferences,
  upsertUserPreference,
  listActiveUserIdsByRoleCodes,
  listUserEmailsMap,
  findExistingNotificationByDedup,
  insertNotificationRecord,
  insertRecipientRecord,
  insertDeliveryRecord,
  listUserInbox,
  getUserUnreadCount,
  findUserNotificationById,
  markUserNotificationRead,
  markAllUserRead,
  dismissUserNotification,
  listDueRetryDeliveries,
  findDeliveryById,
  updateDeliveryOutcome,
  listDeliveryFailures
};
