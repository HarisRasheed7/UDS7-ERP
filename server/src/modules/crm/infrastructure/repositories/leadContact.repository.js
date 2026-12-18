'use strict';

const { runPagedSelect } = require('./crmCommon.repository');

async function listLeads(client, organizationId, query = {}) {
  const params = [organizationId];
  const where = ['organization_id = $1'];
  if (query.status) {
    params.push(query.status);
    where.push(`status = $${params.length}`);
  }
  if (query.ownerUserId) {
    params.push(query.ownerUserId);
    where.push(`owner_user_id = $${params.length}`);
  }
  if (query.q) {
    params.push(`%${query.q.trim()}%`);
    where.push(
      `(full_name ILIKE $${params.length} OR COALESCE(company_name,'') ILIKE $${params.length} OR COALESCE(email,'') ILIKE $${params.length} OR lead_number ILIKE $${params.length})`
    );
  }
  return runPagedSelect(client, {
    fromClause: 'crm_leads',
    whereSql: where.join(' AND '),
    params,
    orderBy: 'updated_at DESC, created_at DESC',
    query
  });
}

async function listOpenLeadsForMatch(client, organizationId) {
  const { rows } = await client.query(
    `SELECT id, lead_number, full_name, company_name, email, phone, status
     FROM crm_leads
     WHERE organization_id = $1 AND status IN ('NEW', 'CONTACTED', 'QUALIFIED')`,
    [organizationId]
  );
  return rows;
}

async function findLeadById(client, organizationId, leadId, forUpdate = false) {
  const lock = forUpdate ? ' FOR UPDATE' : '';
  const { rows } = await client.query(
    `SELECT * FROM crm_leads WHERE organization_id = $1 AND id = $2${lock}`,
    [organizationId, leadId]
  );
  return rows[0] || null;
}

