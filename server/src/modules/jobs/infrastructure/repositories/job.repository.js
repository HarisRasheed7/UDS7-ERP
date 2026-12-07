'use strict';

const { ConflictError } = require('../../../../utils/errors');

async function assertOrganizationActive(client, organizationId) {
  const res = await client.query(
    `SELECT id, status, default_currency, timezone, locale
     FROM organizations
     WHERE id = $1 AND deleted_at IS NULL`,
    [organizationId]
  );
  if (res.rowCount === 0 || res.rows[0].status !== 'ACTIVE') {
    const err = new Error('Organization is inactive or not found.');
    err.code = 'FORBIDDEN';
    err.statusCode = 403;
    throw err;
  }
  return res.rows[0];
}

async function assertActiveMembership(client, organizationId, userId) {
  const res = await client.query(
    `SELECT id, status
     FROM organization_memberships
     WHERE organization_id = $1 AND user_id = $2`,
    [organizationId, userId]
  );
  if (res.rowCount === 0 || res.rows[0].status !== 'ACTIVE') {
    const err = new Error('Job requester no longer holds an active organization membership.');
    err.code = 'FORBIDDEN';
    err.statusCode = 403;
    throw err;
  }
  return res.rows[0];
}

async function insertJobWithIdempotency(client, organizationId, data) {
  const idempotencyKey = data.idempotencyKey || null;
  const requestHash = data.requestHash || null;

  if (idempotencyKey) {
    const existingRes = await client.query(
      `SELECT *
       FROM background_jobs
       WHERE organization_id = $1
         AND job_type = $2
         AND idempotency_key = $3
         AND status <> 'CANCELLED'
       LIMIT 1`,
      [organizationId, data.jobType, idempotencyKey]
    );
    if (existingRes.rowCount > 0) {
      const existing = existingRes.rows[0];
      if (existing.request_hash && requestHash && existing.request_hash !== requestHash) {
        throw new ConflictError('Idempotency key is already bound to a different job payload.', [
          {
            field: 'idempotencyKey',
            code: 'IDEMPOTENCY_CONFLICT',
            message: 'Payload mismatch for reused idempotencyKey.'
          }
        ]);
      }
      return { replayed: true, job: existing };
    }
  }

  const insertRes = await client.query(
    `INSERT INTO background_jobs (
       organization_id, company_id, branch_id, schedule_id, job_type, queue_name, priority, status,
       payload, idempotency_key, request_hash, correlation_id, request_id,
       requested_by_user_id, service_identity, execution_identity_mode, required_permission,
       max_attempts, backoff_strategy, base_backoff_ms, timeout_ms, available_at, outbox_event_id
     )
     VALUES (
       $1, $2, $3, $4, $5, $6, $7, 'QUEUED',
       $8::jsonb, $9, $10, $11, $12,
       $13, $14, $15, $16,
       $17, $18, $19, $20, $21::timestamptz, $22
     )
     ON CONFLICT (organization_id, job_type, idempotency_key)
     WHERE idempotency_key IS NOT NULL AND status <> 'CANCELLED'
     DO NOTHING
     RETURNING *`,
    [
      organizationId,
      data.companyId || null,
      data.branchId || null,
      data.scheduleId || null,
      data.jobType,
      data.queueName || 'DEFAULT',
      Number(data.priority ?? 50),
      JSON.stringify(data.payload || {}),
      idempotencyKey,
      requestHash,
      data.correlationId || null,
      data.requestId || null,
      data.requestedByUserId || null,
      data.serviceIdentity,
      data.executionIdentityMode || 'SCOPED_SERVICE_IDENTITY',
      data.requiredPermission || null,
      Number(data.maxAttempts || 3),
      data.backoffStrategy || 'EXPONENTIAL',
      Number(data.baseBackoffMs || 1000),
      Number(data.timeoutMs || 30000),
      data.availableAt || new Date().toISOString(),
      data.outboxEventId || null
    ]
  );

  if (insertRes.rowCount === 0 && idempotencyKey) {
    const raceExisting = await client.query(
      `SELECT *
       FROM background_jobs
       WHERE organization_id = $1
         AND job_type = $2
         AND idempotency_key = $3
         AND status <> 'CANCELLED'
       LIMIT 1`,
      [organizationId, data.jobType, idempotencyKey]
    );
    if (raceExisting.rowCount > 0) {
      return { replayed: true, job: raceExisting.rows[0] };
    }
  }

  return { replayed: false, job: insertRes.rows[0] };
}

