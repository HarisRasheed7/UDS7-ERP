'use strict';

const { PERMISSIONS, ERROR_CODES, formatMoney, toDecimal } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { BusinessRuleError, NotFoundError } = require('../../../utils/errors');
const { accountingService } = require('../../accounting');
const domain = require('../domain');
const repo = require('../infrastructure/repositories');
const { postBankTransactionInTx } = require('./bankTransactionTransfer.service');
const {
  assertVersion,
  authorizeBanking,
  emitBankingAudit,
  runWithBankingIdempotency
} = require('./bankingSupport');

async function listBankStatements({ pool, tenantContext, tenantCache = null, query = {} }) {
  await authorizeBanking({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BANKING_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listBankStatements(client, tenantContext.organizationId, query)
  );
}

async function getBankStatementById({ pool, tenantContext, tenantCache = null, statementId }) {
  await authorizeBanking({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BANKING_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const statement = await repo.findBankStatementById(client, orgId, statementId);
    if (!statement) throw new NotFoundError('Bank statement was not found.');
    const lines = await repo.listBankStatementLines(client, orgId, statement.id);
    return { ...statement, lines };
  });
}

async function importBankStatement({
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
    permissionCode: PERMISSIONS.FINANCE_BANKING_RECONCILE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const { replayed, data } = await runWithBankingIdempotency(client, tenantContext, {
      operationScope: 'BANK_STATEMENT_IMPORT',
      idempotencyKey: payload.idempotencyKey || null,
      requestPayload: {
        bankAccountId: payload.bankAccountId,
        statementDate: payload.statementDate,
        openingBalance: payload.openingBalance,
        closingBalance: payload.closingBalance,
        lineCount: payload.lines.length
      },
      responseStatus: 201,
      execute: async () => {
        if (payload.idempotencyKey) {
          const existing = await repo.findBankStatementByIdempotencyKey(
            client,
            orgId,
            payload.idempotencyKey
          );
          if (existing) {
            const lines = await repo.listBankStatementLines(client, orgId, existing.id);
            return { ...existing, lines, replayed: true };
          }
        }

        const account = await repo.findBankAccountById(client, orgId, payload.bankAccountId);
        if (!account) throw new NotFoundError('Cash/Bank account was not found.');

        const statementNumber = await repo.allocateSequenceNumber(
          client,
          orgId,
          'BANK_STMT',
          'BSTMT'
        );
        const created = await repo.insertBankStatement(client, {
          organizationId: orgId,
          bankAccountId: account.id,
          statementNumber,
          statementDate: payload.statementDate,
          periodStartDate: payload.periodStartDate,
          periodEndDate: payload.periodEndDate,
          openingBalance: payload.openingBalance,
          closingBalance: payload.closingBalance,
          currencyCode: payload.currencyCode || account.currency_code,
          notes: payload.notes || null,
          idempotencyKey: payload.idempotencyKey || null,
          actorUserId: tenantContext.userId
        });

        const preparedLines = domain.prepareStatementLines(payload.lines);
        const lines = await repo.insertBankStatementLines(client, orgId, created.id, preparedLines);

        // Attempt deterministic auto-matching right on import
        const unreconciledTxs = await repo.listPostedTransactionsForAccount(
          client,
          orgId,
          account.id,
          { unreconciledOnly: true }
        );
        const usedTxIds = new Set();
        const updatedLines = [];

        for (const line of lines) {
          const available = unreconciledTxs.filter((tx) => !usedTxIds.has(tx.id));
          const candidate = domain.findAutoMatchCandidate(line, available);
          if (candidate) {
            usedTxIds.add(candidate.id);
            const matched = await repo.updateStatementLineMatch(client, orgId, line.id, {
              matchStatus: 'MATCHED',
              matchedBankTxId: candidate.id
            });
            updatedLines.push(matched);
          } else {
            updatedLines.push(line);
          }
        }

        await emitBankingAudit(client, tenantContext, {
          action: 'BANK_STATEMENT_IMPORTED',
          entityType: 'bank_statement',
          auditEntityType: 'STATEMENT',
          entityId: created.id,
          documentNumber: created.statement_number,
          summary: `Imported bank statement ${created.statement_number} (${updatedLines.length} lines, ${usedTxIds.size} auto-matched).`,
          newState: created,
          context
        });

        return { ...created, lines: updatedLines, autoMatchedCount: usedTxIds.size };
      }
    });
    return replayed ? { ...data, replayed: true } : data;
  });
}

