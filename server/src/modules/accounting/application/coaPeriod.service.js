'use strict';

const { PERMISSIONS } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { NotFoundError } = require('../../../utils/errors');
const domain = require('../domain');
const repo = require('../infrastructure/repositories');
const { assertVersion, authorizeGl, emitGlAudit } = require('./accountingSupport');

async function listAccounts({ pool, tenantContext, tenantCache = null, query }) {
  await authorizeGl({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_COA_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listAccounts(client, tenantContext.organizationId, query)
  );
}

async function createAccount({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizeGl({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_COA_MANAGE,
    companyId: payload.companyId
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    if (payload.parentAccountId) {
      const parent = await repo.findAccountById(client, orgId, payload.parentAccountId);
      if (!parent) throw new NotFoundError('Parent GL account not found.');
    }

    const normalBalance = domain.resolveNormalBalance(payload.accountType, payload.normalBalance);
    const created = await repo.insertAccount(client, {
      organizationId: orgId,
      companyId: payload.companyId || tenantContext.companyId || null,
      parentAccountId: payload.parentAccountId || null,
      accountCode: payload.accountCode,
      name: payload.name,
      accountType: payload.accountType,
      normalBalance,
      currencyCode: payload.currencyCode || 'USD',
      isControlAccount: payload.isControlAccount ?? false,
      allowDirectPosting: payload.allowDirectPosting ?? true,
      description: payload.description || null,
      actorUserId: tenantContext.userId
    });

    await emitGlAudit(client, tenantContext, {
      action: 'GL_ACCOUNT_CREATED',
      entityType: 'gl_account',
      auditEntityType: 'ACCOUNT',
      entityId: created.id,
      documentNumber: created.account_code,
      summary: `Created GL account ${created.account_code} (${created.name}).`,
      newState: created,
      context
    });
    return created;
  });
}

async function updateAccount({
  pool,
  tenantContext,
  tenantCache = null,
  accountId,
  payload,
  context = {}
}) {
  await authorizeGl({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_COA_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findAccountById(client, orgId, accountId, true);
    if (!existing) throw new NotFoundError('GL account not found.');
    assertVersion(existing.version, payload.expectedVersion, 'GL account');

    const updated = await repo.updateAccount(client, orgId, accountId, {
      ...payload,
      actorUserId: tenantContext.userId
    });
    await emitGlAudit(client, tenantContext, {
      action: 'GL_ACCOUNT_UPDATED',
      entityType: 'gl_account',
      auditEntityType: 'ACCOUNT',
      entityId: updated.id,
      documentNumber: updated.account_code,
      summary: `Updated GL account ${updated.account_code}.`,
      previousState: existing,
      newState: updated,
      context
    });
    return updated;
  });
}

async function listFiscalPeriods({ pool, tenantContext, tenantCache = null, query }) {
  await authorizeGl({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_COA_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listFiscalPeriods(client, tenantContext.organizationId, query)
  );
}

async function createFiscalPeriod({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await authorizeGl({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_PERIOD_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    domain.assertPeriodDateRangeValid(payload.startDate, payload.endDate);
    const created = await repo.insertFiscalPeriod(client, {
      organizationId: tenantContext.organizationId,
      ...payload,
      actorUserId: tenantContext.userId
    });
    await emitGlAudit(client, tenantContext, {
      action: 'GL_FISCAL_PERIOD_CREATED',
      entityType: 'gl_fiscal_period',
      auditEntityType: 'PERIOD',
      entityId: created.id,
      documentNumber: created.period_code,
      summary: `Created fiscal period ${created.period_code} (${created.start_date}..${created.end_date}).`,
      newState: created,
      context
    });
    return created;
  });
}

async function updateFiscalPeriodStatus({
  pool,
  tenantContext,
  tenantCache = null,
  periodId,
  payload,
  context = {}
}) {
  await authorizeGl({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_PERIOD_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findFiscalPeriodById(client, orgId, periodId, true);
    if (!existing) throw new NotFoundError('Fiscal period not found.');
    assertVersion(existing.version, payload.expectedVersion, 'fiscal period');
    domain.assertPeriodTransitionAllowed(existing, payload.status);

    const updated = await repo.updateFiscalPeriodStatus(client, orgId, periodId, {
      status: payload.status,
      actorUserId: tenantContext.userId
    });
    await emitGlAudit(client, tenantContext, {
      action: `GL_FISCAL_PERIOD_${updated.status}`,
      entityType: 'gl_fiscal_period',
      auditEntityType: 'PERIOD',
      entityId: updated.id,
      documentNumber: updated.period_code,
      summary: `Fiscal period ${updated.period_code} transitioned to ${updated.status}.`,
      previousState: existing,
      newState: updated,
      context
    });
    return updated;
  });
}

async function listExchangeRates({ pool, tenantContext, tenantCache = null, query }) {
  await authorizeGl({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_COA_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listExchangeRates(client, tenantContext.organizationId, query)
  );
}

async function upsertExchangeRate({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await authorizeGl({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_COA_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const saved = await repo.upsertExchangeRate(client, {
      organizationId: tenantContext.organizationId,
      ...payload,
      actorUserId: tenantContext.userId
    });
    await emitGlAudit(client, tenantContext, {
      action: 'GL_EXCHANGE_RATE_SAVED',
      entityType: 'gl_exchange_rate',
      auditEntityType: 'EXCHANGE_RATE',
      entityId: saved.id,
      documentNumber: `${saved.from_currency}->${saved.to_currency}`,
      summary: `Saved FX rate ${saved.from_currency}/${saved.to_currency} = ${saved.rate}.`,
      newState: saved,
      context
    });
    return saved;
  });
}

async function listPostingRules({ pool, tenantContext, tenantCache = null, query }) {
  await authorizeGl({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_COA_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listPostingRules(client, tenantContext.organizationId, query)
  );
}

async function createPostingRule({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await authorizeGl({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_COA_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const ids = [payload.debitAccountId, payload.creditAccountId, payload.taxAccountId].filter(
      Boolean
    );
    const accts = await repo.findAccountsByIds(client, orgId, ids);
    const byId = new Map(accts.map((a) => [a.id, a]));
    for (const id of ids) {
      domain.assertAccountPostable(byId.get(id));
    }

    const created = await repo.insertPostingRule(client, {
      organizationId: orgId,
      ...payload,
      actorUserId: tenantContext.userId
    });
    await emitGlAudit(client, tenantContext, {
      action: 'GL_POSTING_RULE_CREATED',
      entityType: 'gl_posting_rule',
      auditEntityType: 'POSTING_RULE',
      entityId: created.id,
      documentNumber: created.rule_code,
      summary: `Created posting rule ${created.rule_code} (${created.source_event_type}).`,
      newState: created,
      context
    });
    return created;
  });
}

module.exports = {
  listAccounts,
  createAccount,
  updateAccount,
  listFiscalPeriods,
  createFiscalPeriod,
  updateFiscalPeriodStatus,
  listExchangeRates,
  upsertExchangeRate,
  listPostingRules,
  createPostingRule
};
