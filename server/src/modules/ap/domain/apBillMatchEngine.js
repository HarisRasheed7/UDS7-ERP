'use strict';

const { ERROR_CODES, toDecimal, formatMoney, addMoney, subMoney } = require('@platform/shared');
const { BusinessRuleError, ForbiddenError } = require('../../../utils/errors');

function toDateOnlyString(val) {
  if (val instanceof Date) {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(val || '').slice(0, 10);
}

function addDaysToIsoDate(isoDate, days) {
  const [year, month, day] = toDateOnlyString(isoDate)
    .split('-')
    .map((n) => Number.parseInt(n, 10));
  const dt = new Date(Date.UTC(year, month - 1, day + (Number(days) || 0)));
  return dt.toISOString().slice(0, 10);
}

function computeDueDate({ billDate, explicitDueDate = null, dueDays = 0 }) {
  const bDate = toDateOnlyString(billDate);
  const due = explicitDueDate
    ? toDateOnlyString(explicitDueDate)
    : addDaysToIsoDate(bDate, dueDays);
  if (due < bDate) {
    throw new BusinessRuleError('Bill dueDate cannot be earlier than billDate.');
  }
  return due;
}

function buildCalculatedBillLines(rawLines = []) {
  if (!Array.isArray(rawLines) || rawLines.length === 0) {
    throw new BusinessRuleError('At least one supplier bill line is required.');
  }

  let subtotalAmount = '0.0000';
  let discountAmount = '0.0000';
  let taxAmount = '0.0000';
  let totalAmount = '0.0000';
  let netExTaxAmount = '0.0000';

  const lines = rawLines.map((line, idx) => {
    const qty = toDecimal(line.quantity || '0');
    const unitPrice = toDecimal(line.unitPrice || '0');
    const discount = toDecimal(line.discountAmount || '0');
    const tax = toDecimal(line.taxAmount || '0');

    if (qty.lte(0)) {
      throw new BusinessRuleError(`Bill line ${idx + 1} quantity must be strictly positive.`);
    }
    if (unitPrice.lt(0) || discount.lt(0) || tax.lt(0)) {
      throw new BusinessRuleError(`Bill line ${idx + 1} amounts cannot be negative.`);
    }

    const grossBeforeDiscount = formatMoney(qty.times(unitPrice));
    const formattedDiscount = formatMoney(discount);
    if (toDecimal(formattedDiscount).gt(grossBeforeDiscount)) {
      throw new BusinessRuleError(
        `Bill line ${idx + 1} discount (${formattedDiscount}) exceeds gross line amount (${grossBeforeDiscount}).`
      );
    }

    const netLine = subMoney(grossBeforeDiscount, formattedDiscount);
    const formattedTax = formatMoney(tax);
    const lineTotal = addMoney(netLine, formattedTax);

    subtotalAmount = addMoney(subtotalAmount, grossBeforeDiscount);
    discountAmount = addMoney(discountAmount, formattedDiscount);
    taxAmount = addMoney(taxAmount, formattedTax);
    totalAmount = addMoney(totalAmount, lineTotal);
    netExTaxAmount = addMoney(netExTaxAmount, netLine);

    return {
      lineNumber: idx + 1,
      productId: line.productId || null,
      purchaseOrderLineId: line.purchaseOrderLineId || null,
      goodsReceiptLineId: line.goodsReceiptLineId || null,
      description: String(line.description || '').trim(),
      quantity: formatMoney(qty),
      unitPrice: formatMoney(unitPrice),
      discountAmount: formattedDiscount,
      taxAmount: formattedTax,
      lineTotal,
      netLineAmount: netLine,
      expenseAccountId: line.expenseAccountId || null
    };
  });

  if (toDecimal(totalAmount).lte(0)) {
    throw new BusinessRuleError('Supplier bill totalAmount must be strictly greater than zero.');
  }

  return {
    lines,
    subtotalAmount,
    discountAmount,
    taxAmount,
    totalAmount,
    netExTaxAmount
  };
}

function computeWithholdingTax({ totalAmount, netExTaxAmount, whtRatePct = 0, taxExempt = false }) {
  const rate = taxExempt ? toDecimal('0') : toDecimal(whtRatePct || '0');
  if (rate.lt(0) || rate.gt(100)) {
    throw new BusinessRuleError('Withholding tax rate must be between 0 and 100.');
  }
  const formattedTotal = formatMoney(totalAmount);
  if (rate.eq(0)) {
    return {
      withholdingTaxRatePct: '0.0000',
      withholdingTaxAmount: '0.0000',
      netPayableAmount: formattedTotal
    };
  }
  const base = toDecimal(netExTaxAmount ?? totalAmount);
  let wht = formatMoney(base.times(rate).dividedBy(100));
  if (toDecimal(wht).gt(formattedTotal)) {
    wht = formattedTotal;
  }
  return {
    withholdingTaxRatePct: rate.toFixed(4),
    withholdingTaxAmount: wht,
    netPayableAmount: subMoney(formattedTotal, wht)
  };
}

function evaluateThreeWayMatch({
  po = null,
  poLines = [],
  gr = null,
  grLines = [],
  handoff = null,
  billedNetAmount,
  tolerancePct = 2
}) {
  let poAmount = '0.0000';
  if (poLines && poLines.length > 0) {
    for (const l of poLines) {
      const linePoAmt =
        l.line_subtotal !== undefined && l.line_subtotal !== null
          ? formatMoney(l.line_subtotal)
          : formatMoney(toDecimal(l.ordered_qty || '0').times(l.unit_price ?? l.unit_cost ?? '0'));
      poAmount = addMoney(poAmount, linePoAmt);
    }
  } else if (po?.subtotal_amount) {
    poAmount = formatMoney(po.subtotal_amount);
  } else if (handoff?.threeWayMatchPayload?.poAmount !== undefined) {
    poAmount = formatMoney(handoff.threeWayMatchPayload.poAmount);
  }

  let receiptAcceptedAmount = '0.0000';
  if (grLines && grLines.length > 0) {
    for (const l of grLines) {
      receiptAcceptedAmount = addMoney(
        receiptAcceptedAmount,
        formatMoney(l.line_accepted_amount || '0')
      );
    }
  } else if (handoff?.netAmount !== undefined) {
    receiptAcceptedAmount = formatMoney(handoff.netAmount);
  } else if (gr?.total_accepted_amount !== undefined) {
    receiptAcceptedAmount = formatMoney(gr.total_accepted_amount);
  }

  const billed = formatMoney(billedNetAmount || '0');
  const varianceAmount = subMoney(billed, receiptAcceptedAmount);
  const absVar = toDecimal(varianceAmount).abs();
  const receiptDec = toDecimal(receiptAcceptedAmount);

  const variancePctDec = receiptDec.gt(0)
    ? absVar.dividedBy(receiptDec).times(100)
    : toDecimal(billed).gt(0)
      ? toDecimal('100')
      : toDecimal('0');

  const tolDec = toDecimal(tolerancePct ?? 2);
  const matchOutcome = variancePctDec.lte(tolDec) ? 'MATCHED' : 'VARIANCE_HOLD';

  return {
    poAmount,
    receiptAcceptedAmount,
    billedNetAmount: billed,
    varianceAmount,
    variancePct: variancePctDec.toFixed(4),
    tolerancePct: tolDec.toFixed(4),
    matchOutcome
  };
}

function assertBillMakerCheckerSoD({ actorUserId, creatorUserId }) {
  if (actorUserId && creatorUserId && actorUserId === creatorUserId) {
    throw new ForbiddenError(
      'Segregation of Duties violation (SOD_AP_BILL_MAKER_CHECKER): bill creator cannot self-approve their own supplier bill.',
      ERROR_CODES.SOD_CONFLICT
    );
  }
}

function buildBillPostingGlLines({ bill, lines, controlSettings }) {
  if (!controlSettings || !controlSettings.payables_control_account_id) {
    throw new BusinessRuleError(
      'AP control settings must configure payablesControlAccountId before posting supplier bills.'
    );
  }

  const debitByAccount = new Map();
  for (const line of lines) {
    const acctId =
      line.expense_account_id ||
      line.expenseAccountId ||
      controlSettings.expense_or_grni_account_id;
    if (!acctId) {
      throw new BusinessRuleError('Expense or GRNI account is required for AP bill GL posting.');
    }
    const netLine = subMoney(formatMoney(line.line_total), formatMoney(line.tax_amount || '0'));
    if (toDecimal(netLine).gt(0)) {
      debitByAccount.set(acctId, addMoney(debitByAccount.get(acctId) || '0.0000', netLine));
    }
  }

  const glLines = [];
  for (const [accountId, netAmount] of debitByAccount.entries()) {
    glLines.push({
      accountId,
      debitAmount: netAmount,
      creditAmount: '0.0000',
      description: `AP Expense/GRNI - ${bill.bill_number}`
    });
  }

  const taxAmount = formatMoney(bill.tax_amount || '0');
  if (toDecimal(taxAmount).gt(0)) {
    if (!controlSettings.tax_receivable_account_id) {
      throw new BusinessRuleError(
        'AP control settings must specify taxReceivableAccountId when posting bills with input tax.'
      );
    }
    glLines.push({
      accountId: controlSettings.tax_receivable_account_id,
      debitAmount: taxAmount,
      creditAmount: '0.0000',
      description: `Input Tax Receivable - ${bill.bill_number}`
    });
  }

  const netPayable = formatMoney(bill.net_payable_amount);
  if (toDecimal(netPayable).gt(0)) {
    glLines.push({
      accountId: controlSettings.payables_control_account_id,
      debitAmount: '0.0000',
      creditAmount: netPayable,
      description: `AP Control Liability - ${bill.bill_number}`
    });
  }

  const whtAmount = formatMoney(bill.withholding_tax_amount || '0');
  if (toDecimal(whtAmount).gt(0)) {
    if (!controlSettings.withholding_tax_payable_account_id) {
      throw new BusinessRuleError(
        'AP control settings must specify withholdingTaxPayableAccountId when withholding tax > 0.'
      );
    }
    glLines.push({
      accountId: controlSettings.withholding_tax_payable_account_id,
      debitAmount: '0.0000',
      creditAmount: whtAmount,
      description: `Withholding Tax Payable - ${bill.bill_number}`
    });
  }

  return glLines;
}

function assertBillVoidable(bill) {
  if (!bill) {
    throw new BusinessRuleError('Supplier bill was not found.');
  }
  if (!['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'POSTED'].includes(bill.status)) {
    throw new BusinessRuleError(
      `Supplier bill ${bill.bill_number} in status ${bill.status} cannot be voided.`
    );
  }
  const settled = addMoney(
    formatMoney(bill.paid_amount || '0'),
    formatMoney(bill.debited_amount || '0')
  );
  if (toDecimal(settled).gt(0)) {
    throw new BusinessRuleError(
      `Supplier bill ${bill.bill_number} has ${settled} in payments/debit notes; reverse allocations before voiding.`
    );
  }
}

module.exports = {
  toDateOnlyString,
  addDaysToIsoDate,
  computeDueDate,
  buildCalculatedBillLines,
  computeWithholdingTax,
  evaluateThreeWayMatch,
  assertBillMakerCheckerSoD,
  buildBillPostingGlLines,
  assertBillVoidable
};
