'use strict';

const crypto = require('crypto');
const { createServerApp } = require('../../../server/src/app');
const { loadServerConfig } = require('../../../server/src/config/environment');
const {
  createDbPool,
  closeDbPool,
  withTransaction,
  withTenantTransaction
} = require('../../../server/src/database');
const { migrateUp } = require('../../../database/migrator');
const { PERMISSIONS, PERMISSION_SCOPES } = require('../../../shared');
const { TenantCache } = require('../../../server/src/tenancy');

describe('Phase 19 Live PostgreSQL Background Jobs: Exactly-Once Effects, Retries, DLQ, Schedules, Auth & RLS', () => {
  let pool;
  let testConfig;
  const createdUserIds = [];

  beforeAll(async () => {
    const envConfig = loadServerConfig();
    testConfig = loadServerConfig({
      ...process.env,
      NODE_ENV: 'test',
      DB_POOL_MAX: '10',
      TEST_DATABASE_URL: envConfig.TEST_DATABASE_URL || process.env.TEST_DATABASE_URL
    });
    pool = createDbPool(testConfig);
    await migrateUp(pool);
  });

  afterAll(async () => {
    if (pool && createdUserIds.length > 0) {
      await withTransaction(pool, async (client) => {
        await client.query('DELETE FROM user_sessions WHERE user_id = ANY($1::uuid[])', [
          createdUserIds
        ]);
        await client.query('DELETE FROM auth_tokens WHERE user_id = ANY($1::uuid[])', [
          createdUserIds
        ]);
      }).catch(() => {});
    }
    await closeDbPool(pool);
  });

  async function registerVerifyLogin(app, tokens, prefix) {
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@jobs.test`;
    const password = 'JobsWorker#2026!';
    const regRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email, password, fullName: `${prefix} User` }
    });
    const userId = regRes.json().data.user.id;
    createdUserIds.push(userId);

    const verifyEv = tokens
      .filter((t) => t.user.id === userId && t.type === 'EMAIL_VERIFICATION')
      .pop();
    await app.inject({
      method: 'POST',
      url: '/api/v1/auth/verify-email',
      payload: { token: verifyEv.token }
    });

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email, password }
    });
    return { userId, email, accessToken: loginRes.json().data.accessToken };
  }

  async function addMemberWithCustomRole(app, ownerToken, orgId, userId, permissionCodes) {
    await app.inject({
      method: 'POST',
      url: '/api/v1/organizations/current/members',
      headers: { authorization: `Bearer ${ownerToken}`, 'x-organization-id': orgId },
      payload: { userId, status: 'ACTIVE', isOwner: false }
    });

    const roleRes = await app.inject({
      method: 'POST',
      url: '/api/v1/roles',
      headers: { authorization: `Bearer ${ownerToken}`, 'x-organization-id': orgId },
      payload: {
        code: `JOB_ROLE_${crypto.randomUUID().slice(0, 6).toUpperCase()}`,
        name: 'Scoped Job Role',
        description: 'Custom scoped role for Phase 19 test',
        grants: permissionCodes.map((code) => ({ code, effect: 'ALLOW' }))
      }
    });
    expect(roleRes.statusCode).toBe(201);
    const roleId = roleRes.json().data.role.id;

    const assignRes = await app.inject({
      method: 'POST',
      url: `/api/v1/users/${userId}/roles`,
      headers: { authorization: `Bearer ${ownerToken}`, 'x-organization-id': orgId },
      payload: { roleId, scopeType: PERMISSION_SCOPES.ORGANIZATION }
    });
    expect([200, 201]).toContain(assignRes.statusCode);
    return assignRes.json().data.assignment.id;
  }

  it('proves 202 enqueue, idempotency, retry recovery with zero duplicate business effects, requester permission re-check, schedules, DLQ replay & FORCE RLS', async () => {
    const tokens = [];
    const tenantCache = new TenantCache();

    // Tracks actual committed side effects (stock/ledger postings) across crash + retry + manual replay
    let committedStockPostings = 0;
    let stepTwoMode = 'TRANSIENT_FAIL';
    let permanentJobShouldFail = true;
    let exportHandlerExecutions = 0;
    const brokerNotifications = [];

    const app = createServerApp({
      config: testConfig,
      logger: false,
      dbPool: pool,
      tenantCache,
      rateLimit: false,
      onAuthTokenIssued: (ev) => tokens.push(ev),
      jobQueueAdapter: {
        name: 'TEST_EXTERNAL_BRIDGE',
        async enqueue(envelope) {
          brokerNotifications.push(envelope.id);
          return { externalJobId: `ext_${envelope.id}` };
        }
      },
      customJobHandlers: {
        'inventory.stock.post': {
          queueName: 'DEFAULT',
          serviceIdentity: 'SYNC_WORKER',
          executionIdentityMode: 'SCOPED_SERVICE_IDENTITY',
          requiredPermission: PERMISSIONS.JOBS_QUEUE_ENQUEUE,
          defaultMaxAttempts: 3,
          backoffStrategy: 'FIXED',
          baseBackoffMs: 10,
          async handler(payload, ctx) {
            await ctx.updateProgress(35, 'Applying atomic stock movement');
            // Step 1 commits idempotent side effect via unique `background_job_effects`
            const fx = await ctx.commitEffectOnce(
              `stock.move:${payload.movementRef}`,
              {
                effectType: 'STOCK_LEDGER_POST',
                referenceId: payload.movementRef,
                effectPayload: { qty: payload.qty }
              },
              async () => {
                committedStockPostings += 1;
                return { ledgerPosted: true, ref: payload.movementRef };
              }
            );

            // Step 2 crashes AFTER step 1 committed on attempt #1, then succeeds on retry #2!
            if (stepTwoMode === 'TRANSIENT_FAIL') {
              stepTwoMode = 'SUCCEED';
              throw new Error('Downstream warehouse webhook timeout after ledger post');
            }
            if (payload.forcePermanent && permanentJobShouldFail) {
              const err = new Error('Invalid warehouse mapping (permanent)');
              err.permanent = true;
              throw err;
            }

            await ctx.updateProgress(100, 'Stock posting and sync finished');
            return {
              movementRef: payload.movementRef,
              effectAppliedThisRun: fx.applied,
              skippedDuplicateEffect: fx.skippedDuplicate
            };
          }
        },
        'reports.export.custom': {
          queueName: 'EXPORTS',
          serviceIdentity: 'REPORT_WORKER',
          executionIdentityMode: 'REQUESTER_SCOPED',
          requiredPermission: PERMISSIONS.AUDIT_LOGS_EXPORT,
          defaultMaxAttempts: 2,
          backoffStrategy: 'FIXED',
          baseBackoffMs: 10,
          async handler(payload, ctx) {
            exportHandlerExecutions += 1;
            return { exportedBy: ctx.tenantContext.userId, dataset: payload.dataset };
          }
        }
      }
    });

    const ownerA = await registerVerifyLogin(app, tokens, 'jobsOwnerA');
    const exporterA = await registerVerifyLogin(app, tokens, 'jobsExporterA');
    const ownerB = await registerVerifyLogin(app, tokens, 'jobsOwnerB');

    // Provision Org A and Org B
    const orgARes = await app.inject({
      method: 'POST',
      url: '/api/v1/organizations',
      headers: { authorization: `Bearer ${ownerA.accessToken}` },
      payload: {
        code: `jobs_org_a_${crypto.randomUUID().slice(0, 6)}`,
        name: 'Jobs Org A',
        defaultCurrency: 'USD'
      }
    });
    const orgAId = orgARes.json().data.organization.id;

    const orgBRes = await app.inject({
      method: 'POST',
      url: '/api/v1/organizations',
      headers: { authorization: `Bearer ${ownerB.accessToken}` },
      payload: {
        code: `jobs_org_b_${crypto.randomUUID().slice(0, 6)}`,
        name: 'Jobs Org B',
        defaultCurrency: 'USD'
      }
    });
    const orgBId = orgBRes.json().data.organization.id;

    const assignmentId = await addMemberWithCustomRole(
      app,
      ownerA.accessToken,
      orgAId,
      exporterA.userId,
      [PERMISSIONS.JOBS_QUEUE_VIEW, PERMISSIONS.JOBS_QUEUE_ENQUEUE, PERMISSIONS.AUDIT_LOGS_EXPORT]
    );

    // 1. Cross-tenant payload injection blocked fail-closed (docs/10 Sec 71 & 119)
    const crossPayloadRes = await app.inject({
      method: 'POST',
      url: '/api/v1/jobs',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        jobType: 'consistency.ledger.check',
        payload: { organizationId: orgBId }
      }
    });
    expect(crossPayloadRes.statusCode).toBe(403);

    // 2. 202 Accepted Enqueue + Idempotency Replay & Conflict (docs/14 Sec 76 & docs/PHASES Phase 19)
    const idemKey = `stock-post-${crypto.randomUUID()}`;
    const enq1 = await app.inject({
      method: 'POST',
      url: '/api/v1/jobs',
      headers: {
        authorization: `Bearer ${ownerA.accessToken}`,
        'x-organization-id': orgAId,
        'idempotency-key': idemKey
      },
      payload: {
        jobType: 'inventory.stock.post',
        payload: { movementRef: 'MV-2026-001', qty: 5 }
      }
    });
    expect(enq1.statusCode).toBe(202);
    expect(enq1.json().data.status).toBe('queued');
    const stockJobId = enq1.json().data.jobId;
    expect(brokerNotifications).toContain(stockJobId);

    // Duplicate identical request replays cleanly without creating a second job
    const enqReplay = await app.inject({
      method: 'POST',
      url: '/api/v1/jobs',
      headers: {
        authorization: `Bearer ${ownerA.accessToken}`,
        'x-organization-id': orgAId,
        'idempotency-key': idemKey
      },
      payload: {
        jobType: 'inventory.stock.post',
        payload: { movementRef: 'MV-2026-001', qty: 5 }
      }
    });
    expect(enqReplay.statusCode).toBe(202);
    expect(enqReplay.json().data.replayed).toBe(true);
    expect(enqReplay.json().data.jobId).toBe(stockJobId);

    // Reusing same idempotency key with DIFFERENT payload rejects 409 CONFLICT
    const enqConflict = await app.inject({
      method: 'POST',
      url: '/api/v1/jobs',
      headers: {
        authorization: `Bearer ${ownerA.accessToken}`,
        'x-organization-id': orgAId,
        'idempotency-key': idemKey
      },
      payload: {
        jobType: 'inventory.stock.post',
        payload: { movementRef: 'MV-2026-001', qty: 99 }
      }
    });
    expect(enqConflict.statusCode).toBe(409);

    // 3. Run worker pass #1 -> Step 1 posts ONCE (`committedStockPostings = 1`), Step 2 crashes transiently -> RETRY_SCHEDULED!
    const run1 = await app.inject({
      method: 'POST',
      url: '/api/v1/jobs/worker/process',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { limit: 10, workerId: 'worker-alpha' }
    });
    expect(run1.statusCode).toBe(200);
    expect(run1.json().data.retryScheduledCount).toBe(1);
    expect(committedStockPostings).toBe(1);

    // Wait 25ms for 10ms backoff to mature and run worker pass #2 -> Retry #2 SUCCEEDS, skipping duplicate ledger post!
    await new Promise((r) => setTimeout(r, 30));
    const run2 = await app.inject({
      method: 'POST',
      url: '/api/v1/jobs/worker/process',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { limit: 10, workerId: 'worker-beta' }
    });
    expect(run2.statusCode).toBe(200);
    expect(run2.json().data.completedCount).toBe(1);
    // CRITICAL PROOF: committedStockPostings MUST still equal 1 (zero double-posting across crash & retry!)
    expect(committedStockPostings).toBe(1);

    const stockDetailRes = await app.inject({
      method: 'GET',
      url: `/api/v1/jobs/${stockJobId}`,
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect(stockDetailRes.statusCode).toBe(200);
    const detail = stockDetailRes.json().data;
    expect(detail.status).toBe('completed');
    expect(detail.job.attemptCount).toBe(2);
    expect(detail.job.result.skippedDuplicateEffect).toBe(true);
    expect(detail.attempts.length).toBe(2);
    expect(detail.effects.length).toBe(1);
    expect(detail.effects[0].effectKey).toBe('stock.move:MV-2026-001');

    // Even a BRAND NEW job accidentally referencing same business effect key `MV-2026-001` CANNOT double-post!
    await app.inject({
      method: 'POST',
      url: '/api/v1/jobs',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        jobType: 'inventory.stock.post',
        payload: { movementRef: 'MV-2026-001', qty: 5 }
      }
    });
    await app.inject({
      method: 'POST',
      url: '/api/v1/jobs/worker/process',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {}
    });
    expect(committedStockPostings).toBe(1);

    // 4. Permanent failure -> Dead-Letter Queue (`OPEN`) -> Admin Requeue -> Resolved without duplicate posting
    const permRes = await app.inject({
      method: 'POST',
      url: '/api/v1/jobs',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        jobType: 'inventory.stock.post',
        payload: { movementRef: 'MV-2026-002', qty: 2, forcePermanent: true }
      }
    });
    const permJobId = permRes.json().data.jobId;
    await app.inject({
      method: 'POST',
      url: '/api/v1/jobs/worker/process',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {}
    });

    const dlqListRes = await app.inject({
      method: 'GET',
      url: '/api/v1/jobs/dead-letters?status=OPEN',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect(dlqListRes.statusCode).toBe(200);
    const dlqItem = dlqListRes.json().data.find((d) => d.jobId === permJobId);
    expect(dlqItem).toBeDefined();
    expect(dlqItem.failureCategory).toBe('PERMANENT');
    expect(committedStockPostings).toBe(2);

    // Fix root cause and replay from Dead-Letter Queue; committedStockPostings must stay 2 (no duplicate post!)
    permanentJobShouldFail = false;
    const resolveRes = await app.inject({
      method: 'POST',
      url: `/api/v1/jobs/dead-letters/${dlqItem.id}/resolve`,
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { action: 'REQUEUE', note: 'Warehouse mapping restored' }
    });
    expect(resolveRes.statusCode).toBe(200);

    await app.inject({
      method: 'POST',
      url: '/api/v1/jobs/worker/process',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {}
    });
    expect(committedStockPostings).toBe(2);
    const permDetailAfter = await app.inject({
      method: 'GET',
      url: `/api/v1/jobs/${permJobId}`,
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect(permDetailAfter.json().data.status).toBe('completed');

    // 5. Requester-scoped permission revocation BEFORE execution blocks export worker fail-closed!
    const expEnqueueRes = await app.inject({
      method: 'POST',
      url: '/api/v1/jobs',
      headers: { authorization: `Bearer ${exporterA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        jobType: 'reports.export.custom',
        payload: { dataset: 'audit_logs' }
      }
    });
    expect(expEnqueueRes.statusCode).toBe(202);
    const exportJobId = expEnqueueRes.json().data.jobId;

    // Revoke exporterA's role assignment before worker runs!
    const revokeRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/users/${exporterA.userId}/roles/${assignmentId}`,
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect([200, 204]).toContain(revokeRes.statusCode);

    await app.inject({
      method: 'POST',
      url: '/api/v1/jobs/worker/process',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {}
    });
    expect(exportHandlerExecutions).toBe(0);
    const revokedJobDetail = await app.inject({
      method: 'GET',
      url: `/api/v1/jobs/${exportJobId}`,
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect(revokedJobDetail.json().data.lifecycleStatus).toBe('DEAD_LETTER');
    expect(revokedJobDetail.json().data.job.lastErrorCategory).toBe('AUTHORIZATION');

    // 6. Queued cancellation prevents execution & Stale lease reclamation recovers hung RUNNING jobs
    const cancelTarget = await app.inject({
      method: 'POST',
      url: '/api/v1/jobs',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { jobType: 'consistency.ledger.check', payload: {} }
    });
    const cancelJobId = cancelTarget.json().data.jobId;
    const cancelRes = await app.inject({
      method: 'POST',
      url: `/api/v1/jobs/${cancelJobId}/cancel`,
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { reason: 'No longer needed' }
    });
    expect(cancelRes.statusCode).toBe(200);
    expect(cancelRes.json().data.status).toBe('cancelled');

    // Simulate crashed RUNNING worker lease expired 2 minutes ago in Org A
    const staleTarget = await app.inject({
      method: 'POST',
      url: '/api/v1/jobs',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        jobType: 'consistency.ledger.check',
        backoffStrategy: 'FIXED',
        baseBackoffMs: 10,
        payload: { tag: 'stale-test' }
      }
    });
    const staleJobId = staleTarget.json().data.jobId;
    await withTenantTransaction(pool, { organizationId: orgAId }, async (client) => {
      await client.query(
        `UPDATE background_jobs
         SET status = 'RUNNING',
             attempt_count = 1,
             locked_by = 'crashed-worker-99',
             locked_at = NOW() - INTERVAL '5 minutes',
             lock_expires_at = NOW() - INTERVAL '2 minutes'
         WHERE id = $1`,
        [staleJobId]
      );
    });
    const reclaimPass = await app.inject({
      method: 'POST',
      url: '/api/v1/jobs/worker/process',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { workerId: 'recovery-worker' }
    });
    expect(reclaimPass.json().data.reclaimedCount).toBeGreaterThanOrEqual(1);
    await new Promise((r) => setTimeout(r, 30));
    await app.inject({
      method: 'POST',
      url: '/api/v1/jobs/worker/process',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { workerId: 'recovery-worker' }
    });
    const recoveredDetail = await app.inject({
      method: 'GET',
      url: `/api/v1/jobs/${staleJobId}`,
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect(recoveredDetail.json().data.status).toBe('completed');

    // 7. Recurring schedule due trigger (idempotent per slot) & Queue Metrics
    const schedCreateRes = await app.inject({
      method: 'POST',
      url: '/api/v1/job-schedules',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        scheduleKey: 'hourly_consistency_check',
        name: 'Hourly Consistency Sweep',
        jobType: 'consistency.ledger.check',
        intervalSeconds: 3600,
        payload: {}
      }
    });
    expect(schedCreateRes.statusCode).toBe(201);
    const scheduleId = schedCreateRes.json().data.schedule.id;

    // Force schedule due right now and verify worker materializes & executes exactly 1 run
    await withTenantTransaction(pool, { organizationId: orgAId }, async (client) => {
      await client.query(
        `UPDATE background_job_schedules SET next_run_at = NOW() - INTERVAL '1 second' WHERE id = $1`,
        [scheduleId]
      );
    });
    const schedWorkerRes = await app.inject({
      method: 'POST',
      url: '/api/v1/jobs/worker/process',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {}
    });
    expect(schedWorkerRes.json().data.schedulesTriggered).toBe(1);

    const metricsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/jobs/metrics',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect(metricsRes.statusCode).toBe(200);
    expect(metricsRes.json().data.completedTotal).toBeGreaterThanOrEqual(4);
    expect(metricsRes.json().data.transportMode).toBe('TEST_EXTERNAL_BRIDGE');

    // 8. Cross-Tenant FORCE RLS Isolation: Org B cannot read or mutate Org A jobs!
    const crossRead = await app.inject({
      method: 'GET',
      url: `/api/v1/jobs/${stockJobId}`,
      headers: { authorization: `Bearer ${ownerB.accessToken}`, 'x-organization-id': orgBId }
    });
    expect(crossRead.statusCode).toBe(404);

    const crossCancel = await app.inject({
      method: 'POST',
      url: `/api/v1/jobs/${stockJobId}/cancel`,
      headers: { authorization: `Bearer ${ownerB.accessToken}`, 'x-organization-id': orgBId },
      payload: {}
    });
    expect(crossCancel.statusCode).toBe(404);

    await app.close();
  }, 20000);
});