async function matchStatementLine({
  pool,
  tenantContext,
  tenantCache = null,
  statementId,
  payload,
  context = {}
}) {
  await authorizeBanking({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BANKING_RECONCILE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const statement = await repo.findBankStatementById(client, orgId, statementId, true);
    if (!statement) throw new NotFoundError('Bank statement was not found.');
    if (statement.status === 'RECONCILED') {
      throw new BusinessRuleError(
        `Bank statement ${statement.statement_number} is already RECONCILED.`
      );
    }

    const line = await repo.findBankStatementLineById(client, orgId, payload.statementLineId, true);
    if (!line || line.statement_id !== statement.id) {
      throw new NotFoundError('Bank statement line was not found.');
    }

    if (payload.unmatch) {
      const unmatched = await repo.updateStatementLineMatch(client, orgId, line.id, {
        matchStatus: 'UNMATCHED',
        matchedBankTxId: null
      });
      return unmatched;
    }

    const tx = await repo.findBankTransactionById(client, orgId, payload.bankTxId, true);
    domain.assertLineTxMatchCompatible(line, tx, statement.bank_account_id);

    const updated = await repo.updateStatementLineMatch(client, orgId, line.id, {
      matchStatus: 'MATCHED',
      matchedBankTxId: tx.id
    });

    await emitBankingAudit(client, tenantContext, {
      action: 'BANK_STATEMENT_LINE_MATCHED',
      entityType: 'bank_statement',
      auditEntityType: 'STATEMENT',
      entityId: statement.id,
      documentNumber: statement.statement_number,
      summary: `Matched statement line #${line.line_number} to transaction ${tx.tx_number}.`,
      newState: updated,
      context
    });

    return updated;
  });
}

async function createFeeAdjustmentFromStatementLine({
  pool,
  tenantContext,
  tenantCache = null,
  statementId,
  payload,
  context = {}
}) {
  await authorizeBanking({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BANKING_RECONCILE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const statement = await repo.findBankStatementById(client, orgId, statementId, true);
    if (!statement) throw new NotFoundError('Bank statement was not found.');
    if (statement.status === 'RECONCILED') {
      throw new BusinessRuleError('Cannot create adjustment on an already RECONCILED statement.');
    }

    const line = await repo.findBankStatementLineById(client, orgId, payload.statementLineId, true);
    if (!line || line.statement_id !== statement.id) {
      throw new NotFoundError('Bank statement line was not found.');
    }
    if (line.match_status !== 'UNMATCHED') {
      throw new BusinessRuleError(
        `Statement line #${line.line_number} is already ${line.match_status}.`
      );
    }

    const account = await repo.findBankAccountById(client, orgId, statement.bank_account_id);
    const direction = line.direction === 'CREDIT' ? 'INFLOW' : 'OUTFLOW';
    const txType = payload.txType || (direction === 'OUTFLOW' ? 'BANK_FEE' : 'INTEREST');
    const txNumber = await repo.allocateSequenceNumber(client, orgId, 'BANK_TX', 'BTX');

    const draftTx = await repo.insertBankTransaction(client, {
      organizationId: orgId,
      companyId: account.company_id || tenantContext.companyId || null,
      branchId: account.branch_id || tenantContext.branchId || null,
      bankAccountId: account.id,
      txNumber,
      txType,
      direction,
      txDate: domain.toDateOnlyString(line.tx_date),
      valueDate: domain.toDateOnlyString(line.value_date || line.tx_date),
      currencyCode: statement.currency_code,
      functionalCurrency: statement.currency_code,
      exchangeRate: '1.00000000',
      amount: line.amount,
      functionalAmount: line.amount,
      offsetGlAccountId: payload.offsetGlAccountId,
      referenceNumber: line.reference || statement.statement_number,
      description: payload.description || `Statement Adj: ${line.description}`,
      status: 'PENDING_APPROVAL',
      idempotencyKey: `stmt-adj-${line.id}`,
      actorUserId: tenantContext.userId
    });

    const postedTx = await postBankTransactionInTx(client, tenantContext, draftTx, context);
    const updatedLine = await repo.updateStatementLineMatch(client, orgId, line.id, {
      matchStatus: 'FEE_OR_INTEREST',
      matchedBankTxId: postedTx.id,
      adjustmentBankTxId: postedTx.id
    });

    return { statementLine: updatedLine, adjustmentTransaction: postedTx };
  });
}

