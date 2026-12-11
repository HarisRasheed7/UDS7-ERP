'use strict';

const { z } = require('zod');
const { parsePositiveDecimalString, parseNonNegativeDecimalString } = require('./inventorySchemas');

const POS_REGISTER_STATUSES = Object.freeze(['ACTIVE', 'INACTIVE', 'ARCHIVED']);
const POS_SESSION_STATUSES = Object.freeze(['OPEN', 'CLOSED', 'RECONCILED']);
const POS_CASH_MOVEMENT_TYPES = Object.freeze([
  'PAY_IN',
  'CASH_DROP',
  'SAFE_DROP',
  'PETTY_CASH_OUT'
]);
const POS_CART_STATUSES = Object.freeze(['SUSPENDED', 'COMPLETED', 'ABANDONED']);
const POS_TRANSACTION_TYPES = Object.freeze(['SALE', 'REFUND', 'EXCHANGE']);
const POS_TRANSACTION_STATUSES = Object.freeze([
  'COMPLETED',
  'PARTIALLY_REFUNDED',
  'REFUNDED',
  'VOIDED'
]);
const POS_PAYMENT_METHODS = Object.freeze([
  'CASH',
  'CARD_TERMINAL',
  'MOBILE_WALLET',
  'GIFT_CARD',
  'ON_ACCOUNT',
  'BANK_TRANSFER',
  'OTHER'
]);
const POS_HANDOFF_TYPES = Object.freeze([
  'POS_SALE_JOURNAL',
  'POS_REFUND_JOURNAL',
  'POS_VOID_REVERSAL',
  'POS_SHIFT_SETTLEMENT'
]);

const uuidSchema = z.string().uuid();

const positiveDecimalField = z.union([z.string(), z.number()]).transform((val, ctx) => {
  const parsed = parsePositiveDecimalString(val);
  if (!parsed) {
    ctx.addIssue({
      code: 'custom',
      message: 'Value must be a finite positive decimal with at most 4 decimal places.'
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
      message: 'Value must be a finite non-negative decimal with at most 4 decimal places.'
    });
    return z.NEVER;
  }
  return parsed;
});

const createPosRegisterSchema = z.object({
  companyId: uuidSchema.optional().nullable(),
  branchId: uuidSchema.optional().nullable(),
  locationId: uuidSchema,
  warehouseId: uuidSchema.optional().nullable(),
  registerCode: z.string().trim().min(2).max(48),
  name: z.string().trim().min(2).max(160),
  currencyCode: z.string().trim().length(3).toUpperCase().optional().default('USD'),
  defaultOpeningFloat: nonNegativeDecimalField.optional().default('0'),
  requireCustomer: z.boolean().optional().default(false),
  allowOfflineMode: z.boolean().optional().default(true),
  receiptHeader: z.string().trim().max(1000).optional().nullable(),
  receiptFooter: z.string().trim().max(1000).optional().nullable()
});

const updatePosRegisterSchema = z.object({
  name: z.string().trim().min(2).max(160).optional(),
  defaultOpeningFloat: nonNegativeDecimalField.optional(),
  requireCustomer: z.boolean().optional(),
  allowOfflineMode: z.boolean().optional(),
  receiptHeader: z.string().trim().max(1000).optional().nullable(),
  receiptFooter: z.string().trim().max(1000).optional().nullable(),
  status: z.enum(POS_REGISTER_STATUSES).optional(),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const openPosSessionSchema = z.object({
  registerId: uuidSchema,
  openingFloat: nonNegativeDecimalField.optional(),
  openNotes: z.string().trim().max(1000).optional().nullable()
});

const createPosCashMovementSchema = z.object({
  movementType: z.enum(POS_CASH_MOVEMENT_TYPES),
  amount: positiveDecimalField,
  reason: z.string().trim().min(2).max(500)
});

const closePosSessionSchema = z.object({
  countedCashAmount: nonNegativeDecimalField,
  closeNotes: z.string().trim().max(1000).optional().nullable(),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const reconcilePosSessionSchema = z.object({
  reconciliationNotes: z.string().trim().max(1000).optional().nullable(),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

module.exports = {
  POS_REGISTER_STATUSES,
  POS_SESSION_STATUSES,
  POS_CASH_MOVEMENT_TYPES,
  POS_CART_STATUSES,
  POS_TRANSACTION_TYPES,
  POS_TRANSACTION_STATUSES,
  POS_PAYMENT_METHODS,
  POS_HANDOFF_TYPES,
  createPosRegisterSchema,
  updatePosRegisterSchema,
  openPosSessionSchema,
  createPosCashMovementSchema,
  closePosSessionSchema,
  reconcilePosSessionSchema
};