async function findJobById(client, organizationId, jobId) {
  const res = await client.query(
    `SELECT * FROM background_jobs WHERE organization_id = $1 AND id = $2 LIMIT 1`,
    [organizationId, jobId]
  );
  return res.rows[0] || null;
}

async function listJobs(
  client,
  organizationId,
  { status, queueName, jobType, page = 1, pageSize = 25 } = {}
) {
  const conditions = ['organization_id = $1'];
  const params = [organizationId];

  if (status) {
    params.push(String(status).toUpperCase());
    conditions.push(`status = $${params.length}`);
  }
  if (queueName) {
    params.push(String(queueName).toUpperCase());
    conditions.push(`queue_name = $${params.length}`);
  }
  if (jobType) {
    params.push(jobType);
    conditions.push(`job_type = $${params.length}`);
  }

  const where = conditions.join(' AND ');
  const countRes = await client.query(
    `SELECT COUNT(*)::int AS total FROM background_jobs WHERE ${where}`,
    params
  );
  const total = Number(countRes.rows[0]?.total || 0);

  const safeLimit = Math.min(Math.max(1, Number(pageSize) || 25), 100);
  const safeOffset = (Math.max(1, Number(page) || 1) - 1) * safeLimit;

  const listParams = [...params, safeLimit, safeOffset];
  const res = await client.query(
    `SELECT *
     FROM background_jobs
     WHERE ${where}
     ORDER BY created_at DESC
     LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams
  );

  return { items: res.rows, total, page: Math.max(1, Number(page) || 1), pageSize: safeLimit };
}

async function listJobAttempts(client, organizationId, jobId) {
  const res = await client.query(
    `SELECT *
     FROM background_job_attempts
     WHERE organization_id = $1 AND job_id = $2
     ORDER BY attempt_number DESC`,
    [organizationId, jobId]
  );
  return res.rows;
}

async function listJobEffects(client, organizationId, jobId) {
  const res = await client.query(
    `SELECT *
     FROM background_job_effects
     WHERE organization_id = $1 AND job_id = $2
     ORDER BY applied_at ASC`,
    [organizationId, jobId]
  );
  return res.rows;
}

async function claimDueJobs(
  client,
  organizationId,
  { queueName, limit = 25, workerId = 'worker-local' } = {}
) {
  const queueFilter = queueName ? 'AND queue_name = $2' : '';
  const params = queueName
    ? [
        organizationId,
        String(queueName).toUpperCase(),
        Math.min(Math.max(1, Number(limit) || 25), 100)
      ]
    : [organizationId, Math.min(Math.max(1, Number(limit) || 25), 100)];
  const limitParam = `$${params.length}`;

  const candidatesRes = await client.query(
    `SELECT id
     FROM background_jobs
     WHERE organization_id = $1
       AND status IN ('QUEUED', 'RETRY_SCHEDULED')
       AND available_at <= NOW()
       AND cancel_requested = FALSE
       ${queueFilter}
     ORDER BY priority DESC, created_at ASC
     FOR UPDATE SKIP LOCKED
     LIMIT ${limitParam}`,
    params
  );

  if (candidatesRes.rowCount === 0) {
    return [];
  }

  const jobIds = candidatesRes.rows.map((r) => r.id);
  const claimedRes = await client.query(
    `UPDATE background_jobs
     SET status = 'RUNNING',
         attempt_count = attempt_count + 1,
         locked_by = $2,
         locked_at = NOW(),
         lock_expires_at = NOW() + make_interval(secs => GREATEST(timeout_ms / 1000.0, 5.0)),
         started_at = COALESCE(started_at, NOW()),
         last_error_code = NULL,
         last_error_message = NULL
     WHERE organization_id = $1 AND id = ANY($3::uuid[])
     RETURNING *`,
    [organizationId, workerId, jobIds]
  );

  const attempts = new Map();
  for (const job of claimedRes.rows) {
    const attemptRes = await client.query(
      `INSERT INTO background_job_attempts (organization_id, job_id, attempt_number, worker_id, status)
       VALUES ($1, $2, $3, $4, 'STARTED')
       RETURNING *`,
      [organizationId, job.id, job.attempt_count, workerId]
    );
    attempts.set(job.id, attemptRes.rows[0]);
  }

  return claimedRes.rows.map((job) => ({
    job,
    attempt: attempts.get(job.id)
  }));
}

async function listExpiredRunningJobs(client, organizationId) {
  const res = await client.query(
    `SELECT *
     FROM background_jobs
     WHERE organization_id = $1
       AND status = 'RUNNING'
       AND lock_expires_at IS NOT NULL
       AND lock_expires_at < NOW()
     ORDER BY lock_expires_at ASC
     FOR UPDATE SKIP LOCKED
     LIMIT 50`,
    [organizationId]
  );
  return res.rows;
}

async function insertEffectIfAbsent(
  client,
  organizationId,
  jobId,
  { effectKey, effectType, referenceId = null, effectPayload = {} }
) {
  const res = await client.query(
    `INSERT INTO background_job_effects (organization_id, job_id, effect_key, effect_type, reference_id, effect_payload)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)
     ON CONFLICT (organization_id, effect_key) DO NOTHING
     RETURNING *`,
    [organizationId, jobId, effectKey, effectType, referenceId, JSON.stringify(effectPayload || {})]
  );
  return res.rows[0] || null;
}

async function updateJobProgress(
  client,
  organizationId,
  jobId,
  progressPercent,
  progressMessage = null
) {
  const safePercent = Math.max(0, Math.min(100, Math.round(Number(progressPercent) || 0)));
  const res = await client.query(
    `UPDATE background_jobs
     SET progress_percent = $3,
         progress_message = COALESCE($4, progress_message)
     WHERE organization_id = $1 AND id = $2
     RETURNING id, progress_percent, progress_message`,
    [organizationId, jobId, safePercent, progressMessage]
  );
  return res.rows[0] || null;
}

async function markAttemptOutcome(
  client,
  organizationId,
  attemptId,
  { status, durationMs = 0, errorCode = null, errorMessage = null, errorCategory = null }
) {
  const res = await client.query(
    `UPDATE background_job_attempts
     SET status = $3,
         duration_ms = $4,
         error_code = $5,
         error_message = $6,
         error_category = $7,
         finished_at = NOW()
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      attemptId,
      status,
      Math.max(0, Math.round(durationMs)),
      errorCode,
      errorMessage,
      errorCategory
    ]
  );
  return res.rows[0] || null;
}

