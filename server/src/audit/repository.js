'use strict';

const SORT_COLUMNS = Object.freeze({
  created_at: 'created_at',
  action: 'action',
  entity_type: 'entity_type',
  outcome: 'outcome'
});

function buildFilterWhereClause(organizationId, filters = {}) {
  const conditions = ['organization_id = $1'];
  const values = [organizationId];

  function addParam(val) {
    values.push(val);
    return `$${values.length}`;
  }

  if (filters.action) {
    conditions.push(`action = ${addParam(filters.action)}`);
  }
  if (filters.entityType) {
    conditions.push(`entity_type = ${addParam(filters.entityType)}`);
  }
  if (filters.entityId) {
    conditions.push(`entity_id = ${addParam(filters.entityId)}`);
  }
  if (filters.actorUserId) {
    conditions.push(`actor_user_id = ${addParam(filters.actorUserId)}`);
  }
  if (filters.outcome) {
    conditions.push(`outcome = ${addParam(filters.outcome)}`);
  }
  if (filters.module) {
    conditions.push(`module = ${addParam(filters.module)}`);
  }
  if (filters.correlationId) {
    conditions.push(`correlation_id = ${addParam(filters.correlationId)}`);
  }
  if (filters.from) {
    conditions.push(`created_at >= ${addParam(filters.from)}::timestamptz`);
  }
  if (filters.to) {
    conditions.push(`created_at <= ${addParam(filters.to)}::timestamptz`);
  }
  if (filters.q) {
    const p = addParam(`%${filters.q}%`);
    conditions.push(`(action ILIKE ${p} OR entity_type ILIKE ${p} OR COALESCE(summary, '') ILIKE ${p})`);
  }

  return {
    whereSql: conditions.join(' AND '),
    values
  };
}

/**
 * Inserts an immutable business audit record cleanly. Triggers prevent any UPDATE/DELETE.
 */
async function insertAuditEntry(
  client,
  {
    organizationId,
    actorUserId = null,
    actorType = 'USER',
    action,
    entityType,
    entityId = null,
    outcome = 'SUCCESS',
    module = 'core',
    summary = null,
    previousState = null,
    newState = null,
    metadata = {},
    requestId = null,
    correlationId = null,
    ipAddress = null
  }
) {
  const res = await client.query(
    `INSERT INTO audit_logs
       (organization_id, actor_user_id, actor_type, action, entity_type, entity_id,
        outcome, module, summary, previous_state, new_state, metadata,
        request_id, correlation_id, ip_address)
     VALUES
       ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb, $12::jsonb, $13, $14, $15)
     RETURNING *`,
    [
      organizationId,
      actorUserId,
      actorType,
      action,
      entityType,
      entityId,
      outcome,
      module,
      summary,
      previousState !== null && previousState !== undefined ? JSON.stringify(previousState) : null,
      newState !== null && newState !== undefined ? JSON.stringify(newState) : null,
      JSON.stringify(metadata || {}),
      requestId,
      correlationId,
      ipAddress
    ]
  );
  return res.rows[0];
}

async function queryAuditEntries(
  client,
  organizationId,
  { filters = {}, sortList = [], limit = 25, offset = 0 }
) {
  const { whereSql, values } = buildFilterWhereClause(organizationId, filters);

  const orderBy =
    Array.isArray(sortList) && sortList.length > 0
      ? sortList
          .filter((s) => SORT_COLUMNS[s.column])
          .map((s) => `${SORT_COLUMNS[s.column]} ${s.direction === 'ASC' ? 'ASC' : 'DESC'}`)
          .join(', ')
      : 'created_at DESC';

  const countRes = await client.query(
    `SELECT COUNT(*)::int AS total FROM audit_logs WHERE ${whereSql}`,
    values
  );

  const dataValues = [...values, limit, offset];
  const limitParam = `$${values.length + 1}`;
  const offsetParam = `$${values.length + 2}`;

  const rowsRes = await client.query(
    `SELECT *
     FROM audit_logs
     WHERE ${whereSql}
     ORDER BY ${orderBy || 'created_at DESC'}
     LIMIT ${limitParam} OFFSET ${offsetParam}`,
    dataValues
  );

  return {
    rows: rowsRes.rows,
    total: countRes.rows[0]?.total || 0
  };
}

async function exportAuditEntries(client, organizationId, { filters = {}, limit = 1000 }) {
  const { whereSql, values } = buildFilterWhereClause(organizationId, filters);
  const res = await client.query(
    `SELECT *
     FROM audit_logs
     WHERE ${whereSql}
     ORDER BY created_at DESC
     LIMIT $${values.length + 1}`,
    [...values, limit]
  );
  return res.rows;
}

async function findRetentionPolicy(client, organizationId) {
  const res = await client.query(
    'SELECT * FROM audit_retention_policies WHERE organization_id = $1 LIMIT 1',
    [organizationId]
  );
  return res.rows[0] || null;
}

async function upsertRetentionPolicy(
  client,
  organizationId,
  { retentionDays, archiveEnabled, redactIpAddresses }
) {
  const res = await client.query(
    `INSERT INTO audit_retention_policies
       (organization_id, retention_days, archive_enabled, redact_ip_addresses)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (organization_id) DO UPDATE
       SET retention_days = EXCLUDED.retention_days,
           archive_enabled = EXCLUDED.archive_enabled,
           redact_ip_addresses = EXCLUDED.redact_ip_addresses,
           version = audit_retention_policies.version + 1
     RETURNING *`,
    [organizationId, retentionDays, archiveEnabled, redactIpAddresses]
  );
  return res.rows[0];
}

module.exports = {
  SORT_COLUMNS,
  insertAuditEntry,
  queryAuditEntries,
  exportAuditEntries,
  findRetentionPolicy,
  upsertRetentionPolicy
};
