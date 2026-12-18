'use strict';

const { z } = require('zod');
const { parsePositiveDecimalString } = require('./inventorySchemas');

const BANK_STATEMENT_STATUSES = Object.freeze([
  'IMPORTED',
  'IN_RECONCILIATION',
  'RECONCILED',
  'REVERSED'
]);

const BANK_RECONCILIATION_STATUSES = Object.freeze(['OPEN', 'COMPLETED', 'REVERSED']);

const uuidSchema = z.string().uuid();
const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const signedDecimalField = z.union([z.string(), z.number()]).transform((val, ctx) => {
  const numStr = String(val).trim();
  if (!/^-?\d+(?:\.\d{1,4})?$/.test(numStr)) {
    ctx.addIssue({
      code: 'custom',
      message: 'Balance must be a valid decimal with at most 4 decimal places.'
    });
    return z.NEVER;
  }
  const neg = numStr.startsWith('-');
  const abs = neg ? numStr.slice(1) : numStr;
  const [i, d = ''] = abs.split('.');
  return `${neg ? '-' : ''}${i}.${d.padEnd(4, '0')}`;
});

const positiveDecimalField = z.union([z.string(), z.number()]).transform((val, ctx) => {
  const parsed = parsePositiveDecimalString(val);
  if (parsed === null) {
    ctx.addIssue({
      code: 'custom',
      message: 'Value must be a strictly positive decimal with at most 4 decimal places.'
    });
    return z.NEVER;
  }
  return parsed;
});

const bankStatementLineInputSchema = z.object({
  txDate: isoDateSchema,
  valueDate: isoDateSchema.optional().nullable(),
  reference: z.string().trim().max(120).optional().nullable(),
  description: z.string().trim().min(1).max(300),
  direction: z.enum(['CREDIT', 'DEBIT']),
  amount: positiveDecimalField
});

const importBankStatementSchema = z.object({
  bankAccountId: uuidSchema,
  statementDate: isoDateSchema,
  periodStartDate: isoDateSchema,
  periodEndDate: isoDateSchema,
  openingBalance: signedDecimalField,
  closingBalance: signedDecimalField,
  currencyCode: z.string().trim().length(3).toUpperCase().optional().default('USD'),
  notes: z.string().trim().max(500).optional().nullable(),
  lines: z.array(bankStatementLineInputSchema).min(1).max(500),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const matchStatementLineSchema = z.object({
  statementLineId: uuidSchema,
  bankTxId: uuidSchema.optional().nullable(),
  unmatch: z.boolean().optional().default(false)
});

const createFeeAdjustmentFromStatementLineSchema = z.object({
  statementLineId: uuidSchema,
  offsetGlAccountId: uuidSchema,
  txType: z.enum(['BANK_FEE', 'INTEREST', 'ADJUSTMENT']).optional(),
  description: z.string().trim().max(300).optional()
});

const startBankReconciliationSchema = z.object({
  statementId: uuidSchema,
  asOfDate: isoDateSchema.optional(),
  notes: z.string().trim().max(500).optional().nullable()
});

const completeBankReconciliationSchema = z.object({
  allowDifferenceOverride: z.boolean().optional().default(false),
  overrideReason: z.string().trim().max(300).optional().nullable(),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const reverseBankReconciliationSchema = z.object({
  reversalReason: z.string().trim().min(3).max(500),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const bankCashPositionQuerySchema = z.object({
  asOfDate: isoDateSchema.optional(),
  bankAccountId: uuidSchema.optional()
});

module.exports = {
  BANK_STATEMENT_STATUSES,
  BANK_RECONCILIATION_STATUSES,
  bankStatementLineInputSchema,
  importBankStatementSchema,
  matchStatementLineSchema,
  createFeeAdjustmentFromStatementLineSchema,
  startBankReconciliationSchema,
  completeBankReconciliationSchema,
  reverseBankReconciliationSchema,
  bankCashPositionQuerySchema
};
