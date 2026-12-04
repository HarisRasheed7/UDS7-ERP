'use strict';

const { z } = require('zod');

const CONFIG_SCOPES = Object.freeze([
  'PLATFORM',
  'ORGANIZATION',
  'COMPANY',
  'BRANCH',
  'ROLE',
  'USER'
]);

const WRITABLE_CONFIG_SCOPES = Object.freeze(['ORGANIZATION', 'COMPANY', 'BRANCH', 'ROLE', 'USER']);

const CONFIG_VALUE_TYPES = Object.freeze([
  'BOOLEAN',
  'INTEGER',
  'DECIMAL',
  'STRING',
  'ENUM',
  'JSON'
]);

const CONFIG_REVISION_STATUSES = Object.freeze(['ACTIVE', 'SUPERSEDED', 'ROLLED_BACK']);

const MODULE_STATUSES = Object.freeze({
  ENABLED: 'ENABLED',
  DISABLED: 'DISABLED'
});

const NUMBERING_RESET_POLICIES = Object.freeze(['NONE', 'YEARLY', 'MONTHLY']);

const NUMBERING_SCOPES = Object.freeze(['ORGANIZATION', 'COMPANY', 'BRANCH']);

const uuidOptionalNullable = z.string().uuid().nullable().optional();

const upsertConfigEntrySchema = z
  .object({
    configKey: z
      .string()
      .trim()
      .min(3)
      .max(120)
      .regex(/^[a-z0-9_]+(\.[a-z0-9_]+)+$/, 'Config key must use lowercase dot-notation segments.'),
    scopeType: z.enum(WRITABLE_CONFIG_SCOPES).default('ORGANIZATION'),
    scopeId: uuidOptionalNullable,
    value: z.unknown(),
    changeReason: z.string().trim().max(300).nullable().optional(),
    validateOnly: z.boolean().default(false),
    isLocked: z.boolean().optional()
  })
  .superRefine((data, ctx) => {
    if (data.scopeType !== 'ORGANIZATION' && !data.scopeId) {
      ctx.addIssue({
        code: 'custom',
        path: ['scopeId'],
        message: `scopeId UUID is required for scopeType "${data.scopeType}".`
      });
    }
    if (data.scopeType === 'ORGANIZATION' && data.scopeId) {
      ctx.addIssue({
        code: 'custom',
        path: ['scopeId'],
        message: 'ORGANIZATION scope derives scopeId from the active tenant automatically.'
      });
    }
  });

const rollbackConfigEntrySchema = z.object({
  targetRevisionId: z.string().uuid().optional(),
  targetVersionNumber: z.coerce.number().int().min(1).optional(),
  changeReason: z.string().trim().max(300).nullable().optional()
});

const toggleModuleSchema = z.object({
  enabled: z.boolean(),
  cascadePrerequisites: z.boolean().default(false),
  changeReason: z.string().trim().max(300).nullable().optional()
});

const upsertFeatureFlagSchema = z
  .object({
    flagKey: z
      .string()
      .trim()
      .min(3)
      .max(120)
      .regex(
        /^[a-z0-9_]+(\.[a-z0-9_-]+)+$/,
        'Feature flag key must use lowercase dot-notation segments.'
      ),
    name: z.string().trim().min(1).max(140).optional(),
    description: z.string().trim().max(500).nullable().optional(),
    scopeType: z.enum(WRITABLE_CONFIG_SCOPES).default('ORGANIZATION'),
    scopeId: uuidOptionalNullable,
    isEnabled: z.boolean(),
    rolloutPercent: z.coerce.number().int().min(0).max(100).default(100)
  })
  .superRefine((data, ctx) => {
    if (data.scopeType !== 'ORGANIZATION' && !data.scopeId) {
      ctx.addIssue({
        code: 'custom',
        path: ['scopeId'],
        message: `scopeId UUID is required for feature flag scope "${data.scopeType}".`
      });
    }
  });

const upsertNumberingSeriesSchema = z
  .object({
    documentType: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z][A-Z0-9_]{1,40}$/, 'Document type must use uppercase code segments.'),
    scopeType: z.enum(NUMBERING_SCOPES).default('ORGANIZATION'),
    scopeId: uuidOptionalNullable,
    prefix: z
      .string()
      .trim()
      .max(20)
      .regex(/^[A-Za-z0-9/-]*$/, 'Prefix may only contain alphanumerics, slashes, or hyphens.')
      .default(''),
    suffix: z
      .string()
      .trim()
      .max(20)
      .regex(/^[A-Za-z0-9/-]*$/, 'Suffix may only contain alphanumerics, slashes, or hyphens.')
      .default(''),
    paddingLength: z.coerce.number().int().min(2).max(12).default(6),
    nextSequence: z.coerce.number().int().min(1).max(1000000000).default(1),
    includeFiscalYear: z.boolean().default(true),
    resetPolicy: z.enum(NUMBERING_RESET_POLICIES).default('YEARLY')
  })
  .superRefine((data, ctx) => {
    if (data.scopeType !== 'ORGANIZATION' && !data.scopeId) {
      ctx.addIssue({
        code: 'custom',
        path: ['scopeId'],
        message: `scopeId UUID is required for numbering scope "${data.scopeType}".`
      });
    }
  });

const allocateNumberSchema = z.object({
  documentType: z.string().trim().toUpperCase().min(2).max(42),
  companyId: uuidOptionalNullable,
  branchId: uuidOptionalNullable,
  fiscalYear: z.coerce.number().int().min(2000).max(2100).optional()
});

module.exports = {
  CONFIG_SCOPES,
  WRITABLE_CONFIG_SCOPES,
  CONFIG_VALUE_TYPES,
  CONFIG_REVISION_STATUSES,
  MODULE_STATUSES,
  NUMBERING_RESET_POLICIES,
  NUMBERING_SCOPES,
  upsertConfigEntrySchema,
  rollbackConfigEntrySchema,
  toggleModuleSchema,
  upsertFeatureFlagSchema,
  upsertNumberingSeriesSchema,
  allocateNumberSchema
};
