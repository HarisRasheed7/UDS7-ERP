'use strict';

const crypto = require('crypto');
const { formatMoney, toDecimal, addMoney, subMoney } = require('@platform/shared');
const { BusinessRuleError } = require('../../../utils/errors');

const DEFAULT_TX_DIRECTIONS = Object.freeze({
  DEPOSIT: 'INFLOW',
  RECEIPT: 'INFLOW',
  TRANSFER_IN: 'INFLOW',
  INTEREST: 'INFLOW',
  WITHDRAWAL: 'OUTFLOW',
  DISBURSEMENT: 'OUTFLOW',
  TRANSFER_OUT: 'OUTFLOW',
  BANK_FEE: 'OUTFLOW'
});

function resolveTxDirection(txType, explicitDirection = null) {
  if (txType === 'ADJUSTMENT') {
    return explicitDirection || 'INFLOW';
  }
  const fixed = DEFAULT_TX_DIRECTIONS[txType];
  if (!fixed) {
    throw new BusinessRuleError(`Unsupported banking transaction type: ${txType}`);
  }
  if (explicitDirection && explicitDirection !== fixed) {
    throw new BusinessRuleError(
      `Transaction type ${txType} must have direction ${fixed}, not ${explicitDirection}.`
    );
  }
  return fixed;
}

function computeUpdatedAccountBookBalance({
  currentBookBalance,
  direction,
  amount,
  reverse = false
}) {
  const effectiveInflow = reverse ? direction !== 'INFLOW' : direction === 'INFLOW';
  return effectiveInflow
    ? addMoney(formatMoney(currentBookBalance || '0'), formatMoney(amount))
    : subMoney(formatMoney(currentBookBalance || '0'), formatMoney(amount));
}

function assertTransactionTransitionAllowed(tx, allowedStatuses, actionLabel) {
  if (!allowedStatuses.includes(tx.status)) {
    throw new BusinessRuleError(
      `Bank transaction ${tx.tx_number} in status ${tx.status} cannot be processed for ${actionLabel}.`
    );
  }
  if (actionLabel === 'reverse' && tx.is_reconciled) {
    throw new BusinessRuleError(
      `Bank transaction ${tx.tx_number} is locked by completed reconciliation. Reverse the reconciliation before reversing this transaction.`
    );
  }
}

function assertTransferTransitionAllowed(transfer, allowedStatuses, actionLabel) {
  if (!allowedStatuses.includes(transfer.status)) {
    throw new BusinessRuleError(
      `Internal transfer ${transfer.transfer_number} in status ${transfer.status} cannot execute ${actionLabel}.`
    );
  }
}

function buildBankTxGlLines({ bankAccount, offsetGlAccountId, direction, amount, description }) {
  if (!offsetGlAccountId) {
    throw new BusinessRuleError(
      'An offsetGlAccountId (or linked AR/AP control clearing account) is required to post a bank transaction.'
    );
  }
  if (offsetGlAccountId === bankAccount.gl_account_id) {
    throw new BusinessRuleError(
      'Bank transaction offset GL account cannot equal the bank GL account itself.'
    );
  }
  const amt = formatMoney(amount);
  const memo = description || `Banking ${direction}`;

  if (direction === 'INFLOW') {
    return [
      {
        accountId: bankAccount.gl_account_id,
        debitAmount: amt,
        creditAmount: '0.0000',
        description: `${bankAccount.account_name}: ${memo}`
      },
      {
        accountId: offsetGlAccountId,
        debitAmount: '0.0000',
        creditAmount: amt,
        description: memo
      }
    ];
  }

  return [
    {
      accountId: offsetGlAccountId,
      debitAmount: amt,
      creditAmount: '0.0000',
      description: memo
    },
    {
      accountId: bankAccount.gl_account_id,
      debitAmount: '0.0000',
      creditAmount: amt,
      description: `${bankAccount.account_name}: ${memo}`
    }
  ];
}

function buildBankTransferGlLines({
  fromBankAccount,
  toBankAccount,
  amount,
  feeAmount = '0.0000',
  feeGlAccountId = null,
  referenceNumber = null
}) {
  const netAmt = formatMoney(amount);
  const fee = formatMoney(feeAmount || '0');
  const totalOutflow = formatMoney(toDecimal(netAmt).plus(toDecimal(fee)));

  if (toDecimal(fee).gt(0) && !feeGlAccountId) {
    throw new BusinessRuleError(
      'feeGlAccountId is required when an internal transfer includes a bank fee.'
    );
  }

  const refLabel = referenceNumber ? ` (${referenceNumber})` : '';
  const lines = [
    {
      accountId: toBankAccount.gl_account_id,
      debitAmount: netAmt,
      creditAmount: '0.0000',
      description: `Transfer In to ${toBankAccount.account_name}${refLabel}`
    }
  ];

  if (toDecimal(fee).gt(0)) {
    lines.push({
      accountId: feeGlAccountId,
      debitAmount: fee,
      creditAmount: '0.0000',
      description: `Bank Transfer Fee${refLabel}`
    });
  }

  lines.push({
    accountId: fromBankAccount.gl_account_id,
    debitAmount: '0.0000',
    creditAmount: totalOutflow,
    description: `Transfer Out from ${fromBankAccount.account_name}${refLabel}`
  });

  return { lines, totalOutflow };
}

function hashProviderPayload(payload) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(payload || {}))
    .digest('hex');
}

module.exports = {
  resolveTxDirection,
  computeUpdatedAccountBookBalance,
  assertTransactionTransitionAllowed,
  assertTransferTransitionAllowed,
  buildBankTxGlLines,
  buildBankTransferGlLines,
  hashProviderPayload
};
