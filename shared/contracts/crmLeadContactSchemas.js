'use strict';

const { z } = require('zod');
const { parseNonNegativeDecimalString } = require('./inventorySchemas');

const CRM_LEAD_SOURCES = Object.freeze([
  'INBOUND',
  'OUTBOUND',
  'REFERRAL',
  'WEB',
  'EVENT',
  'PARTNER',
  'OTHER'
]);

const CRM_LEAD_STATUSES = Object.freeze([
  'NEW',
  'CONTACTED',
  'QUALIFIED',
  'DISQUALIFIED',
  'CONVERTED'
]);

const CRM_CONTACT_STATUSES = Object.freeze(['ACTIVE', 'INACTIVE', 'ARCHIVED']);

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

const createCrmLeadSchema = z.object({
  companyId: uuidSchema.optional().nullable(),
  branchId: uuidSchema.optional().nullable(),
  firstName: z.string().trim().max(100).optional().nullable(),
  lastName: z.string().trim().max(100).optional().nullable(),
  fullName: z.string().trim().min(2).max(200),
  companyName: z.string().trim().max(200).optional().nullable(),
  jobTitle: z.string().trim().max(120).optional().nullable(),
  email: z.string().trim().email().max(255).optional().nullable(),
  phone: z.string().trim().max(50).optional().nullable(),
  source: z.enum(CRM_LEAD_SOURCES).optional().default('INBOUND'),
  qualificationScore: z.coerce.number().int().min(0).max(100).optional().default(0),
  estimatedValue: nonNegativeDecimalField.optional().default('0'),
  currencyCode: z.string().trim().length(3).toUpperCase().optional().default('PKR'),
  consentEmail: z.boolean().optional().default(true),
  consentSms: z.boolean().optional().default(false),
  doNotContact: z.boolean().optional().default(false),
  notes: z.string().trim().max(2000).optional().nullable(),
  allowDuplicateWarningBypass: z.boolean().optional().default(false)
});

const updateCrmLeadSchema = z.object({
  firstName: z.string().trim().max(100).optional().nullable(),
  lastName: z.string().trim().max(100).optional().nullable(),
  fullName: z.string().trim().min(2).max(200).optional(),
  companyName: z.string().trim().max(200).optional().nullable(),
  jobTitle: z.string().trim().max(120).optional().nullable(),
  email: z.string().trim().email().max(255).optional().nullable(),
  phone: z.string().trim().max(50).optional().nullable(),
  source: z.enum(CRM_LEAD_SOURCES).optional(),
  status: z.enum(['NEW', 'CONTACTED', 'QUALIFIED', 'DISQUALIFIED']).optional(),
  qualificationScore: z.coerce.number().int().min(0).max(100).optional(),
  estimatedValue: nonNegativeDecimalField.optional(),
  consentEmail: z.boolean().optional(),
  consentSms: z.boolean().optional(),
  doNotContact: z.boolean().optional(),
  disqualifiedReason: z.string().trim().max(500).optional().nullable(),
  notes: z.string().trim().max(2000).optional().nullable(),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const convertCrmLeadSchema = z.object({
  existingCustomerId: uuidSchema.optional().nullable(),
  createCustomerIfMissing: z.boolean().optional().default(true),
  customerCode: z.string().trim().min(2).max(64).optional(),
  customerName: z.string().trim().min(2).max(200).optional(),
  customerType: z
    .enum(['INDIVIDUAL', 'COMPANY', 'ORGANIZATION', 'GROUP'])
    .optional()
    .default('COMPANY'),
  createOpportunity: z.boolean().optional().default(true),
  opportunityTitle: z.string().trim().min(2).max(200).optional(),
  expectedAmount: nonNegativeDecimalField.optional(),
  expectedCloseDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .nullable(),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const createCrmContactSchema = z.object({
  companyId: uuidSchema.optional().nullable(),
  branchId: uuidSchema.optional().nullable(),
  customerId: uuidSchema.optional().nullable(),
  leadId: uuidSchema.optional().nullable(),
  firstName: z.string().trim().max(100).optional().nullable(),
  lastName: z.string().trim().max(100).optional().nullable(),
  fullName: z.string().trim().min(2).max(200),
  jobTitle: z.string().trim().max(120).optional().nullable(),
  email: z.string().trim().email().max(255).optional().nullable(),
  phone: z.string().trim().max(50).optional().nullable(),
  isPrimary: z.boolean().optional().default(false),
  consentEmail: z.boolean().optional().default(true),
  consentSms: z.boolean().optional().default(false),
  doNotContact: z.boolean().optional().default(false),
  consentSource: z.string().trim().max(80).optional().default('DIRECT_CAPTURE'),
  notes: z.string().trim().max(2000).optional().nullable()
});

const updateCrmContactSchema = z.object({
  customerId: uuidSchema.optional().nullable(),
  firstName: z.string().trim().max(100).optional().nullable(),
  lastName: z.string().trim().max(100).optional().nullable(),
  fullName: z.string().trim().min(2).max(200).optional(),
  jobTitle: z.string().trim().max(120).optional().nullable(),
  email: z.string().trim().email().max(255).optional().nullable(),
  phone: z.string().trim().max(50).optional().nullable(),
  isPrimary: z.boolean().optional(),
  consentEmail: z.boolean().optional(),
  consentSms: z.boolean().optional(),
  doNotContact: z.boolean().optional(),
  consentSource: z.string().trim().max(80).optional(),
  status: z.enum(CRM_CONTACT_STATUSES).optional(),
  notes: z.string().trim().max(2000).optional().nullable(),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

module.exports = {
  CRM_LEAD_SOURCES,
  CRM_LEAD_STATUSES,
  CRM_CONTACT_STATUSES,
  createCrmLeadSchema,
  updateCrmLeadSchema,
  convertCrmLeadSchema,
  createCrmContactSchema,
  updateCrmContactSchema
};
