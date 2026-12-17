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

describe('Phase 31 Live PostgreSQL Accounts Payable & Supplier Payments', () => {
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
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@ap.test`;
    const password = 'ApSecure#2026!';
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

  test('executes bills, duplicate invoice guard, WHT GL posting, holds, SoD approvals, idempotent payments, allocations, debit notes, reversals, GL reconciliation, and RLS isolation', async () => {
    const tokens = [];
    const app = createServerApp({
      config: testConfig,
      dbPool: pool,
      tenantCache: new TenantCache(),
      onAuthTokenIssued: (ev) => tokens.push(ev)
    });

    try {
      const owner = await registerVerifyLogin(app, tokens, 'ap_owner');
      const maker = await registerVerifyLogin(app, tokens, 'ap_maker');
      const checker = await registerVerifyLogin(app, tokens, 'ap_checker');
      const tenantB = await registerVerifyLogin(app, tokens, 'ap_tenant_b');

      const orgRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${owner.accessToken}` },
        payload: { name: 'UDS7 AP Org', code: `U7P_${crypto.randomUUID().slice(0, 6)}` }
      });
      const orgId = orgRes.json().data.organization.id;

      const orgBRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${tenantB.accessToken}` },
        payload: { name: 'Other AP Org', code: `OAP_${crypto.randomUUID().slice(0, 6)}` }
      });
      const orgBId = orgBRes.json().data.organization.id;

      const hOwner = { authorization: `Bearer ${owner.accessToken}`, 'x-organization-id': orgId };
      const hMaker = { authorization: `Bearer ${maker.accessToken}`, 'x-organization-id': orgId };
      const hChecker = {
        authorization: `Bearer ${checker.accessToken}`,
        'x-organization-id': orgId
      };
      const hTenantB = {
        authorization: `Bearer ${tenantB.accessToken}`,
        'x-organization-id': orgBId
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
      const financeRole = (rolesRes.json().data.roles || []).find(
        (r) => r.code === 'FINANCE_MANAGER'
      );
      for (const uid of [maker.userId, checker.userId]) {
        await app.inject({
          method: 'POST',
          url: `/api/v1/users/${uid}/roles`,
          headers: hOwner,
          payload: { roleId: financeRole.id, scopeType: 'ORGANIZATION' }
        });
      }

      // 1. Setup COA (AP control account blocks manual direct posting) and Open Period
      const createAcct = async (payload) => {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/accounting/accounts',
          headers: hOwner,
          payload
        });
        expect(res.statusCode).toBe(201);
        return res.json().data;
      };

      const apCtrlAcct = await createAcct({
        accountCode: '2000-AP',
        name: 'Accounts Payable Control',
        accountType: 'LIABILITY',
        isControlAccount: true,
        allowDirectPosting: false
      });
      const grniAcct = await createAcct({
        accountCode: '5010-GRNI',
        name: 'Procurement Expense / GRNI',
        accountType: 'EXPENSE'
      });
      const itaxAcct = await createAcct({
        accountCode: '1310-ITAX',
        name: 'Input Tax Receivable',
        accountType: 'ASSET'
      });
      const cashAcct = await createAcct({
        accountCode: '1010-CASH',
        name: 'Vendor Cash Disbursement',
        accountType: 'ASSET'
      });
      const whtAcct = await createAcct({
        accountCode: '2250-WHT',
        name: 'Withholding Tax Payable',
        accountType: 'LIABILITY'
      });
      const debitMemoAcct = await createAcct({
        accountCode: '5090-PRET',
        name: 'Purchase Returns & Allowances',
        accountType: 'EXPENSE'
      });

      const periodRes = await app.inject({
        method: 'POST',
        url: '/api/v1/accounting/periods',
        headers: hOwner,
        payload: {
          periodCode: '2026-12',
          name: 'December 2026',
          startDate: '2026-12-01',
          endDate: '2026-12-31',
          status: 'OPEN'
        }
      });
      expect(periodRes.statusCode).toBe(201);

      const ctrlRes = await app.inject({
        method: 'PUT',
        url: '/api/v1/ap/control-settings',
        headers: hOwner,
        payload: {
          payablesControlAccountId: apCtrlAcct.id,
          expenseOrGrniAccountId: grniAcct.id,
          taxReceivableAccountId: itaxAcct.id,
          cashClearingAccountId: cashAcct.id,
          withholdingTaxPayableAccountId: whtAcct.id,
          debitMemoAccountId: debitMemoAcct.id,
          threeWayMatchTolerancePct: 2,
          enforceThreeWayMatch: true,
          autoPostGl: true
        }
      });
      expect(ctrlRes.statusCode).toBe(200);

      // 2. Create Supplier
      const suppRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/suppliers',
        headers: hOwner,
        payload: {
          supplierCode: `SUP-${crypto.randomUUID().slice(0, 5).toUpperCase()}`,
          name: 'Apex Infrastructure Supply',
          currencyCode: 'USD'
        }
      });
      expect(suppRes.statusCode).toBe(201);
      const supplier = suppRes.json().data.supplier;

      // 3. Enter Bill 1 with 10% WHT: subtotal 500 + tax 50 = 550 total; 10% WHT on 500 net = 50 -> 500.0000 net payable
      const bill1Res = await app.inject({
        method: 'POST',
        url: '/api/v1/ap/bills',
        headers: hMaker,
        payload: {
          supplierId: supplier.id,
          supplierInvoiceNumber: 'VINV-1001',
          billDate: '2026-12-05',
          dueDate: '2026-12-10',
          withholdingTaxRatePct: 10,
          submitForApproval: true,
          lines: [
            {
              description: 'Rack Servers',
              quantity: '5',
              unitPrice: '100.00',
              taxAmount: '50.00'
            }
          ]
        }
      });
      expect(bill1Res.statusCode).toBe(201);
      const bill1 = bill1Res.json().data;
      expect(bill1.status).toBe('PENDING_APPROVAL');
      expect(bill1.total_amount).toBe('550.0000');
      expect(bill1.withholding_tax_amount).toBe('50.0000');
      expect(bill1.net_payable_amount).toBe('500.0000');

      // Duplicate supplier invoice check (case/whitespace normalized) -> 409
      const dupRes = await app.inject({
        method: 'POST',
        url: '/api/v1/ap/bills',
        headers: hMaker,
        payload: {
          supplierId: supplier.id,
          supplierInvoiceNumber: ' vinv-1001 ',
          billDate: '2026-12-06',
          lines: [{ description: 'Dup Check', quantity: '1', unitPrice: '50.00' }]
        }
      });
      expect(dupRes.statusCode).toBe(409);

      // Bill Maker-Checker SoD -> self-approval returns 403
      const selfBillRes = await app.inject({
        method: 'POST',
        url: `/api/v1/ap/bills/${bill1.id}/approve-post`,
        headers: hMaker,
        payload: {}
      });
      expect(selfBillRes.statusCode).toBe(403);

      // Checker approves & posts Bill 1 cleanly
      const postBill1Res = await app.inject({
        method: 'POST',
        url: `/api/v1/ap/bills/${bill1.id}/approve-post`,
        headers: hChecker,
        payload: {}
      });
      expect(postBill1Res.statusCode).toBe(200);
      expect(postBill1Res.json().data.status).toBe('POSTED');
      expect(postBill1Res.json().data.gl_journal_entry_id).toBeTruthy();

      // DB immutability trigger rejects direct modification on posted bill
      await expect(
        withTenantTransaction(pool, { organizationId: orgId }, async (client) => {
          await client.query(`UPDATE ap_bills SET net_payable_amount = 1.0000 WHERE id = $1`, [
            bill1.id
          ]);
        })
      ).rejects.toThrow(/immutable/);

      // Enter & Post Bill 2 (300.0000)
      const bill2Create = await app.inject({
        method: 'POST',
        url: '/api/v1/ap/bills',
        headers: hMaker,
        payload: {
          supplierId: supplier.id,
          supplierInvoiceNumber: 'VINV-1002',
          billDate: '2026-12-12',
          dueDate: '2026-12-28',
          lines: [{ description: 'Fiber Optic Cables', quantity: '1', unitPrice: '300.00' }]
        }
      });
      expect(bill2Create.statusCode).toBe(201);
      const bill2Id = bill2Create.json().data.id;

      const bill2Post = await app.inject({
        method: 'POST',
        url: `/api/v1/ap/bills/${bill2Id}/approve-post`,
        headers: hChecker,
        payload: {}
      });
      expect(bill2Post.statusCode).toBe(200);

      // Create Payment Schedule on Bill 2
      const schedRes = await app.inject({
        method: 'POST',
        url: '/api/v1/ap/schedules',
        headers: hMaker,
        payload: {
          billId: bill2Id,
          scheduledDate: '2026-12-28',
          scheduledAmount: '300.00'
        }
      });
      expect(schedRes.statusCode).toBe(201);

      // 4. Payment Hold Enforcement: hold Bill 2 -> allocating payment must fail 422, then release
      const holdRes = await app.inject({
        method: 'POST',
        url: `/api/v1/ap/bills/${bill2Id}/hold`,
        headers: hOwner,
        payload: { paymentHold: true, holdReason: 'Awaiting customs clearance docs' }
      });
      expect(holdRes.statusCode).toBe(200);
      expect(holdRes.json().data.payment_hold).toBe(true);

      // 5. Idempotent Supplier Payment Creation + SoD Approval + Partial Allocation
      const payIdemp = `appay-${crypto.randomUUID()}`;
      const payPayload = {
        supplierId: supplier.id,
        paymentDate: '2026-12-15',
        paymentMethod: 'WIRE',
        paymentReference: 'WIRE-AP-501',
        totalAmount: '400.00',
        submitForApproval: true
      };
      const pay1Res = await app.inject({
        method: 'POST',
        url: '/api/v1/ap/payments',
        headers: { ...hMaker, 'idempotency-key': payIdemp },
        payload: payPayload
      });
      expect(pay1Res.statusCode).toBe(201);
      const pay1 = pay1Res.json().data;
      expect(pay1.status).toBe('PENDING_APPROVAL');

      const payRetryRes = await app.inject({
        method: 'POST',
        url: '/api/v1/ap/payments',
        headers: { ...hMaker, 'idempotency-key': payIdemp },
        payload: payPayload
      });
      expect(payRetryRes.statusCode).toBe(200);
      expect(payRetryRes.json().data.id).toBe(pay1.id);
      expect(payRetryRes.json().data.replayed).toBe(true);

      // Maker self-approval of payment blocked (403)
      const selfPayApprove = await app.inject({
        method: 'POST',
        url: `/api/v1/ap/payments/${pay1.id}/approve-post`,
        headers: hMaker,
        payload: {}
      });
      expect(selfPayApprove.statusCode).toBe(403);

      // Checker approves & posts payment with 250.00 allocation to Bill 1 (150.00 remains unapplied)
      const checkerPayApprove = await app.inject({
        method: 'POST',
        url: `/api/v1/ap/payments/${pay1.id}/approve-post`,
        headers: hChecker,
        payload: {
          allocations: [{ billId: bill1.id, allocatedAmount: '250.00' }]
        }
      });
      expect(checkerPayApprove.statusCode).toBe(200);
      expect(checkerPayApprove.json().data.status).toBe('POSTED');
      expect(checkerPayApprove.json().data.allocated_amount).toBe('250.0000');
      expect(checkerPayApprove.json().data.unapplied_amount).toBe('150.0000');

      // Trying to allocate remaining 150.00 to HELD Bill 2 must fail 422!
      const blockedAlloc = await app.inject({
        method: 'POST',
        url: `/api/v1/ap/payments/${pay1.id}/allocate`,
        headers: hChecker,
        payload: {
          allocations: [{ billId: bill2Id, allocatedAmount: '150.00' }]
        }
      });
      expect(blockedAlloc.statusCode).toBe(422);

      // Release hold -> allocation succeeds
      const releaseHold = await app.inject({
        method: 'POST',
        url: `/api/v1/ap/bills/${bill2Id}/hold`,
        headers: hOwner,
        payload: { paymentHold: false }
      });
      expect(releaseHold.statusCode).toBe(200);

      const allocBill2 = await app.inject({
        method: 'POST',
        url: `/api/v1/ap/payments/${pay1.id}/allocate`,
        headers: hChecker,
        payload: {
          allocationDate: '2026-12-15',
          allocations: [{ billId: bill2Id, allocatedAmount: '150.00' }]
        }
      });
      expect(allocBill2.statusCode).toBe(200);
      expect(allocBill2.json().data.unapplied_amount).toBe('0.0000');

      // 6. Supplier Debit Note with SoD (auto-applies 100.00 to Bill 1)
      const dnCreate = await app.inject({
        method: 'POST',
        url: '/api/v1/ap/debit-notes',
        headers: hMaker,
        payload: {
          documentType: 'DEBIT_NOTE',
          supplierId: supplier.id,
          billId: bill1.id,
          issueDate: '2026-12-16',
          netAmount: '100.00',
          taxAmount: '0.00',
          reason: 'Returned defective rail kit'
        }
      });
      expect(dnCreate.statusCode).toBe(201);
      const dn = dnCreate.json().data;

      const selfDnApprove = await app.inject({
        method: 'POST',
        url: `/api/v1/ap/debit-notes/${dn.id}/approve-post`,
        headers: hMaker,
        payload: {}
      });
      expect(selfDnApprove.statusCode).toBe(403);

      const checkerDnApprove = await app.inject({
        method: 'POST',
        url: `/api/v1/ap/debit-notes/${dn.id}/approve-post`,
        headers: hChecker,
        payload: {}
      });
      expect(checkerDnApprove.statusCode).toBe(200);
      expect(checkerDnApprove.json().data.status).toBe('APPLIED');

      // Verify Bill 1 balance: 500 net - 250 paid - 100 debit = 150.0000; Bill 2 = 150.0000
      const bill1Detail = await app.inject({
        method: 'GET',
        url: `/api/v1/ap/bills/${bill1.id}`,
        headers: hOwner
      });
      expect(bill1Detail.json().data.balance_due).toBe('150.0000');
      expect(bill1Detail.json().data.status).toBe('PARTIALLY_PAID');

      // 7. Aging, Supplier Statement, and AP-to-GL Reconciliation
      const agingRes = await app.inject({
        method: 'GET',
        url: '/api/v1/ap/aging?asOfDate=2026-12-17',
        headers: hOwner
      });
      expect(agingRes.statusCode).toBe(200);
      expect(agingRes.json().data.totals.bucket1).toBe('150.0000');
      expect(agingRes.json().data.totals.current).toBe('150.0000');
      expect(agingRes.json().data.totals.netPayable).toBe('300.0000');

      const stmtRes = await app.inject({
        method: 'GET',
        url: `/api/v1/ap/suppliers/${supplier.id}/statement`,
        headers: hOwner
      });
      expect(stmtRes.statusCode).toBe(200);
      expect(stmtRes.json().data.closingBalance).toBe('300.0000');

      const reconMid = await app.inject({
        method: 'GET',
        url: '/api/v1/ap/reconcile?asOfDate=2026-12-17',
        headers: hOwner
      });
      expect(reconMid.statusCode).toBe(200);
      expect(reconMid.json().data.netSubledgerPayables).toBe('300.0000');
      expect(reconMid.json().data.glControlNetBalance).toBe('300.0000');
      expect(reconMid.json().data.variance).toBe('0.0000');
      expect(reconMid.json().data.reconciled).toBe(true);

      // 8. Reverse Payment -> restores bill balances and GL remains reconciled (700.0000)
      const revPay = await app.inject({
        method: 'POST',
        url: `/api/v1/ap/payments/${pay1.id}/reverse`,
        headers: hOwner,
        payload: { reversalDate: '2026-12-17', reversalReason: 'Wire recalled by bank' }
      });
      expect(revPay.statusCode).toBe(200);
      expect(revPay.json().data.status).toBe('REVERSED');

      const reconFinal = await app.inject({
        method: 'GET',
        url: '/api/v1/ap/reconcile?asOfDate=2026-12-17',
        headers: hOwner
      });
      expect(reconFinal.statusCode).toBe(200);
      expect(reconFinal.json().data.netSubledgerPayables).toBe('700.0000');
      expect(reconFinal.json().data.glControlNetBalance).toBe('700.0000');
      expect(reconFinal.json().data.variance).toBe('0.0000');
      expect(reconFinal.json().data.reconciled).toBe(true);

      // 9. Cross-tenant RLS isolation
      const tenantBBill = await app.inject({
        method: 'GET',
        url: `/api/v1/ap/bills/${bill1.id}`,
        headers: hTenantB
      });
      expect(tenantBBill.statusCode).toBe(404);

      const tenantBList = await app.inject({
        method: 'GET',
        url: '/api/v1/ap/bills',
        headers: hTenantB
      });
      expect(tenantBList.json().data).toHaveLength(0);
    } finally {
      await app.close();
    }
  });
});
