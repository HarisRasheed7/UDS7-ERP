'use strict';

const { z } = require('zod');
const { toDecimal } = require('../utils/money');

const INVENTORY_TRANSACTION_TYPES = Object.freeze([
  'RECEIPT',
  'ISSUE',
  'TRANSFER',
  'ADJUSTMENT',
  'REVERSAL'
]);

const INVENTORY_TRANSACTION_STATUSES = Object.freeze([
  'DRAFT',
  'PENDING_APPROVAL',
  'POSTED',
  'REJECTED',
  'REVERSED'
]);

const INVENTORY_MOVEMENT_TYPES = Object.freeze([
  'RECEIPT',
  'ISSUE',
  'TRANSFER_OUT',
  'TRANSFER_IN',
  'ADJUSTMENT_IN',
  'ADJUSTMENT_OUT',
  'REVERSAL'
]);

const INVENTORY_RESERVATION_STATUSES = Object.freeze([
  'ACTIVE',
  'PARTIALLY_FULFILLED',
  'FULFILLED',
  'RELEASED',
  'EXPIRED'
]);

const INVENTORY_POLICY_SCOPES = Object.freeze(['ORGANIZATION', 'COMPANY', 'BRANCH', 'LOCATION']);

const INVENTORY_PERIOD_LOCK_STATUSES = Object.freeze(['OPEN', 'SOFT_LOCKED', 'LOCKED']);

const INVENTORY_ADJUSTMENT_DIRECTIONS = Object.freeze(['INCREASE', 'DECREASE']);

function parsePositiveDecimalString(value) {
  try {
    const d = toDecimal(value);
    if (!d.isPositive()) return null;
    if (d.decimalPlaces() > 4) return null;
    return d.toFixed(4);
  } catch {
    return null;
  }
}

function parseNonNegativeDecimalString(value) {
  try {
    const d = toDecimal(value);
    if (d.isNegative()) return null;
    if (d.decimalPlaces() > 4) return null;
    return d.toFixed(4);
  } catch {
    return null;
  }
}

const positiveQuantitySchema = z.union([z.string(), z.number()]).transform((val, ctx) => {
  const parsed = parsePositiveDecimalString(val);
  if (!parsed) {
    ctx.addIssue({
      code: 'custom',
      message: 'Quantity must be a finite positive decimal with at most 4 decimal places.'
    });
    return z.NEVER;
  }
  return parsed;
});

const nonNegativeMoneySchema = z.union([z.string(), z.number()]).transform((val, ctx) => {
  const parsed = parseNonNegativeDecimalString(val);
  if (!parsed) {
    ctx.addIssue({
      code: 'custom',
      message: 'Cost must be a finite non-negative decimal with at most 4 decimal places.'
    });
    return z.NEVER;
  }
  return parsed;
});

const isoDateOnlySchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must follow YYYY-MM-DD format.');

const serialNumbersArraySchema = z.array(z.string().trim().min(1).max(120)).max(500).default([]);

const baseLineFields = {
  productId: z.string().uuid(),
  variantId: z.string().uuid().nullable().optional(),
  uomId: z.string().uuid().nullable().optional(),
  quantity: positiveQuantitySchema,
  batchNumber: z.string().trim().min(1).max(120).nullable().optional(),
  serialNumbers: serialNumbersArraySchema.optional(),
  expiryDate: isoDateOnlySchema.nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional()
};

const createReceiptSchema = z.object({
  destinationLocationId: z.string().uuid(),
  effectiveAt: z.string().datetime().optional(),
  referenceType: z.string().trim().max(64).nullable().optional(),
  referenceId: z.string().uuid().nullable().optional(),
  referenceCode: z.string().trim().max(120).nullable().optional(),
  reasonCode: z.string().trim().max(64).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  idempotencyKey: z.string().trim().min(4).max(160).nullable().optional(),
  lines: z
    .array(
      z.object({
        ...baseLineFields,
        unitCost: nonNegativeMoneySchema.optional()
      })
    )
    .min(1)
    .max(200)
});

