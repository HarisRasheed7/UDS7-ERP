'use strict';

const { jobEngine, createQueueAdapterRegistry } = require('../../../server/src/modules/jobs');

describe('Phase 19 Background Jobs Domain Engine, Scheduler & Adapter Registry', () => {
  it('maps DB lifecycle statuses cleanly to canonical lowercase API statuses', () => {
    expect(jobEngine.normalizeJobApiStatus('QUEUED')).toBe('queued');
    expect(jobEngine.normalizeJobApiStatus('RETRY_SCHEDULED')).toBe('queued');
    expect(jobEngine.normalizeJobApiStatus('RUNNING')).toBe('running');
    expect(jobEngine.normalizeJobApiStatus('COMPLETED')).toBe('completed');
    expect(jobEngine.normalizeJobApiStatus('FAILED')).toBe('failed');
    expect(jobEngine.normalizeJobApiStatus('DEAD_LETTER')).toBe('failed');
    expect(jobEngine.normalizeJobApiStatus('CANCELLED')).toBe('cancelled');
  });

  it('computes exponential/fixed retry backoff and dead-letter transitions deterministically', () => {
    const now = new Date('2026-12-07T10:00:00.000Z');

    expect(
      jobEngine.computeRetryDelayMs({
        attemptNumber: 1,
        backoffStrategy: 'EXPONENTIAL',
        baseBackoffMs: 1000
      })
    ).toBe(1000);
    expect(
      jobEngine.computeRetryDelayMs({
        attemptNumber: 3,
        backoffStrategy: 'EXPONENTIAL',
        baseBackoffMs: 1000
      })
    ).toBe(4000);
    expect(
      jobEngine.computeRetryDelayMs({
        attemptNumber: 3,
        backoffStrategy: 'FIXED',
        baseBackoffMs: 1500
      })
    ).toBe(1500);

    // Retryable transient failure under maxAttempts -> RETRY_SCHEDULED
    const retryTrans = jobEngine.computeJobFailureTransition({
      attemptCount: 1,
      maxAttempts: 3,
      backoffStrategy: 'EXPONENTIAL',
      baseBackoffMs: 500,
      error: new Error('Temporary DB connection reset'),
      nowDate: now
    });
    expect(retryTrans.jobStatus).toBe('RETRY_SCHEDULED');
    expect(retryTrans.attemptStatus).toBe('FAILED');
    expect(retryTrans.deadLetter).toBe(false);
    expect(retryTrans.errorCategory).toBe('TRANSIENT');
    expect(retryTrans.nextAvailableAt).toBe('2026-12-07T10:00:00.500Z');

    // Exhausted retries -> DEAD_LETTER
    const deadExhausted = jobEngine.computeJobFailureTransition({
      attemptCount: 3,
      maxAttempts: 3,
      error: new Error('Still unavailable'),
      nowDate: now
    });
    expect(deadExhausted.jobStatus).toBe('DEAD_LETTER');
    expect(deadExhausted.deadLetter).toBe(true);

    // Authorization or permanent failures bypass retry budget straight to DEAD_LETTER
    const authErr = new Error('Revoked user permission');
    authErr.statusCode = 403;
    const authDead = jobEngine.computeJobFailureTransition({
      attemptCount: 1,
      maxAttempts: 5,
      error: authErr,
      nowDate: now
    });
    expect(authDead.jobStatus).toBe('DEAD_LETTER');
    expect(authDead.errorCategory).toBe('AUTHORIZATION');
    expect(authDead.deadLetter).toBe(true);

    const cancelErr = new Error('Operator cancelled');
    cancelErr.code = 'JOB_CANCELLED';
    const cancelTrans = jobEngine.computeJobFailureTransition({
      attemptCount: 1,
      maxAttempts: 3,
      error: cancelErr
    });
    expect(cancelTrans.jobStatus).toBe('CANCELLED');
    expect(cancelTrans.attemptStatus).toBe('CANCELLED');
    expect(cancelTrans.deadLetter).toBe(false);
  });

  it('evaluates interval and 5-field UTC cron schedules deterministically without eval()', () => {
    const base = new Date('2026-12-07T10:07:30.000Z');

    const byInterval = jobEngine.computeNextScheduleRun({
      intervalSeconds: 120,
      fromDate: base
    });
    expect(byInterval.toISOString()).toBe('2026-12-07T10:09:30.000Z');

    const byCron = jobEngine.computeNextScheduleRun({
      cronExpression: '*/15 * * * *',
      fromDate: base
    });
    expect(byCron.toISOString()).toBe('2026-12-07T10:15:00.000Z');

    const weekdayMorning = jobEngine.computeNextScheduleRun({
      cronExpression: '30 9 * * 1-5',
      fromDate: new Date('2026-12-07T10:00:00.000Z')
    });
    expect(weekdayMorning.toISOString()).toBe('2026-12-08T09:30:00.000Z');

    expect(() =>
      jobEngine.computeNextScheduleRun({ cronExpression: '* *', fromDate: base })
    ).toThrow(/5 whitespace-separated fields/);
  });

  it('maps domain outbox events and safely handles unconfigured or degraded queue adapters', async () => {
    const mapped = jobEngine.mapOutboxEventToJobSpec({
      id: '11111111-1111-4111-8111-111111111111',
      event_type: 'workflow.approval.requested',
      aggregate_type: 'WORKFLOW_INSTANCE',
      aggregate_id: '22222222-2222-4222-8222-222222222222',
      correlation_id: 'corr-abc',
      payload: {
        __tenantMeta: {
          companyId: '33333333-3333-4333-8333-333333333333',
          actorUserId: '44444444-4444-4444-8444-444444444444'
        }
      }
    });
    expect(mapped.jobType).toBe('notifications.outbox.dispatch');
    expect(mapped.queueName).toBe('NOTIFICATIONS');
    expect(mapped.idempotencyKey).toBe('outbox:11111111-1111-4111-8111-111111111111');

    const defaultQueue = createQueueAdapterRegistry();
    expect(defaultQueue.mode).toBe('POSTGRES_DURABLE');
    expect(defaultQueue.isExternalConfigured).toBe(false);
    const localDispatch = await defaultQueue.notifyEnqueued({ id: 'job-1' });
    expect(localDispatch.transport).toBe('POSTGRES_DURABLE');

    const failingExternal = createQueueAdapterRegistry({
      externalAdapter: {
        name: 'BULLMQ_REDIS',
        async enqueue() {
          throw new Error('Redis connection refused');
        }
      }
    });
    const fallbackDispatch = await failingExternal.notifyEnqueued({ id: 'job-2' });
    expect(fallbackDispatch.transport).toBe('POSTGRES_DURABLE_FALLBACK');
    expect(fallbackDispatch.dispatchedExternal).toBe(false);
  });
});
