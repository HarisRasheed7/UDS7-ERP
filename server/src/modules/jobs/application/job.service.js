'use strict';

const { AUDIT_OUTCOMES, PERMISSIONS } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { evaluateAuthorization } = require('../../../authorization');
const { recordAuditEvent } = require('../../../audit');
const { createTenantContext } = require('../../../tenancy');
const { computeRequestHash } = require('../../../middleware');
const { ForbiddenError, NotFoundError, ValidationError } = require('../../../utils/errors');
const engine = require('../domain/engine');
const repo = require('../infrastructure/repositories/job.repository');

function serializeJob(row) {
  if (!row) return null;
  return {
    id: row.id,
    jobId: row.id,
    organizationId: row.organization_id,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    scheduleId: row.schedule_id || null,
    jobType: row.job_type,
    queueName: row.queue_name,
    priority: row.priority,
    status: row.status,
    apiStatus: engine.normalizeJobApiStatus(row.status),
    payload: row.payload || {},
    result: row.result || null,
    idempotencyKey: row.idempotency_key || null,
    correlationId: row.correlation_id || null,
    requestId: row.request_id || null,
    requestedByUserId: row.requested_by_user_id || null,
    serviceIdentity: row.service_identity,
    executionIdentityMode: row.execution_identity_mode,
    requiredPermission: row.required_permission || null,
    attemptCount: row.attempt_count,
    maxAttempts: row.max_attempts,
    backoffStrategy: row.backoff_strategy,
    baseBackoffMs: row.base_backoff_ms,
    timeoutMs: row.timeout_ms,
    availableAt: row.available_at,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    failedAt: row.failed_at,
    cancelledAt: row.cancelled_at,
    cancelledBy: row.cancelled_by || null,
    cancelRequested: Boolean(row.cancel_requested),
    cancelReason: row.cancel_reason || null,
    lockedBy: row.locked_by || null,
    lockExpiresAt: row.lock_expires_at || null,
    progressPercent: Number(row.progress_percent || 0),
    progressMessage: row.progress_message || null,
    lastErrorCode: row.last_error_code || null,
    lastErrorMessage: row.last_error_message || null,
    lastErrorCategory: row.last_error_category || null,
    outboxEventId: row.outbox_event_id || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function serializeAttempt(row) {
  return {
    id: row.id,
    jobId: row.job_id,
    attemptNumber: row.attempt_number,
    workerId: row.worker_id,
    status: row.status,
    errorCode: row.error_code || null,
    errorMessage: row.error_message || null,
    errorCategory: row.error_category || null,
    durationMs: row.duration_ms ?? null,
    startedAt: row.started_at,
    finishedAt: row.finished_at
  };
}

function serializeEffect(row) {
  return {
    id: row.id,
    jobId: row.job_id,
    effectKey: row.effect_key,
    effectType: row.effect_type,
    referenceId: row.reference_id || null,
    effectPayload: row.effect_payload || {},
    appliedAt: row.applied_at
  };
}

function serializeDeadLetter(row) {
  return {
    id: row.id,
    organizationId: row.organization_id,
    jobId: row.job_id,
    jobType: row.job_type,
    queueName: row.queue_name,
    jobStatus: row.job_status || null,
    serviceIdentity: row.service_identity || null,
    executionIdentityMode: row.execution_identity_mode || null,
    failureCategory: row.failure_category,
    failureReason: row.failure_reason,
    attemptCount: row.attempt_count,
    payloadSnapshot: row.payload_snapshot || {},
    status: row.status,
    resolvedBy: row.resolved_by || null,
    resolutionNote: row.resolution_note || null,
    deadLetteredAt: row.dead_lettered_at,
    resolvedAt: row.resolved_at
  };
}

function serializeSchedule(row) {
  return {
    id: row.id,
    organizationId: row.organization_id,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    scheduleKey: row.schedule_key,
    name: row.name,
    description: row.description || null,
    jobType: row.job_type,
    queueName: row.queue_name,
    cronExpression: row.cron_expression || null,
    intervalSeconds: row.interval_seconds ?? null,
    timezone: row.timezone,
    payload: row.payload || {},
    priority: row.priority,
    maxAttempts: row.max_attempts,
    serviceIdentity: row.service_identity,
    executionIdentityMode: row.execution_identity_mode,
    requiredPermission: row.required_permission || null,
    status: row.status,
    lastRunAt: row.last_run_at,
    nextRunAt: row.next_run_at,
    lastJobId: row.last_job_id || null,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function assertSafePayloadTenantBoundary(payload, organizationId) {
  if (
    payload &&
    typeof payload === 'object' &&
    payload.organizationId &&
    String(payload.organizationId) !== String(organizationId)
  ) {
    throw new ForbiddenError('Job payload cannot target another organization.');
  }
}

function createJobCancelledError(reason = 'Background job cancelled by operator.') {
  const err = new Error(reason);
  err.code = 'JOB_CANCELLED';
  return err;
}

/**
 * Enqueues a durable tenant-isolated background job with idempotency verification,
 * registered handler validation, and controlled service/requester execution identity.
 */
async function enqueueJob({
  pool,
  tenantContext,
  tenantCache = null,
  registry,
  queueAdapter = null,
  payload,
  idempotencyKey = null,
  context = {}
}) {
  const definition = registry.get(payload.jobType);
  if (!definition) {
    throw new ValidationError(`Unsupported background job type "${payload.jobType}".`, [
      {
        field: 'jobType',
        code: 'UNKNOWN_JOB_TYPE',
        message: 'Requested jobType is not registered.'
      }
    ]);
  }

  assertSafePayloadTenantBoundary(payload.payload, tenantContext.organizationId);

  const effectiveCompanyId = payload.companyId || tenantContext.companyId || null;
  const effectiveBranchId = payload.branchId || tenantContext.branchId || null;

  // Enforce requester permission for the specific registered workload (even beyond generic jobs.queue.enqueue)
  if (tenantContext.userId && definition.requiredPermission) {
    const decision = await evaluateAuthorization({
      pool,
      tenantContext,
      permissionCode: definition.requiredPermission,
      scope: {
        companyId: effectiveCompanyId || undefined,
        branchId: effectiveBranchId || undefined
      },
      tenantCache
    });
    if (!decision.allowed) {
      throw new ForbiddenError(
        `Missing required workload permission "${definition.requiredPermission}" for jobType "${payload.jobType}".`
      );
    }
  }

  const effectiveIdempotencyKey = idempotencyKey || payload.idempotencyKey || null;
  const availableAt = new Date(Date.now() + Number(payload.delaySeconds || 0) * 1000).toISOString();
  const requestHash = effectiveIdempotencyKey
    ? computeRequestHash({
        method: 'JOB_ENQUEUE',
        routeSignature: payload.jobType,
        body: {
          queueName: payload.queueName || definition.queueName,
          companyId: effectiveCompanyId,
          branchId: effectiveBranchId,
          payload: payload.payload || {}
        }
      })
    : null;

  const inserted = await withTenantTransaction(pool, tenantContext, async (client) => {
    await repo.assertOrganizationActive(client, tenantContext.organizationId);

    const outcome = await repo.insertJobWithIdempotency(client, tenantContext.organizationId, {
      companyId: effectiveCompanyId,
      branchId: effectiveBranchId,
      jobType: payload.jobType,
      queueName: payload.queueName || definition.queueName,
      priority: payload.priority ?? 50,
      payload: payload.payload || {},
      idempotencyKey: effectiveIdempotencyKey,
      requestHash,
      correlationId: context.correlationId || tenantContext.correlationId || null,
      requestId: context.requestId || tenantContext.requestId || null,
      requestedByUserId: tenantContext.userId || null,
      serviceIdentity: definition.serviceIdentity,
      executionIdentityMode: definition.executionIdentityMode,
      requiredPermission: definition.requiredPermission,
      maxAttempts: payload.maxAttempts || definition.defaultMaxAttempts,
      backoffStrategy: payload.backoffStrategy || definition.backoffStrategy,
      baseBackoffMs: payload.baseBackoffMs || definition.baseBackoffMs,
      timeoutMs: payload.timeoutMs || definition.timeoutMs,
      availableAt
    });

    if (!outcome.replayed) {
      await recordAuditEvent(client, tenantContext, {
        action: 'BACKGROUND_JOB_ENQUEUED',
        entityType: 'BACKGROUND_JOB',
        entityId: outcome.job.id,
        outcome: AUDIT_OUTCOMES.SUCCESS,
        module: 'jobs',
        summary: `Enqueued ${outcome.job.job_type} on queue ${outcome.job.queue_name}`,
        newState: {
          jobType: outcome.job.job_type,
          queueName: outcome.job.queue_name,
          serviceIdentity: outcome.job.service_identity
        },
        ipAddress: context.ip || null
      });
    }

    return outcome;
  });

  const serialized = serializeJob(inserted.job);
  if (!inserted.replayed && queueAdapter) {
    await queueAdapter.notifyEnqueued(serialized);
  }

  return {
    jobId: serialized.id,
    status: serialized.apiStatus,
    lifecycleStatus: serialized.status,
    replayed: inserted.replayed,
    job: serialized
  };
}

async function listJobs({ pool, tenantContext, query = {} }) {
  const result = await withTenantTransaction(pool, tenantContext, async (client) =>
    repo.listJobs(client, tenantContext.organizationId, query)
  );
  return {
    ...result,
    items: result.items.map(serializeJob)
  };
}

async function getJobDetail({ pool, tenantContext, jobId }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const job = await repo.findJobById(client, tenantContext.organizationId, jobId);
    if (!job) {
      throw new NotFoundError('Requested background job was not found.');
    }

    const [attempts, effects] = await Promise.all([
      repo.listJobAttempts(client, tenantContext.organizationId, jobId),
      repo.listJobEffects(client, tenantContext.organizationId, jobId)
    ]);

    const serialized = serializeJob(job);
    return {
      jobId: serialized.id,
      status: serialized.apiStatus,
      lifecycleStatus: serialized.status,
      job: serialized,
      attempts: attempts.map(serializeAttempt),
      effects: effects.map(serializeEffect)
    };
  });
}

async function cancelJob({ pool, tenantContext, jobId, reason, context = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const outcome = await repo.cancelJob(client, tenantContext.organizationId, jobId, {
      userId: tenantContext.userId,
      reason
    });
    if (!outcome) {
      throw new NotFoundError('Requested background job was not found.');
    }

    if (!outcome.alreadyTerminal) {
      await recordAuditEvent(client, tenantContext, {
        action: 'BACKGROUND_JOB_CANCELLED',
        entityType: 'BACKGROUND_JOB',
        entityId: outcome.job.id,
        outcome: AUDIT_OUTCOMES.SUCCESS,
        module: 'jobs',
        summary: outcome.cancellationRequested
          ? `Requested cooperative cancellation of running job ${outcome.job.job_type}`
          : `Cancelled queued job ${outcome.job.job_type}`,
        newState: {
          status: outcome.job.status,
          cancelRequested: outcome.job.cancel_requested,
          reason
        },
        ipAddress: context.ip || null
      });
    }

    const serialized = serializeJob(outcome.job);
    return {
      jobId: serialized.id,
      status: serialized.apiStatus,
      lifecycleStatus: serialized.status,
      cancellationRequested: Boolean(outcome.cancellationRequested),
      job: serialized
    };
  });
}

async function retryJob({ pool, tenantContext, jobId, note = null, context = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const updated = await repo.retryJobManually(client, tenantContext.organizationId, jobId, {
      userId: tenantContext.userId,
      note
    });
    if (!updated) {
      throw new NotFoundError('Requested background job was not found.');
    }

    await recordAuditEvent(client, tenantContext, {
      action: 'BACKGROUND_JOB_RETRIED',
      entityType: 'BACKGROUND_JOB',
      entityId: updated.id,
      outcome: AUDIT_OUTCOMES.SUCCESS,
      module: 'jobs',
      summary: `Manually requeued job ${updated.job_type}`,
      newState: { status: updated.status, maxAttempts: updated.max_attempts, note },
      ipAddress: context.ip || null
    });

    const serialized = serializeJob(updated);
    return {
      jobId: serialized.id,
      status: serialized.apiStatus,
      lifecycleStatus: serialized.status,
      job: serialized
    };
  });
}

