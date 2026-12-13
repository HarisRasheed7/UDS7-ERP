'use strict';

function buildLimitOffset(query = {}) {
  const limit = Math.min(200, Math.max(1, Number.parseInt(query.limit, 10) || 50));
  const offset = Math.max(0, Number.parseInt(query.offset, 10) || 0);
  return { limit, offset };
}

async function runPagedSelect(client, { fromClause, whereSql, params, orderBy, query }) {
  const { limit, offset } = buildLimitOffset(query);
  const countRes = await client.query(
    `SELECT COUNT(*)::int AS total FROM ${fromClause} WHERE ${whereSql}`,
    params
  );
  const { rows } = await client.query(
    `SELECT * FROM ${fromClause} WHERE ${whereSql} ORDER BY ${orderBy} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset]
  );
  return { items: rows, total: countRes.rows[0].total, limit, offset };
}

async function allocateSequenceNumber(client, organizationId, sequenceKey, prefix) {
  const { rows } = await client.query(
    `INSERT INTO crm_sequence_counters (organization_id, sequence_key, last_value)
     VALUES ($1, $2, 1)
     ON CONFLICT (organization_id, sequence_key)
     DO UPDATE SET last_value = crm_sequence_counters.last_value + 1
     RETURNING last_value`,
    [organizationId, sequenceKey]
  );
  return `${prefix}-${String(rows[0].last_value).padStart(6, '0')}`;
}

async function insertCrmAuditEvent(
  client,
  {
    organizationId,
    entityType,
    entityId,
    documentNumber = null,
    eventType,
    actorUserId = null,
    summary,
    metadata = {}
  }
) {
  const { rows } = await client.query(
    `INSERT INTO crm_audit_events (
       organization_id, entity_type, entity_id, document_number,
       event_type, actor_user_id, summary, metadata
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)
     RETURNING *`,
    [
      organizationId,
      entityType,
      entityId,
      documentNumber,
      eventType,
      actorUserId,
      summary,
      JSON.stringify(metadata)
    ]
  );
  return rows[0];
}

async function listCrmAuditEvents(client, organizationId, { entityType = null, entityId = null }) {
  const params = [organizationId];
  const where = ['organization_id = $1'];
  if (entityType) {
    params.push(entityType);
    where.push(`entity_type = $${params.length}`);
  }
  if (entityId) {
    params.push(entityId);
    where.push(`entity_id = $${params.length}`);
  }
  const { rows } = await client.query(
    `SELECT * FROM crm_audit_events WHERE ${where.join(' AND ')} ORDER BY sequence_no DESC LIMIT 100`,
    params
  );
  return rows;
}

async function findSharedCustomerById(client, organizationId, customerId) {
  const { rows } = await client.query(
    `SELECT * FROM customers WHERE organization_id = $1 AND id = $2`,
    [organizationId, customerId]
  );
  return rows[0] || null;
}

async function listActiveCustomersForMatch(client, organizationId) {
  const { rows } = await client.query(
    `SELECT id, customer_code, name, email, phone, status
     FROM customers
     WHERE organization_id = $1 AND status != 'ARCHIVED'`,
    [organizationId]
  );
  return rows;
}

module.exports = {
  runPagedSelect,
  allocateSequenceNumber,
  insertCrmAuditEvent,
  listCrmAuditEvents,
  findSharedCustomerById,
  listActiveCustomersForMatch
};