async function listBankReconciliations({ pool, tenantContext, tenantCache = null, query = {} }) {
  await authorizeBanking({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BANKING_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listBankReconciliations(client, tenantContext.organizationId, query)
  );
}

async function getBankReconciliationById({ pool, tenantContext, tenantCache = null, reconId }) {
  await authorizeBanking({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BANKING_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const recon = await repo.findBankReconciliationById(client, orgId, reconId);
    if (!recon) throw new NotFoundError('Bank reconciliation was not found.');
    const lines = await repo.listBankStatementLines(client, orgId, recon.statement_id);
    const auditEvents = await repo.listBankAuditEvents(client, orgId, {
      entityType: 'RECONCILIATION',
      entityId: recon.id
    });
    return { ...recon, statementLines: lines, auditEvents };
  });
}

async function startBankReconciliation({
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
    permissionCode: PERMISSIONS.FINANCE_BANKING_RECONCILE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const statement = await repo.findBankStatementById(client, orgId, payload.statementId, true);
    if (!statement) throw new NotFoundError('Bank statement was not found.');
    if (statement.status === 'RECONCILED') {
      throw new BusinessRuleError(`Statement ${statement.statement_number} is already RECONCILED.`);
    }

    const existingOpen = await repo.findOpenReconciliationByStatementId(
      client,
      orgId,
      statement.id
    );
    const account = await repo.findBankAccountById(client, orgId, statement.bank_account_id);
    const statementLines = await repo.listBankStatementLines(client, orgId, statement.id);
    const asOfDate = payload.asOfDate || domain.toDateOnlyString(statement.period_end_date);
    const postedTxs = await repo.listPostedTransactionsForAccount(client, orgId, account.id, {
      asOfDate
    });

    const summary = domain.computeBankReconciliationSummary({
      bankAccount: account,
      statement,
      statementLines,
      unreconciledPostedTxs: postedTxs,
      asOfDate
    });

    if (existingOpen) {
      return { ...existingOpen, summary };
    }

    const reconciliationNumber = await repo.allocateSequenceNumber(
      client,
      orgId,
      'BANK_RECON',
      'BREC'
    );
    const created = await repo.insertBankReconciliation(client, {
      organizationId: orgId,
      reconciliationNumber,
      bankAccountId: account.id,
      statementId: statement.id,
      asOfDate,
      statementClosingBalance: summary.statementClosingBalance,
      bookBalanceSnapshot: summary.bookBalanceSnapshot,
      unreconciledBookInflows: summary.unreconciledBookInflows,
      unreconciledBookOutflows: summary.unreconciledBookOutflows,
      unmatchedStatementNet: summary.unmatchedStatementNet,
      adjustedBookBalance: summary.adjustedBookBalance,
      differenceAmount: summary.differenceAmount,
      notes: payload.notes || null,
      actorUserId: tenantContext.userId
    });

    await repo.updateStatementStatus(client, orgId, statement.id, 'IN_RECONCILIATION');

    await emitBankingAudit(client, tenantContext, {
      action: 'BANK_RECONCILIATION_STARTED',
      entityType: 'bank_reconciliation',
      auditEntityType: 'RECONCILIATION',
      entityId: created.id,
      documentNumber: created.reconciliation_number,
      summary: `Started reconciliation ${created.reconciliation_number} for statement ${statement.statement_number} (diff ${summary.differenceAmount}).`,
      newState: created,
      context
    });

    return { ...created, summary };
  });
}

