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

describe('Phase 29 Live PostgreSQL Accounting Core & General Ledger', () => {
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
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@gl.test`;
    const password = 'GlSecure#2026!';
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

  test('enforces COA controls, closed-period lock, FX balanced journals, SoD approval, idempotent posting, immutable ledger, reversals, Trial Balance & RLS', async () => {
    const tokens = [];
    const app = createServerApp({
      config: testConfig,
      dbPool: pool,
      tenantCache: new TenantCache(),
      onAuthTokenIssued: (ev) => tokens.push(ev)
    });

    try {
      const owner = await registerVerifyLogin(app, tokens, 'gl_owner');
      const maker = await registerVerifyLogin(app, tokens, 'gl_maker');
      const checker = await registerVerifyLogin(app, tokens, 'gl_checker');
      const tenantB = await registerVerifyLogin(app, tokens, 'gl_tenant_b');

      const orgRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${owner.accessToken}` },
        payload: { name: 'UDS7 Finance HQ', code: `U7F_${crypto.randomUUID().slice(0, 6)}` }
      });
      const orgId = orgRes.json().data.organization.id;

      const orgBRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${tenantB.accessToken}` },
        payload: { name: 'Other Org Finance', code: `OTF_${crypto.randomUUID().slice(0, 6)}` }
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

      // 1. Setup Chart of Accounts (including header account with allowDirectPosting: false)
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

      const hdrAcct = await createAcct({
        accountCode: '1000-HDR',
        name: 'Cash & Equivalents Header',
        accountType: 'ASSET',
        allowDirectPosting: false
      });
      const cashAcct = await createAcct({
        accountCode: '1010',
        name: 'Operating Cash Account',
        accountType: 'ASSET',
        parentAccountId: hdrAcct.id
      });
      const revAcct = await createAcct({
        accountCode: '4000',
        name: 'Enterprise Sales Revenue',
        accountType: 'REVENUE'
      });
      const taxAcct = await createAcct({
        accountCode: '2200',
        name: 'Sales Tax Payable',
        accountType: 'LIABILITY'
      });

      // 2. Fiscal Periods (OPEN Dec 2026 + SOFT_CLOSED Nov 2026) & EUR->USD FX Rate
      const pOpenRes = await app.inject({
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
      expect(pOpenRes.statusCode).toBe(201);
      const openPeriodId = pOpenRes.json().data.id;

      await app.inject({
        method: 'POST',
        url: '/api/v1/accounting/periods',
        headers: hOwner,
        payload: {
          periodCode: '2026-11',
          name: 'November 2026',
          startDate: '2026-11-01',
          endDate: '2026-11-30',
          status: 'SOFT_CLOSED'
        }
      });

      const fxRes = await app.inject({
        method: 'POST',
        url: '/api/v1/accounting/exchange-rates',
        headers: hOwner,
        payload: {
          fromCurrency: 'EUR',
          toCurrency: 'USD',
          effectiveDate: '2026-12-01',
          rate: '1.25000000'
        }
      });
      expect(fxRes.statusCode).toBe(201);

      const ruleRes = await app.inject({
        method: 'POST',
        url: '/api/v1/accounting/posting-rules',
        headers: hOwner,
        payload: {
          ruleCode: 'CASH_SALE_STD',
          name: 'Standard Cash Sale With Tax',
          sourceEventType: 'POS_SALE_JOURNAL',
          debitAccountId: cashAcct.id,
          creditAccountId: revAcct.id,
          taxAccountId: taxAcct.id
        }
      });
      expect(ruleRes.statusCode).toBe(201);

      // 3. Reject unbalanced entry, header account posting, and SOFT_CLOSED period
      const unbalRes = await app.inject({
        method: 'POST',
        url: '/api/v1/accounting/journals',
        headers: hMaker,
        payload: {
          postingDate: '2026-12-10',
          lines: [
            { accountId: cashAcct.id, debitAmount: '100.00', creditAmount: '0' },
            { accountId: revAcct.id, debitAmount: '0', creditAmount: '90.00' }
          ]
        }
      });
      expect(unbalRes.statusCode).toBe(422);

      const headerDenied = await app.inject({
        method: 'POST',
        url: '/api/v1/accounting/journals',
        headers: hMaker,
        payload: {
          postingDate: '2026-12-10',
          lines: [
            { accountId: hdrAcct.id, debitAmount: '100.00', creditAmount: '0' },
            { accountId: revAcct.id, debitAmount: '0', creditAmount: '100.00' }
          ]
        }
      });
      expect(headerDenied.statusCode).toBe(422);

      const closedPeriodDenied = await app.inject({
        method: 'POST',
        url: '/api/v1/accounting/journals',
        headers: hMaker,
        payload: {
          postingDate: '2026-11-15',
          lines: [
            { accountId: cashAcct.id, debitAmount: '100.00', creditAmount: '0' },
            { accountId: revAcct.id, debitAmount: '0', creditAmount: '100.00' }
          ]
        }
      });
      expect(closedPeriodDenied.statusCode).toBe(422);

      // 4. Multi-currency EUR Draft -> Submit -> SoD Check -> Approve -> Post -> Immutability
      const jeRes = await app.inject({
        method: 'POST',
        url: '/api/v1/accounting/journals',
        headers: hMaker,
        payload: {
          postingDate: '2026-12-10',
          currencyCode: 'EUR',
          functionalCurrency: 'USD',
          memo: 'European enterprise consulting retainer',
          idempotencyKey: 'gl-je-eur-1',
          lines: [
            { accountId: cashAcct.id, debitAmount: '100.00', creditAmount: '0' },
            { accountId: revAcct.id, debitAmount: '0', creditAmount: '100.00' }
          ]
        }
      });
      expect(jeRes.statusCode).toBe(201);
      const jeId = jeRes.json().data.id;
      expect(jeRes.json().data.functional_total_debit).toBe('125.0000');

      const jeReplay = await app.inject({
        method: 'POST',
        url: '/api/v1/accounting/journals',
        headers: hMaker,
        payload: {
          postingDate: '2026-12-10',
          currencyCode: 'EUR',
          functionalCurrency: 'USD',
          idempotencyKey: 'gl-je-eur-1',
          lines: [
            { accountId: cashAcct.id, debitAmount: '100.00', creditAmount: '0' },
            { accountId: revAcct.id, debitAmount: '0', creditAmount: '100.00' }
          ]
        }
      });
      expect(jeReplay.json().data.id).toBe(jeId);

      const submitRes = await app.inject({
        method: 'POST',
        url: `/api/v1/accounting/journals/${jeId}/submit`,
        headers: hMaker,
        payload: { expectedVersion: 1 }
      });
      expect(submitRes.statusCode).toBe(200);
      expect(submitRes.json().data.version).toBe(2);

      const selfApproveBlocked = await app.inject({
        method: 'POST',
        url: `/api/v1/accounting/journals/${jeId}/approve`,
        headers: hMaker,
        payload: { expectedVersion: 2 }
      });
      expect(selfApproveBlocked.statusCode).toBe(403);

      const approveRes = await app.inject({
        method: 'POST',
        url: `/api/v1/accounting/journals/${jeId}/approve`,
        headers: hChecker,
        payload: { expectedVersion: 2 }
      });
      expect(approveRes.statusCode).toBe(200);

      const postRes = await app.inject({
        method: 'POST',
        url: `/api/v1/accounting/journals/${jeId}/post`,
        headers: hChecker,
        payload: { expectedVersion: 3 }
      });
      expect(postRes.statusCode).toBe(200);
      expect(postRes.json().data.status).toBe('POSTED');
      expect(postRes.json().data.ledgerPostingsCount).toBe(2);

      // Direct edit of posted journal blocked at both app layer and DB layer
      const editPostedDenied = await app.inject({
        method: 'PATCH',
        url: `/api/v1/accounting/journals/${jeId}`,
        headers: hOwner,
        payload: { memo: 'Attempt tamper' }
      });
      expect(editPostedDenied.statusCode).toBe(422);

      await withTenantTransaction(pool, { organizationId: orgId }, async (client) => {
        await expect(
          client.query('UPDATE gl_ledger_postings SET functional_debit = 999')
        ).rejects.toThrow(/permission denied|append-only/);
      });
      await withTransaction(pool, async (client) => {
        await expect(
          client.query('UPDATE gl_ledger_postings SET functional_debit = 999')
        ).rejects.toThrow(/append-only/);
      });
      await withTransaction(pool, async (client) => {
        await expect(
          client.query("UPDATE gl_journal_entries SET memo = 'tampered' WHERE status = 'POSTED'")
        ).rejects.toThrow(/immutable/);
      });

      // 5. Automated Posting Rule Execution & Reversal of EUR Entry
      const autoRes = await app.inject({
        method: 'POST',
        url: '/api/v1/accounting/posting-rules/execute',
        headers: hChecker,
        payload: {
          ruleCode: 'CASH_SALE_STD',
          postingDate: '2026-12-12',
          netAmount: '200.00',
          taxAmount: '20.00',
          autoPost: true,
          idempotencyKey: 'rule-pos-1'
        }
      });
      expect(autoRes.statusCode).toBe(201);
      expect(autoRes.json().data.status).toBe('POSTED');

      const revRes = await app.inject({
        method: 'POST',
        url: `/api/v1/accounting/journals/${jeId}/reverse`,
        headers: hChecker,
        payload: { reversalPostingDate: '2026-12-15', reversalReason: 'Client invoice cancelled' }
      });
      expect(revRes.statusCode).toBe(201);
      expect(revRes.json().data.originalEntry.status).toBe('REVERSED');
      expect(revRes.json().data.reversalEntry.status).toBe('POSTED');

      // Trial Balance nets out the reversed 125 EUR->USD entry cleanly leaving balanced 220 USD
      const tbRes = await app.inject({
        method: 'GET',
        url: '/api/v1/accounting/trial-balance',
        headers: hMaker
      });
      expect(tbRes.statusCode).toBe(200);
      const tb = tbRes.json().data;
      expect(tb.balanced).toBe(true);
      const cashRow = tb.rows.find((r) => r.accountCode === '1010');
      expect(cashRow.netBalance).toBe('220.0000');

      // 6. Permanent LOCKED Period enforcement & Tenant B RLS isolation
      const lockRes = await app.inject({
        method: 'POST',
        url: `/api/v1/accounting/periods/${openPeriodId}/status`,
        headers: hOwner,
        payload: { status: 'LOCKED' }
      });
      expect(lockRes.statusCode).toBe(200);

      const reopenDenied = await app.inject({
        method: 'POST',
        url: `/api/v1/accounting/periods/${openPeriodId}/status`,
        headers: hOwner,
        payload: { status: 'OPEN' }
      });
      expect(reopenDenied.statusCode).toBe(422);

      const tenantBAccounts = await app.inject({
        method: 'GET',
        url: '/api/v1/accounting/accounts',
        headers: hTenantB
      });
      expect(tenantBAccounts.statusCode).toBe(200);
      expect(tenantBAccounts.json().data.length).toBe(0);
    } finally {
      await app.close();
    }
  });
});
