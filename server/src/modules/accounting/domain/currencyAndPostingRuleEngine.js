'use strict';

const { toDecimal, formatMoney, addMoney } = require('@platform/shared');
const { BusinessRuleError } = require('../../../utils/errors');

function convertMoneyWithRate(amount, exchangeRate = '1.00000000') {
  const rate = toDecimal(exchangeRate || '1');
  if (rate.lte(0)) {
    throw new BusinessRuleError('Exchange rate must be strictly greater than zero.');
  }
  return formatMoney(toDecimal(amount || '0').times(rate));
}

function resolveExchangeRate({
  currencyCode,
  functionalCurrency,
  explicitRate = null,
  storedRate = null
}) {
  if (currencyCode === functionalCurrency) {
    return '1.00000000';
  }
  const chosen = explicitRate || storedRate?.rate || null;
  if (!chosen) {
    throw new BusinessRuleError(
      `No exchange rate defined for ${currencyCode} -> ${functionalCurrency}.`
    );
  }
  const dec = toDecimal(chosen);
  if (dec.lte(0)) {
    throw new BusinessRuleError('Exchange rate must be strictly greater than zero.');
  }
  return dec.toFixed(8);
}

/**
 * Translates rule template and net/tax amounts into balanced double-entry journal lines.
 */
function buildLinesFromPostingRule({ rule, netAmount, taxAmount = '0', memo = null }) {
  const net = toDecimal(netAmount || '0');
  const tax = toDecimal(taxAmount || '0');
  if (net.lte(0)) {
    throw new BusinessRuleError('Posting rule netAmount must be strictly greater than zero.');
  }
  if (tax.lt(0)) {
    throw new BusinessRuleError('Posting rule taxAmount cannot be negative.');
  }

  const gross = addMoney(formatMoney(net), formatMoney(tax));
  const lines = [
    {
      accountId: rule.debit_account_id,
      debitAmount: gross,
      creditAmount: '0.0000',
      description: memo || `${rule.rule_code} Debit`
    },
    {
      accountId: rule.credit_account_id,
      debitAmount: '0.0000',
      creditAmount: formatMoney(net),
      description: memo || `${rule.rule_code} Credit`
    }
  ];

  if (tax.gt(0)) {
    if (!rule.tax_account_id) {
      throw new BusinessRuleError(
        `Posting rule "${rule.rule_code}" requires a taxAccountId when taxAmount > 0.`
      );
    }
    lines.push({
      accountId: rule.tax_account_id,
      debitAmount: '0.0000',
      creditAmount: formatMoney(tax),
      description: memo || `${rule.rule_code} Tax`
    });
  }

  return lines;
}

module.exports = {
  convertMoneyWithRate,
  resolveExchangeRate,
  buildLinesFromPostingRule
};
