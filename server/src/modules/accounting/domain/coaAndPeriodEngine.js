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

function assertAccountPostable(account) {
  if (!account) {
    throw new BusinessRuleError('Referenced Chart of Accounts record was not found.');
  }
  if (account.status !== 'ACTIVE') {
    throw new BusinessRuleError(
      `Account ${account.account_code} (${account.name}) is ${account.status} and cannot receive postings.`
    );
  }
  if (account.allow_direct_posting === false) {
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

function assertPeriodOpenForPosting(period, postingDate) {
  if (!period) {
    throw new BusinessRuleError(`No fiscal period covers posting date "${postingDate}".`);
  }
  if (period.status !== 'OPEN') {
    throw new BusinessRuleError(
      `Fiscal period "${period.period_code}" is ${period.status}; posting and reversals are blocked.`
    );
  }
  const pDate = String(postingDate).slice(0, 10);
  const start = String(period.start_date).slice(0, 10);
  const end = String(period.end_date).slice(0, 10);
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
  resolveNormalBalance,
  assertAccountPostable,
  assertPeriodDateRangeValid,
  assertPeriodOpenForPosting,
  assertPeriodTransitionAllowed
};
