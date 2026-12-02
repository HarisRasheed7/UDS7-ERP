'use strict';

const { AUDIT_OUTCOMES } = require('@platform/shared');
const { withTenantTransaction } = require('../database');
const { redactSensitiveString, redactSensitiveValue } = require('../observability');
const { parsePaginationQuery, parseSortQuery } = require('../utils/query');
const repo = require('./repository');

const ALLOWED_AUDIT_SORT_FIELDS = Object.freeze({
  createdAt: 'created_at',
  created_at: 'created_at',
  action: 'action',
  entityType: 'entity_type',
  entity_type: 'entity_type',
  outcome: 'outcome'
});

function serializeAuditEntry(row, { redactIp = false } = {}) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    actorUserId: row.actor_user_id || null,
    actorType: row.actor_type,
    action: row.action,
    entityType: row.entity_type,
    entityId: row.entity_id || null,
    outcome: row.outcome || AUDIT_OUTCOMES.SUCCESS,
    module: row.module || 'core',
    summary: row.summary || null,
    previousState: row.previous_state || null,
    newState: row.new_state || null,
    metadata: row.metadata || {},
    requestId: row.request_id || null,
    correlationId: row.correlation_id || null,
    ipAddress: redactIp ? null : row.ip_address || null,
    createdAt: row.created_at
  };
}

function serializeRetentionPolicy(row, organizationId) {
  if (!row) {
    return {
      organizationId,
      retentionDays: 2555,
      archiveEnabled: true,
      redactIpAddresses: false,
      isDefault: true,
      version: 1,
      updatedAt: null
    };
  }
  return {
    id: row.id,
    organizationId: row.organization_id,
    retentionDays: row.retention_days,
    archiveEnabled: Boolean(row.archive_enabled),
    redactIpAddresses: Boolean(row.redact_ip_addresses),
    isDefault: false,
    version: row.version,
    updatedAt: row.updated_at
  };
}

function escapeCsvCell(value) {
  const text = String(value ?? '');
  const formulaSafe = /^[=+\-@]/.test(text) ? `'${text}` : text;
  if (/[,"\r\n]/.test(formulaSafe)) {
    return `"${formulaSafe.replace(/"/g, '""')}"`;
  }
  return formulaSafe;
}

/**
 * Appends an immutable, sensitive-field-redacted business audit log inside the caller's
 * active tenant PostgreSQL transaction (`withTenantTransaction`).
 */
async function recordAuditEvent(
  client,
  tenantContext,
  {
    action,
    entityType,
    entityId = null,
    outcome = AUDIT_OUTCOMES.SUCCESS,
    module = 'core',
    summary = null,
    previousState = null,
    newState = null,
    metadata = {},
    ipAddress = null
  }
) {
  const sanitizedPrevious =
    previousState !== null && previousState !== undefined
      ? redactSensitiveValue(previousState)
      : null;
  const sanitizedNew =
    newState !== null && newState !== undefined ? redactSensitiveValue(newState) : null;
  const sanitizedMeta = redactSensitiveValue(metadata || {});
  const sanitizedSummary = typeof summary === 'string' ? redactSensitiveString(summary) : null;

  const row = await repo.insertAuditEntry(client, {
    organizationId: tenantContext.organizationId,
    actorUserId: tenantContext.userId || null,
    actorType: tenantContext.actorType || 'USER',
    action,
    entityType,
    entityId,
    outcome,
    module,
    summary: sanitizedSummary,
    previousState: sanitizedPrevious,
    newState: sanitizedNew,
    metadata: sanitizedMeta,
    requestId: tenantContext.requestId || null,
    correlationId: tenantContext.correlationId || null,
    ipAddress
  });

  return serializeAuditEntry(row);
}

/**
 * Lists tenant-isolated immutable audit log records with validated filters, sorting & pagination.
 */
async function listAuditLogs({ pool, tenantContext, query = {} }) {
  const { page, pageSize, limit, offset } = parsePaginationQuery(query, 100);
  const sortList = parseSortQuery(query.sort, ALLOWED_AUDIT_SORT_FIELDS, [
    { field: 'created_at', column: 'created_at', direction: 'DESC' }
  ]);

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const retention = await repo.findRetentionPolicy(client, tenantContext.organizationId);
    const redactIp = Boolean(retention?.redact_ip_addresses);

    const { rows, total } = await repo.queryAuditEntries(client, tenantContext.organizationId, {
      filters: query,
      sortList,
      limit,
      offset
    });

    return {
      auditLogs: rows.map((r) => serializeAuditEntry(r, { redactIp })),
      pagination: {
        page,
        pageSize,
        totalItems: total,
        totalPages: Math.max(1, Math.ceil(total / pageSize))
      }
    };
  });
}

