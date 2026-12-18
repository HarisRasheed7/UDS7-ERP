'use strict';

const { PERMISSIONS, ERROR_CODES } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { ConflictError, NotFoundError } = require('../../../utils/errors');
const domain = require('../domain');
const repo = require('../infrastructure/repositories');
const { assertVersion, authorizeBanking, emitBankingAudit } = require('./bankingSupport');

async function listBankAccounts({ pool, tenantContext, tenantCache = null, query = {} }) {
  await authorizeBanking({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BANKING_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listBankAccounts(client, tenantContext.organizationId, query)
  );
}

async function getBankAccountById({ pool, tenantContext, tenantCache = null, accountId }) {
  await authorizeBanking({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BANKING_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const account = await repo.findBankAccountById(client, orgId, accountId);
    if (!account) throw new NotFoundError('Cash/Bank account was not found.');
    const auditEvents = await repo.listBankAuditEvents(client, orgId, {
      entityType: 'ACCOUNT',
      entityId: account.id
    });
    return { ...account, auditEvents };
  });
}

async function createBankAccount({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await authorizeBanking({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BANKING_ACCOUNT_MANAGE,
    companyId: payload.companyId,
    branchId: payload.branchId
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existingCode = await repo.findBankAccountByCode(client, orgId, payload.accountCode);
    if (existingCode) {
      throw new ConflictError(
        `Bank/Cash account code "${payload.accountCode}" already exists.`,
        ERROR_CODES.CONFLICT
      );
    }

    const glAccount = await repo.findGlAccountById(client, orgId, payload.glAccountId);
    domain.assertGlAccountValidForBanking(glAccount);

    const created = await repo.insertBankAccount(client, {
      organizationId: orgId,
      companyId: payload.companyId || tenantContext.companyId || null,
      branchId: payload.branchId || tenantContext.branchId || null,
      glAccountId: payload.glAccountId,
      accountCode: payload.accountCode.trim(),
      accountName: payload.accountName.trim(),
      accountType: payload.accountType || 'CHECKING',
      bankName: payload.bankName || null,
      accountNumberMasked: domain.maskBankIdentifier(payload.accountNumber),
      routingOrIbanMasked: domain.maskBankIdentifier(payload.routingOrIban),
      currencyCode: payload.currencyCode || glAccount.currency_code || 'PKR',
      openingBalance: payload.openingBalance || '0.0000',
      notes: payload.notes || null,
      actorUserId: tenantContext.userId
    });

    await emitBankingAudit(client, tenantContext, {
      action: 'BANK_ACCOUNT_CREATED',
      entityType: 'bank_account',
      auditEntityType: 'ACCOUNT',
      entityId: created.id,
      documentNumber: created.account_code,
      summary: `Registered ${created.account_type} account ${created.account_code} (${created.account_name}) linked to GL ${glAccount.account_code}.`,
      newState: created,
      context
    });

    return created;
  });
}

async function updateBankAccount({
  pool,
  tenantContext,
  tenantCache = null,
  accountId,
  payload,
  context = {}
}) {
  await authorizeBanking({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BANKING_ACCOUNT_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findBankAccountById(client, orgId, accountId, true);
    if (!existing) throw new NotFoundError('Cash/Bank account was not found.');
    assertVersion(existing.version, payload.expectedVersion, 'bank account');

    const updated = await repo.updateBankAccount(client, orgId, existing.id, {
      accountName: payload.accountName,
      bankName: payload.bankName,
      isActive: payload.isActive,
      notes: payload.notes,
      actorUserId: tenantContext.userId
    });

    await emitBankingAudit(client, tenantContext, {
      action: 'BANK_ACCOUNT_UPDATED',
      entityType: 'bank_account',
      auditEntityType: 'ACCOUNT',
      entityId: updated.id,
      documentNumber: updated.account_code,
      summary: `Updated bank account ${updated.account_code}.`,
      previousState: existing,
      newState: updated,
      context
    });

    return updated;
  });
}

async function listPaymentInstruments({ pool, tenantContext, tenantCache = null, query = {} }) {
  await authorizeBanking({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BANKING_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listPaymentInstruments(client, tenantContext.organizationId, query)
  );
}

async function createPaymentInstrument({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await authorizeBanking({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BANKING_INSTRUMENT_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const account = await repo.findBankAccountById(client, orgId, payload.bankAccountId);
    if (!account) throw new NotFoundError('Cash/Bank account was not found.');

    const instrumentCode = await repo.allocateSequenceNumber(client, orgId, 'BANK_INST', 'INST');
    const created = await repo.insertPaymentInstrument(client, {
      organizationId: orgId,
      bankAccountId: account.id,
      instrumentCode,
      instrumentType: payload.instrumentType,
      instrumentNumber: payload.instrumentNumber.trim(),
      counterpartyType: payload.counterpartyType || 'OTHER',
      counterpartyId: payload.counterpartyId || null,
      counterpartyName: payload.counterpartyName || null,
      issueDate: payload.issueDate,
      maturityDate: payload.maturityDate || null,
      currencyCode: payload.currencyCode || account.currency_code || 'PKR',
      amount: payload.amount,
      status: 'ISSUED',
      statusReason: payload.statusReason || null,
      actorUserId: tenantContext.userId
    });

    await emitBankingAudit(client, tenantContext, {
      action: 'PAYMENT_INSTRUMENT_CREATED',
      entityType: 'payment_instrument',
      auditEntityType: 'INSTRUMENT',
      entityId: created.id,
      documentNumber: created.instrument_code,
      summary: `Registered ${created.instrument_type} ${created.instrument_number} (${created.amount} ${created.currency_code}).`,
      newState: created,
      context
    });

    return created;
  });
}

async function transitionPaymentInstrument({
  pool,
  tenantContext,
  tenantCache = null,
  instrumentId,
  payload,
  context = {}
}) {
  await authorizeBanking({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BANKING_INSTRUMENT_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findPaymentInstrumentById(client, orgId, instrumentId, true);
    if (!existing) throw new NotFoundError('Payment instrument was not found.');
    assertVersion(existing.version, payload.expectedVersion, 'payment instrument');
    domain.assertInstrumentTransitionAllowed(existing, payload.status);

    const updated = await repo.transitionPaymentInstrument(client, orgId, existing.id, {
      status: payload.status,
      clearedDate:
        payload.clearedDate ||
        (payload.status === 'CLEARED' ? new Date().toISOString().slice(0, 10) : null),
      statusReason: payload.statusReason || null,
      actorUserId: tenantContext.userId
    });

    await emitBankingAudit(client, tenantContext, {
      action: `PAYMENT_INSTRUMENT_${payload.status}`,
      entityType: 'payment_instrument',
      auditEntityType: 'INSTRUMENT',
      entityId: updated.id,
      documentNumber: updated.instrument_code,
      summary: `Transitioned instrument ${updated.instrument_code} (${updated.instrument_number}) from ${existing.status} to ${updated.status}.`,
      previousState: existing,
      newState: updated,
      context
    });

    return updated;
  });
}

module.exports = {
  listBankAccounts,
  getBankAccountById,
  createBankAccount,
  updateBankAccount,
  listPaymentInstruments,
  createPaymentInstrument,
  transitionPaymentInstrument
};