async function listDeadLetters({ pool, tenantContext, query = {} }) {
  const result = await withTenantTransaction(pool, tenantContext, async (client) =>
    repo.listDeadLetters(client, tenantContext.organizationId, query)
  );
  return {
    ...result,
    items: result.items.map(serializeDeadLetter)
  };
}

async function resolveDeadLetter({
  pool,
  tenantContext,
  deadLetterId,
  action = 'REQUEUE',
  note = null,
  context = {}
}) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const dlq = await repo.findDeadLetterById(client, tenantContext.organizationId, deadLetterId);
    if (!dlq) {
      throw new NotFoundError('Dead-letter entry was not found.');
    }

    let updatedJob = null;
    let updatedDlq = null;
    if (action === 'REQUEUE') {
      updatedJob = await repo.retryJobManually(client, tenantContext.organizationId, dlq.job_id, {
        userId: tenantContext.userId,
        note
      });
      updatedDlq = await repo.findDeadLetterById(
        client,
        tenantContext.organizationId,
        deadLetterId
      );
    } else {
      const targetStatus = action === 'DISCARD' ? 'DISCARDED' : 'RESOLVED';
      updatedDlq = await repo.updateDeadLetterTriage(
        client,
        tenantContext.organizationId,
        deadLetterId,
        { status: targetStatus, userId: tenantContext.userId, note }
      );
    }

    await recordAuditEvent(client, tenantContext, {
      action: `BACKGROUND_JOB_DLQ_${action}`,
      entityType: 'BACKGROUND_JOB_DEAD_LETTER',
      entityId: deadLetterId,
      outcome: AUDIT_OUTCOMES.SUCCESS,
      module: 'jobs',
      summary: `Dead-letter triage ${action} for ${dlq.job_type}`,
      newState: { status: updatedDlq?.status, note },
      ipAddress: context.ip || null
    });

    return {
      deadLetter: serializeDeadLetter(updatedDlq),
      job: serializeJob(updatedJob)
    };
  });
}

