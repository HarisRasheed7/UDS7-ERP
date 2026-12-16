'use strict';

const { z } = require('zod');
const { parsePositiveDecimalString } = require('./inventorySchemas');

const AR_DISPUTE_REASONS = Object.freeze([
  'PRICING',
  'DAMAGED_GOODS',
  'SHORT_DELIVERY',
  'BILLING_ERROR',
  'TAX_EXEMPTION',
  'OTHER'
]);

const AR_DISPUTE_STATUSES = Object.freeze([
  'OPEN',
  'IN_REVIEW',
  'RESOLVED_COLLECTIBLE',
  'RESOLVED_CREDIT_ISSUED',
  'CLOSED'
]);

const AR_REMINDER_LEVELS = Object.freeze([
  'COURTESY',
  'FIRST_OVERDUE',
  'SECOND_OVERDUE',
  'FINAL_DEMAND',
  'STATEMENT'
]);

const AR_REMINDER_CHANNELS = Object.freeze(['EMAIL', 'IN_APP', 'PHONE', 'LETTER']);
const AR_REMINDER_STATUSES = Object.freeze(['SCHEDULED', 'SENT', 'ACKNOWLEDGED', 'CANCELLED']);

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

const createArDisputeSchema = z.object({
  invoiceId: uuidSchema,
  reasonCode: z.enum(AR_DISPUTE_REASONS),
  disputedAmount: positiveDecimalField,
  dueFollowUpDate: isoDateSchema.optional().nullable(),
  ownerUserId: uuidSchema.optional().nullable(),
  notes: z.string().trim().max(1000).optional().nullable()
});

const updateArDisputeSchema = z.object({
  status: z.enum(AR_DISPUTE_STATUSES),
  dueFollowUpDate: isoDateSchema.optional().nullable(),
  resolutionNotes: z.string().trim().max(1000).optional().nullable(),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const createArReminderSchema = z.object({
  customerId: uuidSchema,
  invoiceId: uuidSchema.optional().nullable(),
  reminderLevel: z.enum(AR_REMINDER_LEVELS),
  channel: z.enum(AR_REMINDER_CHANNELS).optional().default('EMAIL'),
  sentTo: z.string().trim().max(255).optional().nullable(),
  scheduledFor: z.string().datetime().optional().nullable(),
  notes: z.string().trim().max(1000).optional().nullable()
});

const arAgingQuerySchema = z.object({
  customerId: uuidSchema.optional(),
  asOfDate: isoDateSchema.optional()
});

const arStatementQuerySchema = z.object({
  fromDate: isoDateSchema.optional(),
  toDate: isoDateSchema.optional()
});

const arReconciliationQuerySchema = z.object({
  asOfDate: isoDateSchema.optional()
});

const arDisputeListQuerySchema = z.object({
  customerId: uuidSchema.optional(),
  status: z.enum(AR_DISPUTE_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
  offset: z.coerce.number().int().min(0).optional().default(0)
});

const arReminderListQuerySchema = z.object({
  customerId: uuidSchema.optional(),
  status: z.enum(AR_REMINDER_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
  offset: z.coerce.number().int().min(0).optional().default(0)
});

module.exports = {
  AR_DISPUTE_REASONS,
  AR_DISPUTE_STATUSES,
  AR_REMINDER_LEVELS,
  AR_REMINDER_CHANNELS,
  AR_REMINDER_STATUSES,
  createArDisputeSchema,
  updateArDisputeSchema,
  createArReminderSchema,
  arAgingQuerySchema,
  arStatementQuerySchema,
  arReconciliationQuerySchema,
  arDisputeListQuerySchema,
  arReminderListQuerySchema
};
