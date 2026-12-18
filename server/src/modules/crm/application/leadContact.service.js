'use strict';

const { PERMISSIONS, createCustomerSchema } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { NotFoundError, BusinessRuleError } = require('../../../utils/errors');
const { masterDataService } = require('../../master-data');
const domain = require('../domain');
const repo = require('../infrastructure/repositories');
const { assertVersion, authorizeCrm, checkCrmPermission, emitCrmAudit } = require('./crmSupport');

async function listLeads({ pool, tenantContext, tenantCache = null, query }) {
  await authorizeCrm({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.CRM_LEAD_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listLeads(client, tenantContext.organizationId, query)
  );
}

async function getLeadById({ pool, tenantContext, tenantCache = null, leadId }) {
  await authorizeCrm({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.CRM_LEAD_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const lead = await repo.findLeadById(client, tenantContext.organizationId, leadId);
    if (!lead) throw new NotFoundError('CRM lead not found.');
    const activities = await repo.listActivities(client, tenantContext.organizationId, {
      leadId: lead.id,
      limit: 25
    });
    const auditEvents = await repo.listCrmAuditEvents(client, tenantContext.organizationId, {
      entityType: 'LEAD',
      entityId: lead.id
    });
    return { ...lead, activities: activities.items, auditEvents };
  });
}

async function createLead({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizeCrm({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.CRM_LEAD_MANAGE,
    companyId: payload.companyId,
    branchId: payload.branchId
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existingCustomers = await repo.listActiveCustomersForMatch(client, orgId);
    const existingLeads = await repo.listOpenLeadsForMatch(client, orgId);
    const duplicates = domain.findIdentityDuplicates({
      candidate: payload,
      existingCustomers,
      existingLeads
    });
    domain.assertLeadCreationNoDuplicate({
      duplicates,
      allowDuplicateWarningBypass: Boolean(payload.allowDuplicateWarningBypass)
    });

    const leadNumber = await repo.allocateSequenceNumber(client, orgId, 'CRM_LEAD', 'LD');
    const created = await repo.insertLead(client, {
      organizationId: orgId,
      companyId: payload.companyId || tenantContext.companyId || null,
      branchId: payload.branchId || tenantContext.branchId || null,
      leadNumber,
      ...payload,
      actorUserId: tenantContext.userId
    });

    await emitCrmAudit(client, tenantContext, {
      action: 'CRM_LEAD_CREATED',
      entityType: 'crm_lead',
      auditEntityType: 'LEAD',
      entityId: created.id,
      documentNumber: created.lead_number,
      summary: `Created CRM lead ${created.lead_number} (${created.full_name}).`,
      newState: created,
      outboxEventType: 'crm.lead.created',
      outboxPayload: { leadId: created.id, leadNumber: created.lead_number },
      context
    });

    return { ...created, duplicateWarnings: duplicates };
  });
}

async function updateLead({
  pool,
  tenantContext,
  tenantCache = null,
  leadId,
  payload,
  context = {}
}) {
  await authorizeCrm({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.CRM_LEAD_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findLeadById(client, orgId, leadId, true);
    if (!existing) throw new NotFoundError('CRM lead not found.');
    if (existing.status === 'CONVERTED') {
      throw new BusinessRuleError(`Converted lead "${existing.lead_number}" cannot be edited.`);
    }
    assertVersion(existing.version, payload.expectedVersion, 'CRM lead');

    const updated = await repo.updateLead(client, orgId, leadId, {
      ...payload,
      actorUserId: tenantContext.userId
    });

    await emitCrmAudit(client, tenantContext, {
      action: 'CRM_LEAD_UPDATED',
      entityType: 'crm_lead',
      auditEntityType: 'LEAD',
      entityId: updated.id,
      documentNumber: updated.lead_number,
      summary: `Updated CRM lead ${updated.lead_number} (${updated.status}).`,
      previousState: existing,
      newState: updated,
      context
    });
    return updated;
  });
}

async function assignLeadOwner({
  pool,
  tenantContext,
  tenantCache = null,
  leadId,
  payload,
  context = {}
}) {
  const hasAssignPermission = await checkCrmPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.CRM_OPPORTUNITY_ASSIGN
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findLeadById(client, orgId, leadId, true);
    if (!existing) throw new NotFoundError('CRM lead not found.');
    assertVersion(existing.version, payload.expectedVersion, 'CRM lead');

    domain.assertOwnershipTransferAllowed({
      hasAssignPermission,
      actorUserId: tenantContext.userId,
      currentOwnerId: existing.owner_user_id,
      newOwnerId: payload.ownerUserId
    });

    const updated = await repo.updateLeadOwner(
      client,
      orgId,
      leadId,
      payload.ownerUserId,
      tenantContext.userId
    );
    await emitCrmAudit(client, tenantContext, {
      action: 'CRM_LEAD_OWNER_TRANSFERRED',
      entityType: 'crm_lead',
      auditEntityType: 'LEAD',
      entityId: updated.id,
      documentNumber: updated.lead_number,
      summary: `Transferred lead ${updated.lead_number} ownership (${payload.reason}).`,
      previousState: existing,
      newState: updated,
      outboxPayload: { fromOwner: existing.owner_user_id, toOwner: payload.ownerUserId },
      context
    });
    return updated;
  });
}