async function listSchedules({ pool, tenantContext }) {
  const rows = await withTenantTransaction(pool, tenantContext, async (client) =>
    repo.listSchedules(client, tenantContext.organizationId)
  );
  return rows.map(serializeSchedule);
}

async function createSchedule({ pool, tenantContext, registry, payload, context = {} }) {
  const definition = registry.get(payload.jobType);
  if (!definition) {
    throw new ValidationError(`Unsupported background job type "${payload.jobType}".`);
  }
  assertSafePayloadTenantBoundary(payload.payload, tenantContext.organizationId);

  let nextRunAt;
  try {
    nextRunAt = engine.computeNextScheduleRun({
      intervalSeconds: payload.intervalSeconds,
      cronExpression: payload.cronExpression,
      fromDate: new Date()
    });
  } catch (err) {
    throw new ValidationError(err.message);
  }

  return withTenantTransaction(pool, tenantContext, async (client) => {
    await repo.assertOrganizationActive(client, tenantContext.organizationId);

    const created = await repo.createSchedule(client, tenantContext.organizationId, {
      companyId: payload.companyId || tenantContext.companyId || null,
      branchId: payload.branchId || tenantContext.branchId || null,
      scheduleKey: payload.scheduleKey,
      name: payload.name,
      description: payload.description || null,
      jobType: payload.jobType,
      queueName: payload.queueName || definition.queueName,
      cronExpression: payload.cronExpression || null,
      intervalSeconds: payload.intervalSeconds || null,
      timezone: payload.timezone || 'UTC',
      payload: payload.payload || {},
      priority: payload.priority ?? 50,
      maxAttempts: payload.maxAttempts || definition.defaultMaxAttempts,
      serviceIdentity: definition.serviceIdentity,
      executionIdentityMode: definition.executionIdentityMode,
      requiredPermission: definition.requiredPermission,
      status: payload.status || 'ACTIVE',
      nextRunAt: nextRunAt.toISOString(),
      userId: tenantContext.userId
    });

    await recordAuditEvent(client, tenantContext, {
      action: 'BACKGROUND_JOB_SCHEDULE_CREATED',
      entityType: 'BACKGROUND_JOB_SCHEDULE',
      entityId: created.id,
      outcome: AUDIT_OUTCOMES.SUCCESS,
      module: 'jobs',
      summary: `Created recurring job schedule ${created.schedule_key} (${created.job_type})`,
      newState: { status: created.status, jobType: created.job_type },
      ipAddress: context.ip || null
    });

    return serializeSchedule(created);
  });
}

