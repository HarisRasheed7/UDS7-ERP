'use strict';

const {
  ERROR_CODES,
  HTTP_STATUS,
  toDecimal,
  formatMoney,
  verifyDoubleEntryBalance
} = require('@platform/shared');
const { AppError, BusinessRuleError } = require('../../../utils/errors');
const { convertMoneyWithRate } = require('./currencyAndPostingRuleEngine');

function assertJournalMakerCheckerSoD({ actorUserId, creatorUserId }) {
  if (actorUserId && creatorUserId && actorUserId === creatorUserId) {
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.SOD_VIOLATION,
      message:
        'Segregation of Duties violation: journal entry creator cannot approve their own journal.'
    });
  }
}

/**
 * Validates balanced double-entry in both transaction currency and converted functional currency.
 */
function buildValidatedJournalLines({ lines = [], exchangeRate = '1.00000000' }) {
  if (!Array.isArray(lines) || lines.length < 2) {
    throw new BusinessRuleError('Double-entry journal requires at least two lines.');
  }

  let rawCheck;
  try {
    rawCheck = verifyDoubleEntryBalance(
      lines.map((l) => ({
        debit: l.debitAmount ?? l.debit ?? '0',
        credit: l.creditAmount ?? l.credit ?? '0'
      }))
    );
  } catch (err) {
    throw new BusinessRuleError(err.message);
  }

  if (!rawCheck.balanced) {
    throw new BusinessRuleError(
      `Journal entry is unbalanced: debits (${rawCheck.totalDebit}) != credits (${rawCheck.totalCredit}).`
    );
  }

  const computedLines = lines.map((line, index) => {
    const debitAmount = formatMoney(line.debitAmount ?? '0');
    const creditAmount = formatMoney(line.creditAmount ?? '0');
    const functionalDebit = convertMoneyWithRate(debitAmount, exchangeRate);
    const functionalCredit = convertMoneyWithRate(creditAmount, exchangeRate);
    return {
      lineNumber: index + 1,
      accountId: line.accountId,
      costCenterCode: line.costCenterCode || null,
      profitCenterCode: line.profitCenterCode || null,
      debitAmount,
      creditAmount,
      functionalDebit,
      functionalCredit,
      description: line.description || null
    };
  });

  let funcDebit = toDecimal('0');
  let funcCredit = toDecimal('0');
  for (const l of computedLines) {
    funcDebit = funcDebit.plus(toDecimal(l.functionalDebit));
    funcCredit = funcCredit.plus(toDecimal(l.functionalCredit));
  }

  if (!funcDebit.equals(funcCredit)) {
    // Reconcile tiny FX rounding drift on last line if <= 0.0100, otherwise fail closed
    const diff = funcDebit.minus(funcCredit);
    if (diff.abs().lte('0.0100')) {
      const last = computedLines[computedLines.length - 1];
      if (toDecimal(last.functionalCredit).gt(0)) {
        last.functionalCredit = formatMoney(toDecimal(last.functionalCredit).plus(diff));
      } else {
        last.functionalDebit = formatMoney(toDecimal(last.functionalDebit).minus(diff));
      }
      funcCredit = funcDebit;
    } else {
      throw new BusinessRuleError(
        `Functional currency totals unbalanced after FX conversion (${formatMoney(funcDebit)} vs ${formatMoney(funcCredit)}).`
      );
    }
  }

  return {
    lines: computedLines,
    totalDebit: rawCheck.totalDebit,
    totalCredit: rawCheck.totalCredit,
    functionalTotalDebit: formatMoney(funcDebit),
    functionalTotalCredit: formatMoney(funcCredit)
  };
}

function buildReversalLines(originalLines = []) {
  return originalLines.map((line, idx) => ({
    lineNumber: idx + 1,
    accountId: line.account_id,
    costCenterCode: line.cost_center_code || null,
    profitCenterCode: line.profit_center_code || null,
    debitAmount: formatMoney(line.credit_amount || '0'),
    creditAmount: formatMoney(line.debit_amount || '0'),
    functionalDebit: formatMoney(line.functional_credit || '0'),
    functionalCredit: formatMoney(line.functional_debit || '0'),
    description: `Reversal of line ${line.line_number}${line.description ? `: ${line.description}` : ''}`
  }));
}

function assertJournalTransitionAllowed(entry, allowedFromStatuses, actionLabel) {
  if (!entry) {
    throw new BusinessRuleError('Journal entry not found.');
  }
  if (!allowedFromStatuses.includes(entry.status)) {
    throw new BusinessRuleError(
      `Cannot ${actionLabel} journal "${entry.entry_number}" from status "${entry.status}".`
    );
  }
}

module.exports = {
  assertJournalMakerCheckerSoD,
  buildValidatedJournalLines,
  buildReversalLines,
  assertJournalTransitionAllowed
};
