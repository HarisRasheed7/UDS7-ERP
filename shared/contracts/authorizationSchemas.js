'use strict';

const { z } = require('zod');
const { uuidSchema } = require('./apiContracts');
const {
  PERMISSION_CODE_RE,
  PERMISSION_SCOPES,
  PERMISSION_EFFECTS
} = require('../constants/permissions');

const permissionCodeSchema = z
  .string()
  .trim()
  .regex(
    PERMISSION_CODE_RE,
    'Permission code must match dot-notation <module>.<resource>.<action>.'
  );

const roleGrantSchema = z.object({
  code: permissionCodeSchema,
  effect: z
    .enum([PERMISSION_EFFECTS.ALLOW, PERMISSION_EFFECTS.DENY])
    .default(PERMISSION_EFFECTS.ALLOW)
});

const createRoleSchema = z.object({
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(
      /^[A-Z][A-Z0-9_]{1,62}$/,
      'Role code must be 2-63 uppercase alphanumeric/underscore chars.'
    ),
  name: z.string().trim().min(2).max(100),
  description: z.string().trim().max(500).optional(),
  parentRoleId: uuidSchema.optional(),
  grants: z.array(roleGrantSchema).max(200).default([])
});

const updateRolePermissionsSchema = z.object({
  grants: z.array(roleGrantSchema).min(0).max(200)
});

const ENTITY_SCOPED_TYPES = new Set([
  PERMISSION_SCOPES.COMPANY,
  PERMISSION_SCOPES.BRANCH,
  PERMISSION_SCOPES.DEPARTMENT,
  PERMISSION_SCOPES.WAREHOUSE,
  PERMISSION_SCOPES.LOCATION
]);

const assignUserRoleSchema = z
  .object({
    roleId: uuidSchema,
    scopeType: z.enum(Object.values(PERMISSION_SCOPES)).default(PERMISSION_SCOPES.ORGANIZATION),
    scopeId: uuidSchema.optional(),
    effectiveFrom: z.string().datetime().optional(),
    effectiveUntil: z.string().datetime().optional()
  })
  .superRefine((val, ctx) => {
    if (ENTITY_SCOPED_TYPES.has(val.scopeType) && !val.scopeId) {
      ctx.addIssue({
        code: 'custom',
        path: ['scopeId'],
        message: `scopeId is required when scopeType is "${val.scopeType}".`
      });
    }
    if (!ENTITY_SCOPED_TYPES.has(val.scopeType) && val.scopeId) {
      ctx.addIssue({
        code: 'custom',
        path: ['scopeId'],
        message: `scopeId must not be set when scopeType is "${val.scopeType}".`
      });
    }
    if (
      val.effectiveFrom &&
      val.effectiveUntil &&
      new Date(val.effectiveUntil).getTime() <= new Date(val.effectiveFrom).getTime()
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['effectiveUntil'],
        message: 'effectiveUntil must be strictly after effectiveFrom.'
      });
    }
  });

const permissionCheckSchema = z.object({
  permissionCode: permissionCodeSchema,
  scope: z
    .object({
      companyId: uuidSchema.optional(),
      branchId: uuidSchema.optional(),
      departmentId: uuidSchema.optional(),
      warehouseId: uuidSchema.optional(),
      locationId: uuidSchema.optional(),
      ownerUserId: uuidSchema.optional()
    })
    .optional(),
  recordContext: z
    .object({
      createdByUserId: uuidSchema.optional(),
      enforceSodConflictCheck: z.boolean().optional()
    })
    .optional()
});

const userRoleParamsSchema = z.object({
  userId: uuidSchema
});

const userRoleAssignmentParamsSchema = z.object({
  userId: uuidSchema,
  assignmentId: uuidSchema
});

module.exports = {
  permissionCodeSchema,
  roleGrantSchema,
  createRoleSchema,
  updateRolePermissionsSchema,
  assignUserRoleSchema,
  permissionCheckSchema,
  userRoleParamsSchema,
  userRoleAssignmentParamsSchema
};
