'use strict';

const crypto = require('crypto');
const { z } = require('zod');
const { createApiTestApp, assertErrorContract } = require('../../helpers/apiTestHarness');
const { loadServerConfig } = require('../../../server/src/config/environment');
const {
  createDbPool,
  closeDbPool,
  withTransaction,
  withTenantTransaction
} = require('../../../server/src/database');
const { migrateUp } = require('../../../database/migrator');
const { validateRequest, sendIdempotentResponse } = require('../../../server/src/middleware');
const { assertOptimisticLock, formatEtag } = require('../../../server/src/utils/concurrency');
const { sendSuccess } = require('../../../server/src/api/responses/envelope');
const { ERROR_CODES, buildSuccessEnvelope } = require('../../../shared');
const { BusinessRuleError } = require('../../../server/src/utils/errors');

describe('Phase 06 Live PostgreSQL Idempotency & Optimistic Concurrency', () => {
  let pool;
  let tenantAId;
  let tenantBId;

  beforeAll(async () => {
    const envConfig = loadServerConfig();
    const testConfig = loadServerConfig({
      ...process.env,
      NODE_ENV: 'test',
      DB_POOL_MAX: '8',
      TEST_DATABASE_URL: envConfig.TEST_DATABASE_URL || process.env.TEST_DATABASE_URL
    });

    pool = createDbPool(testConfig);
    await migrateUp(pool);

    const suffix = crypto.randomUUID().slice(0, 8);
    await withTransaction(pool, async (client) => {
      const resA = await client.query(
        `INSERT INTO organizations (code, name, default_currency, timezone)
         VALUES ($1, $2, 'USD', 'UTC') RETURNING id`,
        [`p6_a_${suffix}`, `Phase06 Tenant A ${suffix}`]
      );
      const resB = await client.query(
        `INSERT INTO organizations (code, name, default_currency, timezone)
         VALUES ($1, $2, 'EUR', 'UTC') RETURNING id`,
        [`p6_b_${suffix}`, `Phase06 Tenant B ${suffix}`]
      );
      tenantAId = resA.rows[0].id;
      tenantBId = resB.rows[0].id;
    });
  });

  afterAll(async () => {
    if (pool && tenantAId && tenantBId) {
      await withTransaction(pool, async (client) => {
        await client.query('DELETE FROM idempotency_keys WHERE organization_id IN ($1, $2)', [
          tenantAId,
          tenantBId
        ]);
        await client.query('DELETE FROM document_sequences WHERE organization_id IN ($1, $2)', [
          tenantAId,
          tenantBId
        ]);
        await client.query('DELETE FROM organizations WHERE id IN ($1, $2)', [
          tenantAId,
          tenantBId
        ]);
      }).catch(() => {});
    }
    await closeDbPool(pool);
  });

  it('persists Idempotency-Key in PostgreSQL, replays retries atomically, rejects mismatched payloads (409), and isolates tenants', async () => {
    let mutationExecutions = 0;

    const payloadSchema = z.object({
      amount: z.string(),
      currency: z.string().length(3),
      shouldFail: z.boolean().optional()
    });

    const app = createApiTestApp({
      registerV1Routes(v1) {
        v1.post(
          '/postings',
          { preHandler: validateRequest({ body: payloadSchema }) },
          async (req, reply) => {
            const orgId = req.headers['x-test-org'];
            return sendIdempotentResponse(req, reply, {
              pool,
              organizationId: orgId,
              routeSignature: 'POST /api/v1/postings',
              async run(client) {
                mutationExecutions++;
                if (req.body.shouldFail) {
                  throw new BusinessRuleError('Simulated failure rolls back idempotency key.');
                }

                const seq = await client.query(
                  `INSERT INTO document_sequences (organization_id, document_type, prefix, current_value)
                   VALUES ($1, 'POSTING', 'PST-', 1)
                   ON CONFLICT (organization_id, document_type)
                   DO UPDATE SET current_value = document_sequences.current_value + 1
                   RETURNING current_value`,
                  [orgId]
                );

                return {
                  statusCode: 201,
                  body: buildSuccessEnvelope(
                    {
                      postingNumber: `PST-${seq.rows[0].current_value}`,
                      amount: req.body.amount,
                      currency: req.body.currency
                    },
                    req.id
                  )
                };
              }
            });
          }
        );
      }
    });

    const sharedKey = `idem_${crypto.randomUUID()}`;

    // 1. Failed mutation rolls back atomically so same key remains usable
    const failRes = await app.inject({
      method: 'POST',
      url: '/api/v1/postings',
      headers: {
        'x-test-org': tenantAId,
        'idempotency-key': sharedKey
      },
      payload: { amount: '50.0000', currency: 'USD', shouldFail: true }
    });
    assertErrorContract(failRes, 422, ERROR_CODES.BUSINESS_RULE_VIOLATION);

    // 2. Concurrent identical requests serialize cleanly (mutation executes strictly once)
    const [concurrentA, concurrentB] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/api/v1/postings',
        headers: { 'x-test-org': tenantAId, 'idempotency-key': sharedKey },
        payload: { amount: '125.0000', currency: 'USD' }
      }),
      app.inject({
        method: 'POST',
        url: '/api/v1/postings',
        headers: { 'x-test-org': tenantAId, 'idempotency-key': sharedKey },
        payload: { currency: 'USD', amount: '125.0000' }
      })
    ]);

    expect(concurrentA.statusCode).toBe(201);
    expect(concurrentB.statusCode).toBe(201);
    expect(concurrentA.json().data.postingNumber).toBe('PST-1');
    expect(concurrentB.json().data.postingNumber).toBe('PST-1');
    expect(
      [
        concurrentA.headers['x-idempotency-replayed'],
        concurrentB.headers['x-idempotency-replayed']
      ].sort()
    ).toEqual(['false', 'true']);

    // 3. Sequential retry replays persisted result without re-executing handler
    const retryRes = await app.inject({
      method: 'POST',
      url: '/api/v1/postings',
      headers: { 'x-test-org': tenantAId, 'idempotency-key': sharedKey },
      payload: { amount: '125.0000', currency: 'USD' }
    });
    expect(retryRes.statusCode).toBe(201);
    expect(retryRes.headers['x-idempotency-replayed']).toBe('true');
    expect(retryRes.json().data.postingNumber).toBe('PST-1');
    expect(mutationExecutions).toBe(2); // 1 rolled-back failure + 1 committed success

    // 4. Reusing key with DIFFERENT payload returns 409 IDEMPOTENCY_CONFLICT
    const conflictRes = await app.inject({
      method: 'POST',
      url: '/api/v1/postings',
      headers: { 'x-test-org': tenantAId, 'idempotency-key': sharedKey },
      payload: { amount: '999.0000', currency: 'USD' }
    });
    assertErrorContract(conflictRes, 409, ERROR_CODES.IDEMPOTENCY_CONFLICT);

    // 5. Tenant B with identical Idempotency-Key runs independently due to RLS/tenant partitioning
    const tenantBRes = await app.inject({
      method: 'POST',
      url: '/api/v1/postings',
      headers: { 'x-test-org': tenantBId, 'idempotency-key': sharedKey },
      payload: { amount: '125.0000', currency: 'EUR' }
    });
    expect(tenantBRes.statusCode).toBe(201);
    expect(tenantBRes.headers['x-idempotency-replayed']).toBe('false');
    expect(tenantBRes.json().data.postingNumber).toBe('PST-1');

    await app.close();
  });

  it('enforces live PostgreSQL optimistic concurrency via If-Match & ETag', async () => {
    const app = createApiTestApp({
      registerV1Routes(v1) {
        v1.patch(
          '/organizations/:id/settings',
          { preHandler: validateRequest({ body: z.object({ name: z.string().min(2) }) }) },
          async (req, reply) => {
            const orgId = req.params.id;
            const updated = await withTenantTransaction(
              pool,
              { organizationId: orgId },
              async (client) => {
                const current = await client.query(
                  'SELECT version FROM organizations WHERE id = $1 FOR UPDATE',
                  [orgId]
                );
                const expectedVersion = assertOptimisticLock(
                  req.headers['if-match'],
                  current.rows[0].version
                );
                const res = await client.query(
                  `UPDATE organizations
                 SET name = $2, version = version + 1
                 WHERE id = $1 AND version = $3
                 RETURNING id, name, version`,
                  [orgId, req.body.name, expectedVersion]
                );
                return res.rows[0];
              }
            );

            reply.header('ETag', formatEtag(updated.version));
            return sendSuccess(reply, req, updated);
          }
        );
      }
    });

    // Matching version v1 -> increments to v2 and returns ETag "v2"
    const okPatch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/organizations/${tenantAId}/settings`,
      headers: { 'if-match': '"v1"' },
      payload: { name: 'Tenant Alpha Updated' }
    });
    expect(okPatch.statusCode).toBe(200);
    expect(okPatch.headers.etag).toBe('"v2"');
    expect(okPatch.json().data.version).toBe(2);

    // Stale v1 retry fails with 409 STALE_VERSION
    const stalePatch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/organizations/${tenantAId}/settings`,
      headers: { 'if-match': '"v1"' },
      payload: { name: 'Stale Overwrite Attempt' }
    });
    assertErrorContract(stalePatch, 409, ERROR_CODES.STALE_VERSION);

    await app.close();
  });
});