async function convertLead({
  pool,
  tenantContext,
  tenantCache = null,
  leadId,
  payload,
  context = {}
}) {
  await authorizeCrm({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.CRM_LEAD_CONVERT
  });

  const leadAndMatches = await withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const lead = await repo.findLeadById(client, orgId, leadId);
    if (!lead) throw new NotFoundError('CRM lead not found.');
    assertVersion(lead.version, payload.expectedVersion, 'CRM lead');

    if (payload.existingCustomerId) {
      const cust = await repo.findSharedCustomerById(client, orgId, payload.existingCustomerId);
      if (!cust) throw new NotFoundError('Target shared customer not found.');
    }
    const existingCustomers = await repo.listActiveCustomersForMatch(client, orgId);
    const duplicates = domain.findIdentityDuplicates({
      candidate: {
        email: lead.email,
        phone: lead.phone,
        companyName: lead.company_name,
        fullName: lead.full_name,
        excludeLeadId: lead.id
      },
      existingCustomers
    });
    const strategy = domain.resolveConversionCustomerStrategy({
      lead,
      matchedCustomers: duplicates.matchedCustomers,
      existingCustomerId: payload.existingCustomerId,
      createCustomerIfMissing: payload.createCustomerIfMissing !== false
    });
    return { lead, strategy };
  });

  let resolvedCustomerId = leadAndMatches.strategy.customerId;
  if (leadAndMatches.strategy.mode === 'CREATE_SHARED_CUSTOMER') {
    const custCode =
      payload.customerCode ||
      `CUS-${leadAndMatches.lead.lead_number.replace(/[^A-Z0-9]/gi, '').slice(-8)}`;
    const custInput = createCustomerSchema.parse({
      companyId: leadAndMatches.lead.company_id || tenantContext.companyId || null,
      branchId: leadAndMatches.lead.branch_id || tenantContext.branchId || null,
      customerCode: custCode,
      name:
        payload.customerName || leadAndMatches.lead.company_name || leadAndMatches.lead.full_name,
      customerType: payload.customerType || 'COMPANY',
      email: leadAndMatches.lead.email || undefined,
      phone: leadAndMatches.lead.phone || undefined,
      currencyCode: leadAndMatches.lead.currency_code || 'PKR'
    });
    const createdCust = await masterDataService.createCustomer({
      pool,
      tenantContext,
      tenantCache,
      input: custInput,
      context
    });
    resolvedCustomerId = createdCust.customer.id;
  }

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const lockedLead = await repo.findLeadById(client, orgId, leadId, true);
    if (lockedLead.status === 'CONVERTED') {
      throw new BusinessRuleError(`Lead "${lockedLead.lead_number}" was already converted.`);
    }

    const contact = await repo.insertContact(client, {
      organizationId: orgId,
      companyId: lockedLead.company_id,
      branchId: lockedLead.branch_id,
      customerId: resolvedCustomerId,
      leadId: lockedLead.id,
      firstName: lockedLead.first_name,
      lastName: lockedLead.last_name,
      fullName: lockedLead.full_name,
      jobTitle: lockedLead.job_title,
      email: lockedLead.email,
      phone: lockedLead.phone,
      isPrimary: true,
      consentEmail: lockedLead.consent_email,
      consentSms: lockedLead.consent_sms,
      doNotContact: lockedLead.do_not_contact,
      consentSource: 'LEAD_CONVERSION',
      actorUserId: tenantContext.userId
    });

    let opportunity = null;
    if (payload.createOpportunity !== false) {
      const oppNumber = await repo.allocateSequenceNumber(client, orgId, 'CRM_OPP', 'OPP');
      const forecast = domain.computeWeightedForecast(
        payload.expectedAmount ?? lockedLead.estimated_value ?? '0',
        domain.STAGE_DEFAULT_PROBABILITY.QUALIFICATION
      );
      opportunity = await repo.insertOpportunity(client, {
        organizationId: orgId,
        companyId: lockedLead.company_id,
        branchId: lockedLead.branch_id,
        opportunityNumber: oppNumber,
        title:
          payload.opportunityTitle || `${lockedLead.company_name || lockedLead.full_name} Deal`,
        customerId: resolvedCustomerId,
        primaryContactId: contact.id,
        sourceLeadId: lockedLead.id,
        stage: 'QUALIFICATION',
        status: 'OPEN',
        probabilityPct: forecast.probabilityPct,
        expectedAmount: forecast.expectedAmount,
        weightedAmount: forecast.weightedAmount,
        currencyCode: lockedLead.currency_code || 'PKR',
        expectedCloseDate: payload.expectedCloseDate || null,
        ownerUserId: lockedLead.owner_user_id || tenantContext.userId,
        actorUserId: tenantContext.userId
      });
    }

    const convertedLead = await repo.markLeadConverted(
      client,
      orgId,
      lockedLead.id,
      resolvedCustomerId,
      tenantContext.userId
    );

    await emitCrmAudit(client, tenantContext, {
      action: 'CRM_LEAD_CONVERTED',
      entityType: 'crm_lead',
      auditEntityType: 'LEAD',
      entityId: convertedLead.id,
      documentNumber: convertedLead.lead_number,
      summary: `Converted lead ${convertedLead.lead_number} -> customer ${resolvedCustomerId} (${leadAndMatches.strategy.mode}).`,
      previousState: lockedLead,
      newState: convertedLead,
      outboxEventType: 'crm.lead.converted',
      outboxPayload: {
        leadId: convertedLead.id,
        customerId: resolvedCustomerId,
        contactId: contact.id,
        opportunityId: opportunity?.id || null,
        resolutionMode: leadAndMatches.strategy.mode
      },
      context
    });

    return {
      lead: convertedLead,
      customerId: resolvedCustomerId,
      resolutionMode: leadAndMatches.strategy.mode,
      contact,
      opportunity
    };
  });
}

