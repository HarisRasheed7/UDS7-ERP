'use strict';

const { z } = require('zod');
const { parsePositiveDecimalString, parseNonNegativeDecimalString } = require('./inventorySchemas');

const BANK_ACCOUNT_TYPES = Object.freeze([
  'CASH',
  'PETTY_CASH',
  'CHECKING',
  'SAVINGS',
  'MERCHANT_CLEARING',
  'MOBILE_WALLET'
]);

const PAYMENT_INSTRUMENT_TYPES = Object.freeze([
  'CHECK_ISSUED',
  'CHECK_RECEIVED',
  'WIRE_REF',
  'ACH_REF',
  'CARD_BATCH',
  'PROVIDER_TOKEN',
  'OTHER'
]);

const PAYMENT_INSTRUMENT_STATUSES = Object.freeze([
  'ISSUED',
  'PRESENTED',
  'CLEARED',
  'BOUNCED',
  'CANCELLED',
  'EXPIRED'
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

const createBankAccountSchema = z.object({
  companyId: uuidSchema.optional().nullable(),
  branchId: uuidSchema.optional().nullable(),
  glAccountId: uuidSchema,
  accountCode: z.string().trim().min(2).max(48),
  accountName: z.string().trim().min(2).max(160),
  accountType: z.enum(BANK_ACCOUNT_TYPES).optional().default('CHECKING'),
  bankName: z.string().trim().max(160).optional().nullable(),
  accountNumber: z.string().trim().max(64).optional().nullable(),
  routingOrIban: z.string().trim().max(64).optional().nullable(),
  currencyCode: z.string().trim().length(3).toUpperCase().optional().default('USD'),
  openingBalance: nonNegativeDecimalField.optional().default('0.0000'),
  notes: z.string().trim().max(500).optional().nullable()
});

const updateBankAccountSchema = z.object({
  accountName: z.string().trim().min(2).max(160).optional(),
  bankName: z.string().trim().max(160).optional().nullable(),
  isActive: z.boolean().optional(),
  notes: z.string().trim().max(500).optional().nullable(),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const bankAccountListQuerySchema = z.object({
  accountType: z.enum(BANK_ACCOUNT_TYPES).optional(),
  isActive: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === true || v === 'true')),
  q: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
  offset: z.coerce.number().int().min(0).optional().default(0)
});

const createPaymentInstrumentSchema = z.object({
  bankAccountId: uuidSchema,
  instrumentType: z.enum(PAYMENT_INSTRUMENT_TYPES),
  instrumentNumber: z.string().trim().min(1).max(120),
  counterpartyType: z
    .enum(['CUSTOMER', 'SUPPLIER', 'INTERNAL', 'OTHER'])
    .optional()
    .default('OTHER'),
  counterpartyId: uuidSchema.optional().nullable(),
  counterpartyName: z.string().trim().max(160).optional().nullable(),
  issueDate: isoDateSchema,
  maturityDate: isoDateSchema.optional().nullable(),
  currencyCode: z.string().trim().length(3).toUpperCase().optional().default('USD'),
  amount: positiveDecimalField,
  statusReason: z.string().trim().max(300).optional().nullable()
});

const transitionPaymentInstrumentSchema = z.object({
  status: z.enum(['PRESENTED', 'CLEARED', 'BOUNCED', 'CANCELLED', 'EXPIRED']),
  clearedDate: isoDateSchema.optional().nullable(),
  statusReason: z.string().trim().max(300).optional().nullable(),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const paymentInstrumentListQuerySchema = z.object({
  bankAccountId: uuidSchema.optional(),
  instrumentType: z.enum(PAYMENT_INSTRUMENT_TYPES).optional(),
  status: z.enum(PAYMENT_INSTRUMENT_STATUSES).optional(),
  q: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
  offset: z.coerce.number().int().min(0).optional().default(0)
});

module.exports = {
  BANK_ACCOUNT_TYPES,
  PAYMENT_INSTRUMENT_TYPES,
  PAYMENT_INSTRUMENT_STATUSES,
  createBankAccountSchema,
  updateBankAccountSchema,
  bankAccountListQuerySchema,
  createPaymentInstrumentSchema,
  transitionPaymentInstrumentSchema,
  paymentInstrumentListQuerySchema
};
