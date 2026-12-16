'use strict';

const { toDecimal, formatMoney, addMoney, subtractMoney } = require('@platform/shared');
const { BusinessRuleError } = require('../../../utils/errors');

const ALLOCATABLE_INVOICE_STATUSES = new Set(['POSTED', 'PARTIALLY_PAID', 'DISPUTED']);

function validateReceiptAllocations({ receipt, allocations = [], invoicesById }) {
  if (!receipt) {
    throw new BusinessRuleError('Customer receipt was not found.');
  }
  if (!Array.isArray(allocations) || allocations.length === 0) {
    return { items: [], totalAllocated: '0.0000' };
  }

  const seenInvoices = new Set();
  const availableReceipt = toDecimal(receipt.unapplied_amount ?? receipt.total_amount ?? '0');
  let totalAllocated = '0.0000';
  const items = [];

  for (const alloc of allocations) {
    if (seenInvoices.has(alloc.invoiceId)) {
      throw new BusinessRuleError(
        `Duplicate invoiceId ${alloc.invoiceId} in a single receipt allocation request.`
      );
    }
    seenInvoices.add(alloc.invoiceId);

    const invoice = invoicesById.get(alloc.invoiceId);
    if (!invoice) {
      throw new BusinessRuleError(`Target invoice ${alloc.invoiceId} was not found.`);
    }
    if (invoice.customer_id !== receipt.customer_id) {
      throw new BusinessRuleError(
        `Invoice ${invoice.invoice_number} belongs to a different customer than receipt ${receipt.receipt_number}.`
      );
    }
    if (invoice.currency_code !== receipt.currency_code) {
      throw new BusinessRuleError(
        `Currency mismatch: receipt (${receipt.currency_code}) cannot allocate to invoice ${invoice.invoice_number} (${invoice.currency_code}).`
      );
    }
    if (!ALLOCATABLE_INVOICE_STATUSES.has(invoice.status)) {
      throw new BusinessRuleError(
        `Invoice ${invoice.invoice_number} has status ${invoice.status} and cannot receive allocations.`
      );
    }

    const allocDec = toDecimal(alloc.allocatedAmount || '0');
    if (allocDec.lte(0)) {
      throw new BusinessRuleError('Allocation amount must be strictly positive.');
    }
    const allocFormatted = formatMoney(allocDec);
    const invoiceBalance = toDecimal(invoice.balance_due || '0');
    if (allocDec.gt(invoiceBalance)) {
      throw new BusinessRuleError(
        `Allocation (${allocFormatted}) exceeds open balance (${formatMoney(invoiceBalance)}) on invoice ${invoice.invoice_number}.`
      );
    }

    totalAllocated = addMoney(totalAllocated, allocFormatted);
    items.push({
      invoice,
      allocatedAmount: allocFormatted
    });
  }

  if (toDecimal(totalAllocated).gt(availableReceipt)) {
    throw new BusinessRuleError(
      `Total allocations (${totalAllocated}) exceed unapplied receipt balance (${formatMoney(availableReceipt)}).`
    );
  }

  return { items, totalAllocated };
}

function computeInvoicePostSettlementState({
  invoice,
  deltaPaid = '0.0000',
  deltaCredited = '0.0000',
  deltaWrittenOff = '0.0000',
  preserveDisputeStatus = false
}) {
  const paidAmount = addMoney(formatMoney(invoice.paid_amount || '0'), formatMoney(deltaPaid));
  const creditedAmount = addMoney(
    formatMoney(invoice.credited_amount || '0'),
    formatMoney(deltaCredited)
  );
  const writtenOffAmount = addMoney(
    formatMoney(invoice.written_off_amount || '0'),
    formatMoney(deltaWrittenOff)
  );

  const totalAmount = formatMoney(invoice.total_amount);
  const settledTotal = addMoney(addMoney(paidAmount, creditedAmount), writtenOffAmount);

  if (
    toDecimal(paidAmount).lt(0) ||
    toDecimal(creditedAmount).lt(0) ||
    toDecimal(writtenOffAmount).lt(0)
  ) {
    throw new BusinessRuleError(
      `Settlement reversal would produce negative settled amount on invoice ${invoice.invoice_number}.`
    );
  }
  if (toDecimal(settledTotal).gt(totalAmount)) {
    throw new BusinessRuleError(
      `Total settled amount (${settledTotal}) exceeds total invoice amount (${totalAmount}) on ${invoice.invoice_number}.`
    );
  }

  const balanceDue = subtractMoney(totalAmount, settledTotal);
  let status;
  if (toDecimal(balanceDue).eq(0)) {
    status =
      toDecimal(writtenOffAmount).gt(0) &&
      toDecimal(paidAmount).eq(0) &&
      toDecimal(creditedAmount).eq(0)
        ? 'WRITTEN_OFF'
        : 'PAID';
  } else if (preserveDisputeStatus || invoice.status === 'DISPUTED') {
    status = 'DISPUTED';
  } else if (toDecimal(settledTotal).gt(0)) {
    status = 'PARTIALLY_PAID';
  } else {
    status = 'POSTED';
  }

  const rate = toDecimal(invoice.exchange_rate || '1');
  const functionalBalanceDue = formatMoney(toDecimal(balanceDue).times(rate));

  return {
    paidAmount,
    creditedAmount,
    writtenOffAmount,
    balanceDue,
    functionalBalanceDue,
    status
  };
}

function buildReceiptPostingGlLines({ receipt, controlSettings }) {
  if (!controlSettings || !controlSettings.receivables_control_account_id) {
    throw new BusinessRuleError(
      'AR control settings must specify receivablesControlAccountId before posting receipts.'
    );
  }
  const debitAccountId = receipt.deposit_account_id || controlSettings.cash_clearing_account_id;
  if (!debitAccountId) {
    throw new BusinessRuleError(
      'Receipt posting requires a depositAccountId or configured cashClearingAccountId.'
    );
  }
  const amount = formatMoney(receipt.total_amount);
  return [
    {
      accountId: debitAccountId,
      debitAmount: amount,
      creditAmount: '0.0000',
      description: `Customer Receipt ${receipt.receipt_number} (${receipt.payment_method})`
    },
    {
      accountId: controlSettings.receivables_control_account_id,
      debitAmount: '0.0000',
      creditAmount: amount,
      description: `AR Control Settlement - ${receipt.receipt_number}`
    }
  ];
}

function assertReceiptPostable(receipt) {
  if (!receipt) {
    throw new BusinessRuleError('Customer receipt was not found.');
  }
  if (receipt.status !== 'DRAFT') {
    throw new BusinessRuleError(
      `Receipt ${receipt.receipt_number} is ${receipt.status} and cannot be posted.`
    );
  }
}

function assertReceiptReversible(receipt) {
  if (!receipt) {
    throw new BusinessRuleError('Customer receipt was not found.');
  }
  if (receipt.status !== 'POSTED') {
    throw new BusinessRuleError(
      `Only POSTED receipts can be reversed (current: ${receipt.status}).`
    );
  }
}

module.exports = {
  ALLOCATABLE_INVOICE_STATUSES,
  validateReceiptAllocations,
  computeInvoicePostSettlementState,
  buildReceiptPostingGlLines,
  assertReceiptPostable,
  assertReceiptReversible
};
