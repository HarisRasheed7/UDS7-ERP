'use strict';

const crypto = require('crypto');
const { createServerApp } = require('../../../server/src/app');
const { loadServerConfig } = require('../../../server/src/config/environment');
const {
  createDbPool,
  closeDbPool,
  withTenantTransaction,
  withTransaction
} = require('../../../server/src/database');
const { migrateUp } = require('../../../database/migrator');
const { TenantCache } = require('../../../server/src/tenancy');

describe('Phase 21 Live PostgreSQL Inventory Transaction Engine & Integrity', () => {
  let pool;
  let testConfig;
  const createdUserIds = [];

  beforeAll(async () => {
    const envConfig = loadServerConfig();
    testConfig = loadServerConfig({
      ...process.env,
      NODE_ENV: 'test',
      DB_POOL_MAX: '16',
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
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@inv.test`;
    const password = 'InvEngine#2026!';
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

  test('enforces UOM conversion, weighted-average valuation, idempotency, reservations, concurrent safety, SoD adjustments, period locks, reversals, DB triggers, reconciliation & RLS', async () => {
    const tokens = [];
    const app = createServerApp({
      config: testConfig,
      dbPool: pool,
      tenantCache: new TenantCache(),
      onAuthTokenIssued: (ev) => tokens.push(ev)
    });

    try {
      const owner = await registerVerifyLogin(app, tokens, 'inv_owner');
      const checker = await registerVerifyLogin(app, tokens, 'inv_checker');
      const tenantBUser = await registerVerifyLogin(app, tokens, 'inv_tenant_b');

      const orgRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${owner.accessToken}` },
        payload: { name: 'Alpha Logistics', code: `ALP_${crypto.randomUUID().slice(0, 6)}` }
      });
      expect(orgRes.statusCode).toBe(201);
      const orgId = orgRes.json().data.organization.id;

      const orgBRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${tenantBUser.accessToken}` },
        payload: { name: 'Beta Corp', code: `BET_${crypto.randomUUID().slice(0, 6)}` }
      });
      expect(orgBRes.statusCode).toBe(201);
      const orgBId = orgBRes.json().data.organization.id;

      // Add checker as ORG_ADMIN so checker has adjustment.approve permission independently
      await app.inject({
        method: 'POST',
        url: '/api/v1/organizations/current/members',
        headers: { authorization: `Bearer ${owner.accessToken}`, 'x-organization-id': orgId },
        payload: { userId: checker.userId, status: 'ACTIVE', isOwner: false }
      });
      const rolesRes = await app.inject({
        method: 'GET',
        url: '/api/v1/roles',
        headers: { authorization: `Bearer ${owner.accessToken}`, 'x-organization-id': orgId }
      });
      const orgAdminRole = (rolesRes.json().data.roles || []).find((r) => r.code === 'ORG_ADMIN');
      await app.inject({
        method: 'POST',
        url: `/api/v1/users/${checker.userId}/roles`,
        headers: { authorization: `Bearer ${owner.accessToken}`, 'x-organization-id': orgId },
        payload: { roleId: orgAdminRole.id, scopeType: 'ORGANIZATION' }
      });

      const hOwner = { authorization: `Bearer ${owner.accessToken}`, 'x-organization-id': orgId };
      const hChecker = {
        authorization: `Bearer ${checker.accessToken}`,
        'x-organization-id': orgId
      };
      const hTenantB = {
        authorization: `Bearer ${tenantBUser.accessToken}`,
        'x-organization-id': orgBId
      };

      // Create two active warehouse locations
      const locARes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations/current/locations',
        headers: hOwner,
        payload: { code: 'WH-A', name: 'Main Warehouse A', locationType: 'WAREHOUSE' }
      });
      expect(locARes.statusCode).toBe(201);
      const locAId = locARes.json().data.location.id;

      const locBRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations/current/locations',
        headers: hOwner,
        payload: { code: 'WH-B', name: 'Secondary Store B', locationType: 'STORE' }
      });
      expect(locBRes.statusCode).toBe(201);
      const locBId = locBRes.json().data.location.id;

      // Create PCS & BOX UOMs + Conversion (1 BOX = 12 PCS)
      const uomPcsRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/uoms',
        headers: hOwner,
        payload: { code: 'PCS', name: 'Pieces', uomCategory: 'COUNT', isBase: true }
      });
      expect(uomPcsRes.statusCode).toBe(201);
      const pcsId = uomPcsRes.json().data.uom.id;

      const uomBoxRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/uoms',
        headers: hOwner,
        payload: { code: 'BOX12', name: 'Box of 12', uomCategory: 'PACKAGING', isBase: false }
      });
      expect(uomBoxRes.statusCode).toBe(201);
      const boxId = uomBoxRes.json().data.uom.id;

      const convRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/uoms/conversions',
        headers: hOwner,
        payload: { fromUomId: boxId, toUomId: pcsId, conversionFactor: '12.000000' }
      });
      expect(convRes.statusCode).toBe(201);

      // Create Stock Product & Service Product
      const stockProdRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/products',
        headers: hOwner,
        payload: {
          sku: 'STL-BOLT-01',
          name: 'High Tensile Bolt',
          productType: 'STOCK_ITEM',
          trackingType: 'NONE',
          defaultUomId: pcsId,
          sellingPrice: '25.0000',
          standardCost: '10.0000'
        }
      });
      expect(stockProdRes.statusCode).toBe(201);
      const prodId = stockProdRes.json().data.product.id;

      const svcProdRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/products',
        headers: hOwner,
        payload: {
          sku: 'INST-SVC-01',
          name: 'Installation Service',
          productType: 'SERVICE',
          trackingType: 'NONE',
          defaultUomId: pcsId,
          sellingPrice: '99.0000'
        }
      });
      expect(svcProdRes.statusCode).toBe(201);
      const svcId = svcProdRes.json().data.product.id;

      // 1. Service product receipt must fail cleanly with 422
      const svcFail = await app.inject({
        method: 'POST',
        url: '/api/v1/inventory/transactions/receipt',
        headers: hOwner,
        payload: {
          destinationLocationId: locAId,
          lines: [{ productId: svcId, quantity: '1' }]
        }
      });
      expect(svcFail.statusCode).toBe(422);

      // 2. Post Receipt in BOX UOM with Idempotency-Key + check replay & payload mismatch conflict
      const rcptPayload = {
        destinationLocationId: locAId,
        referenceCode: 'PO-1001',
        lines: [{ productId: prodId, uomId: boxId, quantity: '2.0000', unitCost: '10.0000' }]
      };
      const r1 = await app.inject({
        method: 'POST',
        url: '/api/v1/inventory/transactions/receipt',
        headers: { ...hOwner, 'idempotency-key': 'idem-rcpt-1' },
        payload: rcptPayload
      });
      expect(r1.statusCode).toBe(201);
      const r1Id = r1.json().data.id;

      const r1Replay = await app.inject({
        method: 'POST',
        url: '/api/v1/inventory/transactions/receipt',
        headers: { ...hOwner, 'idempotency-key': 'idem-rcpt-1' },
        payload: rcptPayload
      });
      expect(r1Replay.statusCode).toBe(200);
      expect(r1Replay.headers['x-idempotent-replayed']).toBe('true');
      expect(r1Replay.json().data.id).toBe(r1Id);

      const r1Mismatch = await app.inject({
        method: 'POST',
        url: '/api/v1/inventory/transactions/receipt',
        headers: { ...hOwner, 'idempotency-key': 'idem-rcpt-1' },
        payload: {
          destinationLocationId: locAId,
          referenceCode: 'PO-1001',
          lines: [{ productId: prodId, uomId: boxId, quantity: '3.0000', unitCost: '10.0000' }]
        }
      });
      expect(r1Mismatch.statusCode).toBe(409);

      // Second receipt 6 PCS @ 20.00 -> Total 30 PCS @ weighted average 12.0000
      const r2 = await app.inject({
        method: 'POST',
        url: '/api/v1/inventory/transactions/receipt',
        headers: hOwner,
        payload: {
          destinationLocationId: locAId,
          lines: [{ productId: prodId, uomId: pcsId, quantity: '6.0000', unitCost: '20.0000' }]
        }
      });
      expect(r2.statusCode).toBe(201);

      const balCheck1 = await app.inject({
        method: 'GET',
        url: `/api/v1/inventory/balances?locationId=${locAId}&productId=${prodId}`,
        headers: hOwner
      });
      expect(balCheck1.statusCode).toBe(200);
      expect(balCheck1.json().data[0].onHandQty).toBe('30.0000');
      expect(balCheck1.json().data[0].valuationCost).toBe('12.0000');

      // 3. Reservations lifecycle: reserve 10 -> available 20 -> issue 22 blocked -> fulfill 4 -> release 6
      const resCreate = await app.inject({
        method: 'POST',
        url: '/api/v1/inventory/reservations',
        headers: hOwner,
        payload: {
          locationId: locAId,
          productId: prodId,
          quantity: '10.0000',
          referenceCode: 'SO-500'
        }
      });
      expect(resCreate.statusCode).toBe(201);
      const reservationId = resCreate.json().data.id;

      const overAvailIssue = await app.inject({
        method: 'POST',
        url: '/api/v1/inventory/transactions/issue',
        headers: hOwner,
        payload: { sourceLocationId: locAId, lines: [{ productId: prodId, quantity: '22.0000' }] }
      });
      expect(overAvailIssue.statusCode).toBe(422);

      const fulfillPartial = await app.inject({
        method: 'POST',
        url: `/api/v1/inventory/reservations/${reservationId}/fulfill`,
        headers: hOwner,
        payload: { quantity: '4.0000' }
      });
      expect(fulfillPartial.statusCode).toBe(201);

      const releaseRest = await app.inject({
        method: 'POST',
        url: `/api/v1/inventory/reservations/${reservationId}/release`,
        headers: hOwner,
        payload: { reason: 'Customer reduced order' }
      });
      expect(releaseRest.statusCode).toBe(200);
      expect(releaseRest.json().data.status).toBe('RELEASED');

      const balAfterRes = await app.inject({
        method: 'GET',
        url: `/api/v1/inventory/balances?locationId=${locAId}&productId=${prodId}`,
        headers: hOwner
      });
      expect(balAfterRes.json().data[0].onHandQty).toBe('26.0000');
      expect(balAfterRes.json().data[0].reservedQty).toBe('0.0000');
      expect(balAfterRes.json().data[0].availableQty).toBe('26.0000');

      // 4. Atomic Transfer 6 PCS WH-A -> WH-B, then bidirectional concurrent opposing transfers
      const trfRes = await app.inject({
        method: 'POST',
        url: '/api/v1/inventory/transactions/transfer',
        headers: hOwner,
        payload: {
          sourceLocationId: locAId,
          destinationLocationId: locBId,
          lines: [{ productId: prodId, quantity: '6.0000' }]
        }
      });
      expect(trfRes.statusCode).toBe(201);

      // Concurrent opposing transfers (A->B and B->A x 3 pairs) must have zero deadlocks
      const transferCalls = [];
      for (let i = 0; i < 3; i++) {
        transferCalls.push(
          app.inject({
            method: 'POST',
            url: '/api/v1/inventory/transactions/transfer',
            headers: hOwner,
            payload: {
              sourceLocationId: locAId,
              destinationLocationId: locBId,
              lines: [{ productId: prodId, quantity: '1.0000' }]
            }
          }),
          app.inject({
            method: 'POST',
            url: '/api/v1/inventory/transactions/transfer',
            headers: hOwner,
            payload: {
              sourceLocationId: locBId,
              destinationLocationId: locAId,
              lines: [{ productId: prodId, quantity: '1.0000' }]
            }
          })
        );
      }
      const trfConcurrentResults = await Promise.all(transferCalls);
      expect(trfConcurrentResults.every((res) => res.statusCode === 201)).toBe(true);

      // Concurrent oversell guard at WH-B (6 PCS on hand; fire 5 parallel issues of 2 PCS -> exact 3 succeed, 2 rejected)
      const concurrentIssues = await Promise.all(
        Array.from({ length: 5 }, () =>
          app.inject({
            method: 'POST',
            url: '/api/v1/inventory/transactions/issue',
            headers: hOwner,
            payload: {
              sourceLocationId: locBId,
              lines: [{ productId: prodId, quantity: '2.0000' }]
            }
          })
        )
      );
      const succeededCount = concurrentIssues.filter((r) => r.statusCode === 201).length;
      const rejectedCount = concurrentIssues.filter((r) => r.statusCode === 422).length;
      expect(succeededCount).toBe(3);
      expect(rejectedCount).toBe(2);

      // 5. Adjustment Maker-Checker SoD Enforcement (SOD_INVENTORY_ADJUST_APPROVAL)
      const adjCreate = await app.inject({
        method: 'POST',
        url: '/api/v1/inventory/transactions/adjustment',
        headers: hOwner,
        payload: {
          locationId: locAId,
          reasonCode: 'CYCLE_COUNT',
          lines: [
            { productId: prodId, direction: 'INCREASE', quantity: '5.0000', unitCost: '12.0000' }
          ]
        }
      });
      expect(adjCreate.statusCode).toBe(201);
      expect(adjCreate.json().data.status).toBe('PENDING_APPROVAL');
      const adjId = adjCreate.json().data.id;

      const selfApproveBlocked = await app.inject({
        method: 'POST',
        url: `/api/v1/inventory/transactions/${adjId}/decision`,
        headers: hOwner,
        payload: { action: 'APPROVE' }
      });
      expect(selfApproveBlocked.statusCode).toBe(403);

      const peerApprove = await app.inject({
        method: 'POST',
        url: `/api/v1/inventory/transactions/${adjId}/decision`,
        headers: hChecker,
        payload: { action: 'APPROVE' }
      });
      expect(peerApprove.statusCode).toBe(200);
      expect(peerApprove.json().data.status).toBe('POSTED');

      // 6. Period Lock + Backdating Policy enforcement
      const todayStr = new Date().toISOString().slice(0, 10);
      const lockCreate = await app.inject({
        method: 'POST',
        url: '/api/v1/inventory/period-locks',
        headers: hOwner,
        payload: {
          scopeType: 'ORGANIZATION',
          periodName: 'EMERGENCY_LOCK',
          startDate: todayStr,
          endDate: todayStr,
          lockStatus: 'LOCKED'
        }
      });
      expect(lockCreate.statusCode).toBe(201);
      const lockId = lockCreate.json().data.id;

      const lockedIssueBlocked = await app.inject({
        method: 'POST',
        url: '/api/v1/inventory/transactions/issue',
        headers: hOwner,
        payload: { sourceLocationId: locAId, lines: [{ productId: prodId, quantity: '1.0000' }] }
      });
      expect(lockedIssueBlocked.statusCode).toBe(422);

      const reopenLock = await app.inject({
        method: 'PATCH',
        url: `/api/v1/inventory/period-locks/${lockId}`,
        headers: hOwner,
        payload: { lockStatus: 'OPEN' }
      });
      expect(reopenLock.statusCode).toBe(200);

      // 7. Contra Reversal & Double-Reversal Prevention
      const tempRcpt = await app.inject({
        method: 'POST',
        url: '/api/v1/inventory/transactions/receipt',
        headers: hOwner,
        payload: {
          destinationLocationId: locAId,
          lines: [{ productId: prodId, quantity: '3.0000', unitCost: '15.0000' }]
        }
      });
      expect(tempRcpt.statusCode).toBe(201);
      const tempRcptId = tempRcpt.json().data.id;

      const revRes = await app.inject({
        method: 'POST',
        url: `/api/v1/inventory/transactions/${tempRcptId}/reverse`,
        headers: hOwner,
        payload: { reason: 'Wrong vendor delivery batch' }
      });
      expect(revRes.statusCode).toBe(201);
      expect(revRes.json().data.transactionType).toBe('REVERSAL');

      const revAgain = await app.inject({
        method: 'POST',
        url: `/api/v1/inventory/transactions/${tempRcptId}/reverse`,
        headers: hOwner,
        payload: { reason: 'Attempt duplicate reversal' }
      });
      expect(revAgain.statusCode).toBe(409);

      // 8. PostgreSQL Database Triggers block arbitrary edits/deletes on balances and movements
      await expect(
        withTenantTransaction(pool, { organizationId: orgId }, async (client) => {
          await client.query(
            'UPDATE inventory_stock_balances SET on_hand_qty = 99999 WHERE organization_id = $1',
            [orgId]
          );
        })
      ).rejects.toThrow(/Direct arbitrary edits to inventory stock balances are forbidden/);

      await expect(
        withTenantTransaction(pool, { organizationId: orgId }, async (client) => {
          await client.query('DELETE FROM inventory_stock_movements WHERE organization_id = $1', [
            orgId
          ]);
        })
      ).rejects.toThrow(/permission denied|immutable and cannot be deleted/);

      await expect(
        withTenantTransaction(pool, { organizationId: orgId }, async (client) => {
          await client.query(
            'UPDATE inventory_stock_movements SET quantity_delta = 999 WHERE organization_id = $1',
            [orgId]
          );
        })
      ).rejects.toThrow(/Inventory stock movements are immutable/);

      // 9. Reconciliation Tooling & Phase 19 Worker Job Verification
      const reconcileRes = await app.inject({
        method: 'POST',
        url: '/api/v1/inventory/reconcile',
        headers: hOwner,
        payload: { repairBalances: false }
      });
      expect(reconcileRes.statusCode).toBe(200);
      expect(reconcileRes.json().data.status).toBe('MATCHED');
      expect(reconcileRes.json().data.discrepancyCount).toBe(0);

      const jobEnq = await app.inject({
        method: 'POST',
        url: '/api/v1/jobs',
        headers: hOwner,
        payload: { jobType: 'inventory.reconcile', payload: { repairBalances: false } }
      });
      expect(jobEnq.statusCode).toBe(202);
      const procJob = await app.inject({
        method: 'POST',
        url: '/api/v1/jobs/worker/process',
        headers: hOwner,
        payload: { maxJobs: 10 }
      });
      expect(procJob.statusCode).toBe(200);

      // 10. Strict Cross-Tenant Isolation (FORCE ROW LEVEL SECURITY)
      const crossBal = await app.inject({
        method: 'GET',
        url: '/api/v1/inventory/balances',
        headers: hTenantB
      });
      expect(crossBal.statusCode).toBe(200);
      expect(crossBal.json().data).toHaveLength(0);

      const crossTxGet = await app.inject({
        method: 'GET',
        url: `/api/v1/inventory/transactions/${r1Id}`,
        headers: hTenantB
      });
      expect(crossTxGet.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  }, 30000);
});
