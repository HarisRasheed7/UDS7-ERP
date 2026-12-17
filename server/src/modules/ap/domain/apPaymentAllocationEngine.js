'use strict';

const { ERROR_CODES, toDecimal, formatMoney, addMoney, subMoney } = require('@platform/shared');
const { BusinessRuleError, ForbiddenError } = require('../../../utils/errors');

const ALLOCATABLE_BILL_STATUSES = new Set(['POSTED', 'PARTIALLY_PAID']);

function assertPaymentMakerCheckerSoD({ actorUserId, creatorUserId }) {
  if (actorUserId && creatorUserId && actorUserId === creatorUserId) {
    throw new ForbiddenError(
      'Segregation of Duties violation (SOD_AP_PAYMENT_MAKER_CHECKER): payment preparer cannot self-approve their own supplier payment.',
      ERROR_CODES.SOD_CONFLICT
    );
  }
}

function assertSupplierPaymentEligible({ supplier, governance }) {
  if (!supplier) {
    throw new BusinessRuleError('Supplier master record was not found.');
  }
  if (supplier.status !== 'ACTIVE') {
    throw new BusinessRuleError(
      `Supplier "${supplier.name}" is ${supplier.status} and cannot receive payments.`
    );
  }
  if (governance && (governance.credit_hold || governance.creditHold)) {
    throw new BusinessRuleError(
      `Supplier "${supplier.name}" is currently on credit/payment hold: ${governance.hold_reason || governance.holdReason || 'Resolve supplier hold before payment.'}`
    );
  }
}

function validatePaymentAllocations({ payment, allocations = [], billsById }) {
  if (!payment) {
    throw new BusinessRuleError('Supplier payment was not found.');
  }
  if (!Array.isArray(allocations) || allocations.length === 0) {
    return { items: [], totalAllocated: '0.0000' };
  }

  const seenBills = new Set();
  const availablePayment = toDecimal(payment.unapplied_amount ?? payment.total_amount ?? '0');
  let totalAllocated = '0.0000';
  const items = [];

  for (const alloc of allocations) {
    if (seenBills.has(alloc.billId)) {
      throw new BusinessRuleError(
        `Duplicate billId ${alloc.billId} in a single supplier payment allocation request.`
      );
    }
    seenBills.add(alloc.billId);

    const bill = billsById.get(alloc.billId);
    if (!bill) {
      throw new BusinessRuleError(`Target supplier bill ${alloc.billId} was not found.`);
    }
    if (bill.supplier_id !== payment.supplier_id) {
      throw new BusinessRuleError(
        `Supplier bill ${bill.bill_number} belongs to a different supplier than payment ${payment.payment_number}.`
      );
    }
    if (bill.currency_code !== payment.currency_code) {
      throw new BusinessRuleError(
        `Currency mismatch: payment (${payment.currency_code}) cannot allocate to bill ${bill.bill_number} (${bill.currency_code}).`
      );
    }
    if (!ALLOCATABLE_BILL_STATUSES.has(bill.status)) {
      throw new BusinessRuleError(
        `Supplier bill ${bill.bill_number} has status ${bill.status} and cannot receive payment allocations.`
      );
    }
    if (bill.payment_hold) {
      throw new BusinessRuleError(
        `Supplier bill ${bill.bill_number} is on PAYMENT HOLD (${bill.hold_reason || 'Release hold before paying'}).`
      );
    }

    const allocDec = toDecimal(alloc.allocatedAmount || '0');
    if (allocDec.lte(0)) {
      throw new BusinessRuleError('Payment allocation amount must be strictly positive.');
    }
    const allocFormatted = formatMoney(allocDec);
    const billBalance = toDecimal(bill.balance_due || '0');
    if (allocDec.gt(billBalance)) {
      throw new BusinessRuleError(
        `Allocation (${allocFormatted}) exceeds open balance (${formatMoney(billBalance)}) on bill ${bill.bill_number}.`
      );
    }

    totalAllocated = addMoney(totalAllocated, allocFormatted);
    items.push({
      bill,
      allocatedAmount: allocFormatted
    });
  }

  if (toDecimal(totalAllocated).gt(availablePayment)) {
    throw new BusinessRuleError(
      `Total allocations (${totalAllocated}) exceed unapplied payment balance (${formatMoney(availablePayment)}).`
    );
  }

  return { items, totalAllocated };
}

function computeBillPostSettlementState({ bill, deltaPaid = '0.0000', deltaDebited = '0.0000' }) {
  const paidAmount = addMoney(formatMoney(bill.paid_amount || '0'), formatMoney(deltaPaid));
  const debitedAmount = addMoney(
    formatMoney(bill.debited_amount || '0'),
    formatMoney(deltaDebited)
  );
  const netPayable = formatMoney(bill.net_payable_amount);
  const settledTotal = addMoney(paidAmount, debitedAmount);

  if (toDecimal(paidAmount).lt(0) || toDecimal(debitedAmount).lt(0)) {
    throw new BusinessRuleError(
      `Settlement reversal would produce negative settled amount on bill ${bill.bill_number}.`
    );
  }
  if (toDecimal(settledTotal).gt(netPayable)) {
    throw new BusinessRuleError(
      `Total settled amount (${settledTotal}) exceeds net payable (${netPayable}) on bill ${bill.bill_number}.`
    );
  }

  const balanceDue = subMoney(netPayable, settledTotal);
  let status;
  if (toDecimal(balanceDue).eq(0)) {
    status = 'PAID';
  } else if (toDecimal(settledTotal).gt(0)) {
    status = 'PARTIALLY_PAID';
  } else {
    status = 'POSTED';
  }

  const rate = toDecimal(bill.exchange_rate || '1');
  const functionalBalanceDue = formatMoney(toDecimal(balanceDue).times(rate));

  return {
    paidAmount,
    debitedAmount,
    balanceDue,
    functionalBalanceDue,
    status
  };
}

function buildPaymentPostingGlLines({ payment, controlSettings }) {
  if (!controlSettings || !controlSettings.payables_control_account_id) {
    throw new BusinessRuleError(
      'AP control settings must specify payablesControlAccountId before posting supplier payments.'
    );
  }
  const creditAccountId = payment.payment_account_id || controlSettings.cash_clearing_account_id;
  if (!creditAccountId) {
    throw new BusinessRuleError(
      'Supplier payment posting requires paymentAccountId or configured cashClearingAccountId.'
    );
  }
  const amount = formatMoney(payment.total_amount);
  return [
    {
      accountId: controlSettings.payables_control_account_id,
      debitAmount: amount,
      creditAmount: '0.0000',
      description: `AP Control Settlement - ${payment.payment_number}`
    },
    {
      accountId: creditAccountId,
      debitAmount: '0.0000',
      creditAmount: amount,
      description: `Supplier Payment ${payment.payment_number} (${payment.payment_method})`
    }
  ];
}

function assertPaymentTransitionAllowed(payment, allowedStatuses, actionLabel) {
  if (!payment) {
    throw new BusinessRuleError('Supplier payment was not found.');
  }
  if (!allowedStatuses.includes(payment.status)) {
    throw new BusinessRuleError(
      `Cannot ${actionLabel} payment ${payment.payment_number} in status "${payment.status}". Allowed: ${allowedStatuses.join(', ')}.`
    );
  }
}

module.exports = {
  ALLOCATABLE_BILL_STATUSES,
  assertPaymentMakerCheckerSoD,
  assertSupplierPaymentEligible,
  validatePaymentAllocations,
  computeBillPostSettlementState,
  buildPaymentPostingGlLines,
  assertPaymentTransitionAllowed
};
