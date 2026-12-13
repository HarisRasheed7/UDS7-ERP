'use strict';

const { runPagedSelect } = require('./crmCommon.repository');

async function listActivities(client, organizationId, query = {}) {
  const params = [organizationId];
  const where = ['organization_id = $1'];
  if (query.status) {
    params.push(query.status);
    where.push(`status = $${params.length}`);
  }
  if (query.customerId) {
    params.push(query.customerId);
    where.push(`customer_id = $${params.length}`);
  }
  if (query.leadId) {
    params.push(query.leadId);
    where.push(`lead_id = $${params.length}`);
  }
  if (query.opportunityId) {
    params.push(query.opportunityId);
    where.push(`opportunity_id = $${params.length}`);
  }
  return runPagedSelect(client, {
    fromClause: 'crm_activities',
    whereSql: where.join(' AND '),
    params,
    orderBy: 'created_at DESC',
    query
  });
}

async function findActivityById(client, organizationId, activityId, forUpdate = false) {
  const lock = forUpdate ? ' FOR UPDATE' : '';
  const { rows } = await client.query(
    `SELECT * FROM crm_activities WHERE organization_id = $1 AND id = $2${lock}`,
    [organizationId, activityId]
  );
  return rows[0] || null;
}

async function insertActivity(client, data) {
  const { rows } = await client.query(
    `INSERT INTO crm_activities (
       organization_id, activity_type, subject, description,
       lead_id, customer_id, contact_id, opportunity_id,
       owner_user_id, due_at, completed_at, outcome, status,
       created_by, updated_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$14)
     RETURNING *`,
    [
      data.organizationId,
      data.activityType,
      data.subject,
      data.description || null,
      data.leadId || null,
      data.customerId || null,
      data.contactId || null,
      data.opportunityId || null,
      data.ownerUserId || data.actorUserId || null,
      data.dueAt || null,
      data.status === 'COMPLETED' ? new Date().toISOString() : null,
      data.outcome || null,
      data.status || 'PLANNED',
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function updateActivityStatus(client, organizationId, activityId, data) {
  const { rows } = await client.query(
    `UPDATE crm_activities
     SET status = $3,
         outcome = COALESCE($4, outcome),
         completed_at = CASE WHEN $3 = 'COMPLETED' THEN NOW() ELSE completed_at END,
         updated_by = $5,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, activityId, data.status, data.outcome || null, data.actorUserId || null]
  );
  return rows[0] || null;
}

async function listSegments(client, organizationId, query = {}) {
  const params = [organizationId];
  const where = ['organization_id = $1'];
  if (query.status) {
    params.push(query.status);
    where.push(`status = $${params.length}`);
  }
  return runPagedSelect(client, {
    fromClause: 'crm_segments',
    whereSql: where.join(' AND '),
    params,
    orderBy: 'created_at DESC',
    query
  });
}

async function findSegmentById(client, organizationId, segmentId) {
  const { rows } = await client.query(
    `SELECT * FROM crm_segments WHERE organization_id = $1 AND id = $2`,
    [organizationId, segmentId]
  );
  return rows[0] || null;
}

async function insertSegment(client, data) {
  const { rows } = await client.query(
    `INSERT INTO crm_segments (
       organization_id, segment_code, name, segment_type,
       criteria_json, description, created_by, updated_by
     ) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$7)
     RETURNING *`,
    [
      data.organizationId,
      data.segmentCode,
      data.name,
      data.segmentType || 'STATIC',
      JSON.stringify(data.criteriaJson || {}),
      data.description || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function insertSegmentMembership(client, data) {
  const { rows } = await client.query(
    `INSERT INTO crm_segment_memberships (
       organization_id, segment_id, customer_id, lead_id, contact_id, added_by
     ) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT DO NOTHING
     RETURNING *`,
    [
      data.organizationId,
      data.segmentId,
      data.customerId || null,
      data.leadId || null,
      data.contactId || null,
      data.actorUserId || null
    ]
  );
  return rows[0] || null;
}

async function listSegmentMembers(client, organizationId, segmentId) {
  const { rows } = await client.query(
    `SELECT * FROM crm_segment_memberships WHERE organization_id = $1 AND segment_id = $2 ORDER BY added_at DESC`,
    [organizationId, segmentId]
  );
  return rows;
}

async function getCustomerSalesOrdersSummary(client, organizationId, customerId) {
  const { rows } = await client.query(
    `SELECT id, order_number, status, total_amount, currency_code, order_date
     FROM sales_orders
     WHERE organization_id = $1 AND customer_id = $2
     ORDER BY created_at DESC
     LIMIT 25`,
    [organizationId, customerId]
  );
  return rows;
}

module.exports = {
  listActivities,
  findActivityById,
  insertActivity,
  updateActivityStatus,
  listSegments,
  findSegmentById,
  insertSegment,
  insertSegmentMembership,
  listSegmentMembers,
  getCustomerSalesOrdersSummary
};
