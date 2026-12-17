'use strict';

const { toDecimal, formatMoney, addMoney, subMoney } = require('@platform/shared');
const { toDateOnlyString } = require('./apBillMatchEngine');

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

function buildApAgingReport({
  bills = [],
  unappliedPayments = [],
  unappliedDebitNotes = [],
  asOfDate,
  bucketThresholds = [30, 60, 90]
}) {
  const effectiveDate = toDateOnlyString(asOfDate || new Date());
  const [b1, b2, b3] =
    Array.isArray(bucketThresholds) && bucketThresholds.length === 3
      ? bucketThresholds
      : [30, 60, 90];

  const bySupplier = new Map();
  const ensureRow = (row) => {
    const sid = row.supplier_id;
    if (!bySupplier.has(sid)) {
      bySupplier.set(sid, {
        supplierId: sid,
        supplierCode: row.supplier_code || null,
        supplierName: row.supplier_name || 'Supplier',
        current: '0.0000',
        bucket1: '0.0000',
        bucket2: '0.0000',
        bucket3: '0.0000',
        bucketOver: '0.0000',
        grossOpenBills: '0.0000',
        unappliedPaymentsAndDebits: '0.0000',
        netPayable: '0.0000',
        openBillCount: 0
      });
    }
    return bySupplier.get(sid);
  };

  for (const bill of bills) {
    const bal = formatMoney(bill.balance_due || '0');
    if (toDecimal(bal).lte(0)) continue;
    const entry = ensureRow(bill);
    const pastDueDays = diffDaysUtc(effectiveDate, bill.due_date);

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

    entry.grossOpenBills = addMoney(entry.grossOpenBills, bal);
    entry.openBillCount += 1;
  }

  for (const pay of unappliedPayments) {
    const unapplied = formatMoney(pay.unapplied_amount || '0');
    if (toDecimal(unapplied).lte(0)) continue;
    const entry = ensureRow(pay);
    entry.unappliedPaymentsAndDebits = addMoney(entry.unappliedPaymentsAndDebits, unapplied);
  }

  for (const dn of unappliedDebitNotes) {
    if (dn.document_type !== 'DEBIT_NOTE') continue;
    const rem = formatMoney(dn.remaining_amount || '0');
    if (toDecimal(rem).lte(0)) continue;
    const entry = ensureRow(dn);
    entry.unappliedPaymentsAndDebits = addMoney(entry.unappliedPaymentsAndDebits, rem);
  }

  const totals = {
    current: '0.0000',
    bucket1: '0.0000',
    bucket2: '0.0000',
    bucket3: '0.0000',
    bucketOver: '0.0000',
    grossOpenBills: '0.0000',
    unappliedPaymentsAndDebits: '0.0000',
    netPayable: '0.0000'
  };

  const suppliers = Array.from(bySupplier.values())
    .map((s) => {
      s.netPayable = subMoney(s.grossOpenBills, s.unappliedPaymentsAndDebits);
      totals.current = addMoney(totals.current, s.current);
      totals.bucket1 = addMoney(totals.bucket1, s.bucket1);
      totals.bucket2 = addMoney(totals.bucket2, s.bucket2);
      totals.bucket3 = addMoney(totals.bucket3, s.bucket3);
      totals.bucketOver = addMoney(totals.bucketOver, s.bucketOver);
      totals.grossOpenBills = addMoney(totals.grossOpenBills, s.grossOpenBills);
      totals.unappliedPaymentsAndDebits = addMoney(
        totals.unappliedPaymentsAndDebits,
        s.unappliedPaymentsAndDebits
      );
      totals.netPayable = addMoney(totals.netPayable, s.netPayable);
      return s;
    })
    .sort((a, b) => a.supplierName.localeCompare(b.supplierName));

  return {
    asOfDate: effectiveDate,
    thresholds: [b1, b2, b3],
    suppliers,
    totals
  };
}

