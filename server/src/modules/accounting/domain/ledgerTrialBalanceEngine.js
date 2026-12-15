'use strict';

const { toDecimal, formatMoney } = require('@platform/shared');

/**
 * Builds deterministic Trial Balance and balance checks exclusively from posted GL entries.
 */
function buildTrialBalanceSummary(accountAggregates = []) {
  let grandTotalDebit = toDecimal('0');
  let grandTotalCredit = toDecimal('0');

  const rows = accountAggregates.map((row) => {
    const debit = toDecimal(row.functional_debit || row.debit || '0');
    const credit = toDecimal(row.functional_credit || row.credit || '0');
    grandTotalDebit = grandTotalDebit.plus(debit);
    grandTotalCredit = grandTotalCredit.plus(credit);

    const net = row.normal_balance === 'CREDIT' ? credit.minus(debit) : debit.minus(credit);

    return {
      accountId: row.account_id || row.id,
      accountCode: row.account_code,
      accountName: row.name,
      accountType: row.account_type,
      normalBalance: row.normal_balance,
      totalDebit: formatMoney(debit),
      totalCredit: formatMoney(credit),
      netBalance: formatMoney(net)
    };
  });

  return {
    rows,
    grandTotalDebit: formatMoney(grandTotalDebit),
    grandTotalCredit: formatMoney(grandTotalCredit),
    balanced: grandTotalDebit.equals(grandTotalCredit)
  };
}

module.exports = {
  buildTrialBalanceSummary
};
