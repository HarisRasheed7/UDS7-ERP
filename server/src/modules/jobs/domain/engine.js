'use strict';

const { JOB_API_STATUS_MAP, JOB_STATUSES } = require('@platform/shared');

const MAX_BACKOFF_MS = 300000;

/**
 * Maps internal uppercase DB lifecycle states cleanly to canonical lowercase API statuses (`docs/14` Sec 77).
 * @param {string} status
 * @returns {string}
 */
function normalizeJobApiStatus(status) {
  const key = String(status || '').toUpperCase();
  return JOB_API_STATUS_MAP[key] || 'queued';
}

/**
 * Classifies thrown worker errors into explicit recovery categories.
 * @param {Error & { code?: string, statusCode?: number, permanent?: boolean, retryable?: boolean }} error
 * @returns {'TRANSIENT' | 'PERMANENT' | 'AUTHORIZATION' | 'TIMEOUT' | 'CANCELLED'}
 */
function classifyJobFailure(error) {
  if (!error) return 'TRANSIENT';
  const code = String(error.code || '').toUpperCase();
  const statusCode = Number(error.statusCode || 0);

  if (code === 'JOB_CANCELLED' || code === 'CANCELLED') {
    return 'CANCELLED';
  }
  if (code === 'JOB_TIMEOUT' || code === 'ETIMEDOUT') {
    return 'TIMEOUT';
  }
  if (code === 'FORBIDDEN' || statusCode === 403 || code === 'UNAUTHORIZED' || statusCode === 401) {
    return 'AUTHORIZATION';
  }
  if (
    error.permanent === true ||
    statusCode === 400 ||
    statusCode === 404 ||
    statusCode === 422 ||
    code === 'VALIDATION_ERROR' ||
    code === 'UNKNOWN_JOB_TYPE' ||
    code === 'PERMANENT_FAILURE'
  ) {
    return 'PERMANENT';
  }
  return 'TRANSIENT';
}

/**
 * Computes bounded deterministic backoff delay in milliseconds.
 */
function computeRetryDelayMs({
  attemptNumber = 1,
  backoffStrategy = 'EXPONENTIAL',
  baseBackoffMs = 1000,
  maxBackoffMs = MAX_BACKOFF_MS
}) {
  const safeBase = Math.max(10, Number(baseBackoffMs) || 1000);
  const safeAttempt = Math.max(1, Number(attemptNumber) || 1);
  const raw =
    backoffStrategy === 'FIXED' ? safeBase : safeBase * Math.pow(2, Math.max(0, safeAttempt - 1));
  return Math.min(Math.max(10, Math.floor(raw)), maxBackoffMs);
}

/**
 * Determines the exact state transition when a background job attempt fails.
 */
function computeJobFailureTransition({
  attemptCount = 1,
  maxAttempts = 3,
  backoffStrategy = 'EXPONENTIAL',
  baseBackoffMs = 1000,
  error,
  nowDate = new Date()
}) {
  const errorCategory = classifyJobFailure(error);
  const currentAttempt = Math.max(1, Number(attemptCount) || 1);
  const limit = Math.max(1, Number(maxAttempts) || 3);

  if (errorCategory === 'CANCELLED') {
    return {
      jobStatus: JOB_STATUSES.CANCELLED,
      attemptStatus: 'CANCELLED',
      errorCategory,
      deadLetter: false,
      nextAvailableAt: null
    };
  }

  const attemptStatus = errorCategory === 'TIMEOUT' ? 'TIMED_OUT' : 'FAILED';
  const isNonRetryable = errorCategory === 'PERMANENT' || errorCategory === 'AUTHORIZATION';
  const exhausted = currentAttempt >= limit;

  if (isNonRetryable || exhausted) {
    return {
      jobStatus: JOB_STATUSES.DEAD_LETTER,
      attemptStatus,
      errorCategory,
      deadLetter: true,
      nextAvailableAt: null
    };
  }

  const delayMs = computeRetryDelayMs({
    attemptNumber: currentAttempt,
    backoffStrategy,
    baseBackoffMs
  });

  return {
    jobStatus: JOB_STATUSES.RETRY_SCHEDULED,
    attemptStatus,
    errorCategory,
    deadLetter: false,
    delayMs,
    nextAvailableAt: new Date(nowDate.getTime() + delayMs).toISOString()
  };
}