async function closeOpenAttemptsAsTimedOut(client, organizationId, jobId) {
  await client.query(
    `UPDATE background_job_attempts
     SET status = 'TIMED_OUT',
         error_code = 'LEASE_EXPIRED',
         error_message = 'Worker lease expired before attempt finished.',
         error_category = 'TIMEOUT',
         finished_at = NOW()
     WHERE organization_id = $1 AND job_id = $2 AND status = 'STARTED'`,
    [organizationId, jobId]
  );
}

async function markJobCompleted(client, organizationId, jobId, resultPayload = {}) {
  const res = await client.query(
    `UPDATE background_jobs
     SET status = 'COMPLETED',
         result = $3::jsonb,
         progress_percent = 100,
         progress_message = COALESCE(progress_message, 'Completed'),
         completed_at = NOW(),
         locked_by = NULL,
         locked_at = NULL,
         lock_expires_at = NULL
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, jobId, JSON.stringify(resultPayload || {})]
  );
  await client.query(
    `UPDATE background_job_dead_letters
     SET status = 'RESOLVED',
         resolved_at = NOW()
     WHERE organization_id = $1 AND job_id = $2 AND status = 'REQUEUED'`,
    [organizationId, jobId]
  );
  return res.rows[0];
}

async function markJobRetryOrDeadLetter(
  client,
  organizationId,
  jobRow,
  transition,
  { errorCode = null, errorMessage = null }
) {
  const isDead = transition.deadLetter || transition.jobStatus === 'DEAD_LETTER';
  const isCancelled = transition.jobStatus === 'CANCELLED';

  const res = await client.query(
    `UPDATE background_jobs
     SET status = $3,
         available_at = COALESCE($4::timestamptz, available_at),
         failed_at = CASE WHEN $5 THEN NOW() ELSE failed_at END,
         cancelled_at = CASE WHEN $6 THEN COALESCE(cancelled_at, NOW()) ELSE cancelled_at END,
         locked_by = NULL,
         locked_at = NULL,
         lock_expires_at = NULL,
         last_error_code = $7,
         last_error_message = $8,
         last_error_category = $9
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      jobRow.id,
      transition.jobStatus,
      transition.nextAvailableAt || null,
      isDead,
      isCancelled,
      errorCode,
      errorMessage,
      transition.errorCategory
    ]
  );

  if (isDead) {
    await client.query(
      `INSERT INTO background_job_dead_letters (
         organization_id, job_id, job_type, queue_name, failure_category, failure_reason, attempt_count, payload_snapshot, status
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, 'OPEN')
       ON CONFLICT (organization_id, job_id)
       DO UPDATE SET
         failure_category = EXCLUDED.failure_category,
         failure_reason = EXCLUDED.failure_reason,
         attempt_count = EXCLUDED.attempt_count,
         status = 'OPEN',
         dead_lettered_at = NOW(),
         resolved_at = NULL,
         resolved_by = NULL,
         resolution_note = NULL`,
      [
        organizationId,
        jobRow.id,
        jobRow.job_type,
        jobRow.queue_name,
        transition.errorCategory || 'TRANSIENT',
        errorMessage || 'Exhausted retry attempts',
        jobRow.attempt_count,
        JSON.stringify(jobRow.payload || {})
      ]
    );
  }

  return res.rows[0];
}

