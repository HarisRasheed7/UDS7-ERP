'use strict';

const crypto = require('crypto');
const { createServerApp } = require('../../../server/src/app');
const { loadServerConfig } = require('../../../server/src/config/environment');
const { createDbPool, closeDbPool, withTransaction } = require('../../../server/src/database');
const { migrateUp } = require('../../../database/migrator');
const { TenantCache } = require('../../../server/src/tenancy');

describe('Continuous Cross-Module P2P & O2C End-to-End Financial Chain', () => {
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
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@chain.test`;
    const password = 'ChainPass#2026!';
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

  test('proves zero-variance P2P (Purchasing -> Warehouse -> AP -> Banking -> GL) and O2C (Sales -> Inventory -> AR -> Stripe -> Banking -> GL) reconciliation', async () => {
    const tokens = [];
    const app = createServerApp({
      config: testConfig,
      dbPool: pool,
      tenantCache: new TenantCache(),
      onAuthTokenIssued: (ev) => tokens.push(ev)
    });

    try {
      const owner = await registerVerifyLogin(app, tokens, 'chain_owner');
      const maker = await registerVerifyLogin(app, tokens, 'chain_maker');
      const checker = await registerVerifyLogin(app, tokens, 'chain_checker');

      const orgRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${owner.accessToken}` },
        payload: { name: 'UDS7 Chain Org', code: `U7C_${crypto.randomUUID().slice(0, 6)}` }
      });
      const orgId = orgRes.json().data.organization.id;

      const hOwner = { authorization: `Bearer ${owner.accessToken}`, 'x-organization-id': orgId };
      const hMaker = { authorization: `Bearer ${maker.accessToken}`, 'x-organization-id': orgId };
      const hChecker = {
        authorization: `Bearer ${checker.accessToken}`,
        'x-organization-id': orgId
      };

      for (const uid of [maker.userId, checker.userId]) {
        await app.inject({
          method: 'POST',
          url: '/api/v1/organizations/current/members',
          headers: hOwner,
          payload: { userId: uid, status: 'ACTIVE', isOwner: false }
        });
      }

      const rolesRes = await app.inject({ method: 'GET', url: '/api/v1/roles', headers: hOwner });
      const roles = rolesRes.json().data.roles || [];
      const finRole = roles.find((r) => r.code === 'FINANCE_MANAGER');
      const opsRole = roles.find((r) => r.code === 'ORG_ADMIN');

      await app.inject({
        method: 'POST',
        url: `/api/v1/users/${checker.userId}/roles`,
        headers: hOwner,
        payload: { roleId: finRole.id, scopeType: 'ORGANIZATION' }
      });
      await app.inject({
        method: 'POST',
        url: `/api/v1/users/${maker.userId}/roles`,
        headers: hOwner,
        payload: { roleId: opsRole.id, scopeType: 'ORGANIZATION' }
      });

      const today = new Date().toISOString().slice(0, 10);
      const yyyyMm = today.slice(0, 7);
      const endOfMonth = new Date(
        Date.UTC(Number(yyyyMm.slice(0, 4)), Number(yyyyMm.slice(5, 7)), 0)
      )
        .toISOString()
        .slice(0, 10);

      await app.inject({
        method: 'POST',
        url: '/api/v1/accounting/periods',
        headers: hOwner,
        payload: {
          periodCode: yyyyMm,
          name: `Period ${yyyyMm}`,
          startDate: `${yyyyMm}-01`,
          endDate: endOfMonth,
          status: 'OPEN'
        }
      });

      async function createGlAcct(accountCode, name, accountType, isControlAccount = false) {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/accounting/accounts',
          headers: hOwner,
          payload: {
            accountCode,
            name,
            accountType,
            isControlAccount,
            allowDirectPosting: !isControlAccount
          }
        });
        expect(res.statusCode).toBe(201);
        return res.json().data;
      }

      const glBank = await createGlAcct('1010', 'Operating Bank', 'ASSET', false);
      const glClearing = await createGlAcct('1050', 'Undeposited Clearing', 'ASSET', false);
      const glArCtrl = await createGlAcct('1200', 'AR Control', 'ASSET', true);
      const glApCtrl = await createGlAcct('2000', 'AP Control', 'LIABILITY', true);
      const glTax = await createGlAcct('2150', 'Tax Payable', 'LIABILITY', false);
      const glEquity = await createGlAcct('3000', 'Owner Capital', 'EQUITY', false);
      const glRev = await createGlAcct('4000', 'Sales Revenue', 'REVENUE', false);
      const glCogs = await createGlAcct('5000', 'COGS & Expense', 'EXPENSE', false);

      await app.inject({
        method: 'PUT',
        url: '/api/v1/ar/control-settings',
        headers: hOwner,
        payload: {
          receivablesControlAccountId: glArCtrl.id,
          revenueAccountId: glRev.id,
          taxPayableAccountId: glTax.id,
          cashClearingAccountId: glClearing.id,
          autoPostGl: true
        }
      });

      await app.inject({
        method: 'PUT',
        url: '/api/v1/ap/control-settings',
        headers: hOwner,
        payload: {
          payablesControlAccountId: glApCtrl.id,
          expenseOrGrniAccountId: glCogs.id,
          cashClearingAccountId: glClearing.id,
          threeWayMatchTolerancePct: 2,
          enforceThreeWayMatch: true,
          autoPostGl: true
        }
      });

      // Master Data + Warehouse + Bank Account (seeded with $1000 capital)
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
          sku: 'CHAIN-SKU-01',
          name: 'Botanical Essence Oil',
          productType: 'STOCK_ITEM',
          defaultUomId: uomId,
          sellingPrice: '100.0000',
          standardCost: '50.0000',
          currencyCode: 'USD'
        }
      });
      expect(prodRes.statusCode).toBe(201);
      const productId = prodRes.json().data.product.id;

      const suppRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/suppliers',
        headers: hOwner,
        payload: { supplierCode: 'SUP-CH-1', name: 'Botanical Suppliers', currencyCode: 'USD' }
      });
      const supplierId = suppRes.json().data.supplier.id;

      const custRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/customers',
        headers: hOwner,
        payload: {
          customerCode: 'CUST-CH-1',
          name: 'Ali Cosmetics Flagship',
          currencyCode: 'USD',
          creditLimit: '5000.0000'
        }
      });
      const customerId = custRes.json().data.customer.id;

      const whRes = await app.inject({
        method: 'POST',
        url: '/api/v1/warehouses',
        headers: hOwner,
        payload: {
          code: 'WH-CHAIN',
          name: 'Unified Fulfillment Warehouse',
          warehouseType: 'FULFILLMENT',
          pickingStrategy: 'FEFO',
          restrictToAssignedUsers: false,
          createDefaultStructure: true
        }
      });
      const warehouseId = whRes.json().data.id;
      const locationId = whRes.json().data.locationId;
      const whDetailRes = await app.inject({
        method: 'GET',
        url: `/api/v1/warehouses/${warehouseId}`,
        headers: hOwner
      });
      const bins = whDetailRes.json().data.bins;
      const dockBin = bins.find((b) => b.binLevel === 'RECEIVING_DOCK') || bins[0];
      const pickBin = bins.find((b) => b.isPickable) || dockBin;

      const bankRes = await app.inject({
        method: 'POST',
        url: '/api/v1/banking/accounts',
        headers: hOwner,
        payload: {
          glAccountId: glBank.id,
          accountCode: 'BANK-UNIFIED',
          accountName: 'Unified Checking',
          accountType: 'CHECKING',
          currencyCode: 'USD'
        }
      });
      const bankAccountId = bankRes.json().data.id;

      // Fund Bank with $1,000.0000 capital
      const capRes = await app.inject({
        method: 'POST',
        url: '/api/v1/banking/transactions',
        headers: hMaker,
        payload: {
          bankAccountId,
          txType: 'DEPOSIT',
          txDate: today,
          amount: '1000.0000',
          offsetGlAccountId: glEquity.id,
          description: 'Initial equity capital'
        }
      });
      await app.inject({
        method: 'POST',
        url: `/api/v1/banking/transactions/${capRes.json().data.id}/approve-post`,
        headers: hChecker,
        payload: {}
      });

      // =========================================================================
      // CHAIN A: PROCURE-TO-PAY (PO 10 @ $50 -> GRN -> AP Bill -> AP Pay -> Bank)
      // =========================================================================
      const poRes = await app.inject({
        method: 'POST',
        url: '/api/v1/purchasing/purchase-orders',
        headers: hMaker,
        payload: {
          supplierId,
          destinationWarehouseId: warehouseId,
          submitForApproval: true,
          lines: [{ productId, orderedQty: '10', unitPrice: '50.00', taxRatePct: '0' }]
        }
      });
      expect(poRes.statusCode).toBe(201);
      const po = poRes.json().data;

      const poApprove = await app.inject({
        method: 'POST',
        url: `/api/v1/purchasing/purchase-orders/${po.id}/decision`,
        headers: hOwner,
        payload: { decision: 'APPROVE', reason: 'P2P chain approval' }
      });
      expect(poApprove.statusCode).toBe(200);

      const grnRes = await app.inject({
        method: 'POST',
        url: `/api/v1/purchasing/purchase-orders/${po.id}/receipts`,
        headers: { ...hMaker, 'idempotency-key': `chain-grn-${crypto.randomUUID()}` },
        payload: {
          warehouseId,
          supplierDeliveryNote: 'DN-CHAIN-01',
          lines: [
            {
              purchaseOrderLineId: po.lines[0].id,
              binId: pickBin.id,
              receivedQty: '10',
              acceptedQty: '10',
              rejectedQty: '0'
            }
          ]
        }
      });
      expect(grnRes.statusCode).toBe(201);
      const apHandoffId = grnRes.json().data.apHandoff.id;

      // Convert Handoff -> AP Bill -> Approve & Post ($500.0000 MATCHED)
      const billRes = await app.inject({
        method: 'POST',
        url: '/api/v1/ap/bills/from-handoff',
        headers: hMaker,
        payload: {
          handoffId: apHandoffId,
          supplierInvoiceNumber: 'SINV-CHAIN-500',
          billDate: today
        }
      });
      expect(billRes.statusCode).toBe(201);
      const apBill = billRes.json().data;
      expect(apBill.match_status).toBe('MATCHED');

      const billPost = await app.inject({
        method: 'POST',
        url: `/api/v1/ap/bills/${apBill.id}/approve-post`,
        headers: hChecker,
        payload: {}
      });
      expect(billPost.statusCode).toBe(200);

      // AP Payment ($500) -> Checker Approve & Allocate -> AP Bill PAID
      const apPayCreate = await app.inject({
        method: 'POST',
        url: '/api/v1/ap/payments',
        headers: hMaker,
        payload: {
          supplierId,
          paymentDate: today,
          paymentMethod: 'BANK_TRANSFER',
          totalAmount: '500.0000',
          submitForApproval: true
        }
      });
      expect(apPayCreate.statusCode).toBe(201);
      const apPayId = apPayCreate.json().data.id;

      const apPayPost = await app.inject({
        method: 'POST',
        url: `/api/v1/ap/payments/${apPayId}/approve-post`,
        headers: hChecker,
        payload: { allocations: [{ billId: apBill.id, allocatedAmount: '500.0000' }] }
      });
      expect(apPayPost.statusCode).toBe(200);

      // Bank Disbursement linked to apPaymentId -> Bank balance = 1000 - 500 = 500.0000
      const disbRes = await app.inject({
        method: 'POST',
        url: '/api/v1/banking/transactions',
        headers: hMaker,
        payload: {
          bankAccountId,
          txType: 'DISBURSEMENT',
          txDate: today,
          amount: '500.0000',
          apPaymentId: apPayId,
          description: 'Wire settlement for SINV-CHAIN-500'
        }
      });
      expect(disbRes.statusCode).toBe(201);
      const disbPost = await app.inject({
        method: 'POST',
        url: `/api/v1/banking/transactions/${disbRes.json().data.id}/approve-post`,
        headers: hChecker,
        payload: {}
      });
      expect(disbPost.statusCode).toBe(200);
      expect(disbPost.json().data.bankBookBalance).toBe('500.0000');

      // =========================================================================
      // CHAIN B: ORDER-TO-CASH (SO 4 @ $100 -> Deliver -> AR Inv -> Stripe -> Bank)
      // =========================================================================
      const soRes = await app.inject({
        method: 'POST',
        url: '/api/v1/sales/orders',
        headers: hOwner,
        payload: {
          customerId,
          sourceWarehouseId: warehouseId,
          sourceLocationId: locationId,
          lines: [{ productId, uomId, quantity: '4' }]
        }
      });
      expect(soRes.statusCode).toBe(201);
      const so = soRes.json().data;

      const soConfirm = await app.inject({
        method: 'POST',
        url: `/api/v1/sales/orders/${so.id}/confirm`,
        headers: hOwner,
        payload: { expectedVersion: so.version }
      });
      expect(soConfirm.statusCode).toBe(200);

      const delRes = await app.inject({
        method: 'POST',
        url: `/api/v1/sales/orders/${so.id}/deliveries`,
        headers: { ...hOwner, 'idempotency-key': `chain-del-${crypto.randomUUID()}` },
        payload: {
          lines: [{ salesOrderLineId: soConfirm.json().data.lines[0].id, deliveredQty: '4' }]
        }
      });
      expect(delRes.statusCode).toBe(201);
      const arHandoffId = delRes.json().data.invoicingHandoff.id;

      // Remaining inventory check: 10 received - 4 delivered = 6 EA
      const balAfter = await app.inject({
        method: 'GET',
        url: `/api/v1/inventory/balances?locationId=${locationId}&productId=${productId}`,
        headers: hOwner
      });
      expect(Number(balAfter.json().data[0].onHandQty)).toBe(6);

      // Convert Handoff -> AR Invoice ($400.0000)
      const arInvRes = await app.inject({
        method: 'POST',
        url: '/api/v1/ar/invoices/from-handoff',
        headers: hMaker,
        payload: { handoffId: arHandoffId, invoiceDate: today, dueDate: today }
      });
      expect(arInvRes.statusCode).toBe(201);
      const arInvoice = arInvRes.json().data;

      // Stripe provider settlement auto-posts AR Receipt + Bank Deposit (+400 -> Bank = 900.0000)
      const stripeRes = await app.inject({
        method: 'POST',
        url: '/api/v1/banking/provider-events',
        headers: hChecker,
        payload: {
          providerCode: 'STRIPE',
          externalEventId: `evt_chain_${crypto.randomUUID().slice(0, 8)}`,
          eventType: 'payment_intent.succeeded',
          bankAccountId,
          settlementDirection: 'INFLOW',
          targetSubledger: 'AR_RECEIPT',
          targetCustomerId: customerId,
          amount: '400.0000',
          eventDate: today,
          signatureVerified: true
        }
      });
      expect(stripeRes.statusCode).toBe(201);
      const arReceiptId = stripeRes.json().data.target_ar_receipt_id;
      expect(stripeRes.json().data.bankTransaction.bankBookBalance).toBe('900.0000');

      // Allocate AR Receipt to AR Invoice -> Invoice PAID
      const allocRes = await app.inject({
        method: 'POST',
        url: `/api/v1/ar/receipts/${arReceiptId}/allocate`,
        headers: hChecker,
        payload: { allocations: [{ invoiceId: arInvoice.id, allocatedAmount: '400.0000' }] }
      });
      expect(allocRes.statusCode).toBe(200);
      expect(allocRes.json().data.unapplied_amount).toBe('0.0000');

      // =========================================================================
      // FINAL CROSS-MODULE ZERO-VARIANCE ASSERTIONS
      // =========================================================================
      const [arRecon, apRecon, bankPos, trialBal] = await Promise.all([
        app.inject({ method: 'GET', url: '/api/v1/ar/reconcile', headers: hOwner }),
        app.inject({ method: 'GET', url: '/api/v1/ap/reconcile', headers: hOwner }),
        app.inject({ method: 'GET', url: '/api/v1/banking/cash-position', headers: hOwner }),
        app.inject({ method: 'GET', url: '/api/v1/accounting/trial-balance', headers: hOwner })
      ]);

      expect(arRecon.json().data.reconciled).toBe(true);
      expect(arRecon.json().data.variance).toBe('0.0000');

      expect(apRecon.json().data.reconciled).toBe(true);
      expect(apRecon.json().data.variance).toBe('0.0000');

      expect(bankPos.json().data.allReconciled).toBe(true);
      expect(bankPos.json().data.totalBookBalance).toBe('900.0000');
      expect(bankPos.json().data.totalGlBalance).toBe('900.0000');
      expect(bankPos.json().data.totalVariance).toBe('0.0000');

      expect(trialBal.json().data.balanced).toBe(true);
      expect(trialBal.json().data.totalDebits).toBe(trialBal.json().data.totalCredits);
    } finally {
      await app.close();
    }
  });
});
