'use strict';

const { toDecimal, formatMoney, addMoney, subtractMoney } = require('@platform/shared');
const { toDateOnlyString } = require('./arInvoiceEngine');

function diffDaysUtc(laterIso, earlierIso) {
  const [y1, m1, d1] = toDateOnlyString(laterIso)
    .split('-')
    .map((n) => Number.parseInt(n, 10));
  const [y2, m2, d2] = toDateOnlyString(earlierIso)
    .split('-')
    .map((n) => Number.parseInt(n, 10));
  const t1 = Date.UTC(y1, m1 - 1, d1);
  const t2 = Date.UTC(y2, m2 - 1, d2);
  return Math.floor((t1 - t2) / 86400000);
}

function buildArAgingReport({
  invoices = [],
  unappliedReceipts = [],
  unappliedCredits = [],
  asOfDate,
  bucketThresholds = [30, 60, 90]
}) {
  const effectiveDate = toDateOnlyString(asOfDate || new Date());
  const [b1, b2, b3] =
    Array.isArray(bucketThresholds) && bucketThresholds.length === 3
      ? bucketThresholds
      : [30, 60, 90];

  const byCustomer = new Map();
  const ensureRow = (row) => {
    const cid = row.customer_id;
    if (!byCustomer.has(cid)) {
      byCustomer.set(cid, {
        customerId: cid,
        customerCode: row.customer_code || null,
        customerName: row.customer_name || 'Customer',
        current: '0.0000',
        bucket1: '0.0000',
        bucket2: '0.0000',
        bucket3: '0.0000',
        bucketOver: '0.0000',
        grossOpenInvoices: '0.0000',
        unappliedCreditsAndReceipts: '0.0000',
        netReceivable: '0.0000',
        openInvoiceCount: 0
      });
    }
    return byCustomer.get(cid);
  };

  for (const inv of invoices) {
    const bal = formatMoney(inv.balance_due || '0');
    if (toDecimal(bal).lte(0)) continue;
    const entry = ensureRow(inv);
    const pastDueDays = diffDaysUtc(effectiveDate, inv.due_date);

    if (pastDueDays <= 0) {
      entry.current = addMoney(entry.current, bal);
    } else if (pastDueDays <= b1) {
      entry.bucket1 = addMoney(entry.bucket1, bal);
    } else if (pastDueDays <= b2) {
      entry.bucket2 = addMoney(entry.bucket2, bal);
    } else if (pastDueDays <= b3) {
      entry.bucket3 = addMoney(entry.bucket3, bal);
    } else {
      entry.bucketOver = addMoney(entry.bucketOver, bal);
    }

    entry.grossOpenInvoices = addMoney(entry.grossOpenInvoices, bal);
    entry.openInvoiceCount += 1;
  }

  for (const rec of unappliedReceipts) {
    const unapplied = formatMoney(rec.unapplied_amount || '0');
    if (toDecimal(unapplied).lte(0)) continue;
    const entry = ensureRow(rec);
    entry.unappliedCreditsAndReceipts = addMoney(entry.unappliedCreditsAndReceipts, unapplied);
  }

  for (const cr of unappliedCredits) {
    const rem = formatMoney(cr.remaining_amount || '0');
    if (toDecimal(rem).lte(0)) continue;
    const entry = ensureRow(cr);
    entry.unappliedCreditsAndReceipts = addMoney(entry.unappliedCreditsAndReceipts, rem);
  }

  const totals = {
    current: '0.0000',
    bucket1: '0.0000',
    bucket2: '0.0000',
    bucket3: '0.0000',
    bucketOver: '0.0000',
    grossOpenInvoices: '0.0000',
    unappliedCreditsAndReceipts: '0.0000',
    netReceivable: '0.0000'
  };

  const customers = Array.from(byCustomer.values())
    .map((c) => {
      c.netReceivable = subtractMoney(c.grossOpenInvoices, c.unappliedCreditsAndReceipts);
      totals.current = addMoney(totals.current, c.current);
      totals.bucket1 = addMoney(totals.bucket1, c.bucket1);
      totals.bucket2 = addMoney(totals.bucket2, c.bucket2);
      totals.bucket3 = addMoney(totals.bucket3, c.bucket3);
      totals.bucketOver = addMoney(totals.bucketOver, c.bucketOver);
      totals.grossOpenInvoices = addMoney(totals.grossOpenInvoices, c.grossOpenInvoices);
      totals.unappliedCreditsAndReceipts = addMoney(
        totals.unappliedCreditsAndReceipts,
        c.unappliedCreditsAndReceipts
      );
      totals.netReceivable = addMoney(totals.netReceivable, c.netReceivable);
      return c;
    })
    .sort((a, b) => a.customerName.localeCompare(b.customerName));

  return {
    asOfDate: effectiveDate,
    thresholds: [b1, b2, b3],
    customers,
    totals
  };
}

