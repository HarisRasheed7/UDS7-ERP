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

describe('Phase 23 Live PostgreSQL Purchasing & Procurement Lifecycle', () => {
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
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@pur.test`;
    const password = 'PurSecure#2026!';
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

  test('enforces PR -> PO -> SoD -> post-approval reset -> partial/discrepancy GRN -> idempotency -> rollback on failed receipt -> returns -> AP handoff -> immutable history & RLS', async () => {
    const tokens = [];
    const app = createServerApp({
      config: testConfig,
      dbPool: pool,
      tenantCache: new TenantCache(),
      onAuthTokenIssued: (ev) => tokens.push(ev)
    });

    try {
      const owner = await registerVerifyLogin(app, tokens, 'pur_owner');
      const buyer = await registerVerifyLogin(app, tokens, 'pur_buyer');
      const approver = await registerVerifyLogin(app, tokens, 'pur_approver');
      const tenantBUser = await registerVerifyLogin(app, tokens, 'pur_tenant_b');

      const orgRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${owner.accessToken}` },
        payload: { name: 'Meridian Procurement Co', code: `MRD_${crypto.randomUUID().slice(0, 6)}` }
      });
      expect(orgRes.statusCode).toBe(201);
      const orgId = orgRes.json().data.organization.id;

      const orgBRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${tenantBUser.accessToken}` },
        payload: { name: 'Rival Org', code: `RVL_${crypto.randomUUID().slice(0, 6)}` }
      });
      const orgBId = orgBRes.json().data.organization.id;

      const hOwner = { authorization: `Bearer ${owner.accessToken}`, 'x-organization-id': orgId };
      const hBuyer = { authorization: `Bearer ${buyer.accessToken}`, 'x-organization-id': orgId };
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
        payload: { userId: buyer.userId, status: 'ACTIVE', isOwner: false }
      });
      await app.inject({
        method: 'POST',
        url: '/api/v1/organizations/current/members',
        headers: hOwner,
        payload: { userId: approver.userId, status: 'ACTIVE', isOwner: false }
      });

      const rolesRes = await app.inject({ method: 'GET', url: '/api/v1/roles', headers: hOwner });
      const orgAdminRole = (rolesRes.json().data.roles || []).find((r) => r.code === 'ORG_ADMIN');

      // Assign ORG_ADMIN to buyer and approver so they share all module permissions,
      // proving SoD blocks self-approval strictly by identity rather than missing permission.
      const assignBuyerRes = await app.inject({
        method: 'POST',
        url: `/api/v1/users/${buyer.userId}/roles`,
        headers: hOwner,
        payload: { roleId: orgAdminRole.id, scopeType: 'ORGANIZATION' }
      });
      expect([200, 201]).toContain(assignBuyerRes.statusCode);
      const assignApproverRes = await app.inject({
        method: 'POST',
        url: `/api/v1/users/${approver.userId}/roles`,
        headers: hOwner,
        payload: { roleId: orgAdminRole.id, scopeType: 'ORGANIZATION' }
      });
      expect([200, 201]).toContain(assignApproverRes.statusCode);

      // Seed UOM, Product, PaymentTerm, Supplier, and Warehouse with Dock Bin + Capped Bin
      const uomRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/uoms',
        headers: hOwner,
        payload: { code: 'EA', name: 'Each', uomCategory: 'COUNT', isBase: true }
      });
      expect(uomRes.statusCode).toBe(201);
      const uomId = uomRes.json().data.uom.id;

      const prodRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/products',
        headers: hOwner,
        payload: {
          sku: 'SKU-PUMP-100',
          name: 'Industrial Pump 100',
          productType: 'STOCK_ITEM',
          defaultUomId: uomId,
          sellingPrice: '100.0000',
          standardCost: '50.0000'
        }
      });
      expect(prodRes.statusCode).toBe(201);
      const productId = prodRes.json().data.product.id;

      const ptRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/payment-terms',
        headers: hOwner,
        payload: {
          code: 'NET30',
          name: 'Net 30 Days',
          dueDays: 30,
          discountDays: 10,
          discountPercent: '2.0000'
        }
      });
      expect(ptRes.statusCode).toBe(201);
      const paymentTermId = ptRes.json().data.paymentTerm.id;

      const supRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/suppliers',
        headers: hOwner,
        payload: {
          supplierCode: 'SUP-HYDRO',
          name: 'HydroWorks Global Ltd',
          supplierType: 'COMPANY',
          currencyCode: 'USD',
          paymentTermId,
          leadTimeDays: 7
        }
      });
      expect(supRes.statusCode).toBe(201);
      const supplierId = supRes.json().data.supplier.id;

      const whRes = await app.inject({
        method: 'POST',
        url: '/api/v1/warehouses',
        headers: hOwner,
        payload: {
          code: 'WH-CENTRAL',
          name: 'Central Receiving Hub',
          warehouseType: 'FULFILLMENT',
          pickingStrategy: 'FEFO',
          restrictToAssignedUsers: false,
          createDefaultStructure: true
        }
      });
      expect(whRes.statusCode).toBe(201);
      const warehouseId = whRes.json().data.id;
      const locationId = whRes.json().data.locationId;

      const cappedBinRes = await app.inject({
        method: 'POST',
        url: `/api/v1/warehouses/${warehouseId}/bins`,
        headers: hOwner,
        payload: {
          code: 'BIN-CAP-5',
          name: 'Small Capped Shelf (Max 5)',
          binLevel: 'BIN',
          maxCapacityQty: '5.0000',
          isPickable: true,
          isReceivable: true
        }
      });
      expect(cappedBinRes.statusCode).toBe(201);
      const cappedBinId = cappedBinRes.json().data.id;

      const whDetailRes = await app.inject({
        method: 'GET',
        url: `/api/v1/warehouses/${warehouseId}`,
        headers: hOwner
      });
      const dockBin = whDetailRes.json().data.bins.find((b) => b.binLevel === 'RECEIVING_DOCK');
      expect(dockBin).toBeDefined();

      // 1. Purchase Requisition -> SoD block -> Approval -> Convert to PO
      const prRes = await app.inject({
        method: 'POST',
        url: '/api/v1/purchasing/requisitions',
        headers: hBuyer,
        payload: {
          title: 'Restock Industrial Pumps Q4',
          priority: 'HIGH',
          preferredSupplierId: supplierId,
          destinationWarehouseId: warehouseId,
          submitImmediately: true,
          lines: [{ productId, requestedQty: '10', estimatedUnitPrice: '50.00' }]
        }
      });
      expect(prRes.statusCode).toBe(201);
      const prId = prRes.json().data.id;

      // Buyer cannot self-approve requisition
      const prSelfApproveRes = await app.inject({
        method: 'POST',
        url: `/api/v1/purchasing/requisitions/${prId}/decision`,
        headers: hBuyer,
        payload: { decision: 'APPROVE' }
      });
      expect(prSelfApproveRes.statusCode).toBe(403);
      expect(prSelfApproveRes.json().error.code).toBe('SOD_VIOLATION');

      // Independent approver approves requisition
      const prApproveRes = await app.inject({
        method: 'POST',
        url: `/api/v1/purchasing/requisitions/${prId}/decision`,
        headers: hApprover,
        payload: { decision: 'APPROVE', reason: 'Q4 safety stock approved' }
      });
      expect(prApproveRes.statusCode).toBe(200);
      expect(prApproveRes.json().data.status).toBe('APPROVED');

      // Convert PR -> PO (submitted for approval, captures supplier Net 30 & lead time)
      const convRes = await app.inject({
        method: 'POST',
        url: `/api/v1/purchasing/requisitions/${prId}/convert-to-po`,
        headers: hBuyer,
        payload: {
          supplierId,
          destinationWarehouseId: warehouseId,
          overDeliveryTolerancePct: '0',
          submitForApproval: true,
          lines: [
            {
              requisitionLineId: prRes.json().data.lines[0].id,
              quantity: '10',
              unitPrice: '50.00',
              taxRatePct: '10'
            }
          ]
        }
      });
      expect(convRes.statusCode).toBe(201);
      const poId = convRes.json().data.id;
      const poLineId = convRes.json().data.lines[0].id;
      expect(convRes.json().data.paymentTermSnapshot.code).toBe('NET30');
      expect(convRes.json().data.totalAmount).toBe('550.0000');

      const prAfterConv = await app.inject({
        method: 'GET',
        url: `/api/v1/purchasing/requisitions/${prId}`,
        headers: hBuyer
      });
      expect(prAfterConv.json().data.status).toBe('CONVERTED');

      // 2. PO Maker-Checker SoD & Approval Changes Reset Governance
      const poSelfApproveRes = await app.inject({
        method: 'POST',
        url: `/api/v1/purchasing/purchase-orders/${poId}/decision`,
        headers: hBuyer,
        payload: { decision: 'APPROVE' }
      });
      expect(poSelfApproveRes.statusCode).toBe(403);
      expect(poSelfApproveRes.json().error.code).toBe('SOD_VIOLATION');

      const poApprove1 = await app.inject({
        method: 'POST',
        url: `/api/v1/purchasing/purchase-orders/${poId}/decision`,
        headers: hApprover,
        payload: { decision: 'APPROVE', reason: 'Initial commercial approval' }
      });
      expect(poApprove1.statusCode).toBe(200);
      expect(poApprove1.json().data.status).toBe('APPROVED');

      // Verify OPEN commitment created
      const comm1 = await app.inject({
        method: 'GET',
        url: '/api/v1/purchasing/commitments',
        headers: hBuyer
      });
      expect(comm1.json().data[0].status).toBe('OPEN');
      expect(comm1.json().data[0].remainingAmount).toBe('550.0000');

      // Post-approval amendment updates unit price -> resets PO back to DRAFT & invalidates prior approval!
      const poEditRes = await app.inject({
        method: 'PATCH',
        url: `/api/v1/purchasing/purchase-orders/${poId}`,
        headers: { ...hBuyer, 'if-match': `"v${poApprove1.json().data.version}"` },
        payload: {
          lines: [
            {
              requisitionLineId: prRes.json().data.lines[0].id,
              productId,
              orderedQty: '10',
              unitPrice: '60.00',
              taxRatePct: '10'
            }
          ]
        }
      });
      expect(poEditRes.statusCode).toBe(200);
      expect(poEditRes.json().data.status).toBe('DRAFT');
      expect(poEditRes.json().data.approvalRevision).toBe(2);
      expect(poEditRes.json().data.totalAmount).toBe('660.0000');
      const amendedPoLineId = poEditRes.json().data.lines[0].id;

      // Attempting Goods Receipt on approval-reset DRAFT PO fails closed
      const receiptUnapprovedRes = await app.inject({
        method: 'POST',
        url: `/api/v1/purchasing/purchase-orders/${poId}/receipts`,
        headers: { ...hBuyer, 'idempotency-key': 'idem-unapproved-grn' },
        payload: {
          lines: [
            {
              purchaseOrderLineId: amendedPoLineId,
              binId: dockBin.id,
              receivedQty: '5',
              acceptedQty: '5',
              rejectedQty: '0'
            }
          ]
        }
      });
      expect(receiptUnapprovedRes.statusCode).toBe(422);

      // Re-submit & re-approve PO under updated price ($660.0000)
      await app.inject({
        method: 'POST',
        url: `/api/v1/purchasing/purchase-orders/${poId}/submit`,
        headers: hBuyer
      });
      const poApprove2 = await app.inject({
        method: 'POST',
        url: `/api/v1/purchasing/purchase-orders/${poId}/decision`,
        headers: hApprover,
        payload: { decision: 'APPROVE', reason: 'Amended price approved' }
      });
      expect(poApprove2.statusCode).toBe(200);

      // 3. Partial Goods Receipt with Discrepancy + Idempotency Deduplication
      const grn1Payload = {
        warehouseId,
        supplierDeliveryNote: 'DN-8801',
        discrepancySummary: '1 pump housing cracked on arrival',
        lines: [
          {
            purchaseOrderLineId: amendedPoLineId,
            binId: dockBin.id,
            receivedQty: '6',
            acceptedQty: '5',
            rejectedQty: '1',
            discrepancyType: 'DAMAGED',
            discrepancyReason: 'Cracked flange rejected at receiving dock',
            batchNumber: 'LOT-PUMP-DEC'
          }
        ]
      };

      const grn1Res = await app.inject({
        method: 'POST',
        url: `/api/v1/purchasing/purchase-orders/${poId}/receipts`,
        headers: { ...hBuyer, 'idempotency-key': 'idem-grn-partial-001' },
        payload: grn1Payload
      });
      expect(grn1Res.statusCode).toBe(201);
      expect(grn1Res.json().data.hasDiscrepancy).toBe(true);
      expect(grn1Res.json().data.poStatus).toBe('PARTIALLY_RECEIVED');
      expect(grn1Res.json().data.inventoryTxId).toBeTruthy();
      expect(grn1Res.json().data.apHandoff.handoffType).toBe('ACCRUAL_RECEIPT');
      expect(grn1Res.json().data.apHandoff.grossAmount).toBe('330.0000');

      // Duplicate submission with identical Idempotency-Key replays cleanly without double stock
      const grn1DupRes = await app.inject({
        method: 'POST',
        url: `/api/v1/purchasing/purchase-orders/${poId}/receipts`,
        headers: { ...hBuyer, 'idempotency-key': 'idem-grn-partial-001' },
        payload: grn1Payload
      });
      expect(grn1DupRes.statusCode).toBe(201);
      expect(grn1DupRes.json().data.idempotentReplay).toBe(true);

      // Mismatched payload with reused Idempotency-Key returns 409 Conflict
      const grn1ConflictRes = await app.inject({
        method: 'POST',
        url: `/api/v1/purchasing/purchase-orders/${poId}/receipts`,
        headers: { ...hBuyer, 'idempotency-key': 'idem-grn-partial-001' },
        payload: { ...grn1Payload, notes: 'Tampered retry' }
      });
      expect(grn1ConflictRes.statusCode).toBe(409);

      // Confirm Inventory Ledger has exact acceptedQty = 5.0000 (rejected unit did NOT enter good stock)
      const invBal1 = await app.inject({
        method: 'GET',
        url: `/api/v1/inventory/balances?locationId=${locationId}&productId=${productId}`,
        headers: hOwner
      });
      expect(invBal1.json().data[0].onHandQty).toBe('5.0000');

      // 4. Failed Receipt Transaction Atomicity (Bin Capacity & Over-Delivery Tolerance)
      // Over-delivery beyond 0% tolerance blocked (remaining receivable accepted qty is 5; attempt 6)
      const overDeliveryRes = await app.inject({
        method: 'POST',
        url: `/api/v1/purchasing/purchase-orders/${poId}/receipts`,
        headers: { ...hBuyer, 'idempotency-key': 'idem-grn-over-fail' },
        payload: {
          lines: [
            {
              purchaseOrderLineId: amendedPoLineId,
              binId: dockBin.id,
              receivedQty: '6',
              acceptedQty: '6',
              rejectedQty: '0'
            }
          ]
        }
      });
      expect(overDeliveryRes.statusCode).toBe(422);

      // Attempt receiving 4 valid remaining units into capped bin? First fill cappedBin via failed receipt of 6?
      // Better: let's fail a valid 6-unit second PO/or verify bin capacity fail rollback with another PO line!
      const poFailRes = await app.inject({
        method: 'POST',
        url: '/api/v1/purchasing/purchase-orders',
        headers: hBuyer,
        payload: {
          supplierId,
          destinationWarehouseId: warehouseId,
          submitForApproval: true,
          lines: [{ productId, orderedQty: '6', unitPrice: '60.00' }]
        }
      });
      const poFailId = poFailRes.json().data.id;
      await app.inject({
        method: 'POST',
        url: `/api/v1/purchasing/purchase-orders/${poFailId}/decision`,
        headers: hApprover,
        payload: { decision: 'APPROVE' }
      });
      const failedBinCapGrn = await app.inject({
        method: 'POST',
        url: `/api/v1/purchasing/purchase-orders/${poFailId}/receipts`,
        headers: { ...hBuyer, 'idempotency-key': 'idem-failed-cap-rollback' },
        payload: {
          lines: [
            {
              purchaseOrderLineId: poFailRes.json().data.lines[0].id,
              binId: cappedBinId,
              receivedQty: '6',
              acceptedQty: '6',
              rejectedQty: '0'
            }
          ]
        }
      });
      expect(failedBinCapGrn.statusCode).toBe(422);
      const poFailAfter = await app.inject({
        method: 'GET',
        url: `/api/v1/purchasing/purchase-orders/${poFailId}`,
        headers: hBuyer
      });
      expect(poFailAfter.json().data.status).toBe('APPROVED');
      expect(poFailAfter.json().data.receipts.length).toBe(0);

      // 5. Complete Remaining 5 Accepted Units on Primary PO -> PO becomes RECEIVED & Reconciled
      const grn2Res = await app.inject({
        method: 'POST',
        url: `/api/v1/purchasing/purchase-orders/${poId}/receipts`,
        headers: { ...hBuyer, 'idempotency-key': 'idem-grn-final-002' },
        payload: {
          lines: [
            {
              purchaseOrderLineId: amendedPoLineId,
              binId: cappedBinId,
              receivedQty: '5',
              acceptedQty: '5',
              rejectedQty: '0',
              batchNumber: 'LOT-PUMP-DEC'
            }
          ]
        }
      });
      expect(grn2Res.statusCode).toBe(201);
      expect(grn2Res.json().data.poStatus).toBe('RECEIVED');

      const invBal2 = await app.inject({
        method: 'GET',
        url: `/api/v1/inventory/balances?locationId=${locationId}&productId=${productId}`,
        headers: hOwner
      });
      expect(invBal2.json().data[0].onHandQty).toBe('10.0000');

      // Cancelling an already-received PO must be rejected cleanly
      const cancelReceivedRes = await app.inject({
        method: 'POST',
        url: `/api/v1/purchasing/purchase-orders/${poId}/cancel`,
        headers: hBuyer,
        payload: { reason: 'Try invalid cancel after receipt' }
      });
      expect(cancelReceivedRes.statusCode).toBe(422);

      // 6. Purchase Return Lifecycle: Exceeding accepted bounds blocked -> SoD -> Post Stock Issue + AP Debit Memo
      const overReturnRes = await app.inject({
        method: 'POST',
        url: '/api/v1/purchasing/returns',
        headers: hBuyer,
        payload: {
          purchaseOrderId: poId,
          goodsReceiptId: grn2Res.json().data.id,
          returnReason: 'Over-return guard check',
          lines: [
            {
              purchaseOrderLineId: amendedPoLineId,
              goodsReceiptLineId: grn2Res.json().data.lines[0].id,
              returnQty: '6'
            }
          ]
        }
      });
      expect(overReturnRes.statusCode).toBe(422);

      const retRes = await app.inject({
        method: 'POST',
        url: '/api/v1/purchasing/returns',
        headers: hBuyer,
        payload: {
          purchaseOrderId: poId,
          goodsReceiptId: grn2Res.json().data.id,
          returnReason: 'Seal defect on 2 units from second delivery',
          submitForApproval: true,
          lines: [
            {
              purchaseOrderLineId: amendedPoLineId,
              goodsReceiptLineId: grn2Res.json().data.lines[0].id,
              binId: cappedBinId,
              returnQty: '2',
              batchNumber: 'LOT-PUMP-DEC'
            }
          ]
        }
      });
      expect(retRes.statusCode).toBe(201);
      const returnId = retRes.json().data.id;

      // Return SoD check
      const retSelfApprove = await app.inject({
        method: 'POST',
        url: `/api/v1/purchasing/returns/${returnId}/decision`,
        headers: hBuyer,
        payload: { decision: 'APPROVE' }
      });
      expect(retSelfApprove.statusCode).toBe(403);

      const retApprove = await app.inject({
        method: 'POST',
        url: `/api/v1/purchasing/returns/${returnId}/decision`,
        headers: hApprover,
        payload: { decision: 'APPROVE', reason: 'RMA verified' }
      });
      expect(retApprove.statusCode).toBe(200);

      const retPost = await app.inject({
        method: 'POST',
        url: `/api/v1/purchasing/returns/${returnId}/post`,
        headers: { ...hApprover, 'idempotency-key': 'idem-prt-post-001' },
        payload: {}
      });
      expect(retPost.statusCode).toBe(201);
      expect(retPost.json().data.status).toBe('POSTED');
      expect(retPost.json().data.apHandoff.handoffType).toBe('DEBIT_RETURN_MEMO');
      expect(retPost.json().data.apHandoff.netAmount).toBe('-120.0000');

      const invBalAfterReturn = await app.inject({
        method: 'GET',
        url: `/api/v1/inventory/balances?locationId=${locationId}&productId=${productId}`,
        headers: hOwner
      });
      expect(invBalAfterReturn.json().data[0].onHandQty).toBe('8.0000');

      const reconcileRes = await app.inject({
        method: 'POST',
        url: '/api/v1/inventory/reconcile',
        headers: hOwner,
        payload: { repair: false }
      });
      expect(reconcileRes.json().data.status).toBe('MATCHED');

      // 7. Close-short remaining commitment on poFailId (zero receipts -> cancel works cleanly)
      const cancelPoFailRes = await app.inject({
        method: 'POST',
        url: `/api/v1/purchasing/purchase-orders/${poFailId}/cancel`,
        headers: hBuyer,
        payload: { reason: 'Supplier short-closed capacity failure' }
      });
      expect(cancelPoFailRes.statusCode).toBe(200);
      expect(cancelPoFailRes.json().data.status).toBe('CANCELLED');

      // 8. Verify Complete PO Document History & SQL Immutability + Cross-Tenant RLS Isolation
      const poFullRes = await app.inject({
        method: 'GET',
        url: `/api/v1/purchasing/purchase-orders/${poId}`,
        headers: hOwner
      });
      expect(poFullRes.statusCode).toBe(200);
      const historyTypes = poFullRes.json().data.history.map((h) => h.eventType);
      expect(historyTypes).toContain('PO_APPROVAL_INVALIDATED_BY_EDIT');
      expect(historyTypes).toContain('PO_APPROVED');
      expect(historyTypes).toContain('PO_PARTIALLY_RECEIVED');
      expect(historyTypes).toContain('PO_RECEIVED');
      expect(poLineId).not.toBeNull();

      await withTenantTransaction(pool, { organizationId: orgId }, async (client) => {
        await expect(
          client.query(
            `UPDATE purchase_document_events SET summary = 'tamper' WHERE document_id = $1`,
            [poId]
          )
        ).rejects.toThrow(/append-only|permission denied/i);
      });

      const tenantBCrossPo = await app.inject({
        method: 'GET',
        url: `/api/v1/purchasing/purchase-orders/${poId}`,
        headers: hTenantB
      });
      expect(tenantBCrossPo.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
});
