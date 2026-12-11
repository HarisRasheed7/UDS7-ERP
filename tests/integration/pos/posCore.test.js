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

describe('Phase 26 Live PostgreSQL Point of Sale (POS) Core', () => {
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
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@pos.test`;
    const password = 'PosSecure#2026!';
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

  test('enforces register setup, barcode lookup, shift open/cash moves/close/reconcile SoD, split tenders, idempotency & offline sync, void, bounded refund & RLS', async () => {
    const tokens = [];
    const app = createServerApp({
      config: testConfig,
      dbPool: pool,
      tenantCache: new TenantCache(),
      onAuthTokenIssued: (ev) => tokens.push(ev)
    });

    try {
      const owner = await registerVerifyLogin(app, tokens, 'pos_owner');
      const cashier = await registerVerifyLogin(app, tokens, 'pos_cashier');
      const manager = await registerVerifyLogin(app, tokens, 'pos_manager');
      const tenantBUser = await registerVerifyLogin(app, tokens, 'pos_tenant_b');

      const orgRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${owner.accessToken}` },
        payload: { name: 'Vertex Retail Mart', code: `VTX_${crypto.randomUUID().slice(0, 6)}` }
      });
      expect(orgRes.statusCode).toBe(201);
      const orgId = orgRes.json().data.organization.id;

      const orgBRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${tenantBUser.accessToken}` },
        payload: { name: 'Other Mart', code: `OTH_${crypto.randomUUID().slice(0, 6)}` }
      });
      const orgBId = orgBRes.json().data.organization.id;

      const hOwner = { authorization: `Bearer ${owner.accessToken}`, 'x-organization-id': orgId };
      const hCashier = {
        authorization: `Bearer ${cashier.accessToken}`,
        'x-organization-id': orgId
      };
      const hManager = {
        authorization: `Bearer ${manager.accessToken}`,
        'x-organization-id': orgId
      };
      const hTenantB = {
        authorization: `Bearer ${tenantBUser.accessToken}`,
        'x-organization-id': orgBId
      };

      await app.inject({
        method: 'POST',
        url: '/api/v1/organizations/current/members',
        headers: hOwner,
        payload: { userId: cashier.userId, status: 'ACTIVE', isOwner: false }
      });
      await app.inject({
        method: 'POST',
        url: '/api/v1/organizations/current/members',
        headers: hOwner,
        payload: { userId: manager.userId, status: 'ACTIVE', isOwner: false }
      });

      const rolesRes = await app.inject({ method: 'GET', url: '/api/v1/roles', headers: hOwner });
      const orgAdminRole = (rolesRes.json().data.roles || []).find((r) => r.code === 'ORG_ADMIN');
      for (const uid of [cashier.userId, manager.userId]) {
        const assignRes = await app.inject({
          method: 'POST',
          url: `/api/v1/users/${uid}/roles`,
          headers: hOwner,
          payload: { roleId: orgAdminRole.id, scopeType: 'ORGANIZATION' }
        });
        expect([200, 201]).toContain(assignRes.statusCode);
      }

      // Seed UOM, Tax 10%, Barcode-tagged Product, Credit-capped Customer, Warehouse + Pickable Bin + 20 stock
      const uomRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/uoms',
        headers: hOwner,
        payload: { code: 'EA', name: 'Each', uomCategory: 'COUNT', isBase: true }
      });
      const uomId = uomRes.json().data.uom.id;

      const taxRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/tax-profiles',
        headers: hOwner,
        payload: { code: 'GST10', name: 'GST 10%', ratePercent: '10.0000' }
      });
      const taxProfileId = taxRes.json().data.taxProfile.id;

      const prodRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/products',
        headers: hOwner,
        payload: {
          sku: 'POS-ESPRESSO-1',
          name: 'Artisan Roast Coffee Bag',
          productType: 'STOCK_ITEM',
          defaultUomId: uomId,
          taxProfileId,
          sellingPrice: '50.0000',
          standardCost: '20.0000',
          barcodes: [{ barcodeType: 'EAN13', barcodeValue: '8901234567890', isPrimary: true }]
        }
      });
      expect(prodRes.statusCode).toBe(201);
      const productId = prodRes.json().data.product.id;

      const custRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/customers',
        headers: hOwner,
        payload: {
          customerCode: 'CUST-POS-1',
          name: 'Local Cafe Member',
          currencyCode: 'USD',
          creditLimit: '80.0000'
        }
      });
      const customerId = custRes.json().data.customer.id;

      const whRes = await app.inject({
        method: 'POST',
        url: '/api/v1/warehouses',
        headers: hOwner,
        payload: {
          code: 'WH-STORE-1',
          name: 'Flagship Store Warehouse',
          warehouseType: 'RETAIL_BACKROOM',
          pickingStrategy: 'FEFO',
          restrictToAssignedUsers: false,
          createDefaultStructure: true
        }
      });
      expect(whRes.statusCode).toBe(201);
      const warehouseId = whRes.json().data.id;
      const locationId = whRes.json().data.locationId;

      const whDetailRes = await app.inject({
        method: 'GET',
        url: `/api/v1/warehouses/${warehouseId}`,
        headers: hOwner
      });
      const pickBin = whDetailRes.json().data.bins.find((b) => b.isPickable);
      expect(pickBin).toBeDefined();

      const rcvRes = await app.inject({
        method: 'POST',
        url: `/api/v1/warehouses/${warehouseId}/receive`,
        headers: hOwner,
        payload: {
          lines: [{ productId, quantity: '20', unitCost: '20.0000', binId: pickBin.id }]
        }
      });
      expect(rcvRes.statusCode).toBe(201);

      // 1. Register setup + Barcode Lookup with live stock check
      const regCreateRes = await app.inject({
        method: 'POST',
        url: '/api/v1/pos/registers',
        headers: hOwner,
        payload: {
          registerCode: 'LANE-01',
          name: 'Front Checkout Counter',
          warehouseId,
          locationId,
          defaultOpeningFloat: '100.0000',
          receiptHeader: 'Vertex Retail Mart #1',
          receiptFooter: 'Keep receipt for returns'
        }
      });
      expect(regCreateRes.statusCode).toBe(201);
      const registerId = regCreateRes.json().data.id;

      const barcodeLookup = await app.inject({
        method: 'GET',
        url: `/api/v1/pos/catalog/lookup?barcode=8901234567890&registerId=${registerId}`,
        headers: hCashier
      });
      expect(barcodeLookup.statusCode).toBe(200);
      expect(barcodeLookup.json().data.items).toHaveLength(1);
      expect(Number(barcodeLookup.json().data.items[0].availableQty)).toBe(20);

      // 2. Open Cashier Shift + Duplicate Open Shift Guard + Cash Drawer Movements
      const openRes = await app.inject({
        method: 'POST',
        url: '/api/v1/pos/sessions',
        headers: hCashier,
        payload: { registerId, openingFloat: '100.0000' }
      });
      expect(openRes.statusCode).toBe(201);
      const sessionId = openRes.json().data.id;

      const dupOpen = await app.inject({
        method: 'POST',
        url: '/api/v1/pos/sessions',
        headers: hManager,
        payload: { registerId, openingFloat: '50.0000' }
      });
      expect(dupOpen.statusCode).toBe(409);

      const payInRes = await app.inject({
        method: 'POST',
        url: `/api/v1/pos/sessions/${sessionId}/cash-movements`,
        headers: hCashier,
        payload: { movementType: 'PAY_IN', amount: '50.0000', reason: 'Extra small bills' }
      });
      expect(payInRes.statusCode).toBe(201);
      expect(payInRes.json().data.expectedCashAmount).toBe('150.0000');

      const dropRes = await app.inject({
        method: 'POST',
        url: `/api/v1/pos/sessions/${sessionId}/cash-movements`,
        headers: hCashier,
        payload: { movementType: 'SAFE_DROP', amount: '30.0000', reason: 'Safe envelope drop' }
      });
      expect(dropRes.statusCode).toBe(201);
      expect(dropRes.json().data.expectedCashAmount).toBe('120.0000');

      // 3. Suspend Cart -> Recall -> Checkout with Split Tender (CARD 50 + CASH 100 for 110 total => 40 change)
      const holdRes = await app.inject({
        method: 'POST',
        url: '/api/v1/pos/carts',
        headers: hCashier,
        payload: {
          registerId,
          sessionId,
          customerId,
          lines: [{ productId, uomId, quantity: '2' }]
        }
      });
      expect(holdRes.statusCode).toBe(201);
      const cartId = holdRes.json().data.id;

      const idempKey = `chk-${crypto.randomUUID()}`;
      const chkPayload = {
        sessionId,
        registerId,
        customerId,
        sourceCartId: cartId,
        lines: [{ productId, uomId, quantity: '2' }],
        payments: [
          { paymentMethod: 'CARD_TERMINAL', tenderedAmount: '50.0000', tokenLast4: '4242' },
          { paymentMethod: 'CASH', tenderedAmount: '100.0000' }
        ]
      };
      const chkRes = await app.inject({
        method: 'POST',
        url: '/api/v1/pos/transactions/checkout',
        headers: { ...hCashier, 'idempotency-key': idempKey },
        payload: chkPayload
      });
      expect(chkRes.statusCode).toBe(201);
      const tx1 = chkRes.json().data;
      expect(tx1.totalAmount).toBe('110.0000');
      expect(tx1.changeDueAmount).toBe('40.0000');
      expect(tx1.inventoryTxId).toBeTruthy();
      expect(tx1.financialHandoff.handoffType).toBe('POS_SALE_JOURNAL');

      // Idempotent HTTP retry must NOT deduct stock twice!
      const chkReplay = await app.inject({
        method: 'POST',
        url: '/api/v1/pos/transactions/checkout',
        headers: { ...hCashier, 'idempotency-key': idempKey },
        payload: chkPayload
      });
      expect([200, 201]).toContain(chkReplay.statusCode);
      expect(chkReplay.json().data.idempotentReplay).toBe(true);

      // Recalled cart is now COMPLETED
      const cartCheck = await app.inject({
        method: 'GET',
        url: `/api/v1/pos/carts/${cartId}`,
        headers: hCashier
      });
      expect(cartCheck.json().data.status).toBe('COMPLETED');

      // ON_ACCOUNT tender exceeding customer creditLimit (80.00) must fail cleanly
      const creditFail = await app.inject({
        method: 'POST',
        url: '/api/v1/pos/transactions/checkout',
        headers: hCashier,
        payload: {
          sessionId,
          customerId,
          lines: [{ productId, uomId, quantity: '2' }],
          payments: [{ paymentMethod: 'ON_ACCOUNT', tenderedAmount: '110.0000' }]
        }
      });
      expect(creditFail.statusCode).toBe(422);

      // 4. Offline batch sync: one fresh offline sale (1 unit tax-exempt = 50.00) + replay check
      const offLocal1 = `off-${crypto.randomUUID()}`;
      const offSyncRes = await app.inject({
        method: 'POST',
        url: '/api/v1/pos/transactions/offline-sync',
        headers: hCashier,
        payload: {
          transactions: [
            {
              sessionId,
              offlineLocalId: offLocal1,
              taxExempt: true,
              taxExemptReason: 'Diplomatic Resale Cert',
              lines: [{ productId, uomId, quantity: '1' }],
              payments: [{ paymentMethod: 'CASH', tenderedAmount: '50.0000' }]
            },
            {
              sessionId,
              offlineLocalId: offLocal1,
              taxExempt: true,
              taxExemptReason: 'Diplomatic Resale Cert',
              lines: [{ productId, uomId, quantity: '1' }],
              payments: [{ paymentMethod: 'CASH', tenderedAmount: '50.0000' }]
            }
          ]
        }
      });
      expect(offSyncRes.statusCode).toBe(200);
      expect(offSyncRes.json().data.syncedCount).toBe(1);
      expect(offSyncRes.json().data.replayedCount).toBe(1);
      const tx2Id = offSyncRes.json().data.results[0].transaction.id;

      // Inventory now: 20 - 2 (tx1) - 1 (tx2) = 17
      const balMid = await app.inject({
        method: 'GET',
        url: `/api/v1/inventory/balances?locationId=${locationId}&productId=${productId}`,
        headers: hOwner
      });
      expect(Number(balMid.json().data[0].onHandQty)).toBe(17);

      // 5. Authorized Void with SoD (cashier blocked 403 -> manager voids tx2 & restocks +1 => 18)
      const selfVoid = await app.inject({
        method: 'POST',
        url: `/api/v1/pos/transactions/${tx2Id}/void`,
        headers: hCashier,
        payload: { reason: 'Cashier self void test' }
      });
      expect(selfVoid.statusCode).toBe(403);

      const mgrVoid = await app.inject({
        method: 'POST',
        url: `/api/v1/pos/transactions/${tx2Id}/void`,
        headers: hManager,
        payload: { reason: 'Manager void offline entry', restockInventory: true }
      });
      expect(mgrVoid.statusCode).toBe(200);
      expect(mgrVoid.json().data.status).toBe('VOIDED');
      expect(mgrVoid.json().data.financialHandoff.handoffType).toBe('POS_VOID_REVERSAL');

      // 6. Bounded Refund with SoD (over-refund blocked -> cashier self-refund blocked -> manager refunds 1 unit on tx1)
      const overRefund = await app.inject({
        method: 'POST',
        url: `/api/v1/pos/transactions/${tx1.id}/refund`,
        headers: hManager,
        payload: {
          sessionId,
          reason: 'Too many units',
          lines: [{ originalLineId: tx1.lines[0].id, quantity: '3' }]
        }
      });
      expect(overRefund.statusCode).toBe(422);

      const selfRefund = await app.inject({
        method: 'POST',
        url: `/api/v1/pos/transactions/${tx1.id}/refund`,
        headers: hCashier,
        payload: {
          sessionId,
          reason: 'Cashier self refund',
          lines: [{ originalLineId: tx1.lines[0].id, quantity: '1' }]
        }
      });
      expect(selfRefund.statusCode).toBe(403);

      const rfdRes = await app.inject({
        method: 'POST',
        url: `/api/v1/pos/transactions/${tx1.id}/refund`,
        headers: hManager,
        payload: {
          sessionId,
          reason: '1 unopened coffee bag returned',
          refundMethod: 'CASH',
          restockInventory: true,
          lines: [{ originalLineId: tx1.lines[0].id, quantity: '1' }]
        }
      });
      expect(rfdRes.statusCode).toBe(201);
      expect(rfdRes.json().data.totalAmount).toBe('55.0000');
      expect(rfdRes.json().data.originalTransactionStatus).toBe('PARTIALLY_REFUNDED');
      expect(rfdRes.json().data.financialHandoff.handoffType).toBe('POS_REFUND_JOURNAL');

      // Inventory final: 17 + 1 (void restock) + 1 (refund restock) = 19
      const balFinal = await app.inject({
        method: 'GET',
        url: `/api/v1/inventory/balances?locationId=${locationId}&productId=${productId}`,
        headers: hOwner
      });
      expect(Number(balFinal.json().data[0].onHandQty)).toBe(19);

      // 7. Shift Close (expectedCash = 120 + 60(tx1 net cash) + 50(tx2) - 50(void tx2) - 55(refund) = 125.0000) -> Reconcile SoD
      const closeRes = await app.inject({
        method: 'POST',
        url: `/api/v1/pos/sessions/${sessionId}/close`,
        headers: hCashier,
        payload: { countedCashAmount: '123.0000', closeNotes: '$2 short' }
      });
      expect(closeRes.statusCode).toBe(200);
      expect(closeRes.json().data.expectedCashAmount).toBe('125.0000');
      expect(closeRes.json().data.cashVarianceAmount).toBe('-2.0000');

      const selfRec = await app.inject({
        method: 'POST',
        url: `/api/v1/pos/sessions/${sessionId}/reconcile`,
        headers: hCashier,
        payload: { reconciliationNotes: 'Self reconcile attempt' }
      });
      expect(selfRec.statusCode).toBe(403);

      const mgrRec = await app.inject({
        method: 'POST',
        url: `/api/v1/pos/sessions/${sessionId}/reconcile`,
        headers: hManager,
        payload: { reconciliationNotes: 'Approved variance' }
      });
      expect(mgrRec.statusCode).toBe(200);
      expect(mgrRec.json().data.status).toBe('RECONCILED');
      expect(mgrRec.json().data.settlementHandoff.handoffType).toBe('POS_SHIFT_SETTLEMENT');

      // 8. SQL Append-Only Immutability + Cross-Tenant RLS Isolation
      await withTenantTransaction(
        pool,
        { organizationId: orgId, userId: owner.userId },
        async (c) => {
          await expect(
            c.query(`UPDATE pos_audit_events SET summary = 'TAMPERED' WHERE organization_id = $1`, [
              orgId
            ])
          ).rejects.toThrow(/permission denied|append-only/);
        }
      );
      await withTransaction(pool, async (c) => {
        await expect(
          c.query(`UPDATE pos_audit_events SET summary = 'TAMPERED' WHERE organization_id = $1`, [
            orgId
          ])
        ).rejects.toThrow(/append-only/);
      });

      const crossGet = await app.inject({
        method: 'GET',
        url: `/api/v1/pos/transactions/${tx1.id}`,
        headers: hTenantB
      });
      expect(crossGet.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
});
