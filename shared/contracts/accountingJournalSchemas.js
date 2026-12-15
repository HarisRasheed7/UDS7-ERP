'use strict';

const { z } = require('zod');
const { parseNonNegativeDecimalString } = require('./inventorySchemas');
const { exchangeRateField } = require('./accountingCoaPeriodSchemas');

const GL_JOURNAL_TYPES = Object.freeze([
  'GENERAL',
  'ADJUSTMENT',
  'CLOSING',
  'REVERSAL',
  'AUTOMATED_HANDOFF'
]);

const GL_JOURNAL_STATUSES = Object.freeze([
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'POSTED',
  'REVERSED'
]);

const uuidSchema = z.string().uuid();

const nonNegativeDecimalField = z.union([z.string(), z.number()]).transform((val, ctx) => {
  const parsed = parseNonNegativeDecimalString(val);
  if (parsed === null) {
    ctx.addIssue({
      code: 'custom',
      message: 'Amount must be a finite non-negative decimal with at most 4 decimal places.'
    });
    return z.NEVER;
  }
  return parsed;
});

const journalLineInputSchema = z
  .object({
    accountId: uuidSchema,
    debitAmount: nonNegativeDecimalField.optional().default('0'),
    creditAmount: nonNegativeDecimalField.optional().default('0'),
    costCenterCode: z.string().trim().max(48).optional().nullable(),
    profitCenterCode: z.string().trim().max(48).optional().nullable(),
    description: z.string().trim().max(500).optional().nullable()
  })
  .refine(
    (line) =>
      (Number(line.debitAmount) > 0 && Number(line.creditAmount) === 0) ||
      (Number(line.creditAmount) > 0 && Number(line.debitAmount) === 0),
    {
      message: 'Each journal line must have strictly positive debit OR strictly positive credit.'
    }
  );

const createGlJournalSchema = z.object({
  companyId: uuidSchema.optional().nullable(),
  branchId: uuidSchema.optional().nullable(),
  fiscalPeriodId: uuidSchema.optional().nullable(),
  journalType: z.enum(GL_JOURNAL_TYPES).optional().default('GENERAL'),
  sourceModule: z.string().trim().max(48).optional().default('ACCOUNTING'),
  sourceDocumentType: z.string().trim().max(48).optional().nullable(),
  sourceDocumentId: uuidSchema.optional().nullable(),
  postingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  currencyCode: z.string().trim().length(3).toUpperCase().optional().default('USD'),
  functionalCurrency: z.string().trim().length(3).toUpperCase().optional().default('USD'),
  exchangeRate: exchangeRateField.optional(),
  memo: z.string().trim().max(1000).optional().nullable(),
  lines: z.array(journalLineInputSchema).min(2).max(200),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const updateGlDraftJournalSchema = z.object({
  postingDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  memo: z.string().trim().max(1000).optional().nullable(),
  lines: z.array(journalLineInputSchema).min(2).max(200).optional(),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const journalTransitionSchema = z.object({
  expectedVersion: z.coerce.number().int().min(1).optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const reverseGlJournalSchema = z.object({
  reversalPostingDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  reversalReason: z.string().trim().min(3).max(500),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const executePostingRuleSchema = z.object({
  ruleCode: z.string().trim().min(2).max(48),
  postingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  netAmount: nonNegativeDecimalField,
  taxAmount: nonNegativeDecimalField.optional().default('0'),
  currencyCode: z.string().trim().length(3).toUpperCase().optional().default('USD'),
  functionalCurrency: z.string().trim().length(3).toUpperCase().optional().default('USD'),
  sourceModule: z.string().trim().max(48).optional().default('AUTOMATED_RULE'),
  sourceDocumentType: z.string().trim().max(48).optional().nullable(),
  sourceDocumentId: uuidSchema.optional().nullable(),
  memo: z.string().trim().max(500).optional().nullable(),
  autoPost: z.boolean().optional().default(true),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const accountingListQuerySchema = z.object({
  status: z.string().trim().max(32).optional(),
  accountType: z.string().trim().max(24).optional(),
  accountId: uuidSchema.optional(),
  fiscalPeriodId: uuidSchema.optional(),
  fromDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  toDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
  offset: z.coerce.number().int().min(0).optional().default(0)
});

module.exports = {
  GL_JOURNAL_TYPES,
  GL_JOURNAL_STATUSES,
  journalLineInputSchema,
  createGlJournalSchema,
  updateGlDraftJournalSchema,
  journalTransitionSchema,
  reverseGlJournalSchema,
  executePostingRuleSchema,
  accountingListQuerySchema
};
