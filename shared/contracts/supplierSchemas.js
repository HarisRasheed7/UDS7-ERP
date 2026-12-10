'use strict';

const { z } = require('zod');
const { parsePositiveDecimalString, parseNonNegativeDecimalString } = require('./inventorySchemas');

const SUPPLIER_ONBOARDING_STATUSES = Object.freeze([
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'REJECTED',
  'SUSPENDED'
]);

const SUPPLIER_RISK_TIERS = Object.freeze(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']);

const SUPPLIER_DOC_TYPES = Object.freeze([
  'TAX_CERT',
  'W9_W8',
  'INSURANCE',
  'ISO_CERT',
  'BANK_LETTER',
  'CONTRACT_SLA',
  'OTHER'
]);

const SUPPLIER_DOC_VERIFICATION_STATUSES = Object.freeze([
  'PENDING',
  'VERIFIED',
  'REJECTED',
  'EXPIRED'
]);

const nonNegativeMoneyField = z.union([z.string(), z.number()]).transform((val, ctx) => {
  const parsed = parseNonNegativeDecimalString(val);
  if (parsed === null) {
    ctx.addIssue({
      code: 'custom',
      message: 'Amount must be a finite non-negative decimal with at most 4 decimal places.'
    });
    return z.NEVER;
  }
  return parsed;
});

const positiveQtyField = z.union([z.string(), z.number()]).transform((val, ctx) => {
  const parsed = parsePositiveDecimalString(val);
  if (!parsed) {
    ctx.addIssue({
      code: 'custom',
      message: 'Quantity must be a positive decimal with at most 4 decimal places.'
    });
    return z.NEVER;
  }
  return parsed;
});

const scoreField = z.coerce
  .number()
  .min(0)
  .max(100)
  .transform((n) => n.toFixed(2));

const isoDateField = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must use YYYY-MM-DD format.');

const upsertSupplierGovernanceSchema = z.object({
  riskTier: z.enum(SUPPLIER_RISK_TIERS).optional(),
  creditLimit: nonNegativeMoneyField.optional(),
  creditHold: z.boolean().optional(),
  holdReason: z.string().trim().max(500).nullable().optional(),
  bankName: z.string().trim().max(160).nullable().optional(),
  bankAccountName: z.string().trim().max(160).nullable().optional(),
  bankAccountNumber: z.string().trim().max(80).nullable().optional(),
  bankRoutingCode: z.string().trim().max(64).nullable().optional(),
  iban: z.string().trim().max(64).nullable().optional(),
  swiftCode: z.string().trim().max(32).nullable().optional(),
  withholdingTaxRatePct: z
    .union([z.string(), z.number()])
    .transform((val, ctx) => {
      const n = Number(val);
      if (!Number.isFinite(n) || n < 0 || n > 100) {
        ctx.addIssue({
          code: 'custom',
          message: 'Withholding tax rate must be between 0 and 100.'
        });
        return z.NEVER;
      }
      return n.toFixed(4);
    })
    .optional(),
  taxExempt: z.boolean().optional()
});

const supplierApprovalDecisionSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT', 'SUSPEND', 'REACTIVATE']),
  reason: z.string().trim().max(500).nullable().optional()
});

const duplicateSupplierCheckSchema = z.object({
  excludeSupplierId: z.string().uuid().optional(),
  supplierCode: z.string().trim().max(64).optional(),
  name: z.string().trim().max(200).optional(),
  taxNumber: z.string().trim().max(100).optional(),
  email: z.string().trim().max(255).optional(),
  iban: z.string().trim().max(64).optional(),
  bankAccountNumber: z.string().trim().max(80).optional(),
  bankRoutingCode: z.string().trim().max(64).optional()
});

const attachSupplierContactSchema = z.object({
  fullName: z.string().trim().min(2).max(160),
  email: z.string().trim().email().max(255).nullable().optional(),
  phone: z.string().trim().max(50).nullable().optional(),
  jobTitle: z.string().trim().max(120).nullable().optional(),
  roleLabel: z.string().trim().max(64).default('COMMERCIAL'),
  isPrimary: z.boolean().default(false)
});

