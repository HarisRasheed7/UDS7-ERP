'use strict';

const { PERMISSIONS } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { NotFoundError } = require('../../../utils/errors');
const { salesService } = require('../../sales');
const domain = require('../domain');
const repo = require('../infrastructure/repositories');
const { assertVersion, authorizeCrm, checkCrmPermission, emitCrmAudit } = require('./crmSupport');

async function listOpportunities({ pool, tenantContext, tenantCache = null, query }) {
  await authorizeCrm({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.CRM_OPPORTUNITY_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listOpportunities(client, tenantContext.organizationId, query)
  );
}

async function createOpportunity({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await authorizeCrm({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.CRM_OPPORTUNITY_MANAGE,
    companyId: payload.companyId,
    branchId: payload.branchId
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const customer = await repo.findSharedCustomerById(client, orgId, payload.customerId);
    if (!customer) throw new NotFoundError('Shared customer not found for opportunity.');

    const stageState = domain.resolveOpportunityStageState({
      stage: payload.stage || 'QUALIFICATION',
      probabilityPct: payload.probabilityPct
    });
    const forecast = domain.computeWeightedForecast(
      payload.expectedAmount || '0',
      stageState.probabilityPct
    );
    const opportunityNumber = await repo.allocateSequenceNumber(client, orgId, 'CRM_OPP', 'OPP');

    const created = await repo.insertOpportunity(client, {
      organizationId: orgId,
      companyId: payload.companyId || tenantContext.companyId || null,
      branchId: payload.branchId || tenantContext.branchId || null,
      opportunityNumber,
      title: payload.title,
      customerId: payload.customerId,
      primaryContactId: payload.primaryContactId || null,
      sourceLeadId: payload.sourceLeadId || null,
      stage: stageState.stage,
      status: stageState.status,
      probabilityPct: forecast.probabilityPct,
      expectedAmount: forecast.expectedAmount,
      weightedAmount: forecast.weightedAmount,
      currencyCode: payload.currencyCode || customer.currency_code || 'PKR',
      expectedCloseDate: payload.expectedCloseDate || null,
      notes: payload.notes || null,
      actorUserId: tenantContext.userId
    });

    await emitCrmAudit(client, tenantContext, {
      action: 'CRM_OPPORTUNITY_CREATED',
      entityType: 'crm_opportunity',
      auditEntityType: 'OPPORTUNITY',
      entityId: created.id,
      documentNumber: created.opportunity_number,
      summary: `Created opportunity ${created.opportunity_number} (${created.title}).`,
      newState: created,
      context
    });
    return created;
  });
}

async function updateOpportunity({
  pool,
  tenantContext,
  tenantCache = null,
  opportunityId,
  payload,
  context = {}
}) {
  await authorizeCrm({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.CRM_OPPORTUNITY_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findOpportunityById(client, orgId, opportunityId, true);
    if (!existing) throw new NotFoundError('CRM opportunity not found.');
    assertVersion(existing.version, payload.expectedVersion, 'CRM opportunity');
    domain.assertOpportunityEditable(existing);

    const nextStage = payload.stage || existing.stage;
    const stageState = domain.resolveOpportunityStageState({
      stage: nextStage,
      probabilityPct:
        payload.probabilityPct !== undefined
          ? payload.probabilityPct
          : payload.stage
            ? null
            : existing.probability_pct,
      lossReason: payload.lossReason ?? existing.loss_reason
    });
    const forecast = domain.computeWeightedForecast(
      payload.expectedAmount ?? existing.expected_amount,
      stageState.probabilityPct
    );

    const updated = await repo.updateOpportunity(client, orgId, opportunityId, {
      ...payload,
      stage: stageState.stage,
      status: stageState.status,
      probabilityPct: forecast.probabilityPct,
      expectedAmount: forecast.expectedAmount,
      weightedAmount: forecast.weightedAmount,
      actorUserId: tenantContext.userId
    });

    await emitCrmAudit(client, tenantContext, {
      action: 'CRM_OPPORTUNITY_UPDATED',
      entityType: 'crm_opportunity',
      auditEntityType: 'OPPORTUNITY',
      entityId: updated.id,
      documentNumber: updated.opportunity_number,
      summary: `Updated opportunity ${updated.opportunity_number} -> ${updated.stage} (${updated.status}).`,
      previousState: existing,
      newState: updated,
      context
    });
    return updated;
  });
}

async function assignOpportunityOwner({
  pool,
  tenantContext,
  tenantCache = null,
  opportunityId,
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
    const existing = await repo.findOpportunityById(client, orgId, opportunityId, true);
    if (!existing) throw new NotFoundError('CRM opportunity not found.');
    assertVersion(existing.version, payload.expectedVersion, 'CRM opportunity');

    domain.assertOwnershipTransferAllowed({
      hasAssignPermission,
      actorUserId: tenantContext.userId,
      currentOwnerId: existing.owner_user_id,
      newOwnerId: payload.ownerUserId
    });

    const updated = await repo.updateOpportunityOwner(
      client,
      orgId,
      opportunityId,
      payload.ownerUserId,
      tenantContext.userId
    );
    await emitCrmAudit(client, tenantContext, {
      action: 'CRM_OPPORTUNITY_OWNER_TRANSFERRED',
      entityType: 'crm_opportunity',
      auditEntityType: 'OPPORTUNITY',
      entityId: updated.id,
      documentNumber: updated.opportunity_number,
      summary: `Transferred opportunity ${updated.opportunity_number} ownership (${payload.reason}).`,
      previousState: existing,
      newState: updated,
      outboxPayload: { fromOwner: existing.owner_user_id, toOwner: payload.ownerUserId },
      context
    });
    return updated;
  });
}

async function convertOpportunityToQuotation({
  pool,
  tenantContext,
  tenantCache = null,
  opportunityId,
  payload,
  context = {}
}) {
  await authorizeCrm({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.CRM_OPPORTUNITY_HANDOFF
  });

  const opp = await withTenantTransaction(pool, tenantContext, async (client) => {
    const row = await repo.findOpportunityById(client, tenantContext.organizationId, opportunityId);
    if (!row) throw new NotFoundError('CRM opportunity not found.');
    domain.assertOpportunityEligibleForQuotation(row);
    return row;
  });

  const quotation = await salesService.createQuotation({
    pool,
    tenantContext,
    tenantCache,
    payload: {
      companyId: opp.company_id || tenantContext.companyId || null,
      branchId: opp.branch_id || tenantContext.branchId || null,
      customerId: opp.customer_id,
      sourceWarehouseId: payload.sourceWarehouseId || null,
      sourceLocationId: payload.sourceLocationId || null,
      validUntilDate: payload.validUntilDate || null,
      currencyCode: opp.currency_code || 'PKR',
      notes: payload.notes || `Converted from CRM Opportunity ${opp.opportunity_number}`,
      lines: payload.lines
    },
    context
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const updated = await repo.linkOpportunityQuotation(
      client,
      tenantContext.organizationId,
      opp.id,
      quotation.id,
      tenantContext.userId
    );

    await emitCrmAudit(client, tenantContext, {
      action: 'CRM_OPPORTUNITY_HANDED_OFF_TO_SALES',
      entityType: 'crm_opportunity',
      auditEntityType: 'OPPORTUNITY',
      entityId: updated.id,
      documentNumber: updated.opportunity_number,
      summary: `Handed off ${updated.opportunity_number} to Sales Quotation ${quotation.quotationNumber}.`,
      previousState: opp,
      newState: updated,
      outboxEventType: 'crm.opportunity.handed_off',
      outboxPayload: { opportunityId: updated.id, salesQuotationId: quotation.id },
      context
    });

    return { opportunity: updated, quotation };
  });
}

async function listActivities({ pool, tenantContext, tenantCache = null, query }) {
  await authorizeCrm({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.CRM_LEAD_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listActivities(client, tenantContext.organizationId, query)
  );
}

async function createActivity({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizeCrm({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.CRM_ACTIVITY_MANAGE
  });
  const hasPrivacyOverride = await checkCrmPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.CRM_PRIVACY_OVERRIDE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    domain.assertActivityHasTarget(payload);

    let consentTarget = null;
    if (payload.contactId) {
      consentTarget = await repo.findContactById(client, orgId, payload.contactId);
      if (!consentTarget) throw new NotFoundError('Target CRM contact not found.');
    } else if (payload.leadId) {
      consentTarget = await repo.findLeadById(client, orgId, payload.leadId);
      if (!consentTarget) throw new NotFoundError('Target CRM lead not found.');
    }

    if (['EMAIL', 'CALL', 'FOLLOW_UP'].includes(payload.activityType) && consentTarget) {
      domain.assertOutreachPermitted({
        target: consentTarget,
        channel: payload.activityType === 'EMAIL' ? 'EMAIL' : 'CALL',
        hasPrivacyOverride
      });
    }

    const created = await repo.insertActivity(client, {
      organizationId: orgId,
      ...payload,
      actorUserId: tenantContext.userId
    });
    await emitCrmAudit(client, tenantContext, {
      action: 'CRM_ACTIVITY_LOGGED',
      entityType: 'crm_activity',
      auditEntityType: 'ACTIVITY',
      entityId: created.id,
      summary: `Logged ${created.activity_type}: ${created.subject}.`,
      newState: created,
      context
    });
    return created;
  });
}

async function completeActivity({
  pool,
  tenantContext,
  tenantCache = null,
  activityId,
  payload,
  context = {}
}) {
  await authorizeCrm({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.CRM_ACTIVITY_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findActivityById(client, orgId, activityId, true);
    if (!existing) throw new NotFoundError('CRM activity not found.');
    assertVersion(existing.version, payload.expectedVersion, 'CRM activity');
    domain.assertActivityTransitionAllowed(existing, payload.status || 'COMPLETED');

    const updated = await repo.updateActivityStatus(client, orgId, activityId, {
      status: payload.status || 'COMPLETED',
      outcome: payload.outcome,
      actorUserId: tenantContext.userId
    });
    await emitCrmAudit(client, tenantContext, {
      action: `CRM_ACTIVITY_${updated.status}`,
      entityType: 'crm_activity',
      auditEntityType: 'ACTIVITY',
      entityId: updated.id,
      summary: `Marked activity "${updated.subject}" as ${updated.status}.`,
      previousState: existing,
      newState: updated,
      context
    });
    return updated;
  });
}

async function listSegments({ pool, tenantContext, tenantCache = null, query }) {
  await authorizeCrm({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.CRM_CONTACT_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listSegments(client, tenantContext.organizationId, query)
  );
}

async function createSegment({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizeCrm({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.CRM_SEGMENT_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const created = await repo.insertSegment(client, {
      organizationId: tenantContext.organizationId,
      ...payload,
      actorUserId: tenantContext.userId
    });
    await emitCrmAudit(client, tenantContext, {
      action: 'CRM_SEGMENT_CREATED',
      entityType: 'crm_segment',
      auditEntityType: 'SEGMENT',
      entityId: created.id,
      documentNumber: created.segment_code,
      summary: `Created CRM segment ${created.segment_code} (${created.name}).`,
      newState: created,
      context
    });
    return created;
  });
}

async function addSegmentMember({
  pool,
  tenantContext,
  tenantCache = null,
  segmentId,
  payload,
  context = {}
}) {
  await authorizeCrm({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.CRM_SEGMENT_MANAGE
  });
  const hasPrivacyOverride = await checkCrmPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.CRM_PRIVACY_OVERRIDE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const segment = await repo.findSegmentById(client, orgId, segmentId);
    if (!segment) throw new NotFoundError('CRM segment not found.');
    domain.assertActivityHasTarget({ ...payload, opportunityId: null });

    let memberTarget = null;
    if (payload.contactId)
      memberTarget = await repo.findContactById(client, orgId, payload.contactId);
    else if (payload.leadId) memberTarget = await repo.findLeadById(client, orgId, payload.leadId);

    domain.assertCampaignSegmentEligibility({
      segment,
      memberTarget,
      hasPrivacyOverride
    });

    const member = await repo.insertSegmentMembership(client, {
      organizationId: orgId,
      segmentId,
      ...payload,
      actorUserId: tenantContext.userId
    });
    await emitCrmAudit(client, tenantContext, {
      action: 'CRM_SEGMENT_MEMBER_ADDED',
      entityType: 'crm_segment',
      auditEntityType: 'SEGMENT',
      entityId: segment.id,
      documentNumber: segment.segment_code,
      summary: `Enrolled member in segment ${segment.segment_code}.`,
      newState: member,
      context
    });
    return member;
  });
}

async function getCustomerHistory360({ pool, tenantContext, tenantCache = null, customerId }) {
  await authorizeCrm({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.CRM_CONTACT_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const customer = await repo.findSharedCustomerById(client, orgId, customerId);
    if (!customer) throw new NotFoundError('Shared customer not found.');

    const contacts = await repo.listContacts(client, orgId, { customerId, limit: 50 });
    const opportunities = await repo.listOpportunities(client, orgId, { customerId, limit: 50 });
    const activities = await repo.listActivities(client, orgId, { customerId, limit: 50 });
    const salesOrders = await repo.getCustomerSalesOrdersSummary(client, orgId, customerId);

    return {
      customer,
      contacts: contacts.items,
      opportunities: opportunities.items,
      activities: activities.items,
      salesOrders
    };
  });
}

module.exports = {
  listOpportunities,
  createOpportunity,
  updateOpportunity,
  assignOpportunityOwner,
  convertOpportunityToQuotation,
  listActivities,
  createActivity,
  completeActivity,
  listSegments,
  createSegment,
  addSegmentMember,
  getCustomerHistory360
};
