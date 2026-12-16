'use strict';

const { z } = require('zod');
const { parsePositiveDecimalString, parseNonNegativeDecimalString } = require('./inventorySchemas');
const { exchangeRateField } = require('./accountingCoaPeriodSchemas');

const AR_PAYMENT_METHODS = Object.freeze([
  'CASH',
  'BANK_TRANSFER',
  'CHECK',
  'CARD',
  'ACH',
  'WIRE',
  'OTHER'
]);

const AR_RECEIPT_STATUSES = Object.freeze(['DRAFT', 'POSTED', 'REVERSED']);
const AR_CREDIT_TYPES = Object.freeze(['CREDIT_NOTE', 'WRITE_OFF']);
const AR_CREDIT_STATUSES = Object.freeze([
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'POSTED',
  'APPLIED',
  'REVERSED'
]);

const uuidSchema = z.string().uuid();
const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const positiveDecimalField = z.union([z.string(), z.number()]).transform((val, ctx) => {
  const parsed = parsePositiveDecimalString(val);
  if (parsed === null) {
    ctx.addIssue({
      code: 'custom',
      message: 'Amount must be strictly positive with at most 4 decimal places.'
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
      message: 'Amount must be non-negative with at most 4 decimal places.'
    });
    return z.NEVER;
  }
  return parsed;
});

const receiptAllocationInputSchema = z.object({
  invoiceId: uuidSchema,
  allocatedAmount: positiveDecimalField
});

const createArReceiptSchema = z.object({
  companyId: uuidSchema.optional().nullable(),
  branchId: uuidSchema.optional().nullable(),
  customerId: uuidSchema,
  receiptDate: isoDateSchema,
  paymentMethod: z.enum(AR_PAYMENT_METHODS).optional().default('BANK_TRANSFER'),
  paymentReference: z.string().trim().max(128).optional().nullable(),
  currencyCode: z.string().trim().length(3).toUpperCase().optional().default('USD'),
  functionalCurrency: z.string().trim().length(3).toUpperCase().optional().default('USD'),
  exchangeRate: exchangeRateField.optional(),
  totalAmount: positiveDecimalField,
  depositAccountId: uuidSchema.optional().nullable(),
  notes: z.string().trim().max(1000).optional().nullable(),
  allocations: z.array(receiptAllocationInputSchema).max(100).optional().default([]),
  autoPost: z.boolean().optional().default(true),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const postArReceiptSchema = z.object({
  expectedVersion: z.coerce.number().int().min(1).optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const allocateArReceiptSchema = z.object({
  allocationDate: isoDateSchema.optional(),
  allocations: z.array(receiptAllocationInputSchema).min(1).max(100),
  expectedVersion: z.coerce.number().int().min(1).optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const reverseArReceiptSchema = z.object({
  reversalDate: isoDateSchema.optional(),
  reversalReason: z.string().trim().min(3).max(500),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const createArCreditNoteSchema = z.object({
  companyId: uuidSchema.optional().nullable(),
  branchId: uuidSchema.optional().nullable(),
  documentType: z.enum(AR_CREDIT_TYPES).optional().default('CREDIT_NOTE'),
  customerId: uuidSchema,
  invoiceId: uuidSchema.optional().nullable(),
  salesReturnId: uuidSchema.optional().nullable(),
  salesHandoffId: uuidSchema.optional().nullable(),
  issueDate: isoDateSchema,
  currencyCode: z.string().trim().length(3).toUpperCase().optional().default('USD'),
  functionalCurrency: z.string().trim().length(3).toUpperCase().optional().default('USD'),
  exchangeRate: exchangeRateField.optional(),
  netAmount: positiveDecimalField,
  taxAmount: nonNegativeDecimalField.optional().default('0.0000'),
  reason: z.string().trim().min(3).max(500),
  submitForApproval: z.boolean().optional().default(true),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const creditActionSchema = z.object({
  expectedVersion: z.coerce.number().int().min(1).optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const applyArCreditNoteSchema = z.object({
  allocationDate: isoDateSchema.optional(),
  invoiceId: uuidSchema,
  amount: positiveDecimalField,
  expectedVersion: z.coerce.number().int().min(1).optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const reverseArCreditNoteSchema = z.object({
  reversalDate: isoDateSchema.optional(),
  reversalReason: z.string().trim().min(3).max(500),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const arReceiptListQuerySchema = z.object({
  customerId: uuidSchema.optional(),
  status: z.enum(AR_RECEIPT_STATUSES).optional(),
  fromDate: isoDateSchema.optional(),
  toDate: isoDateSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
  offset: z.coerce.number().int().min(0).optional().default(0)
});

const arCreditListQuerySchema = z.object({
  customerId: uuidSchema.optional(),
  documentType: z.enum(AR_CREDIT_TYPES).optional(),
  status: z.enum(AR_CREDIT_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
  offset: z.coerce.number().int().min(0).optional().default(0)
});

module.exports = {
  AR_PAYMENT_METHODS,
  AR_RECEIPT_STATUSES,
  AR_CREDIT_TYPES,
  AR_CREDIT_STATUSES,
  receiptAllocationInputSchema,
  createArReceiptSchema,
  postArReceiptSchema,
  allocateArReceiptSchema,
  reverseArReceiptSchema,
  createArCreditNoteSchema,
  creditActionSchema,
  applyArCreditNoteSchema,
  reverseArCreditNoteSchema,
  arReceiptListQuerySchema,
  arCreditListQuerySchema
};