async function cancelJob(client, organizationId, jobId, { userId, reason }) {
  const existing = await findJobById(client, organizationId, jobId);
  if (!existing) return null;

  if (['COMPLETED', 'CANCELLED'].includes(existing.status)) {
    return { alreadyTerminal: true, job: existing };
  }

  if (existing.status === 'RUNNING') {
    const res = await client.query(
      `UPDATE background_jobs
       SET cancel_requested = TRUE,
           cancel_reason = $3,
           cancelled_by = $4
       WHERE organization_id = $1 AND id = $2
       RETURNING *`,
      [organizationId, jobId, reason, userId || null]
    );
    return { alreadyTerminal: false, cancellationRequested: true, job: res.rows[0] };
  }

  const res = await client.query(
    `UPDATE background_jobs
     SET status = 'CANCELLED',
         cancel_requested = TRUE,
         cancel_reason = $3,
         cancelled_by = $4,
         cancelled_at = NOW(),
         locked_by = NULL,
         locked_at = NULL,
         lock_expires_at = NULL
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, jobId, reason, userId || null]
  );
  return { alreadyTerminal: false, cancellationRequested: false, job: res.rows[0] };
}

async function retryJobManually(
  client,
  organizationId,
  jobId,
  { userId = null, note = null } = {}
) {
  const existing = await findJobById(client, organizationId, jobId);
  if (!existing) return null;

  if (!['DEAD_LETTER', 'FAILED', 'CANCELLED'].includes(existing.status)) {
    throw new ConflictError(
      `Only DEAD_LETTER, FAILED, or CANCELLED jobs can be manually retried (current: ${existing.status}).`
    );
  }

  const res = await client.query(
    `UPDATE background_jobs
     SET status = 'QUEUED',
         max_attempts = GREATEST(max_attempts, attempt_count + 1),
         available_at = NOW(),
         cancel_requested = FALSE,
         cancel_reason = NULL,
         last_error_code = NULL,
         last_error_message = NULL,
         last_error_category = NULL,
         locked_by = NULL,
         locked_at = NULL,
         lock_expires_at = NULL
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, jobId]
  );

  await client.query(
    `UPDATE background_job_dead_letters
     SET status = 'REQUEUED',
         resolved_by = $3,
         resolution_note = COALESCE($4, resolution_note),
         resolved_at = NOW()
     WHERE organization_id = $1 AND job_id = $2`,
    [organizationId, jobId, userId, note]
  );

  return res.rows[0];
}

