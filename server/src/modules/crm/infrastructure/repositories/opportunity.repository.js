'use strict';

const { runPagedSelect } = require('./crmCommon.repository');

async function listOpportunities(client, organizationId, query = {}) {
  const params = [organizationId];
  const where = ['organization_id = $1'];
  if (query.stage) {
    params.push(query.stage);
    where.push(`stage = $${params.length}`);
  }
  if (query.status) {
    params.push(query.status);
    where.push(`status = $${params.length}`);
  }
  if (query.customerId) {
    params.push(query.customerId);
    where.push(`customer_id = $${params.length}`);
  }
  if (query.ownerUserId) {
    params.push(query.ownerUserId);
    where.push(`owner_user_id = $${params.length}`);
  }
  if (query.q) {
    params.push(`%${query.q.trim()}%`);
    where.push(`(title ILIKE $${params.length} OR opportunity_number ILIKE $${params.length})`);
  }
  return runPagedSelect(client, {
    fromClause: 'crm_opportunities',
    whereSql: where.join(' AND '),
    params,
    orderBy: 'updated_at DESC, created_at DESC',
    query
  });
}

async function findOpportunityById(client, organizationId, opportunityId, forUpdate = false) {
  const lock = forUpdate ? ' FOR UPDATE' : '';
  const { rows } = await client.query(
    `SELECT * FROM crm_opportunities WHERE organization_id = $1 AND id = $2${lock}`,
    [organizationId, opportunityId]
  );
  return rows[0] || null;
}

async function insertOpportunity(client, data) {
  const { rows } = await client.query(
    `INSERT INTO crm_opportunities (
       organization_id, company_id, branch_id, opportunity_number, title,
       customer_id, primary_contact_id, source_lead_id, stage, status,
       probability_pct, expected_amount, weighted_amount, currency_code,
       expected_close_date, owner_user_id, notes, created_by, updated_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$18)
     RETURNING *`,
    [
      data.organizationId,
      data.companyId || null,
      data.branchId || null,
      data.opportunityNumber,
      data.title,
      data.customerId,
      data.primaryContactId || null,
      data.sourceLeadId || null,
      data.stage,
      data.status,
      data.probabilityPct,
      data.expectedAmount,
      data.weightedAmount,
      data.currencyCode || 'USD',
      data.expectedCloseDate || null,
      data.ownerUserId || data.actorUserId || null,
      data.notes || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function updateOpportunity(client, organizationId, opportunityId, data) {
  const { rows } = await client.query(
    `UPDATE crm_opportunities
     SET title = COALESCE($3, title),
         primary_contact_id = COALESCE($4, primary_contact_id),
         stage = COALESCE($5, stage),
         status = COALESCE($6, status),
         probability_pct = COALESCE($7, probability_pct),
         expected_amount = COALESCE($8, expected_amount),
         weighted_amount = COALESCE($9, weighted_amount),
         expected_close_date = COALESCE($10, expected_close_date),
         loss_reason = COALESCE($11, loss_reason),
         notes = COALESCE($12, notes),
         closed_at = CASE WHEN $6 IN ('WON', 'LOST') THEN NOW() ELSE closed_at END,
         updated_by = $13,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      opportunityId,
      data.title ?? null,
      data.primaryContactId === undefined ? null : data.primaryContactId,
      data.stage ?? null,
      data.status ?? null,
      data.probabilityPct ?? null,
      data.expectedAmount ?? null,
      data.weightedAmount ?? null,
      data.expectedCloseDate === undefined ? null : data.expectedCloseDate,
      data.lossReason ?? null,
      data.notes === undefined ? null : data.notes,
      data.actorUserId || null
    ]
  );
  return rows[0] || null;
}

async function updateOpportunityOwner(
  client,
  organizationId,
  opportunityId,
  ownerUserId,
  actorUserId
) {
  const { rows } = await client.query(
    `UPDATE crm_opportunities
     SET owner_user_id = $3, updated_by = $4, version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, opportunityId, ownerUserId, actorUserId || null]
  );
  return rows[0] || null;
}

async function linkOpportunityQuotation(
  client,
  organizationId,
  opportunityId,
  salesQuotationId,
  actorUserId
) {
  const { rows } = await client.query(
    `UPDATE crm_opportunities
     SET sales_quotation_id = $3, updated_by = $4, version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, opportunityId, salesQuotationId, actorUserId || null]
  );
  return rows[0] || null;
}

module.exports = {
  listOpportunities,
  findOpportunityById,
  insertOpportunity,
  updateOpportunity,
  updateOpportunityOwner,
  linkOpportunityQuotation
};