const attachSupplierAddressSchema = z.object({
  label: z.string().trim().min(2).max(120),
  addressType: z
    .enum(['BILLING', 'SHIPPING', 'OFFICE', 'HOME', 'WAREHOUSE', 'BRANCH', 'DELIVERY'])
    .default('OFFICE'),
  line1: z.string().trim().min(2).max(200),
  line2: z.string().trim().max(200).nullable().optional(),
  city: z.string().trim().min(1).max(120),
  stateProvince: z.string().trim().max(120).nullable().optional(),
  postalCode: z.string().trim().max(40).nullable().optional(),
  countryCode: z.string().trim().length(2).toUpperCase().default('US'),
  isDefaultBilling: z.boolean().default(false),
  isDefaultShipping: z.boolean().default(false)
});

const upsertSupplierCatalogItemSchema = z.object({
  productId: z.string().uuid(),
  variantId: z.string().uuid().nullable().optional(),
  uomId: z.string().uuid().nullable().optional(),
  supplierSku: z.string().trim().max(120).nullable().optional(),
  agreedUnitPrice: nonNegativeMoneyField,
  currencyCode: z.string().trim().length(3).toUpperCase().default('USD'),
  minOrderQty: positiveQtyField.default('1.0000'),
  contractLeadTimeDays: z.coerce.number().int().min(0).max(3650).default(0),
  isPreferred: z.boolean().default(false),
  effectiveFrom: isoDateField.nullable().optional(),
  effectiveTo: isoDateField.nullable().optional(),
  status: z.enum(['ACTIVE', 'INACTIVE', 'ARCHIVED']).default('ACTIVE'),
  notes: z.string().trim().max(500).nullable().optional()
});

const addSupplierComplianceDocSchema = z.object({
  documentId: z.string().uuid().nullable().optional(),
  docType: z.enum(SUPPLIER_DOC_TYPES),
  title: z.string().trim().min(2).max(200),
  referenceNumber: z.string().trim().max(120).nullable().optional(),
  issueDate: isoDateField.nullable().optional(),
  expiryDate: isoDateField.nullable().optional(),
  verificationStatus: z.enum(SUPPLIER_DOC_VERIFICATION_STATUSES).default('PENDING'),
  notes: z.string().trim().max(1000).nullable().optional()
});

const verifySupplierComplianceDocSchema = z.object({
  verificationStatus: z.enum(SUPPLIER_DOC_VERIFICATION_STATUSES),
  notes: z.string().trim().max(500).nullable().optional()
});

const createSupplierPerformanceReviewSchema = z.object({
  reviewPeriod: z.string().trim().min(2).max(32),
  onTimeScore: scoreField,
  qualityScore: scoreField,
  costScore: scoreField,
  responsivenessScore: scoreField,
  reviewNotes: z.string().trim().max(1500).nullable().optional()
});

const supplierListQuerySchema = z.object({
  onboardingStatus: z.enum(SUPPLIER_ONBOARDING_STATUSES).optional(),
  creditHold: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  status: z.enum(['ACTIVE', 'INACTIVE', 'ARCHIVED']).optional(),
  q: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).max(500).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25)
});

module.exports = {
  SUPPLIER_ONBOARDING_STATUSES,
  SUPPLIER_RISK_TIERS,
  SUPPLIER_DOC_TYPES,
  SUPPLIER_DOC_VERIFICATION_STATUSES,
  upsertSupplierGovernanceSchema,
  supplierApprovalDecisionSchema,
  duplicateSupplierCheckSchema,
  attachSupplierContactSchema,
  attachSupplierAddressSchema,
  upsertSupplierCatalogItemSchema,
  addSupplierComplianceDocSchema,
  verifySupplierComplianceDocSchema,
  createSupplierPerformanceReviewSchema,
  supplierListQuerySchema
};
