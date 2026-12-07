'use strict';

const { z } = require('zod');

const JOB_QUEUES = Object.freeze([
  'DEFAULT',
  'NOTIFICATIONS',
  'WORKFLOW',
  'EXPORTS',
  'INTEGRATIONS',
  'MAINTENANCE'
]);

const JOB_STATUSES = Object.freeze({
  QUEUED: 'QUEUED',
  RUNNING: 'RUNNING',
  RETRY_SCHEDULED: 'RETRY_SCHEDULED',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED',
  CANCELLED: 'CANCELLED',
  DEAD_LETTER: 'DEAD_LETTER'
});

const JOB_API_STATUS_MAP = Object.freeze({
  QUEUED: 'queued',
  RUNNING: 'running',
  RETRY_SCHEDULED: 'queued',
  COMPLETED: 'completed',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
  DEAD_LETTER: 'failed'
});

const JOB_SERVICE_IDENTITIES = Object.freeze([
  'NOTIFICATION_WORKER',
  'WORKFLOW_WORKER',
  'REPORT_WORKER',
  'EXPORT_WORKER',
  'INTEGRATION_WORKER',
  'SYNC_WORKER',
  'MAINTENANCE_WORKER'
]);

const JOB_EXECUTION_IDENTITY_MODES = Object.freeze(['SCOPED_SERVICE_IDENTITY', 'REQUESTER_SCOPED']);

const JOB_BACKOFF_STRATEGIES = Object.freeze(['EXPONENTIAL', 'FIXED']);

const JOB_ERROR_CATEGORIES = Object.freeze([
  'TRANSIENT',
  'PERMANENT',
  'AUTHORIZATION',
  'TIMEOUT',
  'CANCELLED'
]);

const JOB_DEAD_LETTER_STATUSES = Object.freeze(['OPEN', 'REQUEUED', 'RESOLVED', 'DISCARDED']);

const enqueueBackgroundJobSchema = z.object({
  jobType: z
    .string()
    .trim()
    .min(2)
    .max(120)
    .regex(/^[a-z][a-z0-9_.-]{1,118}$/),
  queueName: z.enum(JOB_QUEUES).optional(),
  priority: z.coerce.number().int().min(1).max(100).default(50),
  companyId: z.string().uuid().nullable().optional(),
  branchId: z.string().uuid().nullable().optional(),
  payload: z.record(z.string(), z.unknown()).default({}),
  idempotencyKey: z.string().trim().min(2).max(200).optional(),
  maxAttempts: z.coerce.number().int().min(1).max(20).optional(),
  backoffStrategy: z.enum(JOB_BACKOFF_STRATEGIES).optional(),
  baseBackoffMs: z.coerce.number().int().min(10).max(3600000).optional(),
  timeoutMs: z.coerce.number().int().min(500).max(3600000).optional(),
  delaySeconds: z.coerce.number().int().min(0).max(604800).default(0)
});

const createJobScheduleSchema = z
  .object({
    scheduleKey: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z][a-z0-9_.-]{1,78}$/),
    name: z.string().trim().min(2).max(160),
    description: z.string().trim().max(500).nullable().optional(),
    jobType: z
      .string()
      .trim()
      .min(2)
      .max(120)
      .regex(/^[a-z][a-z0-9_.-]{1,118}$/),
    queueName: z.enum(JOB_QUEUES).optional(),
    cronExpression: z.string().trim().min(5).max(80).nullable().optional(),
    intervalSeconds: z.coerce.number().int().min(10).max(2592000).nullable().optional(),
    timezone: z.string().trim().min(1).max(64).default('UTC'),
    companyId: z.string().uuid().nullable().optional(),
    branchId: z.string().uuid().nullable().optional(),
    payload: z.record(z.string(), z.unknown()).default({}),
    priority: z.coerce.number().int().min(1).max(100).default(50),
    maxAttempts: z.coerce.number().int().min(1).max(20).default(3),
    status: z.enum(['ACTIVE', 'PAUSED']).default('ACTIVE')
  })
  .refine((data) => Boolean(data.cronExpression) || Boolean(data.intervalSeconds), {
    message: 'Either cronExpression or intervalSeconds must be specified.',
    path: ['intervalSeconds']
  });

const updateJobScheduleStatusSchema = z.object({
  status: z.enum(['ACTIVE', 'PAUSED', 'ARCHIVED'])
});

const cancelBackgroundJobSchema = z
  .object({
    reason: z.string().trim().min(2).max(300).default('Cancelled by authorized user')
  })
  .default({ reason: 'Cancelled by authorized user' });

const resolveDeadLetterSchema = z
  .object({
    action: z.enum(['REQUEUE', 'RESOLVE', 'DISCARD']).default('REQUEUE'),
    note: z.string().trim().max(500).nullable().optional()
  })
  .default({ action: 'REQUEUE' });

const processJobsWorkerSchema = z
  .object({
    queueName: z.enum(JOB_QUEUES).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    workerId: z.string().trim().min(2).max(120).optional(),
    reclaimStaleLeases: z.boolean().default(true),
    includeDueSchedules: z.boolean().default(true),
    promoteOutbox: z.boolean().default(false)
  })
  .default({
    limit: 25,
    reclaimStaleLeases: true,
    includeDueSchedules: true,
    promoteOutbox: false
  });

module.exports = {
  JOB_QUEUES,
  JOB_STATUSES,
  JOB_API_STATUS_MAP,
  JOB_SERVICE_IDENTITIES,
  JOB_EXECUTION_IDENTITY_MODES,
  JOB_BACKOFF_STRATEGIES,
  JOB_ERROR_CATEGORIES,
  JOB_DEAD_LETTER_STATUSES,
  enqueueBackgroundJobSchema,
  createJobScheduleSchema,
  updateJobScheduleStatusSchema,
  cancelBackgroundJobSchema,
  resolveDeadLetterSchema,
  processJobsWorkerSchema
};
