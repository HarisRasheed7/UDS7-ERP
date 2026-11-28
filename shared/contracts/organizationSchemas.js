'use strict';

const { z } = require('zod');
const { uuidSchema } = require('./apiContracts');

const MEMBERSHIP_STATUSES = Object.freeze({
  INVITED: 'INVITED',
  ACTIVE: 'ACTIVE',
  SUSPENDED: 'SUSPENDED',
  DISABLED: 'DISABLED',
  REMOVED: 'REMOVED',
  EXPIRED: 'EXPIRED'
});

const ORGANIZATION_STATUSES = Object.freeze({
  ACTIVE: 'ACTIVE',
  SUSPENDED: 'SUSPENDED',
  ARCHIVED: 'ARCHIVED'
});

const ORG_CODE_RE = /^[a-z0-9][a-z0-9_-]{1,62}[a-z0-9]?$/;
const ENTITY_CODE_RE = /^[A-Za-z0-9_-]{2,64}$/;
const CURRENCY_CODE_RE = /^[A-Z]{3}$/;

const createOrganizationSchema = z.object({
  code: z
    .string()
    .trim()
    .toLowerCase()
    .regex(ORG_CODE_RE, 'Organization code must be 2-64 lowercase alphanumeric, "_" or "-" chars.'),
  name: z.string().trim().min(2).max(200),
  legalName: z.string().trim().min(2).max(255).optional(),
  defaultCurrency: z.string().trim().toUpperCase().regex(CURRENCY_CODE_RE).default('USD'),
  timezone: z.string().trim().min(2).max(64).default('UTC'),
  locale: z.string().trim().min(2).max(16).default('en-US'),
  fiscalYearStartMonth: z.coerce.number().int().min(1).max(12).default(1),
  fiscalYearStartDay: z.coerce.number().int().min(1).max(31).default(1)
});

const updateOrganizationSettingsSchema = z.object({
  defaultCurrency: z.string().trim().toUpperCase().regex(CURRENCY_CODE_RE).optional(),
  supportedCurrencies: z
    .array(z.string().trim().toUpperCase().regex(CURRENCY_CODE_RE))
    .min(1)
    .max(50)
    .optional(),
  timezone: z.string().trim().min(2).max(64).optional(),
  defaultLanguage: z.string().trim().min(2).max(16).optional(),
  dateFormat: z.string().trim().min(4).max(32).optional(),
  fiscalYearStartMonth: z.coerce.number().int().min(1).max(12).optional(),
  fiscalYearStartDay: z.coerce.number().int().min(1).max(31).optional(),
  multiCompanyEnabled: z.boolean().optional()
});

const switchOrganizationSchema = z.object({
  organizationId: uuidSchema,
  companyId: uuidSchema.optional(),
  branchId: uuidSchema.optional()
});

const createCompanySchema = z.object({
  code: z.string().trim().regex(ENTITY_CODE_RE, 'Invalid company code format.'),
  name: z.string().trim().min(2).max(200),
  legalName: z.string().trim().min(2).max(255).optional(),
  taxRegistrationNumber: z.string().trim().max(100).optional(),
  baseCurrency: z.string().trim().toUpperCase().regex(CURRENCY_CODE_RE).default('USD'),
  timezone: z.string().trim().min(2).max(64).default('UTC'),
  countryCode: z.string().trim().toUpperCase().length(2).optional(),
  isDefault: z.boolean().optional().default(false)
});

const createBranchSchema = z.object({
  companyId: uuidSchema,
  code: z.string().trim().regex(ENTITY_CODE_RE, 'Invalid branch code format.'),
  name: z.string().trim().min(2).max(200),
  branchType: z
    .enum(['HEADQUARTERS', 'OPERATIONAL', 'RETAIL_STORE', 'WAREHOUSE_HUB', 'SERVICE_CENTER'])
    .default('OPERATIONAL'),
  timezone: z.string().trim().min(2).max(64).optional(),
  phone: z.string().trim().max(50).optional(),
  email: z.string().trim().email().max(255).optional(),
  isDefault: z.boolean().optional().default(false)
});

const createDepartmentSchema = z.object({
  companyId: uuidSchema.optional(),
  branchId: uuidSchema.optional(),
  parentDepartmentId: uuidSchema.optional(),
  code: z.string().trim().regex(ENTITY_CODE_RE, 'Invalid department code format.'),
  name: z.string().trim().min(2).max(200)
});

const createLocationSchema = z.object({
  companyId: uuidSchema.optional(),
  branchId: uuidSchema.optional(),
  code: z.string().trim().regex(ENTITY_CODE_RE, 'Invalid location code format.'),
  name: z.string().trim().min(2).max(200),
  locationType: z
    .enum(['OFFICE', 'STORE', 'FACTORY', 'WAREHOUSE', 'SERVICE_CENTER', 'YARD', 'OTHER'])
    .default('OFFICE')
});

const createFiscalYearSchema = z
  .object({
    code: z.string().trim().regex(ENTITY_CODE_RE, 'Invalid fiscal year code.'),
    name: z.string().trim().min(2).max(120),
    startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format.'),
    endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format.'),
    isCurrent: z.boolean().optional().default(false)
  })
  .refine((val) => val.endDate >= val.startDate, {
    path: ['endDate'],
    message: 'Fiscal year endDate must be on or after startDate.'
  });

const upsertMembershipSchema = z.object({
  userId: uuidSchema,
  status: z
    .enum(['INVITED', 'ACTIVE', 'SUSPENDED', 'DISABLED', 'REMOVED', 'EXPIRED'])
    .default('ACTIVE'),
  isOwner: z.boolean().optional().default(false),
  defaultCompanyId: uuidSchema.optional(),
  defaultBranchId: uuidSchema.optional()
});

const orgSearchQuerySchema = z.object({
  q: z.string().trim().min(1).max(120)
});

const orgExportQuerySchema = z.object({
  format: z.enum(['json', 'csv']).default('json')
});

module.exports = {
  MEMBERSHIP_STATUSES,
  ORGANIZATION_STATUSES,
  createOrganizationSchema,
  updateOrganizationSettingsSchema,
  switchOrganizationSchema,
  createCompanySchema,
  createBranchSchema,
  createDepartmentSchema,
  createLocationSchema,
  createFiscalYearSchema,
  upsertMembershipSchema,
  orgSearchQuerySchema,
  orgExportQuerySchema
};