const createIssueSchema = z.object({
  sourceLocationId: z.string().uuid(),
  effectiveAt: z.string().datetime().optional(),
  referenceType: z.string().trim().max(64).nullable().optional(),
  referenceId: z.string().uuid().nullable().optional(),
  referenceCode: z.string().trim().max(120).nullable().optional(),
  reasonCode: z.string().trim().max(64).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  idempotencyKey: z.string().trim().min(4).max(160).nullable().optional(),
  lines: z
    .array(
      z.object({
        ...baseLineFields,
        reservationId: z.string().uuid().nullable().optional()
      })
    )
    .min(1)
    .max(200)
});

const createTransferSchema = z
  .object({
    sourceLocationId: z.string().uuid(),
    destinationLocationId: z.string().uuid(),
    effectiveAt: z.string().datetime().optional(),
    referenceType: z.string().trim().max(64).nullable().optional(),
    referenceId: z.string().uuid().nullable().optional(),
    referenceCode: z.string().trim().max(120).nullable().optional(),
    reasonCode: z.string().trim().max(64).nullable().optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
    idempotencyKey: z.string().trim().min(4).max(160).nullable().optional(),
    lines: z.array(z.object(baseLineFields)).min(1).max(200)
  })
  .superRefine((data, ctx) => {
    if (data.sourceLocationId === data.destinationLocationId) {
      ctx.addIssue({
        code: 'custom',
        path: ['destinationLocationId'],
        message: 'Transfer destination location must differ from source location.'
      });
    }
  });

const createAdjustmentSchema = z.object({
  locationId: z.string().uuid(),
  reasonCode: z.string().trim().min(2).max(64),
  effectiveAt: z.string().datetime().optional(),
  submitImmediately: z.boolean().default(true),
  notes: z.string().trim().max(1000).nullable().optional(),
  idempotencyKey: z.string().trim().min(4).max(160).nullable().optional(),
  lines: z
    .array(
      z.object({
        ...baseLineFields,
        direction: z.enum(INVENTORY_ADJUSTMENT_DIRECTIONS),
        unitCost: nonNegativeMoneySchema.optional()
      })
    )
    .min(1)
    .max(200)
});

const decideAdjustmentSchema = z.object({
  action: z.enum(['APPROVE', 'REJECT']),
  reason: z.string().trim().max(500).nullable().optional()
});

const reverseTransactionSchema = z.object({
  reason: z.string().trim().min(3).max(500),
  effectiveAt: z.string().datetime().optional(),
  idempotencyKey: z.string().trim().min(4).max(160).nullable().optional()
});

const createReservationSchema = z.object({
  locationId: z.string().uuid(),
  productId: z.string().uuid(),
  variantId: z.string().uuid().nullable().optional(),
  uomId: z.string().uuid().nullable().optional(),
  quantity: positiveQuantitySchema,
  batchNumber: z.string().trim().min(1).max(120).nullable().optional(),
  referenceType: z.string().trim().max(64).nullable().optional(),
  referenceId: z.string().uuid().nullable().optional(),
  referenceCode: z.string().trim().max(120).nullable().optional(),
  expiresAt: z.string().datetime().nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
  idempotencyKey: z.string().trim().min(4).max(160).nullable().optional()
});

const fulfillReservationSchema = z.object({
  quantity: positiveQuantitySchema.optional(),
  uomId: z.string().uuid().nullable().optional(),
  effectiveAt: z.string().datetime().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
  idempotencyKey: z.string().trim().min(4).max(160).nullable().optional()
});

const releaseReservationSchema = z.object({
  quantity: positiveQuantitySchema.optional(),
  uomId: z.string().uuid().nullable().optional(),
  reason: z.string().trim().max(500).nullable().optional()
});

const upsertInventoryPolicySchema = z
  .object({
    scopeType: z.enum(INVENTORY_POLICY_SCOPES).default('ORGANIZATION'),
    scopeId: z.string().uuid().nullable().optional(),
    allowNegativeStock: z.boolean().default(false),
    allowBackdating: z.boolean().default(true),
    maxBackdateDays: z.coerce.number().int().min(0).max(3650).nullable().optional(),
    allowFuturePosting: z.boolean().default(false),
    requireAdjustmentApproval: z.boolean().default(true),
    strictPeriodLock: z.boolean().default(true),
    defaultAllowFractional: z.boolean().default(true)
  })
  .superRefine((data, ctx) => {
    if (data.scopeType !== 'ORGANIZATION' && !data.scopeId) {
      ctx.addIssue({
        code: 'custom',
        path: ['scopeId'],
        message: `scopeId is required when scopeType is ${data.scopeType}.`
      });
    }
    if (data.scopeType === 'ORGANIZATION' && data.scopeId) {
      ctx.addIssue({
        code: 'custom',
        path: ['scopeId'],
        message: 'scopeId must be omitted for ORGANIZATION scopeType.'
      });
    }
  });

