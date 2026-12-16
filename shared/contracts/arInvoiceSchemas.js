'use strict';

const { z } = require('zod');
const { parsePositiveDecimalString, parseNonNegativeDecimalString } = require('./inventorySchemas');
const { exchangeRateField } = require('./accountingCoaPeriodSchemas');

const AR_INVOICE_STATUSES = Object.freeze([
  'DRAFT',
  'POSTED',
  'PARTIALLY_PAID',
  'PAID',
  'DISPUTED',
  'VOIDED',
  'WRITTEN_OFF'
]);

const uuidSchema = z.string().uuid();
const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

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

const nonNegativeDecimalField = z.union([z.string(), z.number()]).transform((val, ctx) => {
  const parsed = parseNonNegativeDecimalString(val);
  if (parsed === null) {
    ctx.addIssue({
      code: 'custom',
      message: 'Value must be a non-negative decimal with at most 4 decimal places.'
    });
    return z.NEVER;
  }
  return parsed;
});

const upsertArControlSettingsSchema = z.object({
  receivablesControlAccountId: uuidSchema,
  revenueAccountId: uuidSchema,
  taxPayableAccountId: uuidSchema.optional().nullable(),
  cashClearingAccountId: uuidSchema,
  creditMemoAccountId: uuidSchema.optional().nullable(),
  writeoffExpenseAccountId: uuidSchema.optional().nullable(),
  defaultCurrency: z.string().trim().length(3).toUpperCase().optional().default('USD'),
  enforceCreditLimit: z.boolean().optional().default(true),
  autoPostGl: z.boolean().optional().default(true),
  agingBucketDays: z
    .array(z.coerce.number().int().min(1).max(3650))
    .length(3)
    .optional()
    .default([30, 60, 90]),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const arInvoiceLineInputSchema = z.object({
  productId: uuidSchema.optional().nullable(),
  description: z.string().trim().min(1).max(400),
  quantity: positiveDecimalField,
  unitPrice: nonNegativeDecimalField,
  discountAmount: nonNegativeDecimalField.optional().default('0.0000'),
  taxAmount: nonNegativeDecimalField.optional().default('0.0000'),
  revenueAccountId: uuidSchema.optional().nullable()
});

const createArInvoiceSchema = z.object({
  companyId: uuidSchema.optional().nullable(),
  branchId: uuidSchema.optional().nullable(),
  customerId: uuidSchema,
  salesOrderId: uuidSchema.optional().nullable(),
  salesHandoffId: uuidSchema.optional().nullable(),
  paymentTermId: uuidSchema.optional().nullable(),
  invoiceDate: isoDateSchema,
  dueDate: isoDateSchema.optional(),
  currencyCode: z.string().trim().length(3).toUpperCase().optional().default('USD'),
  functionalCurrency: z.string().trim().length(3).toUpperCase().optional().default('USD'),
  exchangeRate: exchangeRateField.optional(),
  notes: z.string().trim().max(1000).optional().nullable(),
  lines: z.array(arInvoiceLineInputSchema).min(1).max(200),
  autoPost: z.boolean().optional().default(false),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const createArInvoiceFromHandoffSchema = z.object({
  handoffId: uuidSchema,
  invoiceDate: isoDateSchema.optional(),
  dueDate: isoDateSchema.optional(),
  paymentTermId: uuidSchema.optional().nullable(),
  autoPost: z.boolean().optional().default(true),
  notes: z.string().trim().max(1000).optional().nullable(),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const postArInvoiceSchema = z.object({
  expectedVersion: z.coerce.number().int().min(1).optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const voidArInvoiceSchema = z.object({
  reversalDate: isoDateSchema.optional(),
  voidReason: z.string().trim().min(3).max(500),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const arInvoiceListQuerySchema = z.object({
  customerId: uuidSchema.optional(),
  status: z.enum(AR_INVOICE_STATUSES).optional(),
  fromDate: isoDateSchema.optional(),
  toDate: isoDateSchema.optional(),
  overdueOnly: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .optional()
    .transform((v) => v === true || v === 'true'),
  q: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
  offset: z.coerce.number().int().min(0).optional().default(0)
});

module.exports = {
  AR_INVOICE_STATUSES,
  upsertArControlSettingsSchema,
  arInvoiceLineInputSchema,
  createArInvoiceSchema,
  createArInvoiceFromHandoffSchema,
  postArInvoiceSchema,
  voidArInvoiceSchema,
  arInvoiceListQuerySchema
};
