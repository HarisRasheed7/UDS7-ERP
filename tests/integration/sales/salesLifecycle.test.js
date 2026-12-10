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

describe('Phase 25 Live PostgreSQL Sales Order & Fulfillment Lifecycle', () => {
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
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@sales.test`;
    const password = 'SalesSecure#2026!';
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

  test('enforces quotations, discount SoD, credit cap, atomic reservations, partial deliveries with idempotency, cancellation release, restock returns, AR handoffs & RLS', async () => {
    const tokens = [];
    const app = createServerApp({
      config: testConfig,
      dbPool: pool,
      tenantCache: new TenantCache(),
      onAuthTokenIssued: (ev) => tokens.push(ev)
    });

    try {
      const owner = await registerVerifyLogin(app, tokens, 'sales_owner');
      const rep = await registerVerifyLogin(app, tokens, 'sales_rep');
      const approver = await registerVerifyLogin(app, tokens, 'sales_approver');
      const tenantBUser = await registerVerifyLogin(app, tokens, 'sales_tenant_b');

      const orgRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${owner.accessToken}` },
        payload: { name: 'Aurora Commerce Corp', code: `AUR_${crypto.randomUUID().slice(0, 6)}` }
      });
      expect(orgRes.statusCode).toBe(201);
      const orgId = orgRes.json().data.organization.id;

      const orgBRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${tenantBUser.accessToken}` },
        payload: { name: 'Competitor Org', code: `CMP_${crypto.randomUUID().slice(0, 6)}` }
      });
      const orgBId = orgBRes.json().data.organization.id;

      const hOwner = { authorization: `Bearer ${owner.accessToken}`, 'x-organization-id': orgId };
      const hRep = { authorization: `Bearer ${rep.accessToken}`, 'x-organization-id': orgId };
      const hApprover = {
        authorization: `Bearer ${approver.accessToken}`,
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
        payload: { userId: rep.userId, status: 'ACTIVE', isOwner: false }
      });
      await app.inject({
        method: 'POST',
        url: '/api/v1/organizations/current/members',
        headers: hOwner,
        payload: { userId: approver.userId, status: 'ACTIVE', isOwner: false }
      });

      const rolesRes = await app.inject({ method: 'GET', url: '/api/v1/roles', headers: hOwner });
      const orgAdminRole = (rolesRes.json().data.roles || []).find((r) => r.code === 'ORG_ADMIN');

      for (const uid of [rep.userId, approver.userId]) {
        const assignRes = await app.inject({
          method: 'POST',
          url: `/api/v1/users/${uid}/roles`,
          headers: hOwner,
          payload: { roleId: orgAdminRole.id, scopeType: 'ORGANIZATION' }
        });
        expect([200, 201]).toContain(assignRes.statusCode);
      }

      const uomRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/uoms',
        headers: hOwner,
        payload: { code: 'EA', name: 'Each', uomCategory: 'COUNT', isBase: true }
      });
      expect(uomRes.statusCode).toBe(201);
      const uomId = uomRes.json().data.uom.id;

      const taxRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/tax-profiles',
        headers: hOwner,
        payload: { code: 'VAT10', name: 'Standard 10%', ratePercent: '10.0000' }
      });
      expect(taxRes.statusCode).toBe(201);
      const taxProfileId = taxRes.json().data.taxProfile.id;

      const prodRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/products',
        headers: hOwner,
        payload: {
          sku: 'SKU-WIDGET-9',
          name: 'Precision Optical Scanner',
          productType: 'STOCK_ITEM',
          defaultUomId: uomId,
          taxProfileId,
          sellingPrice: '100.0000',
          standardCost: '40.0000'
        }
      });
      expect(prodRes.statusCode).toBe(201);
      const productId = prodRes.json().data.product.id;

      const custRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/customers',
        headers: hOwner,
        payload: {
          customerCode: 'CUST-ACME',
          name: 'Acme Retail Systems',
          currencyCode: 'USD',
          creditLimit: '1200.0000'
        }
      });
      expect(custRes.statusCode).toBe(201);
      const customerId = custRes.json().data.customer.id;

      const whRes = await app.inject({
        method: 'POST',
        url: '/api/v1/warehouses',
        headers: hOwner,
        payload: {
          code: 'WH-SALES',
          name: 'Sales Distribution Hub',
          warehouseType: 'FULFILLMENT',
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

      // Receive 15 units into warehouse so SO confirmation can reserve 10 units cleanly
      const receiveRes = await app.inject({
        method: 'POST',
        url: `/api/v1/warehouses/${warehouseId}/receive`,
        headers: hOwner,
        payload: {
          lines: [
            {
              productId,
              quantity: '15',
              unitCost: '40.0000',
              binId: pickBin.id
            }
          ]
        }
      });
      expect(receiveRes.statusCode).toBe(201);

      // 1. Quotation lifecycle -> convert to Sales Order (10 units * 100, 10% VAT = 1100.0000)
      const qtRes = await app.inject({
        method: 'POST',
        url: '/api/v1/sales/quotations',
        headers: hRep,
        payload: {
          customerId,
          sourceWarehouseId: warehouseId,
          sourceLocationId: locationId,
          lines: [{ productId, uomId, quantity: '10' }]
        }
      });
      expect(qtRes.statusCode).toBe(201);
      const qt = qtRes.json().data;
      expect(qt.totalAmount).toBe('1100.0000');

      const qtSendRes = await app.inject({
        method: 'POST',
        url: `/api/v1/sales/quotations/${qt.id}/status`,
        headers: hRep,
        payload: { status: 'SENT', expectedVersion: qt.version }
      });
      expect(qtSendRes.statusCode).toBe(200);

      const convertRes = await app.inject({
        method: 'POST',
        url: `/api/v1/sales/quotations/${qt.id}/convert`,
        headers: hRep,
        payload: { expectedVersion: qtSendRes.json().data.version }
      });
      expect(convertRes.statusCode).toBe(201);
      const so1 = convertRes.json().data;
      expect(so1.quotationId).toBe(qt.id);
      expect(so1.status).toBe('DRAFT');

      // 2. High discount (> 15%) queues PENDING_APPROVAL and enforces SoD against self-approval
      const highDiscRes = await app.inject({
        method: 'POST',
        url: '/api/v1/sales/orders',
        headers: hRep,
        payload: {
          customerId,
          sourceWarehouseId: warehouseId,
          sourceLocationId: locationId,
          lines: [{ productId, uomId, quantity: '2', discountPct: '20' }]
        }
      });
      expect(highDiscRes.statusCode).toBe(201);
      const highDiscOrder = highDiscRes.json().data;
      expect(highDiscOrder.status).toBe('PENDING_APPROVAL');
      expect(highDiscOrder.requiresDiscountApproval).toBe(true);

      const selfApproveRes = await app.inject({
        method: 'POST',
        url: `/api/v1/sales/orders/${highDiscOrder.id}/decision`,
        headers: hRep,
        payload: { decision: 'APPROVE', reason: 'Self try' }
      });
      expect(selfApproveRes.statusCode).toBe(403);

      const approveDiscRes = await app.inject({
        method: 'POST',
        url: `/api/v1/sales/orders/${highDiscOrder.id}/decision`,
        headers: hApprover,
        payload: { decision: 'APPROVE', reason: 'Approved strategic promo discount' }
      });
      expect(approveDiscRes.statusCode).toBe(200);
      expect(approveDiscRes.json().data.status).toBe('DRAFT');

      // Cancel high-discount test order before credit test on SO1
      await app.inject({
        method: 'POST',
        url: `/api/v1/sales/orders/${highDiscOrder.id}/cancel`,
        headers: hRep,
        payload: { reason: 'Cleanup before SO1 credit check' }
      });

      // 3. Confirm SO1 (1100.0000 <= 1200.0000 credit limit) -> creates atomic reservation of 10 EA
      const confirmRes = await app.inject({
        method: 'POST',
        url: `/api/v1/sales/orders/${so1.id}/confirm`,
        headers: hRep,
        payload: { expectedVersion: so1.version }
      });
      expect(confirmRes.statusCode).toBe(200);
      const confirmedSo1 = confirmRes.json().data;
      expect(confirmedSo1.status).toBe('CONFIRMED');
      expect(confirmedSo1.lines[0].reservedQty).toBe('10.0000');
      expect(confirmedSo1.lines[0].inventoryReservationId).toBeTruthy();

      // Credit limit cap check: another order of 220.0000 fails confirmation (1100 + 220 > 1200)
      const creditOverRes = await app.inject({
        method: 'POST',
        url: '/api/v1/sales/orders',
        headers: hRep,
        payload: {
          customerId,
          sourceWarehouseId: warehouseId,
          sourceLocationId: locationId,
          lines: [{ productId, uomId, quantity: '2' }]
        }
      });
      expect(creditOverRes.statusCode).toBe(201);
      const creditFailConfirm = await app.inject({
        method: 'POST',
        url: `/api/v1/sales/orders/${creditOverRes.json().data.id}/confirm`,
        headers: hRep,
        payload: {}
      });
      expect(creditFailConfirm.statusCode).toBe(422);

      // Verify Inventory reflects on_hand = 15, reserved = 10
      const balMidRes = await app.inject({
        method: 'GET',
        url: `/api/v1/inventory/balances?locationId=${locationId}&productId=${productId}`,
        headers: hOwner
      });
      expect(Number(balMidRes.json().data[0].onHandQty)).toBe(15);
      expect(Number(balMidRes.json().data[0].reservedQty)).toBe(10);

      // 4. Partial Delivery (6 out of 10 EA) with Idempotency-Key + AR Invoice Handoff
      const idempKey = `del-${crypto.randomUUID()}`;
      const delRes = await app.inject({
        method: 'POST',
        url: `/api/v1/sales/orders/${so1.id}/deliveries`,
        headers: { ...hRep, 'idempotency-key': idempKey },
        payload: {
          carrierName: 'FedEx Freight',
          trackingReference: 'TRK-9901',
          lines: [{ salesOrderLineId: confirmedSo1.lines[0].id, deliveredQty: '6' }]
        }
      });
      expect(delRes.statusCode).toBe(201);
      const delivery = delRes.json().data;
      expect(delivery.orderStatus).toBe('PARTIALLY_FULFILLED');
      expect(delivery.invoicingHandoff.handoffType).toBe('INVOICE_SALE');
      expect(delivery.invoicingHandoff.grossAmount).toBe('660.0000');

      // Replay idempotently -> same delivery, zero extra stock deducted
      const replayDel = await app.inject({
        method: 'POST',
        url: `/api/v1/sales/orders/${so1.id}/deliveries`,
        headers: { ...hRep, 'idempotency-key': idempKey },
        payload: {
          carrierName: 'FedEx Freight',
          trackingReference: 'TRK-9901',
          lines: [{ salesOrderLineId: confirmedSo1.lines[0].id, deliveredQty: '6' }]
        }
      });
      expect(replayDel.statusCode).toBe(201);
      expect(replayDel.json().data.idempotentReplay).toBe(true);

      // Verify Inventory now has on_hand = 9 (15 - 6), reserved = 4 (10 - 6)
      const balAfterDel = await app.inject({
        method: 'GET',
        url: `/api/v1/inventory/balances?locationId=${locationId}&productId=${productId}`,
        headers: hOwner
      });
      expect(Number(balAfterDel.json().data[0].onHandQty)).toBe(9);
      expect(Number(balAfterDel.json().data[0].reservedQty)).toBe(4);

      // 5. Cancel remaining open SO1 -> releases 4.0000 reserved units back to available!
      const cancelSo1Res = await app.inject({
        method: 'POST',
        url: `/api/v1/sales/orders/${so1.id}/cancel`,
        headers: hRep,
        payload: { reason: 'Customer reduced order to delivered 6 units' }
      });
      expect(cancelSo1Res.statusCode).toBe(200);
      expect(cancelSo1Res.json().data.status).toBe('CANCELLED');
      expect(cancelSo1Res.json().data.lines[0].reservedQty).toBe('0.0000');
      expect(cancelSo1Res.json().data.lines[0].cancelledQty).toBe('4.0000');

      const balAfterCancel = await app.inject({
        method: 'GET',
        url: `/api/v1/inventory/balances?locationId=${locationId}&productId=${productId}`,
        headers: hOwner
      });
      expect(Number(balAfterCancel.json().data[0].onHandQty)).toBe(9);
      expect(Number(balAfterCancel.json().data[0].reservedQty)).toBe(0);

      // 6. Sales Return: create return on SO2 (create + confirm + deliver 4 -> return 2) to verify fulfilled return & restock
      const so2Res = await app.inject({
        method: 'POST',
        url: '/api/v1/sales/orders',
        headers: hRep,
        payload: {
          customerId,
          sourceWarehouseId: warehouseId,
          sourceLocationId: locationId,
          lines: [{ productId, uomId, quantity: '4' }]
        }
      });
      const so2 = so2Res.json().data;
      await app.inject({
        method: 'POST',
        url: `/api/v1/sales/orders/${so2.id}/confirm`,
        headers: hRep,
        payload: {}
      });
      const del2Res = await app.inject({
        method: 'POST',
        url: `/api/v1/sales/orders/${so2.id}/deliveries`,
        headers: hRep,
        payload: { lines: [{ salesOrderLineId: so2.lines[0].id, deliveredQty: '4' }] }
      });
      expect(del2Res.statusCode).toBe(201);
      expect(del2Res.json().data.orderStatus).toBe('FULFILLED');

      // Over-return (> 4 delivered) rejected cleanly
      const overRetRes = await app.inject({
        method: 'POST',
        url: '/api/v1/sales/returns',
        headers: hRep,
        payload: {
          salesOrderId: so2.id,
          deliveryId: del2Res.json().data.id,
          returnReason: 'Over-return attempt',
          lines: [
            {
              salesOrderLineId: so2.lines[0].id,
              deliveryLineId: del2Res.json().data.lines[0].id,
              returnQty: '5'
            }
          ]
        }
      });
      expect(overRetRes.statusCode).toBe(422);

      // Valid return of 2 units -> SoD self-approve blocked -> approver approves & restocks (+2) + CREDIT_NOTE handoff
      const retRes = await app.inject({
        method: 'POST',
        url: '/api/v1/sales/returns',
        headers: hRep,
        payload: {
          salesOrderId: so2.id,
          deliveryId: del2Res.json().data.id,
          returnReason: 'Two scanners returned unopened',
          restockInventory: true,
          lines: [
            {
              salesOrderLineId: so2.lines[0].id,
              deliveryLineId: del2Res.json().data.lines[0].id,
              returnQty: '2',
              binId: pickBin.id
            }
          ]
        }
      });
      expect(retRes.statusCode).toBe(201);
      const srId = retRes.json().data.id;

      const selfRetApprove = await app.inject({
        method: 'POST',
        url: `/api/v1/sales/returns/${srId}/decision`,
        headers: hRep,
        payload: { decision: 'APPROVE', reason: 'Self approve attempt' }
      });
      expect(selfRetApprove.statusCode).toBe(403);

      const retApprove = await app.inject({
        method: 'POST',
        url: `/api/v1/sales/returns/${srId}/decision`,
        headers: hApprover,
        payload: { decision: 'APPROVE', reason: 'Restocked in good condition' }
      });
      expect(retApprove.statusCode).toBe(200);
      expect(retApprove.json().data.status).toBe('POSTED');
      expect(retApprove.json().data.creditHandoff.handoffType).toBe('CREDIT_NOTE');
      expect(retApprove.json().data.creditHandoff.grossAmount).toBe('-220.0000');

      // Inventory after deliver 4 (9 - 4 = 5) and restock 2 (5 + 2 = 7)
      const balFinal = await app.inject({
        method: 'GET',
        url: `/api/v1/inventory/balances?locationId=${locationId}&productId=${productId}`,
        headers: hOwner
      });
      expect(Number(balFinal.json().data[0].onHandQty)).toBe(7);

      // 7. Customer Sales History & AR Handoff Status update
      const histRes = await app.inject({
        method: 'GET',
        url: `/api/v1/sales/customers/${customerId}/history`,
        headers: hRep
      });
      expect(histRes.statusCode).toBe(200);
      expect(histRes.json().data.summary.totalQuotations).toBeGreaterThanOrEqual(1);
      expect(histRes.json().data.summary.totalOrders).toBeGreaterThanOrEqual(2);
      expect(histRes.json().data.summary.totalReturns).toBe(1);

      const handoffMarkRes = await app.inject({
        method: 'POST',
        url: `/api/v1/sales/invoicing-handoffs/${delivery.invoicingHandoff.id}/status`,
        headers: hApprover,
        payload: { status: 'INVOICED', arInvoiceReference: 'AR-2026-001' }
      });
      expect(handoffMarkRes.statusCode).toBe(200);
      expect(handoffMarkRes.json().data.status).toBe('INVOICED');

      // 8. Append-only SQL immutability (role privilege block + trigger block) + Cross-Tenant RLS Isolation
      await withTenantTransaction(
        pool,
        { organizationId: orgId, userId: owner.userId },
        async (c) => {
          await expect(
            c.query(
              `UPDATE sales_document_events SET summary = 'TAMPERED' WHERE organization_id = $1`,
              [orgId]
            )
          ).rejects.toThrow(/permission denied|append-only/);
        }
      );
      await withTransaction(pool, async (c) => {
        await expect(
          c.query(
            `UPDATE sales_document_events SET summary = 'TAMPERED' WHERE organization_id = $1`,
            [orgId]
          )
        ).rejects.toThrow(/append-only/);
      });

      const crossGet = await app.inject({
        method: 'GET',
        url: `/api/v1/sales/orders/${so2.id}`,
        headers: hTenantB
      });
      expect(crossGet.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
});