const createInventoryPeriodLockSchema = z
  .object({
    scopeType: z.enum(INVENTORY_POLICY_SCOPES).default('ORGANIZATION'),
    scopeId: z.string().uuid().nullable().optional(),
    periodName: z.string().trim().min(2).max(120),
    startDate: isoDateOnlySchema,
    endDate: isoDateOnlySchema,
    lockStatus: z.enum(INVENTORY_PERIOD_LOCK_STATUSES).default('LOCKED'),
    allowReversalIntoLocked: z.boolean().default(false),
    reason: z.string().trim().max(500).nullable().optional()
  })
  .superRefine((data, ctx) => {
    if (data.endDate < data.startDate) {
      ctx.addIssue({
        code: 'custom',
        path: ['endDate'],
        message: 'endDate must be on or after startDate.'
      });
    }
    if (data.scopeType !== 'ORGANIZATION' && !data.scopeId) {
      ctx.addIssue({
        code: 'custom',
        path: ['scopeId'],
        message: `scopeId is required when scopeType is ${data.scopeType}.`
      });
    }
  });

const updatePeriodLockStatusSchema = z.object({
  lockStatus: z.enum(INVENTORY_PERIOD_LOCK_STATUSES),
  allowReversalIntoLocked: z.boolean().optional(),
  reason: z.string().trim().max(500).nullable().optional()
});

const inventoryBalanceQuerySchema = z.object({
  productId: z.string().uuid().optional(),
  locationId: z.string().uuid().optional(),
  variantId: z.string().uuid().optional(),
  search: z.string().trim().max(120).optional(),
  includeZero: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .transform((v) => v === true || v === 'true')
    .default(true),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25)
});

const inventoryMovementQuerySchema = z.object({
  productId: z.string().uuid().optional(),
  locationId: z.string().uuid().optional(),
  transactionId: z.string().uuid().optional(),
  movementType: z.enum(INVENTORY_MOVEMENT_TYPES).optional(),
  dateFrom: isoDateOnlySchema.optional(),
  dateTo: isoDateOnlySchema.optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25)
});

const inventoryTransactionQuerySchema = z.object({
  transactionType: z.enum(INVENTORY_TRANSACTION_TYPES).optional(),
  status: z.enum(INVENTORY_TRANSACTION_STATUSES).optional(),
  locationId: z.string().uuid().optional(),
  search: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25)
});

const inventoryReservationQuerySchema = z.object({
  status: z.enum(INVENTORY_RESERVATION_STATUSES).optional(),
  locationId: z.string().uuid().optional(),
  productId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25)
});

const runReconciliationSchema = z.object({
  repairBalances: z.boolean().default(false)
});

module.exports = {
  INVENTORY_TRANSACTION_TYPES,
  INVENTORY_TRANSACTION_STATUSES,
  INVENTORY_MOVEMENT_TYPES,
  INVENTORY_RESERVATION_STATUSES,
  INVENTORY_POLICY_SCOPES,
  INVENTORY_PERIOD_LOCK_STATUSES,
  INVENTORY_ADJUSTMENT_DIRECTIONS,
  parsePositiveDecimalString,
  parseNonNegativeDecimalString,
  createReceiptSchema,
  createIssueSchema,
  createTransferSchema,
  createAdjustmentSchema,
  decideAdjustmentSchema,
  reverseTransactionSchema,
  createReservationSchema,
  fulfillReservationSchema,
  releaseReservationSchema,
  upsertInventoryPolicySchema,
  createInventoryPeriodLockSchema,
  updatePeriodLockStatusSchema,
  inventoryBalanceQuerySchema,
  inventoryMovementQuerySchema,
  inventoryTransactionQuerySchema,
  inventoryReservationQuerySchema,
  runReconciliationSchema
};
