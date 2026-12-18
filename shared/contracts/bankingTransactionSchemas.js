'use strict';

const { z } = require('zod');
const { parsePositiveDecimalString, parseNonNegativeDecimalString } = require('./inventorySchemas');
const { exchangeRateField } = require('./accountingCoaPeriodSchemas');

const BANK_TX_TYPES = Object.freeze([
  'DEPOSIT',
  'WITHDRAWAL',
  'RECEIPT',
  'DISBURSEMENT',
  'TRANSFER_IN',
  'TRANSFER_OUT',
  'BANK_FEE',
  'INTEREST',
  'ADJUSTMENT'
]);

const BANK_TX_STATUSES = Object.freeze(['DRAFT', 'PENDING_APPROVAL', 'POSTED', 'REVERSED']);

const BANK_TRANSFER_STATUSES = Object.freeze(['DRAFT', 'PENDING_APPROVAL', 'POSTED', 'REVERSED']);

const PAYMENT_PROVIDER_CODES = Object.freeze([
  'STRIPE',
  'PAYPAL',
  'ADYEN',
  'BANK_FEED',
  'LOCAL_GATEWAY',
  'SIMULATED'
]);

const PROVIDER_EVENT_STATUSES = Object.freeze([
  'RECEIVED',
  'PROCESSED',
  'DUPLICATE_IGNORED',
  'FAILED_RECOVERABLE',
  'REVERSED'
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

const createBankTransactionSchema = z.object({
  companyId: uuidSchema.optional().nullable(),
  branchId: uuidSchema.optional().nullable(),
  bankAccountId: uuidSchema,
  txType: z.enum([
    'DEPOSIT',
    'WITHDRAWAL',
    'RECEIPT',
    'DISBURSEMENT',
    'BANK_FEE',
    'INTEREST',
    'ADJUSTMENT'
  ]),
  direction: z.enum(['INFLOW', 'OUTFLOW']).optional(),
  txDate: isoDateSchema,
  valueDate: isoDateSchema.optional().nullable(),
  currencyCode: z.string().trim().length(3).toUpperCase().optional().default('USD'),
  functionalCurrency: z.string().trim().length(3).toUpperCase().optional().default('USD'),
  exchangeRate: exchangeRateField.optional(),
  amount: positiveDecimalField,
  offsetGlAccountId: uuidSchema.optional().nullable(),
  arReceiptId: uuidSchema.optional().nullable(),
  apPaymentId: uuidSchema.optional().nullable(),
  paymentInstrumentId: uuidSchema.optional().nullable(),
  referenceNumber: z.string().trim().max(120).optional().nullable(),
  counterpartyName: z.string().trim().max(160).optional().nullable(),
  description: z.string().trim().min(2).max(500),
  submitForApproval: z.boolean().optional().default(true),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const approvePostBankTransactionSchema = z.object({
  expectedVersion: z.coerce.number().int().min(1).optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const reverseBankTransactionSchema = z.object({
  reversalDate: isoDateSchema.optional(),
  reversalReason: z.string().trim().min(3).max(500),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const bankTransactionListQuerySchema = z.object({
  bankAccountId: uuidSchema.optional(),
  txType: z.enum(BANK_TX_TYPES).optional(),
  status: z.enum(BANK_TX_STATUSES).optional(),
  isReconciled: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === true || v === 'true')),
  q: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
  offset: z.coerce.number().int().min(0).optional().default(0)
});

const createBankTransferSchema = z.object({
  companyId: uuidSchema.optional().nullable(),
  branchId: uuidSchema.optional().nullable(),
  fromBankAccountId: uuidSchema,
  toBankAccountId: uuidSchema,
  transferDate: isoDateSchema,
  currencyCode: z.string().trim().length(3).toUpperCase().optional().default('USD'),
  amount: positiveDecimalField,
  feeAmount: nonNegativeDecimalField.optional().default('0.0000'),
  feeGlAccountId: uuidSchema.optional().nullable(),
  referenceNumber: z.string().trim().max(120).optional().nullable(),
  memo: z.string().trim().max(500).optional().nullable(),
  submitForApproval: z.boolean().optional().default(true),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const approvePostBankTransferSchema = z.object({
  expectedVersion: z.coerce.number().int().min(1).optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const reverseBankTransferSchema = z.object({
  reversalDate: isoDateSchema.optional(),
  reversalReason: z.string().trim().min(3).max(500),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const ingestProviderEventSchema = z.object({
  providerCode: z.enum(PAYMENT_PROVIDER_CODES),
  externalEventId: z.string().trim().min(2).max(128),
  eventType: z.string().trim().min(2).max(64),
  bankAccountId: uuidSchema,
  settlementDirection: z.enum(['INFLOW', 'OUTFLOW']).optional().default('INFLOW'),
  targetSubledger: z.enum(['NONE', 'AR_RECEIPT', 'AP_PAYMENT']).optional().default('NONE'),
  targetCustomerId: uuidSchema.optional().nullable(),
  targetSupplierId: uuidSchema.optional().nullable(),
  targetArReceiptId: uuidSchema.optional().nullable(),
  targetApPaymentId: uuidSchema.optional().nullable(),
  offsetGlAccountId: uuidSchema.optional().nullable(),
  currencyCode: z.string().trim().length(3).toUpperCase().optional().default('USD'),
  amount: positiveDecimalField,
  eventDate: isoDateSchema,
  signatureVerified: z.boolean().optional().default(true),
  simulateDownstreamFailure: z.boolean().optional().default(false),
  rawPayload: z.record(z.any()).optional().default({}),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const recoverProviderEventSchema = z.object({
  offsetGlAccountId: uuidSchema.optional().nullable(),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const providerEventListQuerySchema = z.object({
  providerCode: z.enum(PAYMENT_PROVIDER_CODES).optional(),
  processingStatus: z.enum(PROVIDER_EVENT_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
  offset: z.coerce.number().int().min(0).optional().default(0)
});

module.exports = {
  BANK_TX_TYPES,
  BANK_TX_STATUSES,
  BANK_TRANSFER_STATUSES,
  PAYMENT_PROVIDER_CODES,
  PROVIDER_EVENT_STATUSES,
  createBankTransactionSchema,
  approvePostBankTransactionSchema,
  reverseBankTransactionSchema,
  bankTransactionListQuerySchema,
  createBankTransferSchema,
  approvePostBankTransferSchema,
  reverseBankTransferSchema,
  ingestProviderEventSchema,
  recoverProviderEventSchema,
  providerEventListQuerySchema
};
