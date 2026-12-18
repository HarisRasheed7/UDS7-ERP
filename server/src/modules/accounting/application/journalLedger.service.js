'use strict';

const { PERMISSIONS } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { BusinessRuleError, NotFoundError } = require('../../../utils/errors');
const domain = require('../domain');
const repo = require('../infrastructure/repositories');
const { assertVersion, authorizeGl, emitGlAudit } = require('./accountingSupport');

async function resolveAndAssertAccountsAndPeriod(
  client,
  orgId,
  { fiscalPeriodId, postingDate, lines, allowControlAccount = false }
) {
  const period = fiscalPeriodId
    ? await repo.findFiscalPeriodById(client, orgId, fiscalPeriodId)
    : await repo.findFiscalPeriodForDate(client, orgId, postingDate);
  domain.assertPeriodOpenForPosting(period, postingDate);

  const accountIds = [...new Set(lines.map((l) => l.accountId))];
  const accounts = await repo.findAccountsByIds(client, orgId, accountIds);
  const byId = new Map(accounts.map((a) => [a.id, a]));
  for (const id of accountIds) {
    domain.assertAccountPostable(byId.get(id), { allowControlAccount });
  }
  return period;
}

async function listJournalEntries({ pool, tenantContext, tenantCache = null, query }) {
  await authorizeGl({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_JOURNAL_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listJournalEntries(client, tenantContext.organizationId, query)
  );
}

async function getJournalEntryById({ pool, tenantContext, tenantCache = null, entryId }) {
  await authorizeGl({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_JOURNAL_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const entry = await repo.findJournalEntryById(client, orgId, entryId);
    if (!entry) throw new NotFoundError('Journal entry not found.');
    const lines = await repo.listJournalLines(client, orgId, entry.id);
    const auditEvents = await repo.listGlAuditEvents(client, orgId, {
      entityType: 'JOURNAL',
      entityId: entry.id
    });
    return { ...entry, lines, auditEvents };
  });
}

async function createJournalInTx(client, tenantContext, payload, context = {}) {
  const orgId = tenantContext.organizationId;
  if (payload.idempotencyKey) {
    const existing = await repo.findJournalByIdempotencyKey(client, orgId, payload.idempotencyKey);
    if (existing) {
      const lines = await repo.listJournalLines(client, orgId, existing.id);
      return { ...existing, lines, replayed: true };
    }
  }

  const period = await resolveAndAssertAccountsAndPeriod(client, orgId, {
    fiscalPeriodId: payload.fiscalPeriodId,
    postingDate: payload.postingDate,
    lines: payload.lines,
    allowControlAccount: payload.journalType === 'AUTOMATED_HANDOFF'
  });

  const currencyCode = payload.currencyCode || 'PKR';
  const functionalCurrency = payload.functionalCurrency || tenantContext?.defaultCurrency || 'PKR';
  let storedRate = null;
  if (currencyCode !== functionalCurrency && !payload.exchangeRate) {
    storedRate = await repo.findEffectiveExchangeRate(
      client,
      orgId,
      currencyCode,
      functionalCurrency,
      payload.postingDate
    );
  }
  const exchangeRate = domain.resolveExchangeRate({
    currencyCode,
    functionalCurrency,
    explicitRate: payload.exchangeRate,
    storedRate
  });

  const validated = domain.buildValidatedJournalLines({
    lines: payload.lines,
    exchangeRate
  });

  const entryNumber = await repo.allocateSequenceNumber(client, orgId, 'GL_JOURNAL', 'JE');
  const entry = await repo.insertJournalEntry(client, {
    organizationId: orgId,
    companyId: payload.companyId || tenantContext.companyId || null,
    branchId: payload.branchId || tenantContext.branchId || null,
    fiscalPeriodId: period.id,
    entryNumber,
    journalType: payload.journalType || 'GENERAL',
    sourceModule: payload.sourceModule || 'ACCOUNTING',
    sourceDocumentType: payload.sourceDocumentType || null,
    sourceDocumentId: payload.sourceDocumentId || null,
    postingDate: payload.postingDate,
    currencyCode,
    functionalCurrency,
    exchangeRate,
    totalDebit: validated.totalDebit,
    totalCredit: validated.totalCredit,
    functionalTotalDebit: validated.functionalTotalDebit,
    functionalTotalCredit: validated.functionalTotalCredit,
    memo: payload.memo || null,
    status: 'DRAFT',
    idempotencyKey: payload.idempotencyKey || null,
    actorUserId: tenantContext.userId
  });

  const lines = await repo.insertJournalLines(client, orgId, entry.id, validated.lines);
  await emitGlAudit(client, tenantContext, {
    action: 'GL_JOURNAL_CREATED',
    entityType: 'gl_journal_entry',
    auditEntityType: 'JOURNAL',
    entityId: entry.id,
    documentNumber: entry.entry_number,
    summary: `Created draft journal ${entry.entry_number} (${entry.total_debit} ${entry.currency_code}).`,
    newState: entry,
    context
  });
  return { ...entry, lines };
}

async function createJournalEntry({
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
    permissionCode: PERMISSIONS.FINANCE_JOURNAL_CREATE,
    companyId: payload.companyId,
    branchId: payload.branchId
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    createJournalInTx(client, tenantContext, payload, context)
  );
}

async function updateDraftJournal({
  pool,
  tenantContext,
  tenantCache = null,
  entryId,
  payload,
  context = {}
}) {
  await authorizeGl({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_JOURNAL_EDIT
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findJournalEntryById(client, orgId, entryId, true);
    if (!existing) throw new NotFoundError('Journal entry not found.');
    assertVersion(existing.version, payload.expectedVersion, 'journal entry');
    domain.assertJournalTransitionAllowed(existing, ['DRAFT'], 'edit');

    const nextDate = payload.postingDate || domain.toDateOnlyString(existing.posting_date);
    let periodId = existing.fiscal_period_id;
    let totalsPatch = {};
    let lines = null;

    if (payload.lines || payload.postingDate) {
      const currentLines = await repo.listJournalLines(client, orgId, existing.id);
      const lineInputs =
        payload.lines ||
        currentLines.map((l) => ({
          accountId: l.account_id,
          debitAmount: l.debit_amount,
          creditAmount: l.credit_amount,
          costCenterCode: l.cost_center_code,
          profitCenterCode: l.profit_center_code,
          description: l.description
        }));

      const period = await resolveAndAssertAccountsAndPeriod(client, orgId, {
        fiscalPeriodId: payload.postingDate ? null : existing.fiscal_period_id,
        postingDate: nextDate,
        lines: lineInputs
      });
      periodId = period.id;

      const validated = domain.buildValidatedJournalLines({
        lines: lineInputs,
        exchangeRate: existing.exchange_rate
      });
      lines = await repo.replaceDraftJournalLines(client, orgId, existing.id, validated.lines);
      totalsPatch = {
        totalDebit: validated.totalDebit,
        totalCredit: validated.totalCredit,
        functionalTotalDebit: validated.functionalTotalDebit,
        functionalTotalCredit: validated.functionalTotalCredit
      };
    }

    const updated = await repo.updateDraftJournalEntry(client, orgId, existing.id, {
      fiscalPeriodId: periodId,
      postingDate: nextDate,
      memo: payload.memo,
      ...totalsPatch
    });
    if (!lines) {
      lines = await repo.listJournalLines(client, orgId, existing.id);
    }

    await emitGlAudit(client, tenantContext, {
      action: 'GL_JOURNAL_DRAFT_UPDATED',
      entityType: 'gl_journal_entry',
      auditEntityType: 'JOURNAL',
      entityId: updated.id,
      documentNumber: updated.entry_number,
      summary: `Updated draft journal ${updated.entry_number}.`,
      previousState: existing,
      newState: updated,
      context
    });
    return { ...updated, lines };
  });
}

async function submitJournalEntry({
  pool,
  tenantContext,
  tenantCache = null,
  entryId,
  payload = {},
  context = {}
}) {
  await authorizeGl({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_JOURNAL_CREATE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findJournalEntryById(client, orgId, entryId, true);
    if (!existing) throw new NotFoundError('Journal entry not found.');
    assertVersion(existing.version, payload.expectedVersion, 'journal entry');
    domain.assertJournalTransitionAllowed(existing, ['DRAFT'], 'submit for approval');

    const updated = await repo.transitionJournalStatus(client, orgId, existing.id, {
      status: 'PENDING_APPROVAL'
    });
    await emitGlAudit(client, tenantContext, {
      action: 'GL_JOURNAL_SUBMITTED',
      entityType: 'gl_journal_entry',
      auditEntityType: 'JOURNAL',
      entityId: updated.id,
      documentNumber: updated.entry_number,
      summary: `Submitted journal ${updated.entry_number} for approval.`,
      previousState: existing,
      newState: updated,
      context
    });
    return updated;
  });
}

async function approveJournalEntry({
  pool,
  tenantContext,
  tenantCache = null,
  entryId,
  payload = {},
  context = {}
}) {
  await authorizeGl({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_JOURNAL_APPROVE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findJournalEntryById(client, orgId, entryId, true);
    if (!existing) throw new NotFoundError('Journal entry not found.');
    assertVersion(existing.version, payload.expectedVersion, 'journal entry');
    domain.assertJournalTransitionAllowed(existing, ['DRAFT', 'PENDING_APPROVAL'], 'approve');
    domain.assertJournalMakerCheckerSoD({
      actorUserId: tenantContext.userId,
      creatorUserId: existing.created_by
    });

    const updated = await repo.transitionJournalStatus(client, orgId, existing.id, {
      status: 'APPROVED',
      approvedBy: tenantContext.userId
    });
    await emitGlAudit(client, tenantContext, {
      action: 'GL_JOURNAL_APPROVED',
      entityType: 'gl_journal_entry',
      auditEntityType: 'JOURNAL',
      entityId: updated.id,
      documentNumber: updated.entry_number,
      summary: `Approved journal ${updated.entry_number}.`,
      previousState: existing,
      newState: updated,
      context
    });
    return updated;
  });
}

async function postJournalInTx(client, tenantContext, entry, context = {}) {
  const orgId = tenantContext.organizationId;
  const period = await repo.findFiscalPeriodById(client, orgId, entry.fiscal_period_id, true);
  domain.assertPeriodOpenForPosting(period, domain.toDateOnlyString(entry.posting_date));

  const lines = await repo.listJournalLines(client, orgId, entry.id);
  if (lines.length < 2) {
    throw new BusinessRuleError('Cannot post a journal entry with fewer than 2 lines.');
  }

  const posted = await repo.transitionJournalStatus(client, orgId, entry.id, {
    status: 'POSTED',
    postedBy: tenantContext.userId
  });
  const ledgerRows = await repo.appendLedgerPostings(client, {
    entry: posted,
    lines,
    actorUserId: tenantContext.userId
  });

  await emitGlAudit(client, tenantContext, {
    action: 'GL_JOURNAL_POSTED',
    entityType: 'gl_journal_entry',
    auditEntityType: 'JOURNAL',
    entityId: posted.id,
    documentNumber: posted.entry_number,
    summary: `Posted journal ${posted.entry_number} (${ledgerRows.length} ledger postings).`,
    previousState: entry,
    newState: posted,
    outboxEventType: 'finance.journal.posted',
    outboxPayload: { journalId: posted.id, entryNumber: posted.entry_number },
    context
  });
  return { ...posted, lines, ledgerPostingsCount: ledgerRows.length };
}

async function postJournalEntry({
  pool,
  tenantContext,
  tenantCache = null,
  entryId,
  payload = {},
  context = {}
}) {
  await authorizeGl({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_JOURNAL_POST
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findJournalEntryById(client, orgId, entryId, true);
    if (!existing) throw new NotFoundError('Journal entry not found.');
    if (
      existing.status === 'POSTED' &&
      payload.idempotencyKey &&
      existing.idempotency_key === payload.idempotencyKey
    ) {
      return existing;
    }
    assertVersion(existing.version, payload.expectedVersion, 'journal entry');
    domain.assertJournalTransitionAllowed(existing, ['APPROVED'], 'post');
    return postJournalInTx(client, tenantContext, existing, context);
  });
}

async function reverseJournalInTx(client, tenantContext, entryId, payload, context = {}) {
  const orgId = tenantContext.organizationId;
  const existing = await repo.findJournalEntryById(client, orgId, entryId, true);
  if (!existing) throw new NotFoundError('Journal entry not found.');
  assertVersion(existing.version, payload.expectedVersion, 'journal entry');
  domain.assertJournalTransitionAllowed(existing, ['POSTED'], 'reverse');

  const revDate = payload.reversalPostingDate || domain.toDateOnlyString(existing.posting_date);
  const revPeriod = await repo.findFiscalPeriodForDate(client, orgId, revDate);
  domain.assertPeriodOpenForPosting(revPeriod, revDate);

  const origLines = await repo.listJournalLines(client, orgId, existing.id);
  const revLines = domain.buildReversalLines(origLines);
  const revNumber = await repo.allocateSequenceNumber(client, orgId, 'GL_REVERSAL', 'REV');

  const revDraft = await repo.insertJournalEntry(client, {
    organizationId: orgId,
    companyId: existing.company_id,
    branchId: existing.branch_id,
    fiscalPeriodId: revPeriod.id,
    entryNumber: revNumber,
    journalType: 'REVERSAL',
    sourceModule: payload.sourceModule || existing.source_module || 'ACCOUNTING',
    sourceDocumentType: payload.sourceDocumentType || 'JOURNAL_REVERSAL',
    sourceDocumentId: payload.sourceDocumentId || existing.id,
    postingDate: revDate,
    currencyCode: existing.currency_code,
    functionalCurrency: existing.functional_currency,
    exchangeRate: existing.exchange_rate,
    totalDebit: existing.total_credit,
    totalCredit: existing.total_debit,
    functionalTotalDebit: existing.functional_total_credit,
    functionalTotalCredit: existing.functional_total_debit,
    memo: `Reversal of ${existing.entry_number}: ${payload.reversalReason}`,
    status: 'APPROVED',
    reversedEntryId: existing.id,
    reversalReason: payload.reversalReason,
    actorUserId: tenantContext.userId
  });

  await repo.insertJournalLines(client, orgId, revDraft.id, revLines);
  const postedReversal = await postJournalInTx(client, tenantContext, revDraft, context);

  const updatedOriginal = await repo.transitionJournalStatus(client, orgId, existing.id, {
    status: 'REVERSED',
    reversedByEntryId: postedReversal.id
  });

  await emitGlAudit(client, tenantContext, {
    action: 'GL_JOURNAL_REVERSED',
    entityType: 'gl_journal_entry',
    auditEntityType: 'JOURNAL',
    entityId: updatedOriginal.id,
    documentNumber: updatedOriginal.entry_number,
    summary: `Reversed posted journal ${updatedOriginal.entry_number} via ${postedReversal.entry_number}.`,
    previousState: existing,
    newState: updatedOriginal,
    context
  });

  return { originalEntry: updatedOriginal, reversalEntry: postedReversal };
}

async function reverseJournalEntry({
  pool,
  tenantContext,
  tenantCache = null,
  entryId,
  payload,
  context = {}
}) {
  await authorizeGl({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_JOURNAL_REVERSE
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    reverseJournalInTx(client, tenantContext, entryId, payload, context)
  );
}

async function postAutomatedEntryInTx(client, tenantContext, payload, context = {}) {
  const orgId = tenantContext.organizationId;
  const created = await createJournalInTx(
    client,
    tenantContext,
    {
      ...payload,
      journalType: 'AUTOMATED_HANDOFF'
    },
    context
  );
  if (created.replayed) return created;

  const approved = await repo.transitionJournalStatus(client, orgId, created.id, {
    status: 'APPROVED',
    approvedBy: tenantContext.userId
  });
  return postJournalInTx(client, tenantContext, approved, context);
}

async function getControlAccountBalanceInTx(client, organizationId, accountId, query = {}) {
  return repo.queryAccountPostingTotals(client, organizationId, accountId, query);
}

async function executePostingRule({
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
    permissionCode: PERMISSIONS.FINANCE_JOURNAL_POST
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const rule = await repo.findPostingRuleByCode(client, orgId, payload.ruleCode);
    if (!rule) throw new NotFoundError(`Active posting rule "${payload.ruleCode}" was not found.`);

    const lines = domain.buildLinesFromPostingRule({
      rule,
      netAmount: payload.netAmount,
      taxAmount: payload.taxAmount,
      memo: payload.memo
    });

    const created = await createJournalInTx(
      client,
      tenantContext,
      {
        postingDate: payload.postingDate,
        journalType: 'AUTOMATED_HANDOFF',
        sourceModule: payload.sourceModule || 'AUTOMATED_RULE',
        sourceDocumentType: payload.sourceDocumentType || rule.source_event_type,
        sourceDocumentId: payload.sourceDocumentId || null,
        currencyCode: payload.currencyCode || 'PKR',
        functionalCurrency: payload.functionalCurrency || tenantContext?.defaultCurrency || 'PKR',
        memo: payload.memo || `Automated rule ${rule.rule_code}`,
        lines,
        idempotencyKey: payload.idempotencyKey || null
      },
      context
    );

    if (created.replayed) return created;
    if (payload.autoPost === false) return created;

    const approved = await repo.transitionJournalStatus(client, orgId, created.id, {
      status: 'APPROVED',
      approvedBy: tenantContext.userId
    });
    return postJournalInTx(client, tenantContext, approved, context);
  });
}

async function listLedgerPostings({ pool, tenantContext, tenantCache = null, query }) {
  await authorizeGl({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_LEDGER_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listLedgerPostings(client, tenantContext.organizationId, query)
  );
}

async function getTrialBalance({ pool, tenantContext, tenantCache = null, query }) {
  await authorizeGl({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_LEDGER_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const aggs = await repo.queryTrialBalanceAggregates(
      client,
      tenantContext.organizationId,
      query
    );
    return domain.buildTrialBalanceSummary(aggs);
  });
}

module.exports = {
  listJournalEntries,
  getJournalEntryById,
  createJournalEntry,
  updateDraftJournal,
  submitJournalEntry,
  approveJournalEntry,
  postJournalEntry,
  reverseJournalEntry,
  reverseJournalInTx,
  postAutomatedEntryInTx,
  getControlAccountBalanceInTx,
  executePostingRule,
  listLedgerPostings,
  getTrialBalance
};
