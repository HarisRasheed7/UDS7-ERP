'use strict';

const { z } = require('zod');
const { parsePositiveDecimalString, parseNonNegativeDecimalString } = require('./inventorySchemas');
const { exchangeRateField } = require('./accountingCoaPeriodSchemas');

const AP_PAYMENT_METHODS = Object.freeze([
  'CASH',
  'BANK_TRANSFER',
  'CHECK',
  'CARD',
  'ACH',
  'WIRE',
  'OTHER'
]);

const AP_PAYMENT_STATUSES = Object.freeze([
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'POSTED',
  'REVERSED'
]);

const AP_SCHEDULE_STATUSES = Object.freeze([
  'SCHEDULED',
  'PARTIAL',
  'PAID',
  'ON_HOLD',
  'CANCELLED'
]);

const AP_DEBIT_TYPES = Object.freeze(['DEBIT_NOTE', 'CREDIT_ADJUSTMENT']);
const AP_DEBIT_STATUSES = Object.freeze([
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

const createApPaymentScheduleSchema = z.object({
  billId: uuidSchema,
  scheduledDate: isoDateSchema,
  scheduledAmount: positiveDecimalField,
  notes: z.string().trim().max(500).optional().nullable()
});

const apScheduleListQuerySchema = z.object({
  supplierId: uuidSchema.optional(),
  billId: uuidSchema.optional(),
  status: z.enum(AP_SCHEDULE_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
  offset: z.coerce.number().int().min(0).optional().default(0)
});

const apPaymentAllocationInputSchema = z.object({
  billId: uuidSchema,
  allocatedAmount: positiveDecimalField
});

const createApPaymentSchema = z.object({
  companyId: uuidSchema.optional().nullable(),
  branchId: uuidSchema.optional().nullable(),
  supplierId: uuidSchema,
  paymentDate: isoDateSchema,
  paymentMethod: z.enum(AP_PAYMENT_METHODS).optional().default('BANK_TRANSFER'),
  paymentReference: z.string().trim().max(128).optional().nullable(),
  currencyCode: z.string().trim().length(3).toUpperCase().optional().default('USD'),
  functionalCurrency: z.string().trim().length(3).toUpperCase().optional().default('USD'),
  exchangeRate: exchangeRateField.optional(),
  totalAmount: positiveDecimalField,
  paymentAccountId: uuidSchema.optional().nullable(),
  notes: z.string().trim().max(1000).optional().nullable(),
  submitForApproval: z.boolean().optional().default(true),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const approvePostApPaymentSchema = z.object({
  allocations: z.array(apPaymentAllocationInputSchema).max(100).optional().default([]),
  expectedVersion: z.coerce.number().int().min(1).optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const allocateApPaymentSchema = z.object({
  allocationDate: isoDateSchema.optional(),
  allocations: z.array(apPaymentAllocationInputSchema).min(1).max(100),
  expectedVersion: z.coerce.number().int().min(1).optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const reverseApPaymentSchema = z.object({
  reversalDate: isoDateSchema.optional(),
  reversalReason: z.string().trim().min(3).max(500),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const apPaymentListQuerySchema = z.object({
  supplierId: uuidSchema.optional(),
  status: z.enum(AP_PAYMENT_STATUSES).optional(),
  fromDate: isoDateSchema.optional(),
  toDate: isoDateSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
  offset: z.coerce.number().int().min(0).optional().default(0)
});

const createApDebitNoteSchema = z.object({
  companyId: uuidSchema.optional().nullable(),
  branchId: uuidSchema.optional().nullable(),
  documentType: z.enum(AP_DEBIT_TYPES).optional().default('DEBIT_NOTE'),
  supplierId: uuidSchema,
  billId: uuidSchema.optional().nullable(),
  purchaseReturnId: uuidSchema.optional().nullable(),
  purchaseHandoffId: uuidSchema.optional().nullable(),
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

const apDebitActionSchema = z.object({
  expectedVersion: z.coerce.number().int().min(1).optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const applyApDebitNoteSchema = z.object({
  allocationDate: isoDateSchema.optional(),
  billId: uuidSchema,
  amount: positiveDecimalField,
  expectedVersion: z.coerce.number().int().min(1).optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const reverseApDebitNoteSchema = z.object({
  reversalDate: isoDateSchema.optional(),
  reversalReason: z.string().trim().min(3).max(500),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const apDebitListQuerySchema = z.object({
  supplierId: uuidSchema.optional(),
  documentType: z.enum(AP_DEBIT_TYPES).optional(),
  status: z.enum(AP_DEBIT_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
  offset: z.coerce.number().int().min(0).optional().default(0)
});

module.exports = {
  AP_PAYMENT_METHODS,
  AP_PAYMENT_STATUSES,
  AP_SCHEDULE_STATUSES,
  AP_DEBIT_TYPES,
  AP_DEBIT_STATUSES,
  createApPaymentScheduleSchema,
  apScheduleListQuerySchema,
  apPaymentAllocationInputSchema,
  createApPaymentSchema,
  approvePostApPaymentSchema,
  allocateApPaymentSchema,
  reverseApPaymentSchema,
  apPaymentListQuerySchema,
  createApDebitNoteSchema,
  apDebitActionSchema,
  applyApDebitNoteSchema,
  reverseApDebitNoteSchema,
  apDebitListQuerySchema
};