function matchesCronPart(expr, value, min, max) {
  const token = String(expr || '*').trim();
  if (token === '*') return true;

  for (const segment of token.split(',')) {
    const part = segment.trim();
    if (!part) continue;

    if (part.startsWith('*/')) {
      const step = Number(part.slice(2));
      if (Number.isInteger(step) && step > 0 && value % step === 0) return true;
      continue;
    }

    if (part.includes('-')) {
      const [startStr, endStr] = part.split('-');
      const start = Number(startStr);
      const end = Number(endStr);
      if (
        Number.isInteger(start) &&
        Number.isInteger(end) &&
        start >= min &&
        end <= max &&
        value >= start &&
        value <= end
      ) {
        return true;
      }
      continue;
    }

    const exact = Number(part);
    if (Number.isInteger(exact) && exact >= min && exact <= max && value === exact) {
      return true;
    }
  }

  return false;
}

/**
 * Validates and evaluates the next scheduled run time deterministically without dynamic code execution.
 * Supports explicit `intervalSeconds` and standard 5-field UTC cron expressions (`min hour dom month dow`).
 */
function computeNextScheduleRun({ intervalSeconds, cronExpression, fromDate = new Date() }) {
  const baseMs = fromDate instanceof Date ? fromDate.getTime() : new Date(fromDate).getTime();

  if (intervalSeconds && Number(intervalSeconds) > 0) {
    return new Date(baseMs + Number(intervalSeconds) * 1000);
  }

  const fields = String(cronExpression || '')
    .trim()
    .split(/\s+/);
  if (fields.length !== 5) {
    throw new Error('Cron expression must contain 5 whitespace-separated fields.');
  }

  const [minExpr, hourExpr, domExpr, monthExpr, dowExpr] = fields;
  // Scan minute-by-minute up to 31 days in UTC to resolve next matching cron slot cleanly
  const startMinuteMs = Math.floor(baseMs / 60000) * 60000 + 60000;
  const maxIterations = 31 * 24 * 60;

  for (let i = 0; i < maxIterations; i++) {
    const candidate = new Date(startMinuteMs + i * 60000);
    if (
      matchesCronPart(minExpr, candidate.getUTCMinutes(), 0, 59) &&
      matchesCronPart(hourExpr, candidate.getUTCHours(), 0, 23) &&
      matchesCronPart(domExpr, candidate.getUTCDate(), 1, 31) &&
      matchesCronPart(monthExpr, candidate.getUTCMonth() + 1, 1, 12) &&
      matchesCronPart(dowExpr, candidate.getUTCDay(), 0, 6)
    ) {
      return candidate;
    }
  }

  throw new Error('Could not resolve next scheduled run time within 31 days.');
}

/**
 * Builds deterministic slot key preventing overlapping schedule triggers in the same slot.
 */
function buildScheduleSlotIdempotencyKey(scheduleId, slotDate = new Date()) {
  const isoMinute = new Date(slotDate).toISOString().slice(0, 16);
  return `schedule:${scheduleId}:${isoMinute}`;
}

/**
 * Maps transactional `domain_outbox_events` rows cleanly into durable background job specs.
 */
function mapOutboxEventToJobSpec(outboxRow) {
  const eventType = String(outboxRow.event_type || '').toLowerCase();
  const payload = outboxRow.payload || {};
  const meta = payload.__tenantMeta || {};

  let jobType = 'integrations.webhook.sync';
  let queueName = 'INTEGRATIONS';

  if (eventType.includes('approval') || eventType.includes('workflow')) {
    jobType = 'notifications.outbox.dispatch';
    queueName = 'NOTIFICATIONS';
  } else if (eventType.includes('export') || eventType.includes('report')) {
    jobType = 'exports.dataset.generate';
    queueName = 'EXPORTS';
  } else if (eventType.includes('document')) {
    jobType = 'documents.retention.audit';
    queueName = 'MAINTENANCE';
  }

  return {
    jobType,
    queueName,
    priority: 70,
    companyId: meta.companyId || null,
    branchId: meta.branchId || null,
    requestedByUserId: meta.actorUserId || null,
    correlationId: outboxRow.correlation_id || null,
    outboxEventId: outboxRow.id,
    idempotencyKey: `outbox:${outboxRow.id}`,
    payload: {
      sourceOutboxEventId: outboxRow.id,
      eventType: outboxRow.event_type,
      aggregateType: outboxRow.aggregate_type,
      aggregateId: outboxRow.aggregate_id,
      data: payload
    }
  };
}

module.exports = {
  MAX_BACKOFF_MS,
  normalizeJobApiStatus,
  classifyJobFailure,
  computeRetryDelayMs,
  computeJobFailureTransition,
  computeNextScheduleRun,
  buildScheduleSlotIdempotencyKey,
  mapOutboxEventToJobSpec
};