async function listDeadLetters(
  client,
  organizationId,
  { status = null, page = 1, pageSize = 25 } = {}
) {
  const conditions = ['dl.organization_id = $1'];
  const params = [organizationId];
  if (status) {
    params.push(String(status).toUpperCase());
    conditions.push(`dl.status = $${params.length}`);
  }

  const where = conditions.join(' AND ');
  const countRes = await client.query(
    `SELECT COUNT(*)::int AS total FROM background_job_dead_letters dl WHERE ${where}`,
    params
  );
  const total = Number(countRes.rows[0]?.total || 0);
  const safeLimit = Math.min(Math.max(1, Number(pageSize) || 25), 100);
  const safeOffset = (Math.max(1, Number(page) || 1) - 1) * safeLimit;

  const listParams = [...params, safeLimit, safeOffset];
  const res = await client.query(
    `SELECT dl.*, j.status AS job_status, j.service_identity, j.execution_identity_mode
     FROM background_job_dead_letters dl
     INNER JOIN background_jobs j ON j.organization_id = dl.organization_id AND j.id = dl.job_id
     WHERE ${where}
     ORDER BY dl.dead_lettered_at DESC
     LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams
  );

  return { items: res.rows, total, page: Math.max(1, Number(page) || 1), pageSize: safeLimit };
}

async function updateDeadLetterTriage(client, organizationId, dlqId, { status, userId, note }) {
  const res = await client.query(
    `UPDATE background_job_dead_letters
     SET status = $3,
         resolved_by = $4,
         resolution_note = $5,
         resolved_at = NOW()
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, dlqId, status, userId || null, note || null]
  );
  return res.rows[0] || null;
}

async function findDeadLetterById(client, organizationId, dlqId) {
  const res = await client.query(
    `SELECT * FROM background_job_dead_letters WHERE organization_id = $1 AND id = $2 LIMIT 1`,
    [organizationId, dlqId]
  );
  return res.rows[0] || null;
}

async function createSchedule(client, organizationId, data) {
  const res = await client.query(
    `INSERT INTO background_job_schedules (
       organization_id, company_id, branch_id, schedule_key, name, description, job_type, queue_name,
       cron_expression, interval_seconds, timezone, payload, priority, max_attempts,
       service_identity, execution_identity_mode, required_permission, status, next_run_at,
       created_by, updated_by
     )
     VALUES (
       $1, $2, $3, $4, $5, $6, $7, $8,
       $9, $10, $11, $12::jsonb, $13, $14,
       $15, $16, $17, $18, $19::timestamptz,
       $20, $20
     )
     RETURNING *`,
    [
      organizationId,
      data.companyId || null,
      data.branchId || null,
      data.scheduleKey,
      data.name,
      data.description || null,
      data.jobType,
      data.queueName,
      data.cronExpression || null,
      data.intervalSeconds || null,
      data.timezone || 'UTC',
      JSON.stringify(data.payload || {}),
      Number(data.priority ?? 50),
      Number(data.maxAttempts || 3),
      data.serviceIdentity,
      data.executionIdentityMode,
      data.requiredPermission || null,
      data.status || 'ACTIVE',
      data.nextRunAt,
      data.userId || null
    ]
  );
  return res.rows[0];
}

async function listSchedules(client, organizationId) {
  const res = await client.query(
    `SELECT *
     FROM background_job_schedules
     WHERE organization_id = $1
     ORDER BY created_at DESC`,
    [organizationId]
  );
  return res.rows;
}

async function updateScheduleStatus(
  client,
  organizationId,
  scheduleId,
  { status, userId, nextRunAt = null }
) {
  const res = await client.query(
    `UPDATE background_job_schedules
     SET status = $3,
         next_run_at = COALESCE($4::timestamptz, next_run_at),
         updated_by = $5,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, scheduleId, status, nextRunAt, userId || null]
  );
  return res.rows[0] || null;
}

async function claimDueSchedules(client, organizationId, limit = 20) {
  const res = await client.query(
    `SELECT *
     FROM background_job_schedules
     WHERE organization_id = $1
       AND status = 'ACTIVE'
       AND next_run_at <= NOW()
     ORDER BY next_run_at ASC
     FOR UPDATE SKIP LOCKED
     LIMIT $2`,
    [organizationId, limit]
  );
  return res.rows;
}

async function advanceScheduleRun(client, organizationId, scheduleId, { lastJobId, nextRunAt }) {
  const res = await client.query(
    `UPDATE background_job_schedules
     SET last_run_at = NOW(),
         last_job_id = $3,
         next_run_at = $4::timestamptz
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, scheduleId, lastJobId, nextRunAt]
  );
  return res.rows[0];
}

async function listPendingOutboxEvents(client, organizationId, limit = 25) {
  const res = await client.query(
    `SELECT *
     FROM domain_outbox_events
     WHERE organization_id = $1
       AND status = 'PENDING'
       AND available_at <= NOW()
     ORDER BY created_at ASC
     FOR UPDATE SKIP LOCKED
     LIMIT $2`,
    [organizationId, limit]
  );
  return res.rows;
}

