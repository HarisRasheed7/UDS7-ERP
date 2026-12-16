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

describe('Phase 30 Live PostgreSQL Accounts Receivable & Customer Collections', () => {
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
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@ar.test`;
    const password = 'ArSecure#2026!';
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

  test('executes invoices, credit limit guards, idempotent receipts, partial allocations, SoD credits, disputes, reversals, GL reconciliation, and RLS isolation', async () => {
    const tokens = [];
    const app = createServerApp({
      config: testConfig,
      dbPool: pool,
      tenantCache: new TenantCache(),
      onAuthTokenIssued: (ev) => tokens.push(ev)
    });

    try {
      const owner = await registerVerifyLogin(app, tokens, 'ar_owner');
      const maker = await registerVerifyLogin(app, tokens, 'ar_maker');
      const checker = await registerVerifyLogin(app, tokens, 'ar_checker');
      const tenantB = await registerVerifyLogin(app, tokens, 'ar_tenant_b');

      const orgRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${owner.accessToken}` },
        payload: { name: 'UDS7 AR Org', code: `U7A_${crypto.randomUUID().slice(0, 6)}` }
      });
      const orgId = orgRes.json().data.organization.id;

      const orgBRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${tenantB.accessToken}` },
        payload: { name: 'Other AR Org', code: `OAR_${crypto.randomUUID().slice(0, 6)}` }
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

      // 1. Create COA accounts (Control AR account blocks direct manual posting!) and Open Fiscal Period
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

      const arCtrlAcct = await createAcct({
        accountCode: '1200-AR',
        name: 'Accounts Receivable Control',
        accountType: 'ASSET',
        isControlAccount: true,
        allowDirectPosting: false
      });
      const cashAcct = await createAcct({
        accountCode: '1010-CASH',
        name: 'Bank Clearing Account',
        accountType: 'ASSET'
      });
      const revAcct = await createAcct({
        accountCode: '4000-REV',
        name: 'Commercial Sales Revenue',
        accountType: 'REVENUE'
      });
      const taxAcct = await createAcct({
        accountCode: '2200-TAX',
        name: 'Output Sales Tax Payable',
        accountType: 'LIABILITY'
      });
      const creditMemoAcct = await createAcct({
        accountCode: '4090-RET',
        name: 'Sales Returns & Allowances',
        accountType: 'REVENUE',
        normalBalance: 'DEBIT'
      });
      const badDebtAcct = await createAcct({
        accountCode: '6500-BD',
        name: 'Bad Debt Write-Off Expense',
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
        url: '/api/v1/ar/control-settings',
        headers: hOwner,
        payload: {
          receivablesControlAccountId: arCtrlAcct.id,
          revenueAccountId: revAcct.id,
          taxPayableAccountId: taxAcct.id,
          cashClearingAccountId: cashAcct.id,
          creditMemoAccountId: creditMemoAcct.id,
          writeoffExpenseAccountId: badDebtAcct.id,
          enforceCreditLimit: true,
          autoPostGl: true
        }
      });
      expect(ctrlRes.statusCode).toBe(200);

      // 2. Create Customer with credit limit 1000.0000
      const custRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/customers',
        headers: hOwner,
        payload: {
          customerCode: `CUST-${crypto.randomUUID().slice(0, 5)}`,
          name: 'Northwind Trading Co.',
          currencyCode: 'USD',
          creditLimit: '1000.0000'
        }
      });
      expect(custRes.statusCode).toBe(201);
      const customer = custRes.json().data.customer;

      // 3. Reject invoice exceeding credit limit (1200 > 1000)
      const overLimitRes = await app.inject({
        method: 'POST',
        url: '/api/v1/ar/invoices',
        headers: hMaker,
        payload: {
          customerId: customer.id,
          invoiceDate: '2026-12-10',
          autoPost: true,
          lines: [{ description: 'Bulk Order', quantity: '1', unitPrice: '1200.00' }]
        }
      });
      expect(overLimitRes.statusCode).toBe(422);

      // 4. Post Invoice 1 (500 + 50 tax = 550.0000) and Invoice 2 (300.0000)
      const inv1Res = await app.inject({
        method: 'POST',
        url: '/api/v1/ar/invoices',
        headers: hMaker,
        payload: {
          customerId: customer.id,
          invoiceDate: '2026-12-05',
          dueDate: '2026-12-10',
          autoPost: true,
          lines: [
            {
              description: 'Subscription Tier A',
              quantity: '5',
              unitPrice: '100.00',
              taxAmount: '50.00'
            }
          ]
        }
      });
      expect(inv1Res.statusCode).toBe(201);
      const inv1 = inv1Res.json().data;
      expect(inv1.status).toBe('POSTED');
      expect(inv1.total_amount).toBe('550.0000');
      expect(inv1.gl_journal_entry_id).toBeTruthy();

      const inv2Res = await app.inject({
        method: 'POST',
        url: '/api/v1/ar/invoices',
        headers: hMaker,
        payload: {
          customerId: customer.id,
          invoiceDate: '2026-12-12',
          dueDate: '2026-12-28',
          autoPost: true,
          lines: [{ description: 'Onboarding Fee', quantity: '1', unitPrice: '300.00' }]
        }
      });
      expect(inv2Res.statusCode).toBe(201);
      const inv2 = inv2Res.json().data;
      expect(inv2.total_amount).toBe('300.0000');

      // Verify DB immutability trigger blocks direct principal mutation on posted AR invoice
      await expect(
        withTenantTransaction(pool, { organizationId: orgId }, async (client) => {
          await client.query(`UPDATE ar_invoices SET total_amount = 1.0000 WHERE id = $1`, [
            inv1.id
          ]);
        })
      ).rejects.toThrow(/immutable/);

      // 5. Idempotent Receipt Retry: POST receipt 400.0000 with partial allocation 250.0000 to inv1
      const recIdempKey = `rec-${crypto.randomUUID()}`;
      const recPayload = {
        customerId: customer.id,
        receiptDate: '2026-12-15',
        paymentMethod: 'WIRE',
        paymentReference: 'WIRE-9001',
        totalAmount: '400.00',
        autoPost: true,
        allocations: [{ invoiceId: inv1.id, allocatedAmount: '250.00' }]
      };

      const rec1Res = await app.inject({
        method: 'POST',
        url: '/api/v1/ar/receipts',
        headers: { ...hMaker, 'idempotency-key': recIdempKey },
        payload: recPayload
      });
      expect(rec1Res.statusCode).toBe(201);
      const rec1 = rec1Res.json().data;
      expect(rec1.status).toBe('POSTED');
      expect(rec1.allocated_amount).toBe('250.0000');
      expect(rec1.unapplied_amount).toBe('150.0000');

      // Retry with same Idempotency-Key -> MUST replay cleanly without duplicating cash/GL
      const recRetryRes = await app.inject({
        method: 'POST',
        url: '/api/v1/ar/receipts',
        headers: { ...hMaker, 'idempotency-key': recIdempKey },
        payload: recPayload
      });
      expect(recRetryRes.statusCode).toBe(200);
      expect(recRetryRes.json().data.id).toBe(rec1.id);
      expect(recRetryRes.json().data.replayed).toBe(true);

      // Reconcile AR subledger (550 - 250 + 300 = 600 open invoices - 150 unapplied = 450) to GL (850 DR - 400 CR = 450)
      const reconMidRes = await app.inject({
        method: 'GET',
        url: '/api/v1/ar/reconcile?asOfDate=2026-12-16',
        headers: hOwner
      });
      expect(reconMidRes.statusCode).toBe(200);
      expect(reconMidRes.json().data.netSubledgerReceivables).toBe('450.0000');
      expect(reconMidRes.json().data.glControlNetBalance).toBe('450.0000');
      expect(reconMidRes.json().data.variance).toBe('0.0000');
      expect(reconMidRes.json().data.reconciled).toBe(true);

      // Allocate remaining 150.0000 from rec1 to inv2
      const allocMoreRes = await app.inject({
        method: 'POST',
        url: `/api/v1/ar/receipts/${rec1.id}/allocate`,
        headers: hMaker,
        payload: {
          allocationDate: '2026-12-15',
          allocations: [{ invoiceId: inv2.id, allocatedAmount: '150.00' }]
        }
      });
      expect(allocMoreRes.statusCode).toBe(200);
      expect(allocMoreRes.json().data.unapplied_amount).toBe('0.0000');

      // 6. Credit Note with Maker-Checker SoD (maker cannot self-approve!)
      const cnCreateRes = await app.inject({
        method: 'POST',
        url: '/api/v1/ar/credit-notes',
        headers: hMaker,
        payload: {
          documentType: 'CREDIT_NOTE',
          customerId: customer.id,
          invoiceId: inv1.id,
          issueDate: '2026-12-16',
          netAmount: '100.00',
          taxAmount: '0.00',
          reason: 'SLA uptime credit'
        }
      });
      expect(cnCreateRes.statusCode).toBe(201);
      const cn = cnCreateRes.json().data;
      expect(cn.status).toBe('PENDING_APPROVAL');

      const selfApproveRes = await app.inject({
        method: 'POST',
        url: `/api/v1/ar/credit-notes/${cn.id}/approve-post`,
        headers: hMaker,
        payload: {}
      });
      expect(selfApproveRes.statusCode).toBe(403);

      const checkerApproveRes = await app.inject({
        method: 'POST',
        url: `/api/v1/ar/credit-notes/${cn.id}/approve-post`,
        headers: hChecker,
        payload: {}
      });
      expect(checkerApproveRes.statusCode).toBe(200);
      expect(checkerApproveRes.json().data.status).toBe('APPLIED');

      // Verify inv1 balance: 550 - 250 paid - 100 credit = 200.0000
      const inv1CheckRes = await app.inject({
        method: 'GET',
        url: `/api/v1/ar/invoices/${inv1.id}`,
        headers: hOwner
      });
      expect(inv1CheckRes.json().data.balance_due).toBe('200.0000');
      expect(inv1CheckRes.json().data.status).toBe('PARTIALLY_PAID');

      // 7. Dispute & Reminder + Aging + Statement
      const dispRes = await app.inject({
        method: 'POST',
        url: '/api/v1/ar/disputes',
        headers: hMaker,
        payload: {
          invoiceId: inv1.id,
          reasonCode: 'PRICING',
          disputedAmount: '50.00',
          notes: 'Customer questioned tier overage'
        }
      });
      expect(dispRes.statusCode).toBe(201);
      const dispute = dispRes.json().data;

      const remRes = await app.inject({
        method: 'POST',
        url: '/api/v1/ar/reminders',
        headers: hMaker,
        payload: {
          customerId: customer.id,
          invoiceId: inv1.id,
          reminderLevel: 'FIRST_OVERDUE',
          channel: 'EMAIL'
        }
      });
      expect(remRes.statusCode).toBe(201);
      expect(remRes.json().data.outstanding_snapshot).toBe('350.0000');

      const resolveDispRes = await app.inject({
        method: 'PATCH',
        url: `/api/v1/ar/disputes/${dispute.id}`,
        headers: hChecker,
        payload: {
          status: 'RESOLVED_COLLECTIBLE',
          resolutionNotes: 'Confirmed contract rate',
          expectedVersion: dispute.version
        }
      });
      expect(resolveDispRes.statusCode).toBe(200);

      const agingRes = await app.inject({
        method: 'GET',
        url: '/api/v1/ar/aging?asOfDate=2026-12-16',
        headers: hOwner
      });
      expect(agingRes.statusCode).toBe(200);
      expect(agingRes.json().data.totals.bucket1).toBe('200.0000');
      expect(agingRes.json().data.totals.current).toBe('150.0000');
      expect(agingRes.json().data.totals.netReceivable).toBe('350.0000');

      const stmtRes = await app.inject({
        method: 'GET',
        url: `/api/v1/ar/customers/${customer.id}/statement`,
        headers: hOwner
      });
      expect(stmtRes.statusCode).toBe(200);
      expect(stmtRes.json().data.closingBalance).toBe('350.0000');

      // 8. Reverse Receipt -> unapplies allocations, restores invoice balances, reverses GL, and reconciles!
      const revRecRes = await app.inject({
        method: 'POST',
        url: `/api/v1/ar/receipts/${rec1.id}/reverse`,
        headers: hOwner,
        payload: {
          reversalDate: '2026-12-16',
          reversalReason: 'Returned ACH payment NSF'
        }
      });
      expect(revRecRes.statusCode).toBe(200);
      expect(revRecRes.json().data.status).toBe('REVERSED');

      const inv1AfterRev = await app.inject({
        method: 'GET',
        url: `/api/v1/ar/invoices/${inv1.id}`,
        headers: hOwner
      });
      expect(inv1AfterRev.json().data.balance_due).toBe('450.0000');

      const reconFinalRes = await app.inject({
        method: 'GET',
        url: '/api/v1/ar/reconcile?asOfDate=2026-12-16',
        headers: hOwner
      });
      expect(reconFinalRes.statusCode).toBe(200);
      expect(reconFinalRes.json().data.netSubledgerReceivables).toBe('750.0000');
      expect(reconFinalRes.json().data.glControlNetBalance).toBe('750.0000');
      expect(reconFinalRes.json().data.variance).toBe('0.0000');
      expect(reconFinalRes.json().data.reconciled).toBe(true);

      // 9. Cross-tenant RLS isolation
      const tenantBInv = await app.inject({
        method: 'GET',
        url: `/api/v1/ar/invoices/${inv1.id}`,
        headers: hTenantB
      });
      expect(tenantBInv.statusCode).toBe(404);

      const tenantBList = await app.inject({
        method: 'GET',
        url: '/api/v1/ar/invoices',
        headers: hTenantB
      });
      expect(tenantBList.json().data.items).toHaveLength(0);
    } finally {
      await app.close();
    }
  });
});
