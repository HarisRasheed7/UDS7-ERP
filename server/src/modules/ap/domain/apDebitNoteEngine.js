'use strict';

const { ERROR_CODES, toDecimal, formatMoney } = require('@platform/shared');
const { BusinessRuleError, ForbiddenError } = require('../../../utils/errors');
const { ALLOCATABLE_BILL_STATUSES } = require('./apPaymentAllocationEngine');

function assertDebitMakerCheckerSoD({ actorUserId, creatorUserId }) {
  if (actorUserId && creatorUserId && actorUserId === creatorUserId) {
    throw new ForbiddenError(
      'Segregation of Duties violation (SOD_AP_DEBIT_MAKER_CHECKER): creator cannot self-approve a supplier debit or credit note.',
      ERROR_CODES.SOD_CONFLICT
    );
  }
}

function assertDebitTransitionAllowed(debitNote, allowedStatuses, actionLabel) {
  if (!debitNote) {
    throw new BusinessRuleError('Supplier debit or credit note was not found.');
  }
  if (!allowedStatuses.includes(debitNote.status)) {
    throw new BusinessRuleError(
      `Cannot ${actionLabel} ${debitNote.note_number} in status "${debitNote.status}". Allowed: ${allowedStatuses.join(', ')}.`
    );
  }
}

function validateDebitApplication({ debitNote, bill, amount }) {
  if (!debitNote) {
    throw new BusinessRuleError('Supplier debit note was not found.');
  }
  if (debitNote.document_type !== 'DEBIT_NOTE') {
    throw new BusinessRuleError(
      `Only DEBIT_NOTE adjustments can be applied against open supplier bills.`
    );
  }
  if (!['POSTED', 'APPLIED'].includes(debitNote.status)) {
    throw new BusinessRuleError(
      `Debit note ${debitNote.note_number} must be POSTED before applying to a supplier bill.`
    );
  }
  if (!bill) {
    throw new BusinessRuleError('Target supplier bill was not found.');
  }
  if (bill.supplier_id !== debitNote.supplier_id) {
    throw new BusinessRuleError(
      `Supplier bill ${bill.bill_number} belongs to a different supplier than ${debitNote.note_number}.`
    );
  }
  if (bill.currency_code !== debitNote.currency_code) {
    throw new BusinessRuleError(
      `Currency mismatch between ${debitNote.note_number} (${debitNote.currency_code}) and bill ${bill.bill_number} (${bill.currency_code}).`
    );
  }
  if (!ALLOCATABLE_BILL_STATUSES.has(bill.status)) {
    throw new BusinessRuleError(
      `Supplier bill ${bill.bill_number} has status ${bill.status} and cannot receive debit note applications.`
    );
  }

  const applyDec = toDecimal(amount || '0');
  if (applyDec.lte(0)) {
    throw new BusinessRuleError('Debit note application amount must be strictly positive.');
  }
  const remDec = toDecimal(debitNote.remaining_amount || '0');
  if (applyDec.gt(remDec)) {
    throw new BusinessRuleError(
      `Application (${formatMoney(applyDec)}) exceeds remaining debit note balance (${formatMoney(remDec)}).`
    );
  }
  const billBalDec = toDecimal(bill.balance_due || '0');
  if (applyDec.gt(billBalDec)) {
    throw new BusinessRuleError(
      `Application (${formatMoney(applyDec)}) exceeds supplier bill open balance (${formatMoney(billBalDec)}).`
    );
  }

  return formatMoney(applyDec);
}

function buildDebitNoteGlLines({ debitNote, controlSettings }) {
  if (!controlSettings || !controlSettings.payables_control_account_id) {
    throw new BusinessRuleError(
      'AP control settings must specify payablesControlAccountId before posting supplier debit/credit adjustments.'
    );
  }

  const totalAmount = formatMoney(debitNote.total_amount);
  const netAmount = formatMoney(debitNote.net_amount);
  const taxAmount = formatMoney(debitNote.tax_amount || '0');
  const offsetAcct =
    controlSettings.debit_memo_account_id || controlSettings.expense_or_grni_account_id;

  if (!offsetAcct) {
    throw new BusinessRuleError(
      'AP control settings must specify debitMemoAccountId or expenseOrGrniAccountId.'
    );
  }

  if (debitNote.document_type === 'CREDIT_ADJUSTMENT') {
    const lines = [
      {
        accountId: offsetAcct,
        debitAmount: netAmount,
        creditAmount: '0.0000',
        description: `Supplier Credit Adjustment ${debitNote.note_number}`
      }
    ];
    if (toDecimal(taxAmount).gt(0)) {
      if (!controlSettings.tax_receivable_account_id) {
        throw new BusinessRuleError(
          'AP control settings must specify taxReceivableAccountId when taxAmount > 0.'
        );
      }
      lines.push({
        accountId: controlSettings.tax_receivable_account_id,
        debitAmount: taxAmount,
        creditAmount: '0.0000',
        description: `Input Tax - ${debitNote.note_number}`
      });
    }
    lines.push({
      accountId: controlSettings.payables_control_account_id,
      debitAmount: '0.0000',
      creditAmount: totalAmount,
      description: `AP Control Increase - ${debitNote.note_number}`
    });
    return lines;
  }

  // DEBIT_NOTE reduces AP liability: DR AP Control, CR Debit Memo / Return + Input Tax
  const lines = [
    {
      accountId: controlSettings.payables_control_account_id,
      debitAmount: totalAmount,
      creditAmount: '0.0000',
      description: `AP Debit Note ${debitNote.note_number}`
    },
    {
      accountId: offsetAcct,
      debitAmount: '0.0000',
      creditAmount: netAmount,
      description: `Purchase Return / Allowance - ${debitNote.note_number}`
    }
  ];

  if (toDecimal(taxAmount).gt(0)) {
    if (!controlSettings.tax_receivable_account_id) {
      throw new BusinessRuleError(
        'AP control settings must specify taxReceivableAccountId when taxAmount > 0.'
      );
    }
    lines.push({
      accountId: controlSettings.tax_receivable_account_id,
      debitAmount: '0.0000',
      creditAmount: taxAmount,
      description: `Input Tax Reversal - ${debitNote.note_number}`
    });
  }

  return lines;
}

module.exports = {
  assertDebitMakerCheckerSoD,
  assertDebitTransitionAllowed,
  validateDebitApplication,
  buildDebitNoteGlLines
};
