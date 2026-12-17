'use strict';

const { z } = require('zod');
const { parsePositiveDecimalString, parseNonNegativeDecimalString } = require('./inventorySchemas');
const { exchangeRateField } = require('./accountingCoaPeriodSchemas');

const AP_BILL_STATUSES = Object.freeze([
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'POSTED',
  'PARTIALLY_PAID',
  'PAID',
  'VOIDED'
]);

const AP_MATCH_STATUSES = Object.freeze([
  'UNMATCHED',
  'MATCHED',
  'VARIANCE_HOLD',
  'OVERRIDE_APPROVED'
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

const upsertApControlSettingsSchema = z.object({
  payablesControlAccountId: uuidSchema,
  expenseOrGrniAccountId: uuidSchema,
  taxReceivableAccountId: uuidSchema.optional().nullable(),
  cashClearingAccountId: uuidSchema,
  withholdingTaxPayableAccountId: uuidSchema.optional().nullable(),
  debitMemoAccountId: uuidSchema.optional().nullable(),
  priceVarianceAccountId: uuidSchema.optional().nullable(),
  defaultCurrency: z.string().trim().length(3).toUpperCase().optional().default('USD'),
  threeWayMatchTolerancePct: z.coerce.number().min(0).max(100).optional().default(2),
  enforceThreeWayMatch: z.boolean().optional().default(true),
  autoPostGl: z.boolean().optional().default(true),
  agingBucketDays: z
    .array(z.coerce.number().int().min(1).max(3650))
    .length(3)
    .optional()
    .default([30, 60, 90]),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const apBillLineInputSchema = z.object({
  productId: uuidSchema.optional().nullable(),
  purchaseOrderLineId: uuidSchema.optional().nullable(),
  goodsReceiptLineId: uuidSchema.optional().nullable(),
  description: z.string().trim().min(1).max(400),
  quantity: positiveDecimalField,
  unitPrice: nonNegativeDecimalField,
  discountAmount: nonNegativeDecimalField.optional().default('0.0000'),
  taxAmount: nonNegativeDecimalField.optional().default('0.0000'),
  expenseAccountId: uuidSchema.optional().nullable()
});

const createApBillSchema = z.object({
  companyId: uuidSchema.optional().nullable(),
  branchId: uuidSchema.optional().nullable(),
  supplierId: uuidSchema,
  purchaseOrderId: uuidSchema.optional().nullable(),
  goodsReceiptId: uuidSchema.optional().nullable(),
  purchaseHandoffId: uuidSchema.optional().nullable(),
  paymentTermId: uuidSchema.optional().nullable(),
  supplierInvoiceNumber: z.string().trim().min(1).max(120),
  billDate: isoDateSchema,
  dueDate: isoDateSchema.optional(),
  currencyCode: z.string().trim().length(3).toUpperCase().optional().default('USD'),
  functionalCurrency: z.string().trim().length(3).toUpperCase().optional().default('USD'),
  exchangeRate: exchangeRateField.optional(),
  withholdingTaxRatePct: z.coerce.number().min(0).max(100).optional(),
  notes: z.string().trim().max(1000).optional().nullable(),
  lines: z.array(apBillLineInputSchema).min(1).max(200),
  submitForApproval: z.boolean().optional().default(true),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const createApBillFromHandoffSchema = z.object({
  handoffId: uuidSchema,
  supplierInvoiceNumber: z.string().trim().min(1).max(120),
  billDate: isoDateSchema.optional(),
  dueDate: isoDateSchema.optional(),
  paymentTermId: uuidSchema.optional().nullable(),
  withholdingTaxRatePct: z.coerce.number().min(0).max(100).optional(),
  overrideLines: z.array(apBillLineInputSchema).min(1).max(200).optional(),
  submitForApproval: z.boolean().optional().default(true),
  notes: z.string().trim().max(1000).optional().nullable(),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const approvePostApBillSchema = z.object({
  overrideMatchVariance: z.boolean().optional().default(false),
  overrideReason: z.string().trim().max(500).optional().nullable(),
  expectedVersion: z.coerce.number().int().min(1).optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const setApBillHoldSchema = z.object({
  paymentHold: z.boolean(),
  holdReason: z.string().trim().max(500).optional().nullable(),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const voidApBillSchema = z.object({
  reversalDate: isoDateSchema.optional(),
  voidReason: z.string().trim().min(3).max(500),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const apBillListQuerySchema = z.object({
  supplierId: uuidSchema.optional(),
  status: z.enum(AP_BILL_STATUSES).optional(),
  matchStatus: z.enum(AP_MATCH_STATUSES).optional(),
  paymentHold: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === true || v === 'true')),
  overdueOnly: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .optional()
    .transform((v) => v === true || v === 'true'),
  q: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
  offset: z.coerce.number().int().min(0).optional().default(0)
});

module.exports = {
  AP_BILL_STATUSES,
  AP_MATCH_STATUSES,
  upsertApControlSettingsSchema,
  apBillLineInputSchema,
  createApBillSchema,
  createApBillFromHandoffSchema,
  approvePostApBillSchema,
  setApBillHoldSchema,
  voidApBillSchema,
  apBillListQuerySchema
};