async function markOutboxEventPromoted(client, outboxEventId) {
  await client.query(
    `UPDATE domain_outbox_events
     SET status = 'PUBLISHED',
         attempts = attempts + 1,
         processed_at = NOW()
     WHERE id = $1`,
    [outboxEventId]
  );
}

async function getQueueMetrics(client, organizationId) {
  const summaryRes = await client.query(
    `SELECT
       COUNT(*) FILTER (WHERE status IN ('QUEUED', 'RETRY_SCHEDULED'))::int AS queue_depth,
       COUNT(*) FILTER (WHERE status = 'RUNNING')::int AS running_count,
       COUNT(*) FILTER (WHERE status = 'RETRY_SCHEDULED')::int AS retry_scheduled_count,
       COUNT(*) FILTER (WHERE status = 'COMPLETED')::int AS completed_total,
       COUNT(*) FILTER (WHERE status = 'COMPLETED' AND completed_at >= NOW() - INTERVAL '24 hours')::int AS completed_last_24h,
       COUNT(*) FILTER (WHERE status = 'FAILED')::int AS failed_count,
       COUNT(*) FILTER (WHERE status = 'CANCELLED')::int AS cancelled_count,
       COUNT(*) FILTER (WHERE status = 'DEAD_LETTER')::int AS dead_letter_job_count,
       COALESCE(
         EXTRACT(EPOCH FROM (NOW() - MIN(available_at) FILTER (WHERE status IN ('QUEUED', 'RETRY_SCHEDULED'))))::int,
         0
       ) AS oldest_queued_age_seconds,
       COALESCE(SUM(attempt_count), 0)::int AS total_attempts,
       COALESCE(SUM(GREATEST(attempt_count - 1, 0)), 0)::int AS total_retries
     FROM background_jobs
     WHERE organization_id = $1`,
    [organizationId]
  );

  const byQueueRes = await client.query(
    `SELECT
       queue_name,
       COUNT(*) FILTER (WHERE status IN ('QUEUED', 'RETRY_SCHEDULED'))::int AS queued,
       COUNT(*) FILTER (WHERE status = 'RUNNING')::int AS running,
       COUNT(*) FILTER (WHERE status = 'COMPLETED')::int AS completed,
       COUNT(*) FILTER (WHERE status = 'DEAD_LETTER')::int AS dead_lettered
     FROM background_jobs
     WHERE organization_id = $1
     GROUP BY queue_name
     ORDER BY queue_name ASC`,
    [organizationId]
  );

  const dlqRes = await client.query(
    `SELECT COUNT(*) FILTER (WHERE status = 'OPEN')::int AS open_dead_letters
     FROM background_job_dead_letters
     WHERE organization_id = $1`,
    [organizationId]
  );

  const s = summaryRes.rows[0] || {};
  return {
    queueDepth: Number(s.queue_depth || 0),
    runningCount: Number(s.running_count || 0),
    retryScheduledCount: Number(s.retry_scheduled_count || 0),
    completedTotal: Number(s.completed_total || 0),
    completedLast24h: Number(s.completed_last_24h || 0),
    failedCount: Number(s.failed_count || 0),
    cancelledCount: Number(s.cancelled_count || 0),
    deadLetterCount: Number(dlqRes.rows[0]?.open_dead_letters || 0),
    deadLetterJobCount: Number(s.dead_letter_job_count || 0),
    oldestQueuedAgeSeconds: Math.max(0, Number(s.oldest_queued_age_seconds || 0)),
    totalAttempts: Number(s.total_attempts || 0),
    totalRetries: Number(s.total_retries || 0),
    queues: byQueueRes.rows
  };
}

module.exports = {
  assertOrganizationActive,
  assertActiveMembership,
  insertJobWithIdempotency,
  findJobById,
  listJobs,
  listJobAttempts,
  listJobEffects,
  claimDueJobs,
  listExpiredRunningJobs,
  insertEffectIfAbsent,
  updateJobProgress,
  markAttemptOutcome,
  closeOpenAttemptsAsTimedOut,
  markJobCompleted,
  markJobRetryOrDeadLetter,
  cancelJob,
  retryJobManually,
  listDeadLetters,
  updateDeadLetterTriage,
  findDeadLetterById,
  createSchedule,
  listSchedules,
  updateScheduleStatus,
  claimDueSchedules,
  advanceScheduleRun,
  listPendingOutboxEvents,
  markOutboxEventPromoted,
  getQueueMetrics
};