async function completeBankReconciliation({
  pool,
  tenantContext,
  tenantCache = null,
  reconId,
  payload = {},
  context = {}
}) {
  await authorizeBanking({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BANKING_RECONCILE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const recon = await repo.findBankReconciliationById(client, orgId, reconId, true);
    if (!recon) throw new NotFoundError('Bank reconciliation was not found.');
    assertVersion(recon.version, payload.expectedVersion, 'bank reconciliation');
    if (recon.status !== 'OPEN') {
      throw new BusinessRuleError(
        `Bank reconciliation ${recon.reconciliation_number} in status ${recon.status} cannot be completed.`
      );
    }

    const statement = await repo.findBankStatementById(client, orgId, recon.statement_id, true);
    const account = await repo.findBankAccountById(client, orgId, recon.bank_account_id, true);
    const lines = await repo.listBankStatementLines(client, orgId, statement.id);
    const postedTxs = await repo.listPostedTransactionsForAccount(client, orgId, account.id, {
      asOfDate: domain.toDateOnlyString(recon.as_of_date)
    });

    const summary = domain.computeBankReconciliationSummary({
      bankAccount: account,
      statement,
      statementLines: lines,
      unreconciledPostedTxs: postedTxs,
      asOfDate: domain.toDateOnlyString(recon.as_of_date)
    });

    if (summary.unmatchedLineCount > 0) {
      throw new BusinessRuleError(
        `Cannot complete reconciliation ${recon.reconciliation_number}: ${summary.unmatchedLineCount} statement line(s) remain UNMATCHED.`,
        ERROR_CODES.BUSINESS_RULE_VIOLATION
      );
    }

    if (toDecimal(summary.differenceAmount).abs().gt(0)) {
      if (!payload.allowDifferenceOverride || !payload.overrideReason?.trim()) {
        throw new BusinessRuleError(
          `Bank reconciliation variance ${summary.differenceAmount} is non-zero. Resolve differences or supply allowDifferenceOverride=true with an overrideReason.`,
          ERROR_CODES.BUSINESS_RULE_VIOLATION
        );
      }
    }

    const matchedTxIds = lines
      .map((l) => l.matched_bank_tx_id || l.adjustment_bank_tx_id)
      .filter(Boolean);

    await repo.markBankTransactionsReconciledStatus(client, orgId, matchedTxIds, {
      isReconciled: true,
      reconciliationId: recon.id
    });

    await repo.updateBankAccountBalances(client, orgId, account.id, {
      reconciledBalance: summary.statementClosingBalance,
      lastReconciledDate: domain.toDateOnlyString(recon.as_of_date),
      actorUserId: tenantContext.userId
    });

    await repo.updateStatementStatus(client, orgId, statement.id, 'RECONCILED');
    const completed = await repo.completeBankReconciliation(client, orgId, recon.id, {
      summary,
      actorUserId: tenantContext.userId
    });

    await emitBankingAudit(client, tenantContext, {
      action: 'BANK_RECONCILIATION_COMPLETED',
      entityType: 'bank_reconciliation',
      auditEntityType: 'RECONCILIATION',
      entityId: completed.id,
      documentNumber: completed.reconciliation_number,
      summary: `Completed bank reconciliation ${completed.reconciliation_number}: locked ${matchedTxIds.length} transaction(s), reconciled balance ${summary.statementClosingBalance}, diff ${summary.differenceAmount}.`,
      previousState: recon,
      newState: completed,
      outboxEventType: 'finance.banking.reconciliation_completed',
      outboxPayload: {
        reconciliationId: completed.id,
        bankAccountId: account.id,
        statementId: statement.id,
        lockedTxCount: matchedTxIds.length,
        differenceAmount: summary.differenceAmount
      },
      context
    });

    return { ...completed, lockedTransactionIds: matchedTxIds, summary };
  });
}