async function updateScheduleStatus({ pool, tenantContext, scheduleId, status, context = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const nextRunAt = status === 'ACTIVE' ? new Date().toISOString() : null;
    const updated = await repo.updateScheduleStatus(
      client,
      tenantContext.organizationId,
      scheduleId,
      {
        status,
        userId: tenantContext.userId,
        nextRunAt
      }
    );
    if (!updated) {
      throw new NotFoundError('Background job schedule was not found.');
    }

    await recordAuditEvent(client, tenantContext, {
      action: 'BACKGROUND_JOB_SCHEDULE_STATUS_UPDATED',
      entityType: 'BACKGROUND_JOB_SCHEDULE',
      entityId: updated.id,
      outcome: AUDIT_OUTCOMES.SUCCESS,
      module: 'jobs',
      summary: `Changed schedule ${updated.schedule_key} status to ${status}`,
      newState: { status: updated.status },
      ipAddress: context.ip || null
    });

    return serializeSchedule(updated);
  });
}

async function getQueueMetrics({ pool, tenantContext }) {
  return withTenantTransaction(pool, tenantContext, async (client) =>
    repo.getQueueMetrics(client, tenantContext.organizationId)
  );
}

/**
 * Executes a single claimed background job inside an isolated tenant RLS transaction
 * verifying organization activity, requester scope/permissions (`REQUESTER_SCOPED`),
 * cooperative cancellation, timeout bounds, and at-most-once side-effect recording.
 */
