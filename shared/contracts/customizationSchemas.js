'use strict';

const { z } = require('zod');

const CUSTOM_FIELD_ENTITY_TYPES = Object.freeze([
  'PRODUCT',
  'CUSTOMER',
  'SUPPLIER',
  'DOCUMENT',
  'COMPANY',
  'BRANCH',
  'SALES_ORDER',
  'PURCHASE_ORDER',
  'INVOICE',
  'EMPLOYEE',
  'ASSET',
  'PROJECT',
  'TICKET'
]);

const CUSTOM_FIELD_TYPES = Object.freeze([
  'TEXT',
  'LONG_TEXT',
  'INTEGER',
  'DECIMAL',
  'BOOLEAN',
  'DATE',
  'DATETIME',
  'CURRENCY',
  'PERCENTAGE',
  'EMAIL',
  'PHONE',
  'URL',
  'SELECT',
  'MULTI_SELECT',
  'LOOKUP',
  'FORMULA'
]);

const CUSTOM_FIELD_STATUSES = Object.freeze({
  ACTIVE: 'ACTIVE',
  DISABLED: 'DISABLED',
  ARCHIVED: 'ARCHIVED'
});

const FORM_LAYOUT_MODES = Object.freeze([
  'SINGLE_COLUMN',
  'TWO_COLUMN',
  'TABS',
  'ACCORDION',
  'STEPS'
]);

const fieldOptionSchema = z.object({
  value: z.string().trim().min(1).max(80),
  label: z.string().trim().min(1).max(140)
});

const validationRulesSchema = z
  .object({
    min: z.coerce.number().optional(),
    max: z.coerce.number().optional(),
    minLength: z.coerce.number().int().min(0).max(10000).optional(),
    maxLength: z.coerce.number().int().min(1).max(20000).optional(),
    pattern: z.string().max(240).optional(),
    decimalPlaces: z.coerce.number().int().min(0).max(6).optional(),
    minDate: z.string().max(40).optional(),
    maxDate: z.string().max(40).optional(),
    lookupEntityType: z.enum(CUSTOM_FIELD_ENTITY_TYPES).optional()
  })
  .default({});

const createCustomFieldSchema = z.object({
  entityType: z.enum(CUSTOM_FIELD_ENTITY_TYPES),
  fieldKey: z
    .string()
    .trim()
    .toLowerCase()
    .regex(
      /^[a-z][a-z0-9_]{1,60}$/,
      'Field key must start with a letter and use lowercase alphanumeric/underscore characters.'
    ),
  label: z.string().trim().min(1, 'Display label is required.').max(140),
  description: z.string().trim().max(500).nullable().optional(),
  helpText: z.string().trim().max(300).nullable().optional(),
  fieldType: z.enum(CUSTOM_FIELD_TYPES),
  isRequired: z.boolean().default(false),
  isSearchable: z.boolean().default(true),
  isExportable: z.boolean().default(true),
  defaultValue: z.unknown().optional(),
  options: z.array(fieldOptionSchema).max(200).default([]),
  validationRules: validationRulesSchema,
  formulaExpression: z.string().trim().max(500).nullable().optional(),
  viewPermission: z
    .string()
    .trim()
    .regex(/^[a-z0-9_]+\.[a-z0-9_]+\.[a-z0-9_]+$/)
    .nullable()
    .optional(),
  editPermission: z
    .string()
    .trim()
    .regex(/^[a-z0-9_]+\.[a-z0-9_]+\.[a-z0-9_]+$/)
    .nullable()
    .optional(),
  visibleScopes: z
    .object({
      companyIds: z.array(z.string().uuid()).optional(),
      branchIds: z.array(z.string().uuid()).optional(),
      visibleWhenField: z.string().trim().max(64).optional(),
      visibleWhenEquals: z.unknown().optional()
    })
    .default({}),
  editableStatuses: z.array(z.string().trim().max(40)).default([]),
  sectionName: z.string().trim().min(1).max(100).default('Additional Information'),
  sortOrder: z.coerce.number().int().min(0).max(10000).default(100)
});

const updateCustomFieldSchema = z
  .object({
    label: z.string().trim().min(1).max(140).optional(),
    description: z.string().trim().max(500).nullable().optional(),
    helpText: z.string().trim().max(300).nullable().optional(),
    fieldType: z.enum(CUSTOM_FIELD_TYPES).optional(),
    isRequired: z.boolean().optional(),
    isSearchable: z.boolean().optional(),
    isExportable: z.boolean().optional(),
    defaultValue: z.unknown().optional(),
    options: z.array(fieldOptionSchema).max(200).optional(),
    validationRules: validationRulesSchema.optional(),
    formulaExpression: z.string().trim().max(500).nullable().optional(),
    viewPermission: z
      .string()
      .trim()
      .regex(/^[a-z0-9_]+\.[a-z0-9_]+\.[a-z0-9_]+$/)
      .nullable()
      .optional(),
    editPermission: z
      .string()
      .trim()
      .regex(/^[a-z0-9_]+\.[a-z0-9_]+\.[a-z0-9_]+$/)
      .nullable()
      .optional(),
    visibleScopes: z
      .object({
        companyIds: z.array(z.string().uuid()).optional(),
        branchIds: z.array(z.string().uuid()).optional(),
        visibleWhenField: z.string().trim().max(64).optional(),
        visibleWhenEquals: z.unknown().optional()
      })
      .optional(),
    editableStatuses: z.array(z.string().trim().max(40)).optional(),
    sectionName: z.string().trim().min(1).max(100).optional(),
    sortOrder: z.coerce.number().int().min(0).max(10000).optional(),
    status: z.enum(['ACTIVE', 'DISABLED', 'ARCHIVED']).optional()
  })
  .refine((payload) => Object.keys(payload).length > 0, {
    message: 'At least one field definition property must be updated.'
  });

const formSectionSchema = z.object({
  key: z.string().trim().min(1).max(80),
  title: z.string().trim().min(1).max(140),
  description: z.string().trim().max(300).nullable().optional(),
  columns: z.coerce.number().int().min(1).max(3).default(2),
  collapsible: z.boolean().default(false),
  defaultCollapsed: z.boolean().default(false),
  fieldKeys: z.array(z.string().trim().min(1).max(64)).max(100).default([])
});

const upsertFormLayoutSchema = z.object({
  entityType: z.enum(CUSTOM_FIELD_ENTITY_TYPES),
  formKey: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z][a-z0-9_]{1,60}$/)
    .default('default_form'),
  name: z.string().trim().min(1).max(140),
  layoutMode: z.enum(FORM_LAYOUT_MODES).default('TWO_COLUMN'),
  sections: z.array(formSectionSchema).min(1).max(20),
  changeNote: z.string().trim().max(300).nullable().optional()
});

const upsertEntityCustomValuesSchema = z.object({
  values: z.record(z.string().trim().min(1).max(64), z.unknown()),
  entityStatus: z.string().trim().max(40).optional(),
  validateRequired: z.boolean().default(true)
});

module.exports = {
  CUSTOM_FIELD_ENTITY_TYPES,
  CUSTOM_FIELD_TYPES,
  CUSTOM_FIELD_STATUSES,
  FORM_LAYOUT_MODES,
  createCustomFieldSchema,
  updateCustomFieldSchema,
  upsertFormLayoutSchema,
  upsertEntityCustomValuesSchema
};
