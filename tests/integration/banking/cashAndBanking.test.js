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

describe('Phase 32 Live PostgreSQL Cash, Banking & Payment Instruments', () => {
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
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@bank.test`;
    const password = 'BankSecure#2026!';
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

  test('executes cash/bank accounts, instruments, SoD transactions & transfers, idempotent external provider ingestion/recovery, reconciliation differences & reversal, GL reconciliation, triggers, and RLS isolation', async () => {
    const tokens = [];
    const app = createServerApp({
      config: testConfig,
      dbPool: pool,
      tenantCache: new TenantCache(),
      onAuthTokenIssued: (ev) => tokens.push(ev)
    });

    try {
      const owner = await registerVerifyLogin(app, tokens, 'bk_owner');
      const maker = await registerVerifyLogin(app, tokens, 'bk_maker');
      const checker = await registerVerifyLogin(app, tokens, 'bk_checker');
      const tenantB = await registerVerifyLogin(app, tokens, 'bk_tenant_b');

      const orgRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${owner.accessToken}` },
        payload: { name: 'UDS7 Bank Org', code: `U7B_${crypto.randomUUID().slice(0, 6)}` }
      });
      const orgId = orgRes.json().data.organization.id;

      const orgBRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${tenantB.accessToken}` },
        payload: { name: 'Other Bank Org', code: `OBK_${crypto.randomUUID().slice(0, 6)}` }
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

      const rolesRes = await app.inject({
        method: 'GET',
        url: '/api/v1/roles',
        headers: hOwner
      });
      const finRole = (rolesRes.json().data.roles || []).find((r) => r.code === 'FINANCE_MANAGER');

      for (const uid of [maker.userId, checker.userId]) {
        await app.inject({
          method: 'POST',
          url: `/api/v1/users/${uid}/roles`,
          headers: hOwner,
          payload: { roleId: finRole.id, scopeType: 'ORGANIZATION' }
        });
      }

      // Open fiscal period for Dec 2026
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

      // GL Accounts: Operating Checking, Petty Cash, AR Control, Revenue, Clearing, Bank Charges, Owner Equity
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

      const glBankMain = await createGlAcct('1010', 'Main Operating Bank', 'ASSET', false);
      const glPettyCash = await createGlAcct('1020', 'Petty Cash Box', 'ASSET', false);
      const glClearing = await createGlAcct('1050', 'Undeposited Clearing', 'ASSET', false);
      const glArControl = await createGlAcct('1200', 'AR Control', 'ASSET', true);
      const glRev = await createGlAcct('4000', 'Sales Revenue', 'REVENUE', false);
      const glTax = await createGlAcct('2150', 'Tax Payable', 'LIABILITY', false);
      const glEquity = await createGlAcct('3000', 'Owner Capital Clearing', 'EQUITY', false);
      const glBankFee = await createGlAcct('6150', 'Bank Service Charges', 'EXPENSE', false);

      // Configure AR Control Settings so provider-event -> AR receipt flow can post cleanly
      const arCtrlRes = await app.inject({
        method: 'PUT',
        url: '/api/v1/ar/control-settings',
        headers: hOwner,
        payload: {
          receivablesControlAccountId: glArControl.id,
          revenueAccountId: glRev.id,
          taxPayableAccountId: glTax.id,
          cashClearingAccountId: glClearing.id,
          autoPostGl: true
        }
      });
      expect(arCtrlRes.statusCode).toBe(200);

      // Create a customer for external provider AR settlement verification
      const custRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/customers',
        headers: hOwner,
        payload: {
          customerCode: `CUST-BK-${crypto.randomUUID().slice(0, 5)}`,
          name: 'Ali Cosmetics Retail',
          currencyCode: 'USD'
        }
      });
      expect(custRes.statusCode).toBe(201);
      const customer = custRes.json().data.customer;

      // 1. Register Cash/Bank Accounts (raw account numbers masked)
      const bankMainRes = await app.inject({
        method: 'POST',
        url: '/api/v1/banking/accounts',
        headers: hOwner,
        payload: {
          glAccountId: glBankMain.id,
          accountCode: 'BANK-MAIN',
          accountName: 'Main Checking Account',
          accountType: 'CHECKING',
          bankName: 'First Enterprise Bank',
          accountNumber: '987654321098',
          routingOrIban: 'PK36MEZN0001234567',
          currencyCode: 'USD'
        }
      });
      expect(bankMainRes.statusCode).toBe(201);
      const bankMain = bankMainRes.json().data;
      expect(bankMain.account_number_masked.endsWith('1098')).toBe(true);
      expect(bankMain.account_number_masked).not.toContain('98765432');

      const pettyRes = await app.inject({
        method: 'POST',
        url: '/api/v1/banking/accounts',
        headers: hOwner,
        payload: {
          glAccountId: glPettyCash.id,
          accountCode: 'PETTY-01',
          accountName: 'HQ Petty Cash Drawer',
          accountType: 'PETTY_CASH',
          currencyCode: 'USD'
        }
      });
      expect(pettyRes.statusCode).toBe(201);
      const pettyCash = pettyRes.json().data;

      // 2. Payment Instrument check lifecycle (ISSUED -> PRESENTED -> CLEARED)
      const instRes = await app.inject({
        method: 'POST',
        url: '/api/v1/banking/instruments',
        headers: hMaker,
        payload: {
          bankAccountId: bankMain.id,
          instrumentType: 'CHECK_ISSUED',
          instrumentNumber: 'CHK-5001',
          counterpartyType: 'SUPPLIER',
          counterpartyName: 'Packaging Lab',
          issueDate: '2026-12-10',
          amount: '150.00'
        }
      });
      expect(instRes.statusCode).toBe(201);
      const inst = instRes.json().data;

      const presRes = await app.inject({
        method: 'POST',
        url: `/api/v1/banking/instruments/${inst.id}/transition`,
        headers: hChecker,
        payload: { status: 'PRESENTED' }
      });
      expect(presRes.statusCode).toBe(200);
      expect(presRes.json().data.status).toBe('PRESENTED');

      const clrRes = await app.inject({
        method: 'POST',
        url: `/api/v1/banking/instruments/${inst.id}/transition`,
        headers: hChecker,
        payload: { status: 'CLEARED', clearedDate: '2026-12-12' }
      });
      expect(clrRes.statusCode).toBe(200);
      expect(clrRes.json().data.status).toBe('CLEARED');

      // 3. Idempotent Bank Deposit (1000.00) + SoD Maker-Checker Enforcement
      const txIdempKey = `btx-${crypto.randomUUID()}`;
      const depPayload = {
        bankAccountId: bankMain.id,
        txType: 'DEPOSIT',
        txDate: '2026-12-10',
        amount: '1000.00',
        offsetGlAccountId: glEquity.id,
        referenceNumber: 'DEP-1000',
        description: 'Initial Capital Deposit'
      };

      const depRes = await app.inject({
        method: 'POST',
        url: '/api/v1/banking/transactions',
        headers: { ...hMaker, 'idempotency-key': txIdempKey },
        payload: depPayload
      });
      expect(depRes.statusCode).toBe(201);
      const depTx = depRes.json().data;
      expect(depTx.status).toBe('PENDING_APPROVAL');

      // Retry replay must return existing row cleanly without duplication
      const depRetry = await app.inject({
        method: 'POST',
        url: '/api/v1/banking/transactions',
        headers: { ...hMaker, 'idempotency-key': txIdempKey },
        payload: depPayload
      });
      expect(depRetry.statusCode).toBe(200);
      expect(depRetry.json().data.id).toBe(depTx.id);
      expect(depRetry.json().data.replayed).toBe(true);

      // Maker self-post blocked 403 SoD
      const selfPost = await app.inject({
        method: 'POST',
        url: `/api/v1/banking/transactions/${depTx.id}/approve-post`,
        headers: hMaker,
        payload: {}
      });
      expect(selfPost.statusCode).toBe(403);

      // Checker posts deposit -> book balance 1000.0000
      const postDep = await app.inject({
        method: 'POST',
        url: `/api/v1/banking/transactions/${depTx.id}/approve-post`,
        headers: hChecker,
        payload: {}
      });
      expect(postDep.statusCode).toBe(200);
      expect(postDep.json().data.status).toBe('POSTED');
      expect(postDep.json().data.bankBookBalance).toBe('1000.0000');

      // DB Immutability trigger blocks DELETE on posted bank_transactions
      await expect(
        withTenantTransaction(pool, { organizationId: orgId }, (client) =>
          client.query('DELETE FROM bank_transactions WHERE id = $1', [depTx.id])
        )
      ).rejects.toThrow(/cannot be deleted|permission/i);

      // 4. Internal Transfer (250.00 + 5.00 Fee) with Maker-Checker SoD
      const trfCreate = await app.inject({
        method: 'POST',
        url: '/api/v1/banking/transfers',
        headers: hMaker,
        payload: {
          fromBankAccountId: bankMain.id,
          toBankAccountId: pettyCash.id,
          transferDate: '2026-12-11',
          amount: '250.00',
          feeAmount: '5.00',
          feeGlAccountId: glBankFee.id,
          referenceNumber: 'TRF-HQ-01',
          memo: 'Fund HQ Petty Cash'
        }
      });
      expect(trfCreate.statusCode).toBe(201);
      const trf = trfCreate.json().data;

      const selfTrfApprove = await app.inject({
        method: 'POST',
        url: `/api/v1/banking/transfers/${trf.id}/approve-post`,
        headers: hMaker,
        payload: {}
      });
      expect(selfTrfApprove.statusCode).toBe(403);

      const postTrf = await app.inject({
        method: 'POST',
        url: `/api/v1/banking/transfers/${trf.id}/approve-post`,
        headers: hChecker,
        payload: {}
      });
      expect(postTrf.statusCode).toBe(200);
      expect(postTrf.json().data.fromBookBalance).toBe('745.0000');
      expect(postTrf.json().data.toBookBalance).toBe('250.0000');

      // 5. External Payment Provider Boundary + Failure Recovery + Duplicate Prevention
      const badSigRes = await app.inject({
        method: 'POST',
        url: '/api/v1/banking/provider-events',
        headers: hChecker,
        payload: {
          providerCode: 'STRIPE',
          externalEventId: 'evt_badsig_1',
          eventType: 'payment_intent.succeeded',
          bankAccountId: bankMain.id,
          amount: '200.00',
          eventDate: '2026-12-12',
          signatureVerified: false
        }
      });
      expect(badSigRes.statusCode).toBe(403);

      const failEventPayload = {
        providerCode: 'STRIPE',
        externalEventId: `evt_ok_${crypto.randomUUID().slice(0, 8)}`,
        eventType: 'payment_intent.succeeded',
        bankAccountId: bankMain.id,
        settlementDirection: 'INFLOW',
        targetSubledger: 'AR_RECEIPT',
        targetCustomerId: customer.id,
        amount: '200.00',
        eventDate: '2026-12-12',
        signatureVerified: true,
        simulateDownstreamFailure: true
      };

      const stagedRes = await app.inject({
        method: 'POST',
        url: '/api/v1/banking/provider-events',
        headers: hChecker,
        payload: failEventPayload
      });
      expect(stagedRes.statusCode).toBe(200);
      const stagedEv = stagedRes.json().data;
      expect(stagedEv.processing_status).toBe('FAILED_RECOVERABLE');
      expect(stagedEv.bank_tx_id).toBeNull();

      // Recoverable retry completes cleanly and creates linked AR receipt + bank tx (+200 -> 945.0000)
      const recoverRes = await app.inject({
        method: 'POST',
        url: `/api/v1/banking/provider-events/${stagedEv.id}/recover`,
        headers: hChecker,
        payload: {}
      });
      expect(recoverRes.statusCode).toBe(200);
      const recovered = recoverRes.json().data;
      expect(recovered.processing_status).toBe('PROCESSED');
      expect(recovered.recovered).toBe(true);
      expect(recovered.target_ar_receipt_id).toBeTruthy();
      expect(recovered.bankTransaction.bankBookBalance).toBe('945.0000');

      // Duplicate webhook event with same externalEventId must NOT duplicate GL or AR!
      const dupWebhookRes = await app.inject({
        method: 'POST',
        url: '/api/v1/banking/provider-events',
        headers: hChecker,
        payload: { ...failEventPayload, simulateDownstreamFailure: false }
      });
      expect(dupWebhookRes.statusCode).toBe(200);
      expect(dupWebhookRes.json().data.replayed).toBe(true);
      expect(dupWebhookRes.json().data.duplicateIgnored).toBe(true);

      // 6. Bank Statement Import, Difference Analysis, Fee Adjustment, Reconcile Lock & Reversal
      // Bank Main posted txs so far: +1000 (DEP-1000), -255 (TRF-OUT), +200 (STRIPE) => Book = 945.0000
      // Bank Statement includes +1000, -255, +200, PLUS unrecorded Bank Fee -15.00 => Statement Closing = 930.0000!
      const stmtImportRes = await app.inject({
        method: 'POST',
        url: '/api/v1/banking/statements',
        headers: hChecker,
        payload: {
          bankAccountId: bankMain.id,
          statementDate: '2026-12-15',
          periodStartDate: '2026-12-01',
          periodEndDate: '2026-12-15',
          openingBalance: '0.00',
          closingBalance: '930.00',
          lines: [
            {
              txDate: '2026-12-10',
              reference: 'DEP-1000',
              description: 'Initial Capital Deposit',
              direction: 'CREDIT',
              amount: '1000.00'
            },
            {
              txDate: '2026-12-11',
              reference: 'TRF-HQ-01',
              description: 'Transfer Out w/ fee',
              direction: 'DEBIT',
              amount: '255.00'
            },
            {
              txDate: '2026-12-12',
              description: 'Stripe Settlement',
              direction: 'CREDIT',
              amount: '200.00'
            },
            {
              txDate: '2026-12-14',
              reference: 'BANK-FEE-DEC',
              description: 'Monthly Account Fee',
              direction: 'DEBIT',
              amount: '15.00'
            }
          ]
        }
      });
      expect(stmtImportRes.statusCode).toBe(201);
      const stmt = stmtImportRes.json().data;
      expect(stmt.autoMatchedCount).toBe(3);
      const unmatchedFeeLine = stmt.lines.find((l) => l.match_status === 'UNMATCHED');
      expect(unmatchedFeeLine.amount).toBe('15.0000');

      const reconStart = await app.inject({
        method: 'POST',
        url: '/api/v1/banking/reconciliations',
        headers: hChecker,
        payload: { statementId: stmt.id, asOfDate: '2026-12-15' }
      });
      expect(reconStart.statusCode).toBe(201);
      const recon = reconStart.json().data;
      expect(recon.summary.differenceAmount).toBe('-15.0000');

      // Trying to complete while statement has unmatched line / variance must fail 422
      const blockedComplete = await app.inject({
        method: 'POST',
        url: `/api/v1/banking/reconciliations/${recon.id}/complete`,
        headers: hChecker,
        payload: {}
      });
      expect(blockedComplete.statusCode).toBe(422);

      // Book missing $15 bank fee directly from unmatched statement line -> Book becomes 930.0000!
      const feeAdjRes = await app.inject({
        method: 'POST',
        url: `/api/v1/banking/statements/${stmt.id}/fee-adjustment`,
        headers: hChecker,
        payload: {
          statementLineId: unmatchedFeeLine.id,
          offsetGlAccountId: glBankFee.id
        }
      });
      expect(feeAdjRes.statusCode).toBe(201);
      expect(feeAdjRes.json().data.adjustmentTransaction.bankBookBalance).toBe('930.0000');

      const completeRes = await app.inject({
        method: 'POST',
        url: `/api/v1/banking/reconciliations/${recon.id}/complete`,
        headers: hChecker,
        payload: {}
      });
      expect(completeRes.statusCode).toBe(200);
      expect(completeRes.json().data.status).toBe('COMPLETED');
      expect(completeRes.json().data.summary.differenceAmount).toBe('0.0000');
      expect(completeRes.json().data.lockedTransactionIds).toHaveLength(4);

      // Reconciled transaction is locked from direct reversal (422) until reconciliation is reversed
      const lockedRevRes = await app.inject({
        method: 'POST',
        url: `/api/v1/banking/transactions/${depTx.id}/reverse`,
        headers: hChecker,
        payload: { reversalReason: 'Attempt reverse while reconciled' }
      });
      expect(lockedRevRes.statusCode).toBe(422);

      // Reverse completed reconciliation -> unlocks transactions
      const reconRevRes = await app.inject({
        method: 'POST',
        url: `/api/v1/banking/reconciliations/${recon.id}/reverse`,
        headers: hChecker,
        payload: { reversalReason: 'Re-open statement period for audit check' }
      });
      expect(reconRevRes.statusCode).toBe(200);
      expect(reconRevRes.json().data.status).toBe('REVERSED');

      // Now reversing an individual unlocked transaction succeeds & restores book balance cleanly!
      const revFeeTx = feeAdjRes.json().data.adjustmentTransaction;
      const txRevRes = await app.inject({
        method: 'POST',
        url: `/api/v1/banking/transactions/${revFeeTx.id}/reverse`,
        headers: hChecker,
        payload: { reversalReason: 'Bank waived monthly fee' }
      });
      expect(txRevRes.statusCode).toBe(200);
      expect(txRevRes.json().data.status).toBe('REVERSED');
      expect(txRevRes.json().data.bankBookBalance).toBe('945.0000');

      // 7. Book-to-GL Cash Position Reconciliation = 0.0000 variance
      const cashPosRes = await app.inject({
        method: 'GET',
        url: '/api/v1/banking/cash-position',
        headers: hOwner
      });
      expect(cashPosRes.statusCode).toBe(200);
      const pos = cashPosRes.json().data;
      expect(pos.totalBookBalance).toBe('1195.0000'); // 945.0000 Main + 250.0000 Petty Cash
      expect(pos.totalGlBalance).toBe('1195.0000');
      expect(pos.totalVariance).toBe('0.0000');
      expect(pos.allReconciled).toBe(true);

      // 8. Cross-Tenant RLS Isolation
      const crossAcctRes = await app.inject({
        method: 'GET',
        url: `/api/v1/banking/accounts/${bankMain.id}`,
        headers: hTenantB
      });
      expect(crossAcctRes.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
});
