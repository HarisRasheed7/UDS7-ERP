'use strict';

const { ERROR_CODES, toDecimal, formatMoney } = require('@platform/shared');
const { BusinessRuleError, ForbiddenError } = require('../../../utils/errors');
const { ALLOCATABLE_INVOICE_STATUSES } = require('./arReceiptAllocationEngine');

function assertCreditMakerCheckerSoD({ actorUserId, creatorUserId }) {
  if (actorUserId && creatorUserId && actorUserId === creatorUserId) {
    throw new ForbiddenError(
      'Segregation of Duties violation (SOD_AR_CREDIT_WRITEOFF_MAKER_CHECKER): creator cannot self-approve a credit note or write-off.',
      ERROR_CODES.SOD_CONFLICT
    );
  }
}

function assertCreditTransitionAllowed(creditNote, allowedStatuses, actionLabel) {
  if (!creditNote) {
    throw new BusinessRuleError('AR credit note or write-off was not found.');
  }
  if (!allowedStatuses.includes(creditNote.status)) {
    throw new BusinessRuleError(
      `Cannot ${actionLabel} ${creditNote.credit_number} in status "${creditNote.status}". Allowed: ${allowedStatuses.join(', ')}.`
    );
  }
}

function validateCreditApplication({ creditNote, invoice, amount }) {
  if (!creditNote) {
    throw new BusinessRuleError('AR credit note or write-off was not found.');
  }
  if (!['POSTED', 'APPLIED'].includes(creditNote.status)) {
    throw new BusinessRuleError(
      `Credit document ${creditNote.credit_number} must be POSTED before applying to an invoice.`
    );
  }
  if (!invoice) {
    throw new BusinessRuleError('Target AR invoice was not found.');
  }
  if (invoice.customer_id !== creditNote.customer_id) {
    throw new BusinessRuleError(
      `Invoice ${invoice.invoice_number} belongs to a different customer than ${creditNote.credit_number}.`
    );
  }
  if (invoice.currency_code !== creditNote.currency_code) {
    throw new BusinessRuleError(
      `Currency mismatch between ${creditNote.credit_number} (${creditNote.currency_code}) and invoice ${invoice.invoice_number} (${invoice.currency_code}).`
    );
  }
  if (!ALLOCATABLE_INVOICE_STATUSES.has(invoice.status)) {
    throw new BusinessRuleError(
      `Invoice ${invoice.invoice_number} has status ${invoice.status} and cannot receive credit applications.`
    );
  }

  const applyDec = toDecimal(amount || '0');
  if (applyDec.lte(0)) {
    throw new BusinessRuleError('Credit application amount must be strictly positive.');
  }
  const remDec = toDecimal(creditNote.remaining_amount || '0');
  if (applyDec.gt(remDec)) {
    throw new BusinessRuleError(
      `Application (${formatMoney(applyDec)}) exceeds remaining credit balance (${formatMoney(remDec)}).`
    );
  }
  const invBalDec = toDecimal(invoice.balance_due || '0');
  if (applyDec.gt(invBalDec)) {
    throw new BusinessRuleError(
      `Application (${formatMoney(applyDec)}) exceeds invoice open balance (${formatMoney(invBalDec)}).`
    );
  }
  return formatMoney(applyDec);
}

function buildCreditNoteGlLines({ creditNote, controlSettings }) {
  if (!controlSettings || !controlSettings.receivables_control_account_id) {
    throw new BusinessRuleError(
      'AR control settings must specify receivablesControlAccountId before posting credits or write-offs.'
    );
  }

  const totalAmount = formatMoney(creditNote.total_amount);
  const netAmount = formatMoney(creditNote.net_amount);
  const taxAmount = formatMoney(creditNote.tax_amount || '0');

  if (creditNote.document_type === 'WRITE_OFF') {
    const expenseAcct = controlSettings.writeoff_expense_account_id;
    if (!expenseAcct) {
      throw new BusinessRuleError(
        'AR control settings must specify writeoffExpenseAccountId before posting a bad-debt write-off.'
      );
    }
    return [
      {
        accountId: expenseAcct,
        debitAmount: totalAmount,
        creditAmount: '0.0000',
        description: `Bad-Debt Write-Off ${creditNote.credit_number}`
      },
      {
        accountId: controlSettings.receivables_control_account_id,
        debitAmount: '0.0000',
        creditAmount: totalAmount,
        description: `AR Control Write-Off - ${creditNote.credit_number}`
      }
    ];
  }

  const debitAcct = controlSettings.credit_memo_account_id || controlSettings.revenue_account_id;
  if (!debitAcct) {
    throw new BusinessRuleError(
      'AR control settings must specify creditMemoAccountId or revenueAccountId before posting credit notes.'
    );
  }

  const lines = [
    {
      accountId: debitAcct,
      debitAmount: netAmount,
      creditAmount: '0.0000',
      description: `AR Credit Note ${creditNote.credit_number}`
    }
  ];

  if (toDecimal(taxAmount).gt(0)) {
    if (!controlSettings.tax_payable_account_id) {
      throw new BusinessRuleError(
        'AR control settings must specify taxPayableAccountId when posting credit notes with tax.'
      );
    }
    lines.push({
      accountId: controlSettings.tax_payable_account_id,
      debitAmount: taxAmount,
      creditAmount: '0.0000',
      description: `Tax Reversal - ${creditNote.credit_number}`
    });
  }

  lines.push({
    accountId: controlSettings.receivables_control_account_id,
    debitAmount: '0.0000',
    creditAmount: totalAmount,
    description: `AR Control Credit - ${creditNote.credit_number}`
  });

  return lines;
}

module.exports = {
  assertCreditMakerCheckerSoD,
  assertCreditTransitionAllowed,
  validateCreditApplication,
  buildCreditNoteGlLines
};
