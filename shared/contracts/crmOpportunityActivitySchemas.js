'use strict';

const { z } = require('zod');
const { parseNonNegativeDecimalString, parsePositiveDecimalString } = require('./inventorySchemas');

const CRM_OPPORTUNITY_STAGES = Object.freeze([
  'QUALIFICATION',
  'PROPOSAL',
  'NEGOTIATION',
  'WON',
  'LOST'
]);

const CRM_OPPORTUNITY_STATUSES = Object.freeze(['OPEN', 'WON', 'LOST']);

const CRM_ACTIVITY_TYPES = Object.freeze(['CALL', 'MEETING', 'EMAIL', 'FOLLOW_UP', 'TASK', 'NOTE']);

const CRM_ACTIVITY_STATUSES = Object.freeze(['PLANNED', 'COMPLETED', 'CANCELLED']);
const CRM_SEGMENT_TYPES = Object.freeze(['STATIC', 'DYNAMIC', 'CAMPAIGN']);

const uuidSchema = z.string().uuid();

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

const percentageDecimalField = z.union([z.string(), z.number()]).transform((val, ctx) => {
  const parsed = parseNonNegativeDecimalString(val);
  if (parsed === null || Number(parsed) > 100) {
    ctx.addIssue({
      code: 'custom',
      message: 'Probability percentage must be between 0 and 100.'
    });
    return z.NEVER;
  }
  return parsed;
});

const createCrmOpportunitySchema = z.object({
  companyId: uuidSchema.optional().nullable(),
  branchId: uuidSchema.optional().nullable(),
  title: z.string().trim().min(2).max(200),
  customerId: uuidSchema,
  primaryContactId: uuidSchema.optional().nullable(),
  sourceLeadId: uuidSchema.optional().nullable(),
  stage: z.enum(CRM_OPPORTUNITY_STAGES).optional().default('QUALIFICATION'),
  probabilityPct: percentageDecimalField.optional(),
  expectedAmount: nonNegativeDecimalField.optional().default('0'),
  currencyCode: z.string().trim().length(3).toUpperCase().optional().default('PKR'),
  expectedCloseDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .nullable(),
  notes: z.string().trim().max(2000).optional().nullable()
});

const updateCrmOpportunitySchema = z.object({
  title: z.string().trim().min(2).max(200).optional(),
  primaryContactId: uuidSchema.optional().nullable(),
  stage: z.enum(CRM_OPPORTUNITY_STAGES).optional(),
  probabilityPct: percentageDecimalField.optional(),
  expectedAmount: nonNegativeDecimalField.optional(),
  expectedCloseDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .nullable(),
  lossReason: z.string().trim().max(500).optional().nullable(),
  notes: z.string().trim().max(2000).optional().nullable(),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const assignCrmOwnerSchema = z.object({
  ownerUserId: uuidSchema,
  reason: z.string().trim().min(2).max(500).optional().default('Territory/account reassignment'),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const convertOpportunityToQuotationSchema = z.object({
  sourceWarehouseId: uuidSchema.optional().nullable(),
  sourceLocationId: uuidSchema.optional().nullable(),
  validUntilDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .nullable(),
  notes: z.string().trim().max(1000).optional().nullable(),
  lines: z
    .array(
      z.object({
        productId: uuidSchema,
        variantId: uuidSchema.optional().nullable(),
        uomId: uuidSchema,
        quantity: positiveDecimalField,
        unitPrice: nonNegativeDecimalField.optional(),
        discountPct: percentageDecimalField.optional().default('0'),
        description: z.string().trim().max(500).optional().nullable()
      })
    )
    .min(1)
});

const createCrmActivitySchema = z.object({
  activityType: z.enum(CRM_ACTIVITY_TYPES),
  subject: z.string().trim().min(2).max(200),
  description: z.string().trim().max(2000).optional().nullable(),
  leadId: uuidSchema.optional().nullable(),
  customerId: uuidSchema.optional().nullable(),
  contactId: uuidSchema.optional().nullable(),
  opportunityId: uuidSchema.optional().nullable(),
  dueAt: z.string().datetime().optional().nullable(),
  outcome: z.string().trim().max(500).optional().nullable(),
  status: z.enum(CRM_ACTIVITY_STATUSES).optional().default('PLANNED')
});

const completeCrmActivitySchema = z.object({
  status: z.enum(['COMPLETED', 'CANCELLED']).optional().default('COMPLETED'),
  outcome: z.string().trim().max(500).optional().nullable(),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const createCrmSegmentSchema = z.object({
  segmentCode: z.string().trim().min(2).max(48),
  name: z.string().trim().min(2).max(160),
  segmentType: z.enum(CRM_SEGMENT_TYPES).optional().default('STATIC'),
  criteriaJson: z.record(z.string(), z.unknown()).optional().default({}),
  description: z.string().trim().max(1000).optional().nullable()
});

const addCrmSegmentMemberSchema = z.object({
  customerId: uuidSchema.optional().nullable(),
  leadId: uuidSchema.optional().nullable(),
  contactId: uuidSchema.optional().nullable()
});

const crmListQuerySchema = z.object({
  status: z.string().trim().max(32).optional(),
  stage: z.enum(CRM_OPPORTUNITY_STAGES).optional(),
  ownerUserId: uuidSchema.optional(),
  customerId: uuidSchema.optional(),
  leadId: uuidSchema.optional(),
  opportunityId: uuidSchema.optional(),
  q: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
  offset: z.coerce.number().int().min(0).optional().default(0)
});

module.exports = {
  CRM_OPPORTUNITY_STAGES,
  CRM_OPPORTUNITY_STATUSES,
  CRM_ACTIVITY_TYPES,
  CRM_ACTIVITY_STATUSES,
  CRM_SEGMENT_TYPES,
  createCrmOpportunitySchema,
  updateCrmOpportunitySchema,
  assignCrmOwnerSchema,
  convertOpportunityToQuotationSchema,
  createCrmActivitySchema,
  completeCrmActivitySchema,
  createCrmSegmentSchema,
  addCrmSegmentMemberSchema,
  crmListQuerySchema
};