async function executeClaimedJob(
  {
    pool,
    organizationId,
    tenantCache = null,
    registry,
    channelRegistry = null,
    streamBroker = null,
    context = {}
  },
  claimedItem
) {
  const { job, attempt } = claimedItem;
  const startedMs = Date.now();
  const definition = registry.get(job.job_type);

  const checkCancellation = async () => {
    const live = await withTenantTransaction(pool, { organizationId }, (txClient) =>
      repo.findJobById(txClient, organizationId, job.id)
    );
    return Boolean(live && (live.cancel_requested || live.status === 'CANCELLED'));
  };

  try {
    if (!definition) {
      const unknownErr = new Error(`No worker handler registered for jobType "${job.job_type}".`);
      unknownErr.code = 'UNKNOWN_JOB_TYPE';
      unknownErr.permanent = true;
      throw unknownErr;
    }

    if (await checkCancellation()) {
      throw createJobCancelledError(job.cancel_reason || 'Cancelled prior to worker execution');
    }

    const isRequesterScoped = job.execution_identity_mode === 'REQUESTER_SCOPED';
    if (isRequesterScoped && !job.requested_by_user_id) {
      throw new ForbiddenError('Requester identity missing for requester-scoped job execution.');
    }

    const execTenantContext = createTenantContext({
      organizationId,
      userId: isRequesterScoped ? job.requested_by_user_id : null,
      actorType: isRequesterScoped ? 'USER' : 'SYSTEM_JOB',
      companyId: job.company_id || null,
      branchId: job.branch_id || null,
      correlationId: job.correlation_id || context.correlationId || null,
      requestId: job.request_id || context.requestId || null
    });

    // Re-evaluate live authorization BEFORE handler runs when executing under REQUESTER_SCOPED mode
    if (isRequesterScoped) {
      const decision = await evaluateAuthorization({
        pool,
        tenantContext: execTenantContext,
        permissionCode: job.required_permission || PERMISSIONS.JOBS_QUEUE_ENQUEUE,
        scope: {
          companyId: job.company_id || undefined,
          branchId: job.branch_id || undefined
        },
        tenantCache
      });
      if (!decision.allowed) {
        throw new ForbiddenError(
          `Requester authorization revoked or denied for "${job.required_permission}".`
        );
      }
    }

    const resultPayload = await withTenantTransaction(pool, execTenantContext, async (client) => {
      await repo.assertOrganizationActive(client, organizationId);
      if (job.requested_by_user_id) {
        await repo.assertActiveMembership(client, organizationId, job.requested_by_user_id);
      }

      const handlerCtx = {
        job,
        pool,
        client,
        tenantContext: execTenantContext,
        serviceIdentity: job.service_identity,
        channelRegistry,
        streamBroker,
        context,
        isCancellationRequested: checkCancellation,
        async updateProgress(percent, message) {
          return withTenantTransaction(pool, { organizationId }, (txClient) =>
            repo.updateJobProgress(txClient, organizationId, job.id, percent, message)
          );
        },
        async recordEffectOnce(effectKey, meta, fn) {
          const inserted = await repo.insertEffectIfAbsent(client, organizationId, job.id, {
            effectKey,
            effectType: meta?.effectType || 'DOMAIN_EFFECT',
            referenceId: meta?.referenceId || null,
            effectPayload: meta?.effectPayload || {}
          });
          if (!inserted) {
            return { applied: false, skippedDuplicate: true, value: null };
          }
          const value = typeof fn === 'function' ? await fn(client, inserted) : inserted;
          return { applied: true, skippedDuplicate: false, value };
        },
        async commitEffectOnce(effectKey, meta, fn) {
          return withTenantTransaction(pool, execTenantContext, async (fxClient) => {
            const inserted = await repo.insertEffectIfAbsent(fxClient, organizationId, job.id, {
              effectKey,
              effectType: meta?.effectType || 'COMMITTED_EFFECT',
              referenceId: meta?.referenceId || null,
              effectPayload: meta?.effectPayload || {}
            });
            if (!inserted) {
              return { applied: false, skippedDuplicate: true, value: null };
            }
            const value = typeof fn === 'function' ? await fn(fxClient, inserted) : inserted;
            return { applied: true, skippedDuplicate: false, value };
          });
        }
      };

      let timerHandle = null;
      try {
        const timeoutPromise = new Promise((_, reject) => {
          timerHandle = setTimeout(
            () => {
              const timeoutErr = new Error(
                `Job "${job.job_type}" exceeded timeout budget of ${job.timeout_ms}ms.`
              );
              timeoutErr.code = 'JOB_TIMEOUT';
              reject(timeoutErr);
            },
            Number(job.timeout_ms || 30000)
          );
          if (typeof timerHandle.unref === 'function') {
            timerHandle.unref();
          }
        });

        return await Promise.race([
          Promise.resolve(definition.handler(job.payload || {}, handlerCtx)),
          timeoutPromise
        ]);
      } finally {
        if (timerHandle) clearTimeout(timerHandle);
      }
    });

    if (await checkCancellation()) {
      throw createJobCancelledError(job.cancel_reason || 'Cancelled during execution');
    }

    const durationMs = Date.now() - startedMs;
    const finalJob = await withTenantTransaction(pool, { organizationId }, async (client) => {
      await repo.markAttemptOutcome(client, organizationId, attempt.id, {
        status: 'SUCCEEDED',
        durationMs
      });
      return repo.markJobCompleted(client, organizationId, job.id, resultPayload || {});
    });

    return { outcome: 'COMPLETED', job: serializeJob(finalJob) };
  } catch (err) {
    const durationMs = Date.now() - startedMs;
    const cancelPending = err?.code !== 'JOB_CANCELLED' && (await checkCancellation());
    const effectiveError = cancelPending
      ? createJobCancelledError(job.cancel_reason || 'Cancelled while running')
      : err;

    const transition = engine.computeJobFailureTransition({
      attemptCount: job.attempt_count,
      maxAttempts: job.max_attempts,
      backoffStrategy: job.backoff_strategy,
      baseBackoffMs: job.base_backoff_ms,
      error: effectiveError
    });

    const failedJob = await withTenantTransaction(pool, { organizationId }, async (client) => {
      await repo.markAttemptOutcome(client, organizationId, attempt.id, {
        status: transition.attemptStatus,
        durationMs,
        errorCode: effectiveError?.code || 'JOB_ERROR',
        errorMessage: effectiveError?.message || 'Job execution failed',
        errorCategory: transition.errorCategory
      });

      const updated = await repo.markJobRetryOrDeadLetter(client, organizationId, job, transition, {
        errorCode: effectiveError?.code || 'JOB_ERROR',
        errorMessage: effectiveError?.message || 'Job execution failed'
      });

      if (transition.deadLetter || transition.errorCategory === 'AUTHORIZATION') {
        await recordAuditEvent(
          client,
          createTenantContext({
            organizationId,
            userId: job.requested_by_user_id || null,
            actorType: 'SYSTEM_JOB',
            correlationId: job.correlation_id || null
          }),
          {
            action:
              transition.errorCategory === 'AUTHORIZATION'
                ? 'BACKGROUND_JOB_AUTHORIZATION_DENIED'
                : 'BACKGROUND_JOB_DEAD_LETTERED',
            entityType: 'BACKGROUND_JOB',
            entityId: job.id,
            outcome:
              transition.errorCategory === 'AUTHORIZATION'
                ? AUDIT_OUTCOMES.DENIED
                : AUDIT_OUTCOMES.FAILURE,
            module: 'jobs',
            summary: effectiveError?.message || `Job ${job.job_type} moved to ${updated.status}`,
            newState: {
              status: updated.status,
              errorCategory: transition.errorCategory,
              attemptCount: updated.attempt_count
            }
          }
        );
      }

      return updated;
    });

    return {
      outcome: failedJob.status,
      errorCategory: transition.errorCategory,
      job: serializeJob(failedJob)
    };
  }
}