function buildSupplierStatement({
  supplier,
  bills = [],
  payments = [],
  debitNotes = [],
  fromDate = null,
  toDate = null
}) {
  const rawEvents = [];

  for (const bill of bills) {
    if (!['POSTED', 'PARTIALLY_PAID', 'PAID'].includes(bill.status)) continue;
    rawEvents.push({
      date: toDateOnlyString(bill.bill_date),
      documentType: 'BILL',
      documentId: bill.id,
      documentNumber: bill.bill_number,
      reference: bill.supplier_invoice_number,
      status: bill.status,
      creditAmount: formatMoney(bill.net_payable_amount),
      debitAmount: '0.0000'
    });
  }

  for (const pay of payments) {
    if (pay.status !== 'POSTED') continue;
    rawEvents.push({
      date: toDateOnlyString(pay.payment_date),
      documentType: 'PAYMENT',
      documentId: pay.id,
      documentNumber: pay.payment_number,
      reference: pay.payment_reference || pay.payment_method,
      status: pay.status,
      creditAmount: '0.0000',
      debitAmount: formatMoney(pay.total_amount)
    });
  }

  for (const dn of debitNotes) {
    if (!['POSTED', 'APPLIED'].includes(dn.status)) continue;
    const isCreditAdj = dn.document_type === 'CREDIT_ADJUSTMENT';
    rawEvents.push({
      date: toDateOnlyString(dn.issue_date),
      documentType: dn.document_type,
      documentId: dn.id,
      documentNumber: dn.note_number,
      reference: dn.reason,
      status: dn.status,
      creditAmount: isCreditAdj ? formatMoney(dn.total_amount) : '0.0000',
      debitAmount: isCreditAdj ? '0.0000' : formatMoney(dn.total_amount)
    });
  }

  rawEvents.sort((a, b) => a.date.localeCompare(b.date));

  let openingBalance = '0.0000';
  let runningBalance = '0.0000';
  let totalBilled = '0.0000';
  let totalPayments = '0.0000';
  let totalDebitNotes = '0.0000';
  const entries = [];

  for (const ev of rawEvents) {
    if (fromDate && ev.date < fromDate) {
      openingBalance = subMoney(addMoney(openingBalance, ev.creditAmount), ev.debitAmount);
      runningBalance = openingBalance;
      continue;
    }
    if (toDate && ev.date > toDate) {
      continue;
    }

    runningBalance = subMoney(addMoney(runningBalance, ev.creditAmount), ev.debitAmount);
    if (ev.documentType === 'BILL') {
      totalBilled = addMoney(totalBilled, ev.creditAmount);
    } else if (ev.documentType === 'PAYMENT') {
      totalPayments = addMoney(totalPayments, ev.debitAmount);
    } else if (ev.documentType === 'DEBIT_NOTE') {
      totalDebitNotes = addMoney(totalDebitNotes, ev.debitAmount);
    } else {
      totalBilled = addMoney(totalBilled, ev.creditAmount);
    }

    entries.push({
      ...ev,
      runningBalance
    });
  }

  return {
    supplier: {
      id: supplier.id,
      supplierCode: supplier.supplier_code,
      name: supplier.name,
      currencyCode: supplier.currency_code
    },
    fromDate: fromDate || null,
    toDate: toDate || null,
    openingBalance,
    totalBilled,
    totalPayments,
    totalDebitNotes,
    closingBalance: runningBalance,
    entries
  };
}

function buildApSubledgerToGlReconciliation({
  controlAccountSummary,
  openBills = [],
  unappliedPayments = [],
  unappliedDebitNotes = [],
  unpostedReferences = [],
  asOfDate
}) {
  let subledgerOpenBillsTotal = '0.0000';
  for (const bill of openBills) {
    const rate = toDecimal(bill.exchange_rate || '1');
    const funcBal = formatMoney(toDecimal(bill.balance_due || '0').times(rate));
    subledgerOpenBillsTotal = addMoney(subledgerOpenBillsTotal, funcBal);
  }

  let unappliedPaymentsTotal = '0.0000';
  for (const pay of unappliedPayments) {
    const rate = toDecimal(pay.exchange_rate || '1');
    const funcUnapplied = formatMoney(toDecimal(pay.unapplied_amount || '0').times(rate));
    unappliedPaymentsTotal = addMoney(unappliedPaymentsTotal, funcUnapplied);
  }

  let unappliedDebitNotesTotal = '0.0000';
  let standaloneCreditAdjTotal = '0.0000';
  for (const dn of unappliedDebitNotes) {
    const rate = toDecimal(dn.exchange_rate || '1');
    const funcRem = formatMoney(toDecimal(dn.remaining_amount || '0').times(rate));
    if (dn.document_type === 'CREDIT_ADJUSTMENT') {
      standaloneCreditAdjTotal = addMoney(standaloneCreditAdjTotal, funcRem);
    } else {
      unappliedDebitNotesTotal = addMoney(unappliedDebitNotesTotal, funcRem);
    }
  }

  const netSubledgerPayables = subMoney(
    addMoney(subledgerOpenBillsTotal, standaloneCreditAdjTotal),
    addMoney(unappliedPaymentsTotal, unappliedDebitNotesTotal)
  );

  const glControlDebitTotal = formatMoney(controlAccountSummary?.functional_debit || '0');
  const glControlCreditTotal = formatMoney(controlAccountSummary?.functional_credit || '0');
  const glControlNetBalance = subMoney(glControlCreditTotal, glControlDebitTotal);

  const variance = subMoney(netSubledgerPayables, glControlNetBalance);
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
    subledgerOpenBillsTotal,
    unappliedPaymentsTotal,
    unappliedDebitNotesTotal,
    netSubledgerPayables,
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
  buildApAgingReport,
  buildSupplierStatement,
  buildApSubledgerToGlReconciliation
};
