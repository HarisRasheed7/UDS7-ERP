'use strict';

const { BusinessRuleError } = require('../../../utils/errors');

const DEFAULT_NORMAL_BALANCE = Object.freeze({
  ASSET: 'DEBIT',
  EXPENSE: 'DEBIT',
  LIABILITY: 'CREDIT',
  EQUITY: 'CREDIT',
  REVENUE: 'CREDIT'
});

function resolveNormalBalance(accountType, explicitBalance = null) {
  const expected = DEFAULT_NORMAL_BALANCE[accountType];
  if (!expected) {
    throw new BusinessRuleError(`Unsupported GL account type "${accountType}".`);
  }
  return explicitBalance || expected;
}

function assertAccountPostable(account, { allowControlAccount = false } = {}) {
  if (!account) {
    throw new BusinessRuleError('Referenced Chart of Accounts record was not found.');
  }
  if (account.status !== 'ACTIVE') {
    throw new BusinessRuleError(
      `Account ${account.account_code} (${account.name}) is ${account.status} and cannot receive postings.`
    );
  }
  if (
    account.allow_direct_posting === false &&
    !(allowControlAccount && account.is_control_account)
  ) {
    throw new BusinessRuleError(
      `Header/control account ${account.account_code} (${account.name}) does not allow direct posting.`
    );
  }
}

function assertPeriodDateRangeValid(startDate, endDate) {
  if (!startDate || !endDate || String(endDate) < String(startDate)) {
    throw new BusinessRuleError('Fiscal period endDate must be on or after startDate.');
  }
}

function toDateOnlyString(val) {
  if (val instanceof Date) {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(val || '').slice(0, 10);
}

function assertPeriodOpenForPosting(period, postingDate) {
  if (!period) {
    throw new BusinessRuleError(`No fiscal period covers posting date "${postingDate}".`);
  }
  if (period.status !== 'OPEN') {
    throw new BusinessRuleError(
      `Fiscal period "${period.period_code}" is ${period.status}; posting and reversals are blocked.`
    );
  }
  const pDate = toDateOnlyString(postingDate);
  const start = toDateOnlyString(period.start_date);
  const end = toDateOnlyString(period.end_date);
  if (pDate < start || pDate > end) {
    throw new BusinessRuleError(
      `Posting date ${pDate} falls outside fiscal period "${period.period_code}" (${start} to ${end}).`
    );
  }
}

function assertPeriodTransitionAllowed(period, nextStatus) {
  if (!period) {
    throw new BusinessRuleError('Fiscal period not found.');
  }
  if (period.status === 'LOCKED' && nextStatus !== 'LOCKED') {
    throw new BusinessRuleError(
      `Fiscal period "${period.period_code}" is permanently LOCKED and cannot be reopened.`
    );
  }
  if (period.status === nextStatus) {
    throw new BusinessRuleError(`Fiscal period "${period.period_code}" is already ${nextStatus}.`);
  }
}

module.exports = {
  DEFAULT_NORMAL_BALANCE,
  toDateOnlyString,
  resolveNormalBalance,
  assertAccountPostable,
  assertPeriodDateRangeValid,
  assertPeriodOpenForPosting,
  assertPeriodTransitionAllowed
};
