'use strict';

const { z } = require('zod');
const { parsePositiveDecimalString } = require('./inventorySchemas');

const GL_ACCOUNT_TYPES = Object.freeze(['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE']);
const GL_NORMAL_BALANCES = Object.freeze(['DEBIT', 'CREDIT']);
const GL_PERIOD_STATUSES = Object.freeze(['OPEN', 'SOFT_CLOSED', 'LOCKED']);

const uuidSchema = z.string().uuid();

const exchangeRateField = z.union([z.string(), z.number()]).transform((val, ctx) => {
  const s = String(val ?? '').trim();
  if (!/^\d+(?:\.\d{1,8})?$/.test(s) || Number(s) <= 0) {
    ctx.addIssue({
      code: 'custom',
      message: 'Exchange rate must be a positive decimal with up to 8 decimal places.'
    });
    return z.NEVER;
  }
  return s;
});

const createGlAccountSchema = z.object({
  companyId: uuidSchema.optional().nullable(),
  parentAccountId: uuidSchema.optional().nullable(),
  accountCode: z.string().trim().min(2).max(32),
  name: z.string().trim().min(2).max(160),
  accountType: z.enum(GL_ACCOUNT_TYPES),
  normalBalance: z.enum(GL_NORMAL_BALANCES).optional(),
  currencyCode: z.string().trim().length(3).toUpperCase().optional().default('PKR'),
  isControlAccount: z.boolean().optional().default(false),
  allowDirectPosting: z.boolean().optional().default(true),
  description: z.string().trim().max(500).optional().nullable()
});

const updateGlAccountSchema = z.object({
  name: z.string().trim().min(2).max(160).optional(),
  allowDirectPosting: z.boolean().optional(),
  description: z.string().trim().max(500).optional().nullable(),
  status: z.enum(['ACTIVE', 'INACTIVE', 'ARCHIVED']).optional(),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const createGlFiscalPeriodSchema = z.object({
  fiscalYearId: uuidSchema.optional().nullable(),
  periodCode: z.string().trim().min(2).max(32),
  name: z.string().trim().min(2).max(120),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  status: z.enum(GL_PERIOD_STATUSES).optional().default('OPEN')
});

const updateGlPeriodStatusSchema = z.object({
  status: z.enum(GL_PERIOD_STATUSES),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const createGlExchangeRateSchema = z.object({
  fromCurrency: z.string().trim().length(3).toUpperCase(),
  toCurrency: z.string().trim().length(3).toUpperCase(),
  effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  rate: exchangeRateField,
  source: z.string().trim().max(64).optional().default('MANUAL')
});

const createGlPostingRuleSchema = z.object({
  ruleCode: z.string().trim().min(2).max(48),
  name: z.string().trim().min(2).max(160),
  sourceEventType: z.string().trim().min(2).max(64),
  debitAccountId: uuidSchema,
  creditAccountId: uuidSchema,
  taxAccountId: uuidSchema.optional().nullable(),
  description: z.string().trim().max(500).optional().nullable()
});

module.exports = {
  GL_ACCOUNT_TYPES,
  GL_NORMAL_BALANCES,
  GL_PERIOD_STATUSES,
  exchangeRateField,
  parsePositiveDecimalString,
  createGlAccountSchema,
  updateGlAccountSchema,
  createGlFiscalPeriodSchema,
  updateGlPeriodStatusSchema,
  createGlExchangeRateSchema,
  createGlPostingRuleSchema
};