async function listContacts({ pool, tenantContext, tenantCache = null, query }) {
  await authorizeCrm({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.CRM_CONTACT_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listContacts(client, tenantContext.organizationId, query)
  );
}

async function createContact({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizeCrm({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.CRM_CONTACT_MANAGE,
    companyId: payload.companyId,
    branchId: payload.branchId
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    if (payload.customerId) {
      const cust = await repo.findSharedCustomerById(client, orgId, payload.customerId);
      if (!cust) throw new NotFoundError('Shared customer not found for contact.');
    }
    const created = await repo.insertContact(client, {
      organizationId: orgId,
      ...payload,
      actorUserId: tenantContext.userId
    });
    await emitCrmAudit(client, tenantContext, {
      action: 'CRM_CONTACT_CREATED',
      entityType: 'crm_contact',
      auditEntityType: 'CONTACT',
      entityId: created.id,
      summary: `Created CRM contact ${created.full_name}.`,
      newState: created,
      context
    });
    return created;
  });
}

async function updateContact({
  pool,
  tenantContext,
  tenantCache = null,
  contactId,
  payload,
  context = {}
}) {
  await authorizeCrm({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.CRM_CONTACT_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findContactById(client, orgId, contactId, true);
    if (!existing) throw new NotFoundError('CRM contact not found.');
    assertVersion(existing.version, payload.expectedVersion, 'CRM contact');

    const updated = await repo.updateContact(client, orgId, contactId, {
      ...payload,
      actorUserId: tenantContext.userId
    });
    await emitCrmAudit(client, tenantContext, {
      action: 'CRM_CONTACT_UPDATED',
      entityType: 'crm_contact',
      auditEntityType: 'CONTACT',
      entityId: updated.id,
      summary: `Updated CRM contact ${updated.full_name}.`,
      previousState: existing,
      newState: updated,
      context
    });
    return updated;
  });
}

module.exports = {
  listLeads,
  getLeadById,
  createLead,
  updateLead,
  assignLeadOwner,
  convertLead,
  listContacts,
  createContact,
  updateContact
};
