'use strict';

const { z } = require('zod');

const NOTIFICATION_CHANNELS = Object.freeze(['IN_APP', 'EMAIL', 'PUSH', 'SMS', 'WEBHOOK']);

const NOTIFICATION_CATEGORIES = Object.freeze([
  'APPROVALS',
  'TASKS',
  'ALERTS',
  'SECURITY',
  'FINANCE',
  'INVENTORY',
  'SYSTEM',
  'MENTIONS'
]);

const NOTIFICATION_SEVERITIES = Object.freeze(['INFO', 'WARNING', 'ERROR', 'CRITICAL']);

const NOTIFICATION_PRIORITIES = Object.freeze([
  'BACKGROUND',
  'LOW',
  'NORMAL',
  'HIGH',
  'URGENT',
  'CRITICAL'
]);

const NOTIFICATION_SENSITIVITY_LEVELS = Object.freeze(['NORMAL', 'SENSITIVE', 'HIGH']);

const NOTIFICATION_DELIVERY_STATUSES = Object.freeze({
  QUEUED: 'QUEUED',
  SENDING: 'SENDING',
  SENT: 'SENT',
  DELIVERED: 'DELIVERED',
  FAILED: 'FAILED',
  BOUNCED: 'BOUNCED',
  DEAD_LETTER: 'DEAD_LETTER',
  SKIPPED_UNCONFIGURED: 'SKIPPED_UNCONFIGURED',
  SUPPRESSED_BY_PREFERENCE: 'SUPPRESSED_BY_PREFERENCE',
  DELAYED_QUIET_HOURS: 'DELAYED_QUIET_HOURS'
});

const createNotificationTemplateSchema = z.object({
  templateKey: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z][a-z0-9_.-]{1,70}$/),
  name: z.string().trim().min(2).max(160),
  category: z.enum(NOTIFICATION_CATEGORIES).default('SYSTEM'),
  eventType: z.string().trim().min(2).max(120),
  channel: z.enum(NOTIFICATION_CHANNELS).default('IN_APP'),
  language: z.string().trim().toLowerCase().min(2).max(16).default('en'),
  subjectTemplate: z.string().trim().max(300).nullable().optional(),
  titleTemplate: z.string().trim().min(1).max(240),
  bodyTemplate: z.string().trim().min(1).max(4000),
  actionPathTemplate: z.string().trim().max(300).nullable().optional(),
  requiredPermission: z.string().trim().max(120).nullable().optional(),
  sensitivityLevel: z.enum(NOTIFICATION_SENSITIVITY_LEVELS).default('NORMAL'),
  isMandatory: z.boolean().default(false)
});

const createNotificationRuleSchema = z.object({
  ruleKey: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z][a-z0-9_.-]{1,70}$/),
  name: z.string().trim().min(2).max(160),
  eventType: z.string().trim().min(2).max(120),
  templateKey: z.string().trim().toLowerCase().min(2).max(80),
  category: z.enum(NOTIFICATION_CATEGORIES).default('SYSTEM'),
  severity: z.enum(NOTIFICATION_SEVERITIES).default('INFO'),
  priority: z.enum(NOTIFICATION_PRIORITIES).default('NORMAL'),
  channels: z.array(z.enum(NOTIFICATION_CHANNELS)).min(1).default(['IN_APP']),
  recipientStrategy: z.enum(['EXPLICIT_USERS', 'ROLE', 'ACTOR', 'ADMINS']).default('ROLE'),
  recipientRoles: z.array(z.string().trim().max(80)).default([]),
  requiredPermission: z.string().trim().max(120).nullable().optional(),
  cooldownSeconds: z.coerce.number().int().min(0).max(604800).default(0),
  groupWindowSeconds: z.coerce.number().int().min(0).max(604800).default(0),
  sensitivityLevel: z.enum(NOTIFICATION_SENSITIVITY_LEVELS).default('NORMAL'),
  isMandatory: z.boolean().default(false)
});

const updateNotificationPreferenceSchema = z.object({
  category: z.enum(NOTIFICATION_CATEGORIES),
  channel: z.enum(NOTIFICATION_CHANNELS),
  isEnabled: z.boolean(),
  digestMode: z.enum(['IMMEDIATE', 'HOURLY', 'DAILY', 'DISABLED']).default('IMMEDIATE'),
  quietHoursStart: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .nullable()
    .optional(),
  quietHoursEnd: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .nullable()
    .optional(),
  timezone: z.string().trim().min(1).max(64).default('UTC')
});

const dispatchNotificationSchema = z.object({
  eventType: z.string().trim().min(2).max(120),
  templateKey: z.string().trim().toLowerCase().max(80).optional(),
  ruleKey: z.string().trim().toLowerCase().max(80).optional(),
  category: z.enum(NOTIFICATION_CATEGORIES).default('SYSTEM'),
  severity: z.enum(NOTIFICATION_SEVERITIES).default('INFO'),
  priority: z.enum(NOTIFICATION_PRIORITIES).default('NORMAL'),
  entityType: z.string().trim().max(48).nullable().optional(),
  entityId: z.string().uuid().nullable().optional(),
  companyId: z.string().uuid().nullable().optional(),
  branchId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1).max(240).optional(),
  summary: z.string().trim().min(1).max(4000).optional(),
  actionUrl: z.string().trim().max(300).nullable().optional(),
  requiredPermission: z.string().trim().max(120).nullable().optional(),
  sensitivityLevel: z.enum(NOTIFICATION_SENSITIVITY_LEVELS).default('NORMAL'),
  isMandatory: z.boolean().default(false),
  channels: z.array(z.enum(NOTIFICATION_CHANNELS)).min(1).default(['IN_APP']),
  recipientUserIds: z.array(z.string().uuid()).max(500).default([]),
  recipientRoleCodes: z.array(z.string().trim().max(80)).max(20).default([]),
  dedupKey: z.string().trim().max(200).nullable().optional(),
  cooldownSeconds: z.coerce.number().int().min(0).max(604800).default(0),
  groupKey: z.string().trim().max(160).nullable().optional(),
  variables: z.record(z.string(), z.unknown()).default({}),
  metadata: z.record(z.string(), z.unknown()).default({}),
  expiresAt: z.string().datetime().nullable().optional(),
  maxAttempts: z.coerce.number().int().min(1).max(10).default(3)
});

const markNotificationsBatchSchema = z.object({
  recipientIds: z.array(z.string().uuid()).max(200).optional(),
  category: z.enum(NOTIFICATION_CATEGORIES).optional()
});

module.exports = {
  NOTIFICATION_CHANNELS,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_SEVERITIES,
  NOTIFICATION_PRIORITIES,
  NOTIFICATION_SENSITIVITY_LEVELS,
  NOTIFICATION_DELIVERY_STATUSES,
  createNotificationTemplateSchema,
  createNotificationRuleSchema,
  updateNotificationPreferenceSchema,
  dispatchNotificationSchema,
  markNotificationsBatchSchema
};