/**
 * Exports tenant-isolated audit history in CSV or JSON format, recording an immutable
 * `AUDIT_LOG_EXPORTED` entry in the same tenant boundary.
 */
async function exportAuditLogs({ pool, tenantContext, query = {}, context = {} }) {
  const format = query.format === 'csv' ? 'csv' : 'json';
  const limit = Math.min(Math.max(1, Number(query.limit) || 1000), 5000);

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const retention = await repo.findRetentionPolicy(client, tenantContext.organizationId);
    const redactIp = Boolean(retention?.redact_ip_addresses);

    const rows = await repo.exportAuditEntries(client, tenantContext.organizationId, {
      filters: query,
      limit
    });
    const serialized = rows.map((r) => serializeAuditEntry(r, { redactIp }));

    await recordAuditEvent(client, tenantContext, {
      action: 'AUDIT_LOG_EXPORTED',
      entityType: 'audit_log',
      outcome: AUDIT_OUTCOMES.SUCCESS,
      module: 'audit',
      summary: `Exported ${serialized.length} audit entry/entries (${format.toUpperCase()}).`,
      metadata: { format, exportedCount: serialized.length },
      ipAddress: context.ip || null
    });

    if (format === 'csv') {
      const headers = [
        'id',
        'createdAt',
        'module',
        'action',
        'outcome',
        'entityType',
        'entityId',
        'actorUserId',
        'actorType',
        'correlationId',
        'requestId',
        'ipAddress',
        'summary'
      ];
      const csvRows = [
        headers.join(','),
        ...serialized.map((item) => headers.map((h) => escapeCsvCell(item[h])).join(','))
      ];
      return {
        format: 'csv',
        contentType: 'text/csv; charset=utf-8',
        filename: `audit-logs-${tenantContext.organizationId}.csv`,
        body: csvRows.join('\n')
      };
    }

    return {
      format: 'json',
      snapshot: {
        organizationId: tenantContext.organizationId,
        exportedAt: new Date().toISOString(),
        count: serialized.length,
        auditLogs: serialized
      }
    };
  });
}

async function getAuditRetention({ pool, tenantContext }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const row = await repo.findRetentionPolicy(client, tenantContext.organizationId);
    return serializeRetentionPolicy(row, tenantContext.organizationId);
  });
}

async function updateAuditRetention({ pool, tenantContext, patch, context = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const existing = await repo.findRetentionPolicy(client, tenantContext.organizationId);
    const updated = await repo.upsertRetentionPolicy(client, tenantContext.organizationId, patch);

    await recordAuditEvent(client, tenantContext, {
      action: 'AUDIT_RETENTION_POLICY_UPDATED',
      entityType: 'audit_retention_policy',
      entityId: updated.id,
      outcome: AUDIT_OUTCOMES.SUCCESS,
      module: 'audit',
      summary: `Updated audit retention to ${updated.retention_days} days.`,
      previousState: existing ? serializeRetentionPolicy(existing, tenantContext.organizationId) : null,
      newState: serializeRetentionPolicy(updated, tenantContext.organizationId),
      ipAddress: context.ip || null
    });

    return serializeRetentionPolicy(updated, tenantContext.organizationId);
  });
}

module.exports = {
  serializeAuditEntry,
  serializeRetentionPolicy,
  recordAuditEvent,
  listAuditLogs,
  exportAuditLogs,
  getAuditRetention,
  updateAuditRetention
};
