'use strict';

const { z } = require('zod');
const { uuidSchema, createListQuerySchema } = require('./apiContracts');

const AUDIT_OUTCOMES = Object.freeze({
  SUCCESS: 'SUCCESS',
  FAILURE: 'FAILURE',
  DENIED: 'DENIED'
});

const AUDIT_ACTOR_TYPES = Object.freeze({
  USER: 'USER',
  SYSTEM_JOB: 'SYSTEM_JOB',
  INTEGRATION_WEBHOOK: 'INTEGRATION_WEBHOOK',
  AI_TOOL: 'AI_TOOL'
});

const auditFilterShape = {
  action: z.string().trim().min(1).max(100).optional(),
  entityType: z.string().trim().min(1).max(100).optional(),
  entityId: uuidSchema.optional(),
  actorUserId: uuidSchema.optional(),
  outcome: z
    .enum([AUDIT_OUTCOMES.SUCCESS, AUDIT_OUTCOMES.FAILURE, AUDIT_OUTCOMES.DENIED])
    .optional(),
  module: z.string().trim().min(1).max(64).optional(),
  correlationId: z.string().trim().min(1).max(128).optional()
};

const auditLogQuerySchema = createListQuerySchema({
  allowedSortFields: ['created_at', 'action', 'entity_type', 'outcome'],
  filtersShape: auditFilterShape,
  maxPageSize: 100
});

const auditLogExportQuerySchema = z.object({
  format: z.enum(['json', 'csv']).default('json'),
  action: z.string().trim().min(1).max(100).optional(),
  entityType: z.string().trim().min(1).max(100).optional(),
  actorUserId: uuidSchema.optional(),
  outcome: z
    .enum([AUDIT_OUTCOMES.SUCCESS, AUDIT_OUTCOMES.FAILURE, AUDIT_OUTCOMES.DENIED])
    .optional(),
  module: z.string().trim().min(1).max(64).optional(),
  from: z.string().trim().optional(),
  to: z.string().trim().optional(),
  limit: z.coerce.number().int().min(1).max(5000).default(1000)
});

const updateAuditRetentionSchema = z.object({
  retentionDays: z.coerce.number().int().min(30).max(3650),
  archiveEnabled: z.boolean().default(true),
  redactIpAddresses: z.boolean().default(false)
});

module.exports = {
  AUDIT_OUTCOMES,
  AUDIT_ACTOR_TYPES,
  auditLogQuerySchema,
  auditLogExportQuerySchema,
  updateAuditRetentionSchema
};