function buildCustomerStatement({
  customer,
  invoices = [],
  receipts = [],
  creditNotes = [],
  fromDate = null,
  toDate = null
}) {
  const rawEvents = [];

  for (const inv of invoices) {
    if (inv.status === 'DRAFT' || inv.status === 'VOIDED') continue;
    rawEvents.push({
      date: toDateOnlyString(inv.invoice_date),
      documentType: 'INVOICE',
      documentId: inv.id,
      documentNumber: inv.invoice_number,
      reference: inv.sales_order_id ? `SO Ref` : null,
      status: inv.status,
      debitAmount: formatMoney(inv.total_amount),
      creditAmount: '0.0000'
    });
  }

  for (const rec of receipts) {
    if (rec.status !== 'POSTED') continue;
    rawEvents.push({
      date: toDateOnlyString(rec.receipt_date),
      documentType: 'RECEIPT',
      documentId: rec.id,
      documentNumber: rec.receipt_number,
      reference: rec.payment_reference || rec.payment_method,
      status: rec.status,
      debitAmount: '0.0000',
      creditAmount: formatMoney(rec.total_amount)
    });
  }

  for (const cr of creditNotes) {
    if (!['POSTED', 'APPLIED'].includes(cr.status)) continue;
    rawEvents.push({
      date: toDateOnlyString(cr.issue_date),
      documentType: cr.document_type,
      documentId: cr.id,
      documentNumber: cr.credit_number,
      reference: cr.reason,
      status: cr.status,
      debitAmount: '0.0000',
      creditAmount: formatMoney(cr.total_amount)
    });
  }

  rawEvents.sort((a, b) => a.date.localeCompare(b.date));

  let openingBalance = '0.0000';
  let runningBalance = '0.0000';
  let totalInvoiced = '0.0000';
  let totalReceipts = '0.0000';
  let totalCreditsAndWriteOffs = '0.0000';
  const entries = [];

  for (const ev of rawEvents) {
    if (fromDate && ev.date < fromDate) {
      openingBalance = subtractMoney(addMoney(openingBalance, ev.debitAmount), ev.creditAmount);
      runningBalance = openingBalance;
      continue;
    }
    if (toDate && ev.date > toDate) {
      continue;
    }

    runningBalance = subtractMoney(addMoney(runningBalance, ev.debitAmount), ev.creditAmount);
    if (ev.documentType === 'INVOICE') {
      totalInvoiced = addMoney(totalInvoiced, ev.debitAmount);
    } else if (ev.documentType === 'RECEIPT') {
      totalReceipts = addMoney(totalReceipts, ev.creditAmount);
    } else {
      totalCreditsAndWriteOffs = addMoney(totalCreditsAndWriteOffs, ev.creditAmount);
    }

    entries.push({
      ...ev,
      runningBalance
    });
  }

  return {
    customer: {
      id: customer.id,
      customerCode: customer.customer_code,
      name: customer.name,
      currencyCode: customer.currency_code,
      creditLimit: formatMoney(customer.credit_limit || '0')
    },
    fromDate: fromDate || null,
    toDate: toDate || null,
    openingBalance,
    totalInvoiced,
    totalReceipts,
    totalCreditsAndWriteOffs,
    closingBalance: runningBalance,
    entries
  };
}

function buildSubledgerToGlReconciliation({
  controlAccountSummary,
  openInvoices = [],
  unappliedReceipts = [],
  unappliedCredits = [],
  unpostedReferences = [],
  asOfDate
}) {
  let subledgerOpenInvoicesTotal = '0.0000';
  for (const inv of openInvoices) {
    const rate = toDecimal(inv.exchange_rate || '1');
    const funcBal = formatMoney(toDecimal(inv.balance_due || '0').times(rate));
    subledgerOpenInvoicesTotal = addMoney(subledgerOpenInvoicesTotal, funcBal);
  }

  let unappliedReceiptsTotal = '0.0000';
  for (const rec of unappliedReceipts) {
    const rate = toDecimal(rec.exchange_rate || '1');
    const funcUnapplied = formatMoney(toDecimal(rec.unapplied_amount || '0').times(rate));
    unappliedReceiptsTotal = addMoney(unappliedReceiptsTotal, funcUnapplied);
  }

  let unappliedCreditsTotal = '0.0000';
  for (const cr of unappliedCredits) {
    const rate = toDecimal(cr.exchange_rate || '1');
    const funcRem = formatMoney(toDecimal(cr.remaining_amount || '0').times(rate));
    unappliedCreditsTotal = addMoney(unappliedCreditsTotal, funcRem);
  }

  const netSubledgerReceivables = subtractMoney(
    subledgerOpenInvoicesTotal,
    addMoney(unappliedReceiptsTotal, unappliedCreditsTotal)
  );

  const glControlDebitTotal = formatMoney(controlAccountSummary?.functional_debit || '0');
  const glControlCreditTotal = formatMoney(controlAccountSummary?.functional_credit || '0');
  const glControlNetBalance = subtractMoney(glControlDebitTotal, glControlCreditTotal);

  const variance = subtractMoney(netSubledgerReceivables, glControlNetBalance);
  const reconciled = toDecimal(variance).eq(0) && unpostedReferences.length === 0;

  return {
    asOfDate: toDateOnlyString(asOfDate || new Date()),
    controlAccount: controlAccountSummary
      ? {
          accountId: controlAccountSummary.account_id,
          accountCode: controlAccountSummary.account_code,
          name: controlAccountSummary.name
        }
      : null,
    subledgerOpenInvoicesTotal,
    unappliedReceiptsTotal,
    unappliedCreditsTotal,
    netSubledgerReceivables,
    glControlDebitTotal,
    glControlCreditTotal,
    glControlNetBalance,
    variance,
    reconciled,
    unpostedCount: unpostedReferences.length,
    unpostedReferences
  };
}

module.exports = {
  diffDaysUtc,
  buildArAgingReport,
  buildCustomerStatement,
  buildSubledgerToGlReconciliation
};