async function reverseBankReconciliation({
  pool,
  tenantContext,
  tenantCache = null,
  reconId,
  payload,
  context = {}
}) {
  await authorizeBanking({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BANKING_REVERSE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const recon = await repo.findBankReconciliationById(client, orgId, reconId, true);
    if (!recon) throw new NotFoundError('Bank reconciliation was not found.');
    assertVersion(recon.version, payload.expectedVersion, 'bank reconciliation');
    if (recon.status !== 'COMPLETED') {
      throw new BusinessRuleError(
        `Only COMPLETED bank reconciliations can be reversed (status is ${recon.status}).`
      );
    }

    const statement = await repo.findBankStatementById(client, orgId, recon.statement_id, true);
    const lines = await repo.listBankStatementLines(client, orgId, statement.id);
    const lockedTxIds = lines
      .map((l) => l.matched_bank_tx_id || l.adjustment_bank_tx_id)
      .filter(Boolean);

    await repo.markBankTransactionsReconciledStatus(client, orgId, lockedTxIds, {
      isReconciled: false,
      reconciliationId: null
    });

    await repo.updateStatementStatus(client, orgId, statement.id, 'IN_RECONCILIATION');
    const reversed = await repo.reverseBankReconciliation(client, orgId, recon.id, {
      reversalReason: payload.reversalReason,
      actorUserId: tenantContext.userId
    });

    await emitBankingAudit(client, tenantContext, {
      action: 'BANK_RECONCILIATION_REVERSED',
      entityType: 'bank_reconciliation',
      auditEntityType: 'RECONCILIATION',
      entityId: reversed.id,
      documentNumber: reversed.reconciliation_number,
      summary: `Reversed reconciliation ${reversed.reconciliation_number}: unlocked ${lockedTxIds.length} transaction(s).`,
      previousState: recon,
      newState: reversed,
      context
    });

    return { ...reversed, unlockedTransactionIds: lockedTxIds };
  });
}

async function getCashPositionAndGlReconciliation({
  pool,
  tenantContext,
  tenantCache = null,
  query = {}
}) {
  await authorizeBanking({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BANKING_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const { items: accounts } = await repo.listBankAccounts(client, orgId, {
      limit: 200,
      offset: 0
    });
    const filtered = query.bankAccountId
      ? accounts.filter((a) => a.id === query.bankAccountId)
      : accounts;

    const rows = [];
    let totalBook = toDecimal('0');
    let totalGl = toDecimal('0');

    for (const acct of filtered) {
      const glSummary = await accountingService.getControlAccountBalanceInTx(
        client,
        orgId,
        acct.gl_account_id,
        { asOfDate: query.asOfDate }
      );
      const glDebitMinusCredit = formatMoney(
        toDecimal(glSummary?.functional_debit || '0').minus(
          toDecimal(glSummary?.functional_credit || '0')
        )
      );
      const bookBal = formatMoney(acct.book_balance || '0');
      const variance = formatMoney(toDecimal(bookBal).minus(toDecimal(glDebitMinusCredit)));

      totalBook = totalBook.plus(toDecimal(bookBal));
      totalGl = totalGl.plus(toDecimal(glDebitMinusCredit));

      rows.push({
        bankAccountId: acct.id,
        accountCode: acct.account_code,
        accountName: acct.account_name,
        accountType: acct.account_type,
        currencyCode: acct.currency_code,
        glAccountCode: acct.gl_account_code,
        bookBalance: bookBal,
        reconciledBalance: formatMoney(acct.reconciled_balance || '0'),
        glControlNetBalance: glDebitMinusCredit,
        variance,
        reconciledToGl: toDecimal(variance).eq(0)
      });
    }

    const totalVariance = formatMoney(totalBook.minus(totalGl));
    return {
      asOfDate: query.asOfDate || new Date().toISOString().slice(0, 10),
      accounts: rows,
      totalBookBalance: formatMoney(totalBook),
      totalGlBalance: formatMoney(totalGl),
      totalVariance,
      allReconciled: toDecimal(totalVariance).eq(0)
    };
  });
}

module.exports = {
  listBankStatements,
  getBankStatementById,
  importBankStatement,
  matchStatementLine,
  createFeeAdjustmentFromStatementLine,
  listBankReconciliations,
  getBankReconciliationById,
  startBankReconciliation,
  completeBankReconciliation,
  reverseBankReconciliation,
  getCashPositionAndGlReconciliation
};
