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
const { PERMISSIONS, PERMISSION_SCOPES } = require('../../../shared');
const { TenantCache } = require('../../../server/src/tenancy');

describe('Phase 22 Live PostgreSQL Warehouse, Bins, Access Control, Transfers & Traceability', () => {
  let pool;
  let testConfig;
  const createdUserIds = [];

  beforeAll(async () => {
    const envConfig = loadServerConfig();
    testConfig = loadServerConfig({
      ...process.env,
      NODE_ENV: 'test',
      DB_POOL_MAX: '12',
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
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@wh.test`;
    const password = 'WhSecure#2026!';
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

  test('enforces warehouse hierarchy, strict source/destination access grants, inventory integration, bin capacity, FEFO & quarantine, two-step in-transit transfers, serial traceability & RLS', async () => {
    const tokens = [];
    const app = createServerApp({
      config: testConfig,
      dbPool: pool,
      tenantCache: new TenantCache(),
      onAuthTokenIssued: (ev) => tokens.push(ev)
    });

    try {
      const owner = await registerVerifyLogin(app, tokens, 'wh_owner');
      const operator = await registerVerifyLogin(app, tokens, 'wh_op');
      const approver = await registerVerifyLogin(app, tokens, 'wh_appr');
      const tenantBUser = await registerVerifyLogin(app, tokens, 'wh_tenant_b');

      const orgRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${owner.accessToken}` },
        payload: { name: 'Nimbus Distribution', code: `NMB_${crypto.randomUUID().slice(0, 6)}` }
      });
      expect(orgRes.statusCode).toBe(201);
      const orgId = orgRes.json().data.organization.id;

      const orgBRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${tenantBUser.accessToken}` },
        payload: { name: 'Rival Supply', code: `RVL_${crypto.randomUUID().slice(0, 6)}` }
      });
      const orgBId = orgBRes.json().data.organization.id;

      const hOwner = { authorization: `Bearer ${owner.accessToken}`, 'x-organization-id': orgId };
      const hOperator = {
        authorization: `Bearer ${operator.accessToken}`,
        'x-organization-id': orgId
      };
      const hApprover = {
        authorization: `Bearer ${approver.accessToken}`,
        'x-organization-id': orgId
      };
      const hTenantB = {
        authorization: `Bearer ${tenantBUser.accessToken}`,
        'x-organization-id': orgBId
      };

      // Add operator & approver as members
      await app.inject({
        method: 'POST',
        url: '/api/v1/organizations/current/members',
        headers: hOwner,
        payload: { userId: operator.userId, status: 'ACTIVE', isOwner: false }
      });
      await app.inject({
        method: 'POST',
        url: '/api/v1/organizations/current/members',
        headers: hOwner,
        payload: { userId: approver.userId, status: 'ACTIVE', isOwner: false }
      });

      const rolesRes = await app.inject({ method: 'GET', url: '/api/v1/roles', headers: hOwner });
      const orgAdminRole = (rolesRes.json().data.roles || []).find((r) => r.code === 'ORG_ADMIN');

      // Approver gets ORG_ADMIN org-wide; Operator gets a custom role scoped STRICTLY to WH-NORTH
      await app.inject({
        method: 'POST',
        url: `/api/v1/users/${approver.userId}/roles`,
        headers: hOwner,
        payload: { roleId: orgAdminRole.id, scopeType: 'ORGANIZATION' }
      });

      // 1. Create Warehouses WH-NORTH (strict assigned-users only + FEFO) and WH-SOUTH
      const whNorthRes = await app.inject({
        method: 'POST',
        url: '/api/v1/warehouses',
        headers: hOwner,
        payload: {
          code: 'WH-NORTH',
          name: 'Northern Hub',
          warehouseType: 'FULFILLMENT',
          pickingStrategy: 'FEFO',
          restrictToAssignedUsers: true,
          createDefaultStructure: true
        }
      });
      expect(whNorthRes.statusCode).toBe(201);
      const whNorthId = whNorthRes.json().data.id;
      const whNorthLocId = whNorthRes.json().data.locationId;

      const whSouthRes = await app.inject({
        method: 'POST',
        url: '/api/v1/warehouses',
        headers: hOwner,
        payload: {
          code: 'WH-SOUTH',
          name: 'Southern Annex',
          warehouseType: 'DISTRIBUTION',
          pickingStrategy: 'FEFO',
          restrictToAssignedUsers: false,
          createDefaultStructure: true
        }
      });
      expect(whSouthRes.statusCode).toBe(201);
      const whSouthId = whSouthRes.json().data.id;
      const whSouthLocId = whSouthRes.json().data.locationId;

      // Custom role scoped ONLY to WAREHOUSE WH-NORTH
      const opRoleRes = await app.inject({
        method: 'POST',
        url: '/api/v1/roles',
        headers: hOwner,
        payload: {
          code: `WH_OP_${crypto.randomUUID().slice(0, 6).toUpperCase()}`,
          name: 'Scoped North Operator',
          description: 'Restricted exclusively to WH-NORTH',
          grants: [
            PERMISSIONS.WAREHOUSE_CATALOG_VIEW,
            PERMISSIONS.WAREHOUSE_BINS_VIEW,
            PERMISSIONS.WAREHOUSE_OPERATIONS_EXECUTE,
            PERMISSIONS.WAREHOUSE_TRANSFERS_MANAGE,
            PERMISSIONS.WAREHOUSE_TRACEABILITY_VIEW
          ].map((code) => ({ code, effect: 'ALLOW' }))
        }
      });
      expect(opRoleRes.statusCode).toBe(201);
      const opRoleId = opRoleRes.json().data.role.id;
      const opAssignRes = await app.inject({
        method: 'POST',
        url: `/api/v1/users/${operator.userId}/roles`,
        headers: hOwner,
        payload: {
          roleId: opRoleId,
          scopeType: PERMISSION_SCOPES.WAREHOUSE,
          scopeId: whNorthId
        }
      });
      expect([200, 201]).toContain(opAssignRes.statusCode);

      // Verify strict unauthorized denial BEFORE explicit access grant AND across wrong warehouse
      const blockedUnassigned = await app.inject({
        method: 'GET',
        url: `/api/v1/warehouses/${whNorthId}`,
        headers: hOperator
      });
      expect(blockedUnassigned.statusCode).toBe(403);

      // Even ORG_ADMIN (approver) lacking explicit grant on strict WH-NORTH is denied!
      const blockedAdminWithoutGrant = await app.inject({
        method: 'GET',
        url: `/api/v1/warehouses/${whNorthId}`,
        headers: hApprover
      });
      expect(blockedAdminWithoutGrant.statusCode).toBe(403);

      // Wrong warehouse (WH-SOUTH) denied by ABAC WAREHOUSE scope
      const blockedWrongWh = await app.inject({
        method: 'GET',
        url: `/api/v1/warehouses/${whSouthId}`,
        headers: hOperator
      });
      expect(blockedWrongWh.statusCode).toBe(403);

      // Grant operator explicit WH-NORTH operational access
      const grantOp = await app.inject({
        method: 'PUT',
        url: `/api/v1/warehouses/${whNorthId}/access`,
        headers: hOwner,
        payload: {
          userId: operator.userId,
          canView: true,
          canPutaway: true,
          canPick: true,
          canTransferOut: true,
          canTransferIn: false
        }
      });
      expect(grantOp.statusCode).toBe(200);

      const opAllowedNorth = await app.inject({
        method: 'GET',
        url: `/api/v1/warehouses/${whNorthId}`,
        headers: hOperator
      });
      expect(opAllowedNorth.statusCode).toBe(200);
      const northBins = opAllowedNorth.json().data.bins;
      const pckBinNorth = northBins.find((b) => b.code === 'PCK-01');
      const zoneNorth = northBins.find((b) => b.code === 'ZN-MAIN');

      // 2. Add capacity-constrained hierarchical Rack/Bin under ZN-MAIN
      const rackRes = await app.inject({
        method: 'POST',
        url: `/api/v1/warehouses/${whNorthId}/bins`,
        headers: hOwner,
        payload: {
          parentBinId: zoneNorth.id,
          code: 'RCK-C1',
          name: 'Cold Rack C1',
          binLevel: 'RACK',
          isPickable: false,
          isReceivable: false
        }
      });
      expect(rackRes.statusCode).toBe(201);
      const capBinRes = await app.inject({
        method: 'POST',
        url: `/api/v1/warehouses/${whNorthId}/bins`,
        headers: hOwner,
        payload: {
          parentBinId: rackRes.json().data.id,
          code: 'BIN-CAP5',
          name: 'Max 5 Cap Bin',
          binLevel: 'BIN',
          maxCapacityQty: '5.0000',
          pickPriority: 5
        }
      });
      expect(capBinRes.statusCode).toBe(201);
      const capBinId = capBinRes.json().data.id;

      // 3. Create UOM + Product with BOTH (Batch + Serial) tracking
      const pcsRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/uoms',
        headers: hOwner,
        payload: { code: 'EA', name: 'Each', uomCategory: 'COUNT', isBase: true }
      });
      const uomId = pcsRes.json().data.uom.id;

      const medProdRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/products',
        headers: hOwner,
        payload: {
          sku: 'VAC-KIT-01',
          name: 'Cold-Chain Serialized Kit',
          productType: 'STOCK_ITEM',
          trackingType: 'BOTH',
          defaultUomId: uomId,
          sellingPrice: '150.0000',
          standardCost: '80.0000'
        }
      });
      expect(medProdRes.statusCode).toBe(201);
      const prodId = medProdRes.json().data.product.id;

      // Bin capacity violation test (receive 6 into maxCapacity 5 bin -> 422 & zero inventory ledger change)
      const capFailRes = await app.inject({
        method: 'POST',
        url: `/api/v1/warehouses/${whNorthId}/receive`,
        headers: hOwner,
        payload: {
          lines: [
            {
              productId: prodId,
              quantity: '6',
              binId: capBinId,
              batchNumber: 'LOT-OVERFLOW',
              expiryDate: '2027-05-01',
              serialNumbers: ['OV-1', 'OV-2', 'OV-3', 'OV-4', 'OV-5', 'OV-6']
            }
          ]
        }
      });
      expect(capFailRes.statusCode).toBe(422);

      // Receive 2 serials on earlier expiry lot into capBinId
      const rcvEarly = await app.inject({
        method: 'POST',
        url: `/api/v1/warehouses/${whNorthId}/receive`,
        headers: hOperator,
        payload: {
          lines: [
            {
              productId: prodId,
              quantity: '2',
              unitCost: '80.0000',
              binId: capBinId,
              batchNumber: 'LOT-2027-JAN',
              manufactureDate: '2026-12-01',
              expiryDate: '2027-01-15',
              serialNumbers: ['SER-001', 'SER-002']
            }
          ]
        }
      });
      expect(rcvEarly.statusCode).toBe(201);

      // Receive 2 serials on later expiry lot into PCK-01
      const rcvLater = await app.inject({
        method: 'POST',
        url: `/api/v1/warehouses/${whNorthId}/receive`,
        headers: hOperator,
        payload: {
          lines: [
            {
              productId: prodId,
              quantity: '2',
              unitCost: '80.0000',
              binId: pckBinNorth.id,
              batchNumber: 'LOT-2028-JUN',
              expiryDate: '2028-06-01',
              serialNumbers: ['SER-003', 'SER-004']
            }
          ]
        }
      });
      expect(rcvLater.statusCode).toBe(201);

      // Duplicate serial receipt rejected cleanly (409)
      const dupSerialRes = await app.inject({
        method: 'POST',
        url: `/api/v1/warehouses/${whNorthId}/receive`,
        headers: hOperator,
        payload: {
          lines: [
            {
              productId: prodId,
              quantity: '1',
              binId: capBinId,
              batchNumber: 'LOT-2027-JAN',
              expiryDate: '2027-01-15',
              serialNumbers: ['SER-001']
            }
          ]
        }
      });
      expect(dupSerialRes.statusCode).toBe(409);

      // Confirm authoritative Inventory ledger reflects exact 4.0000 EA without separate stock duplication!
      const invBalNorth = await app.inject({
        method: 'GET',
        url: `/api/v1/inventory/balances?locationId=${whNorthLocId}&productId=${prodId}`,
        headers: hOwner
      });
      const totalInvNorth = invBalNorth
        .json()
        .data.reduce((sum, r) => sum + Number(r.onHandQty), 0);
      expect(totalInvNorth).toBe(4);

      // Internal bin-to-bin transfer moving SER-003 from PCK-01 to BIN-CAP5
      const binMoveRes = await app.inject({
        method: 'POST',
        url: `/api/v1/warehouses/${whNorthId}/operations`,
        headers: hOperator,
        payload: {
          taskType: 'BIN_TRANSFER',
          productId: prodId,
          quantity: '1',
          sourceBinId: pckBinNorth.id,
          destinationBinId: capBinId,
          batchNumber: 'LOT-2028-JUN',
          serialNumbers: ['SER-003']
        }
      });
      expect(binMoveRes.statusCode).toBe(201);

      // 4. Verify FEFO pick suggestion prioritizes LOT-2027-JAN, and quarantine blocks it cleanly!
      const fefoPlan = await app.inject({
        method: 'GET',
        url: `/api/v1/warehouses/${whNorthId}/pick-suggestions?productId=${prodId}&quantity=2`,
        headers: hOperator
      });
      expect(fefoPlan.statusCode).toBe(200);
      expect(fefoPlan.json().data.allocations[0].batchNumber).toBe('LOT-2027-JAN');

      const traceSnap1 = await app.inject({
        method: 'GET',
        url: `/api/v1/warehouses/traceability?productId=${prodId}`,
        headers: hOwner
      });
      const janLot = traceSnap1.json().data.lots.find((l) => l.batchNumber === 'LOT-2027-JAN');

      // Quarantine LOT-2027-JAN -> picking/issue MUST be blocked (422)
      const quarRes = await app.inject({
        method: 'PATCH',
        url: `/api/v1/warehouses/lots/${janLot.id}/qc-status`,
        headers: hOwner,
        payload: { qcStatus: 'QUARANTINED', qcNotes: 'Cold sensor excursion' }
      });
      expect(quarRes.statusCode).toBe(200);

      const blockedPickQuar = await app.inject({
        method: 'POST',
        url: `/api/v1/warehouses/${whNorthId}/pick-and-issue`,
        headers: hOperator,
        payload: {
          lines: [
            {
              productId: prodId,
              quantity: '1',
              sourceBinId: capBinId,
              lotId: janLot.id,
              serialNumbers: ['SER-001']
            }
          ]
        }
      });
      expect(blockedPickQuar.statusCode).toBe(422);

      // Release LOT-2027-JAN back to RELEASED
      const relRes = await app.inject({
        method: 'PATCH',
        url: `/api/v1/warehouses/lots/${janLot.id}/qc-status`,
        headers: hOwner,
        payload: { qcStatus: 'RELEASED', qcNotes: 'QC lab cleared batch' }
      });
      expect(relRes.statusCode).toBe(200);

      // 5. Controlled Inter-Warehouse Two-Step Transfer (WH-NORTH -> WH-SOUTH)
      // Operator lacks WH-SOUTH access -> transfer request denied 403!
      const opDeniedTrf = await app.inject({
        method: 'POST',
        url: '/api/v1/warehouses/transfers',
        headers: hOperator,
        payload: {
          sourceWarehouseId: whNorthId,
          destinationWarehouseId: whSouthId,
          transferMode: 'TWO_STEP',
          lines: [
            {
              productId: prodId,
              quantity: '2',
              sourceBinId: capBinId,
              lotId: janLot.id,
              serialNumbers: ['SER-001', 'SER-002']
            }
          ]
        }
      });
      expect(opDeniedTrf.statusCode).toBe(403);

      // Grant approver WH-NORTH access too so owner/approver SoD transfer workflow completes cleanly
      await app.inject({
        method: 'PUT',
        url: `/api/v1/warehouses/${whNorthId}/access`,
        headers: hOwner,
        payload: {
          userId: approver.userId,
          canView: true,
          canPutaway: true,
          canPick: true,
          canTransferOut: true,
          canTransferIn: true
        }
      });

      const trfCreate = await app.inject({
        method: 'POST',
        url: '/api/v1/warehouses/transfers',
        headers: hOwner,
        payload: {
          sourceWarehouseId: whNorthId,
          destinationWarehouseId: whSouthId,
          transferMode: 'TWO_STEP',
          lines: [
            {
              productId: prodId,
              quantity: '2',
              sourceBinId: capBinId,
              lotId: janLot.id,
              serialNumbers: ['SER-001', 'SER-002']
            }
          ]
        }
      });
      expect(trfCreate.statusCode).toBe(201);
      const trfId = trfCreate.json().data.id;

      // Owner self-approval blocked (SOD_WAREHOUSE_TRANSFER_APPROVAL) -> Approver approves
      const selfApprBlocked = await app.inject({
        method: 'POST',
        url: `/api/v1/warehouses/transfers/${trfId}/decision`,
        headers: hOwner,
        payload: { action: 'APPROVE' }
      });
      expect(selfApprBlocked.statusCode).toBe(403);

      const peerAppr = await app.inject({
        method: 'POST',
        url: `/api/v1/warehouses/transfers/${trfId}/decision`,
        headers: hApprover,
        payload: { action: 'APPROVE' }
      });
      expect(peerAppr.statusCode).toBe(200);
      expect(peerAppr.json().data.status).toBe('APPROVED');

      // Dispatch WH-NORTH -> SYS-IN-TRANSIT
      const dispRes = await app.inject({
        method: 'POST',
        url: `/api/v1/warehouses/transfers/${trfId}/dispatch`,
        headers: hOwner,
        payload: {}
      });
      expect(dispRes.statusCode).toBe(200);
      expect(dispRes.json().data.status).toBe('DISPATCHED');

      // Receive into WH-SOUTH
      const recvTrfRes = await app.inject({
        method: 'POST',
        url: `/api/v1/warehouses/transfers/${trfId}/receive`,
        headers: hOwner,
        payload: {}
      });
      expect(recvTrfRes.statusCode).toBe(200);
      expect(recvTrfRes.json().data.status).toBe('RECEIVED');

      // Verify WH-NORTH (2) + WH-SOUTH (2) conserved AND Phase 21 reconcile returns MATCHED!
      const invBalSouth = await app.inject({
        method: 'GET',
        url: `/api/v1/inventory/balances?locationId=${whSouthLocId}&productId=${prodId}`,
        headers: hOwner
      });
      const totalInvSouth = invBalSouth
        .json()
        .data.reduce((sum, r) => sum + Number(r.onHandQty), 0);
      expect(totalInvSouth).toBe(2);

      const invReconcile = await app.inject({
        method: 'POST',
        url: '/api/v1/inventory/reconcile',
        headers: hOwner,
        payload: { repairBalances: false }
      });
      expect(invReconcile.statusCode).toBe(200);
      expect(invReconcile.json().data.status).toBe('MATCHED');

      // 6. Full unbroken traceability chain for SER-001 + immutable event DB enforcement
      const serTrace = await app.inject({
        method: 'GET',
        url: '/api/v1/warehouses/traceability?serialNumber=SER-001',
        headers: hOwner
      });
      expect(serTrace.statusCode).toBe(200);
      const evTypes = serTrace.json().data.events.map((e) => e.eventType);
      expect(evTypes).toEqual(
        expect.arrayContaining(['RECEIVE_PUTAWAY', 'TRANSFER_DISPATCH', 'TRANSFER_RECEIVE'])
      );

      await expect(
        withTenantTransaction(pool, { organizationId: orgId }, async (client) => {
          await client.query('DELETE FROM warehouse_trace_events WHERE organization_id = $1', [
            orgId
          ]);
        })
      ).rejects.toThrow(/permission denied|append-only/);

      // Revoke operator access on WH-NORTH -> immediate 403
      const revOp = await app.inject({
        method: 'POST',
        url: `/api/v1/warehouses/${whNorthId}/access/revoke`,
        headers: hOwner,
        payload: { userId: operator.userId, reason: 'Shift ended' }
      });
      expect(revOp.statusCode).toBe(200);

      const opDeniedAfterRevoke = await app.inject({
        method: 'GET',
        url: `/api/v1/warehouses/${whNorthId}`,
        headers: hOperator
      });
      expect(opDeniedAfterRevoke.statusCode).toBe(403);

      // 7. Strict Cross-Tenant Isolation (FORCE ROW LEVEL SECURITY)
      const crossList = await app.inject({
        method: 'GET',
        url: '/api/v1/warehouses',
        headers: hTenantB
      });
      expect(crossList.statusCode).toBe(200);
      expect(crossList.json().data).toHaveLength(0);

      const crossDetail = await app.inject({
        method: 'GET',
        url: `/api/v1/warehouses/${whNorthId}`,
        headers: hTenantB
      });
      expect(crossDetail.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  }, 30000);
});