async function insertLead(client, data) {
  const { rows } = await client.query(
    `INSERT INTO crm_leads (
       organization_id, company_id, branch_id, lead_number,
       first_name, last_name, full_name, company_name, job_title,
       email, phone, source, status, qualification_score,
       estimated_value, currency_code, owner_user_id,
       consent_email, consent_sms, do_not_contact, notes,
       created_by, updated_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$22)
     RETURNING *`,
    [
      data.organizationId,
      data.companyId || null,
      data.branchId || null,
      data.leadNumber,
      data.firstName || null,
      data.lastName || null,
      data.fullName,
      data.companyName || null,
      data.jobTitle || null,
      data.email || null,
      data.phone || null,
      data.source || 'INBOUND',
      data.status || 'NEW',
      data.qualificationScore ?? 0,
      data.estimatedValue ?? '0.0000',
      data.currencyCode || 'PKR',
      data.ownerUserId || data.actorUserId || null,
      data.consentEmail ?? true,
      data.consentSms ?? false,
      data.doNotContact ?? false,
      data.notes || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function updateLead(client, organizationId, leadId, data) {
  const { rows } = await client.query(
    `UPDATE crm_leads
     SET first_name = COALESCE($3, first_name),
         last_name = COALESCE($4, last_name),
         full_name = COALESCE($5, full_name),
         company_name = COALESCE($6, company_name),
         job_title = COALESCE($7, job_title),
         email = COALESCE($8, email),
         phone = COALESCE($9, phone),
         source = COALESCE($10, source),
         status = COALESCE($11, status),
         qualification_score = COALESCE($12, qualification_score),
         estimated_value = COALESCE($13, estimated_value),
         consent_email = COALESCE($14, consent_email),
         consent_sms = COALESCE($15, consent_sms),
         do_not_contact = COALESCE($16, do_not_contact),
         consent_updated_at = CASE WHEN ($14 IS NOT NULL OR $15 IS NOT NULL OR $16 IS NOT NULL) THEN NOW() ELSE consent_updated_at END,
         disqualified_reason = COALESCE($17, disqualified_reason),
         notes = COALESCE($18, notes),
         updated_by = $19,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      leadId,
      data.firstName === undefined ? null : data.firstName,
      data.lastName === undefined ? null : data.lastName,
      data.fullName ?? null,
      data.companyName === undefined ? null : data.companyName,
      data.jobTitle === undefined ? null : data.jobTitle,
      data.email === undefined ? null : data.email,
      data.phone === undefined ? null : data.phone,
      data.source ?? null,
      data.status ?? null,
      data.qualificationScore ?? null,
      data.estimatedValue ?? null,
      data.consentEmail ?? null,
      data.consentSms ?? null,
      data.doNotContact ?? null,
      data.disqualifiedReason ?? null,
      data.notes === undefined ? null : data.notes,
      data.actorUserId || null
    ]
  );
  return rows[0] || null;
}

async function updateLeadOwner(client, organizationId, leadId, ownerUserId, actorUserId) {
  const { rows } = await client.query(
    `UPDATE crm_leads
     SET owner_user_id = $3, updated_by = $4, version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, leadId, ownerUserId, actorUserId || null]
  );
  return rows[0] || null;
}

async function markLeadConverted(client, organizationId, leadId, customerId, actorUserId) {
  const { rows } = await client.query(
    `UPDATE crm_leads
     SET status = 'CONVERTED',
         linked_customer_id = $3,
         converted_at = NOW(),
         updated_by = $4,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, leadId, customerId, actorUserId || null]
  );
  return rows[0] || null;
}

async function listContacts(client, organizationId, query = {}) {
  const params = [organizationId];
  const where = ['organization_id = $1'];
  if (query.customerId) {
    params.push(query.customerId);
    where.push(`customer_id = $${params.length}`);
  }
  if (query.leadId) {
    params.push(query.leadId);
    where.push(`lead_id = $${params.length}`);
  }
  if (query.status) {
    params.push(query.status);
    where.push(`status = $${params.length}`);
  }
  if (query.q) {
    params.push(`%${query.q.trim()}%`);
    where.push(
      `(full_name ILIKE $${params.length} OR COALESCE(email,'') ILIKE $${params.length} OR COALESCE(phone,'') ILIKE $${params.length})`
    );
  }
  return runPagedSelect(client, {
    fromClause: 'crm_contacts',
    whereSql: where.join(' AND '),
    params,
    orderBy: 'is_primary DESC, updated_at DESC',
    query
  });
}

async function findContactById(client, organizationId, contactId, forUpdate = false) {
  const lock = forUpdate ? ' FOR UPDATE' : '';
  const { rows } = await client.query(
    `SELECT * FROM crm_contacts WHERE organization_id = $1 AND id = $2${lock}`,
    [organizationId, contactId]
  );
  return rows[0] || null;
}

async function insertContact(client, data) {
  const { rows } = await client.query(
    `INSERT INTO crm_contacts (
       organization_id, company_id, branch_id, customer_id, lead_id,
       first_name, last_name, full_name, job_title, email, phone,
       is_primary, consent_email, consent_sms, do_not_contact,
       consent_source, notes, created_by, updated_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$18)
     RETURNING *`,
    [
      data.organizationId,
      data.companyId || null,
      data.branchId || null,
      data.customerId || null,
      data.leadId || null,
      data.firstName || null,
      data.lastName || null,
      data.fullName,
      data.jobTitle || null,
      data.email || null,
      data.phone || null,
      data.isPrimary ?? false,
      data.consentEmail ?? true,
      data.consentSms ?? false,
      data.doNotContact ?? false,
      data.consentSource || 'DIRECT_CAPTURE',
      data.notes || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function updateContact(client, organizationId, contactId, data) {
  const { rows } = await client.query(
    `UPDATE crm_contacts
     SET customer_id = COALESCE($3, customer_id),
         first_name = COALESCE($4, first_name),
         last_name = COALESCE($5, last_name),
         full_name = COALESCE($6, full_name),
         job_title = COALESCE($7, job_title),
         email = COALESCE($8, email),
         phone = COALESCE($9, phone),
         is_primary = COALESCE($10, is_primary),
         consent_email = COALESCE($11, consent_email),
         consent_sms = COALESCE($12, consent_sms),
         do_not_contact = COALESCE($13, do_not_contact),
         consent_source = COALESCE($14, consent_source),
         consent_updated_at = CASE WHEN ($11 IS NOT NULL OR $12 IS NOT NULL OR $13 IS NOT NULL) THEN NOW() ELSE consent_updated_at END,
         status = COALESCE($15, status),
         notes = COALESCE($16, notes),
         updated_by = $17,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      contactId,
      data.customerId === undefined ? null : data.customerId,
      data.firstName === undefined ? null : data.firstName,
      data.lastName === undefined ? null : data.lastName,
      data.fullName ?? null,
      data.jobTitle === undefined ? null : data.jobTitle,
      data.email === undefined ? null : data.email,
      data.phone === undefined ? null : data.phone,
      data.isPrimary ?? null,
      data.consentEmail ?? null,
      data.consentSms ?? null,
      data.doNotContact ?? null,
      data.consentSource ?? null,
      data.status ?? null,
      data.notes === undefined ? null : data.notes,
      data.actorUserId || null
    ]
  );
  return rows[0] || null;
}

module.exports = {
  listLeads,
  listOpenLeadsForMatch,
  findLeadById,
  insertLead,
  updateLead,
  updateLeadOwner,
  markLeadConverted,
  listContacts,
  findContactById,
  insertContact,
  updateContact
};