/**
 * Claims and executes due jobs for an organization:
 * 1) Reclaims expired stale worker leases,
 * 2) Materializes due recurring schedules cleanly inside tenant isolation,
 * 3) Optionally promotes pending `domain_outbox_events`,
 * 4) Claims pending jobs via `FOR UPDATE SKIP LOCKED` and runs each inside its own RLS transaction.
 */
async function processPendingJobs({
  pool,
  tenantContext,
  tenantCache = null,
  registry,
  channelRegistry = null,
  streamBroker = null,
  options = {},
  context = {}
}) {
  const organizationId = tenantContext.organizationId;
  const workerId = options.workerId || `worker-${process.pid}`;
  const reclaimStaleLeases = options.reclaimStaleLeases !== false;
  const includeDueSchedules = options.includeDueSchedules !== false;
  const promoteOutbox = Boolean(options.promoteOutbox);
  const limit = Number(options.limit || 25);

  const prepAndClaimed = await withTenantTransaction(
    pool,
    createTenantContext({
      organizationId,
      actorType: 'SYSTEM_JOB',
      correlationId: tenantContext.correlationId
    }),
    async (client) => {
      await repo.assertOrganizationActive(client, organizationId);

      let reclaimedCount = 0;
      if (reclaimStaleLeases) {
        const expired = await repo.listExpiredRunningJobs(client, organizationId);
        for (const row of expired) {
          const timeoutErr = {
            code: 'JOB_TIMEOUT',
            message: 'Worker lock lease expired prior to completion.'
          };
          const transition = engine.computeJobFailureTransition({
            attemptCount: row.attempt_count,
            maxAttempts: row.max_attempts,
            backoffStrategy: row.backoff_strategy,
            baseBackoffMs: row.base_backoff_ms,
            error: timeoutErr
          });
          await repo.closeOpenAttemptsAsTimedOut(client, organizationId, row.id);
          await repo.markJobRetryOrDeadLetter(client, organizationId, row, transition, {
            errorCode: 'LEASE_EXPIRED',
            errorMessage: timeoutErr.message
          });
          reclaimedCount++;
        }
      }

      let schedulesTriggered = 0;
      if (includeDueSchedules) {
        const dueSchedules = await repo.claimDueSchedules(client, organizationId, 20);
        for (const s of dueSchedules) {
          const def = registry.get(s.job_type);
          if (!def) continue;
          const slotKey = engine.buildScheduleSlotIdempotencyKey(s.id, s.next_run_at || new Date());
          const enqueued = await repo.insertJobWithIdempotency(client, organizationId, {
            companyId: s.company_id || null,
            branchId: s.branch_id || null,
            scheduleId: s.id,
            jobType: s.job_type,
            queueName: s.queue_name || def.queueName,
            priority: s.priority,
            payload: { ...(s.payload || {}), __scheduleKey: s.schedule_key },
            idempotencyKey: slotKey,
            requestedByUserId: s.created_by || null,
            serviceIdentity: s.service_identity || def.serviceIdentity,
            executionIdentityMode: s.execution_identity_mode || def.executionIdentityMode,
            requiredPermission: s.required_permission || def.requiredPermission,
            maxAttempts: s.max_attempts || def.defaultMaxAttempts,
            backoffStrategy: def.backoffStrategy,
            baseBackoffMs: def.baseBackoffMs,
            timeoutMs: def.timeoutMs
          });
          const nextRun = engine.computeNextScheduleRun({
            intervalSeconds: s.interval_seconds,
            cronExpression: s.cron_expression,
            fromDate: new Date()
          });
          await repo.advanceScheduleRun(client, organizationId, s.id, {
            lastJobId: enqueued.job.id,
            nextRunAt: nextRun.toISOString()
          });
          if (!enqueued.replayed) schedulesTriggered++;
        }
      }

      let outboxPromoted = 0;
      if (promoteOutbox) {
        const outboxRows = await repo.listPendingOutboxEvents(client, organizationId, 25);
        for (const row of outboxRows) {
          const spec = engine.mapOutboxEventToJobSpec(row);
          const def = registry.get(spec.jobType);
          if (!def) continue;
          await repo.insertJobWithIdempotency(client, organizationId, {
            ...spec,
            serviceIdentity: def.serviceIdentity,
            executionIdentityMode: def.executionIdentityMode,
            requiredPermission: def.requiredPermission,
            maxAttempts: def.defaultMaxAttempts,
            backoffStrategy: def.backoffStrategy,
            baseBackoffMs: def.baseBackoffMs,
            timeoutMs: def.timeoutMs
          });
          await repo.markOutboxEventPromoted(client, row.id);
          outboxPromoted++;
        }
      }

      const claimed = await repo.claimDueJobs(client, organizationId, {
        queueName: options.queueName || undefined,
        limit,
        workerId
      });

      return { reclaimedCount, schedulesTriggered, outboxPromoted, claimed };
    }
  );

  const results = [];
  for (const claimedItem of prepAndClaimed.claimed) {
    const res = await executeClaimedJob(
      { pool, organizationId, tenantCache, registry, channelRegistry, streamBroker, context },
      claimedItem
    );
    results.push(res);
  }

  return {
    organizationId,
    workerId,
    reclaimedCount: prepAndClaimed.reclaimedCount,
    schedulesTriggered: prepAndClaimed.schedulesTriggered,
    outboxPromoted: prepAndClaimed.outboxPromoted,
    processedCount: results.length,
    completedCount: results.filter((r) => r.outcome === 'COMPLETED').length,
    retryScheduledCount: results.filter((r) => r.outcome === 'RETRY_SCHEDULED').length,
    deadLetteredCount: results.filter((r) => r.outcome === 'DEAD_LETTER').length,
    cancelledCount: results.filter((r) => r.outcome === 'CANCELLED').length,
    results
  };
}

module.exports = {
  serializeJob,
  serializeSchedule,
  serializeDeadLetter,
  enqueueJob,
  listJobs,
  getJobDetail,
  cancelJob,
  retryJob,
  listDeadLetters,
  resolveDeadLetter,
  listSchedules,
  createSchedule,
  updateScheduleStatus,
  getQueueMetrics,
  processPendingJobs
};
