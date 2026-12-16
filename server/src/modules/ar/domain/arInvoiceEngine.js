'use strict';

const { toDecimal, formatMoney, addMoney, subtractMoney } = require('@platform/shared');
const { BusinessRuleError } = require('../../../utils/errors');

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

function computeDueDate({ invoiceDate, explicitDueDate = null, dueDays = 0 }) {
  const invDate = toDateOnlyString(invoiceDate);
  const due = explicitDueDate
    ? toDateOnlyString(explicitDueDate)
    : addDaysToIsoDate(invDate, dueDays);
  if (due < invDate) {
    throw new BusinessRuleError('Invoice dueDate cannot be earlier than invoiceDate.');
  }
  return due;
}

function buildCalculatedInvoiceLines(rawLines = []) {
  if (!Array.isArray(rawLines) || rawLines.length === 0) {
    throw new BusinessRuleError('At least one invoice line is required.');
  }

  let subtotalAmount = '0.0000';
  let discountAmount = '0.0000';
  let taxAmount = '0.0000';
  let totalAmount = '0.0000';

  const lines = rawLines.map((line, idx) => {
    const qty = toDecimal(line.quantity || '0');
    const unitPrice = toDecimal(line.unitPrice || '0');
    const discount = toDecimal(line.discountAmount || '0');
    const tax = toDecimal(line.taxAmount || '0');

    if (qty.lte(0)) {
      throw new BusinessRuleError(`Line ${idx + 1} quantity must be strictly positive.`);
    }
    if (unitPrice.lt(0) || discount.lt(0) || tax.lt(0)) {
      throw new BusinessRuleError(`Line ${idx + 1} amounts cannot be negative.`);
    }

    const grossBeforeDiscount = formatMoney(qty.times(unitPrice));
    const formattedDiscount = formatMoney(discount);
    if (toDecimal(formattedDiscount).gt(grossBeforeDiscount)) {
      throw new BusinessRuleError(
        `Line ${idx + 1} discount (${formattedDiscount}) exceeds gross line amount (${grossBeforeDiscount}).`
      );
    }

    const netLine = subtractMoney(grossBeforeDiscount, formattedDiscount);
    const formattedTax = formatMoney(tax);
    const lineTotal = addMoney(netLine, formattedTax);

    subtotalAmount = addMoney(subtotalAmount, grossBeforeDiscount);
    discountAmount = addMoney(discountAmount, formattedDiscount);
    taxAmount = addMoney(taxAmount, formattedTax);
    totalAmount = addMoney(totalAmount, lineTotal);

    return {
      lineNumber: idx + 1,
      productId: line.productId || null,
      description: String(line.description || '').trim(),
      quantity: formatMoney(qty),
      unitPrice: formatMoney(unitPrice),
      discountAmount: formattedDiscount,
      taxAmount: formattedTax,
      lineTotal,
      netLineAmount: netLine,
      revenueAccountId: line.revenueAccountId || null
    };
  });

  if (toDecimal(totalAmount).lte(0)) {
    throw new BusinessRuleError('Invoice totalAmount must be strictly greater than zero.');
  }

  return {
    lines,
    subtotalAmount,
    discountAmount,
    taxAmount,
    totalAmount
  };
}

function assertCustomerCreditLimit({
  customer,
  currentOpenBalance = '0.0000',
  newInvoiceAmount = '0.0000',
  enforceCreditLimit = true
}) {
  if (!customer) {
    throw new BusinessRuleError('Customer master record not found.');
  }
  if (customer.status !== 'ACTIVE') {
    throw new BusinessRuleError(
      `Customer "${customer.name}" is ${customer.status} and cannot be billed.`
    );
  }
  if (!enforceCreditLimit) return;

  const limit = toDecimal(customer.credit_limit || '0');
  if (limit.lte(0)) return;

  const projected = toDecimal(
    addMoney(formatMoney(currentOpenBalance), formatMoney(newInvoiceAmount))
  );
  if (projected.gt(limit)) {
    throw new BusinessRuleError(
      `Customer "${customer.name}" credit limit (${formatMoney(limit)}) exceeded: projected exposure ${formatMoney(projected)}.`
    );
  }
}

function buildInvoicePostingGlLines({ invoice, lines, controlSettings }) {
  if (!controlSettings || !controlSettings.receivables_control_account_id) {
    throw new BusinessRuleError(
      'AR control settings must be configured with a Receivables Control Account before posting.'
    );
  }

  const totalAmount = formatMoney(invoice.total_amount);
  const taxAmount = formatMoney(invoice.tax_amount || '0');
  const netByAccount = new Map();

  for (const line of lines) {
    const acctId =
      line.revenue_account_id || line.revenueAccountId || controlSettings.revenue_account_id;
    if (!acctId) {
      throw new BusinessRuleError('Revenue account is required for AR invoice GL posting.');
    }
    const lineNet = subtractMoney(
      formatMoney(line.line_total),
      formatMoney(line.tax_amount || '0')
    );
    if (toDecimal(lineNet).gt(0)) {
      netByAccount.set(acctId, addMoney(netByAccount.get(acctId) || '0.0000', lineNet));
    }
  }

  const glLines = [
    {
      accountId: controlSettings.receivables_control_account_id,
      debitAmount: totalAmount,
      creditAmount: '0.0000',
      description: `AR Invoice ${invoice.invoice_number}`
    }
  ];

  for (const [accountId, netAmount] of netByAccount.entries()) {
    glLines.push({
      accountId,
      debitAmount: '0.0000',
      creditAmount: netAmount,
      description: `Revenue - ${invoice.invoice_number}`
    });
  }

  if (toDecimal(taxAmount).gt(0)) {
    if (!controlSettings.tax_payable_account_id) {
      throw new BusinessRuleError(
        'AR control settings must specify taxPayableAccountId when posting invoices with tax.'
      );
    }
    glLines.push({
      accountId: controlSettings.tax_payable_account_id,
      debitAmount: '0.0000',
      creditAmount: taxAmount,
      description: `Tax Payable - ${invoice.invoice_number}`
    });
  }

  return glLines;
}

function assertInvoicePostable(invoice) {
  if (!invoice) {
    throw new BusinessRuleError('AR invoice was not found.');
  }
  if (invoice.status !== 'DRAFT') {
    throw new BusinessRuleError(
      `AR invoice ${invoice.invoice_number} is ${invoice.status} and cannot be posted.`
    );
  }
}

function assertInvoiceVoidable(invoice) {
  if (!invoice) {
    throw new BusinessRuleError('AR invoice was not found.');
  }
  if (!['POSTED', 'DISPUTED'].includes(invoice.status)) {
    throw new BusinessRuleError(
      `Only POSTED or DISPUTED invoices without allocations can be voided (current: ${invoice.status}).`
    );
  }
  const settled = addMoney(
    addMoney(formatMoney(invoice.paid_amount || '0'), formatMoney(invoice.credited_amount || '0')),
    formatMoney(invoice.written_off_amount || '0')
  );
  if (toDecimal(settled).gt(0)) {
    throw new BusinessRuleError(
      `Invoice ${invoice.invoice_number} has ${settled} in payments/credits/write-offs; reverse allocations before voiding.`
    );
  }
}

module.exports = {
  toDateOnlyString,
  addDaysToIsoDate,
  computeDueDate,
  buildCalculatedInvoiceLines,
  assertCustomerCreditLimit,
  buildInvoicePostingGlLines,
  assertInvoicePostable,
  assertInvoiceVoidable
};
