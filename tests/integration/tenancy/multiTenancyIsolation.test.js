'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { createApiTestApp, assertErrorContract } = require('../../helpers/apiTestHarness');
const { loadServerConfig } = require('../../../server/src/config/environment');
const {
  createDbPool,
  closeDbPool,
  withTransaction,
  withTenantTransaction
} = require('../../../server/src/database');
const { migrateUp } = require('../../../database/migrator');
const { ERROR_CODES, MEMBERSHIP_STATUSES } = require('../../../shared');
const {
  TenantCache,
  TenantStorageAdapter,
  TenantOutboxRunner,
  createTenantContext
} = require('../../../server/src/tenancy');

describe('Phase 08 Live PostgreSQL Multi-Tenancy & Hierarchy Isolation', () => {
  let pool;
  let tempStorageDir;
  const createdUserIds = [];

  beforeAll(async () => {
    const envConfig = loadServerConfig();
    const testConfig = loadServerConfig({
      ...process.env,
      NODE_ENV: 'test',
      DB_POOL_MAX: '12',
      TEST_DATABASE_URL: envConfig.TEST_DATABASE_URL || process.env.TEST_DATABASE_URL
    });
    pool = createDbPool(testConfig);
    await migrateUp(pool);
    tempStorageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-p8-storage-'));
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
    if (tempStorageDir) {
      fs.rmSync(tempStorageDir, { recursive: true, force: true });
    }
    await closeDbPool(pool);
  });

  async function registerAndLogin(app, tokens, prefix) {
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@tenancy.test`;
    const password = 'TenantStrong#2026';
    const reg = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email, password, fullName: `${prefix} User` }
    });
    const userId = reg.json().data.user.id;
    createdUserIds.push(userId);

    const verifyToken = tokens
      .filter((t) => t.user.id === userId && t.type === 'EMAIL_VERIFICATION')
      .pop();
    await app.inject({
      method: 'POST',
      url: '/api/v1/auth/verify-email',
      payload: { token: verifyToken.token }
    });

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email, password }
    });
    return {
      userId,
      email,
      accessToken: loginRes.json().data.accessToken
    };
  }

  it('provisions organizations, enforces hierarchy/RLS isolation, blocks guessed IDs & untrusted headers, and handles org switching + cache/files/jobs/search/exports', async () => {
    const tokens = [];
    const tenantCache = new TenantCache();
    const app = createApiTestApp({
      dbPool: pool,
      tenantCache,
      rateLimit: false,
      onAuthTokenIssued: (ev) => tokens.push(ev)
    });

    const userA = await registerAndLogin(app, tokens, 'ownerA');
    const userB = await registerAndLogin(app, tokens, 'ownerB');
    const userC = await registerAndLogin(app, tokens, 'memberC');

    // User C without org membership gets 403 NO_ACTIVE_ORGANIZATION
    const noOrgRes = await app.inject({
      method: 'GET',
      url: '/api/v1/organizations/current',
      headers: { authorization: `Bearer ${userC.accessToken}` }
    });
    assertErrorContract(noOrgRes, 403, ERROR_CODES.NO_ACTIVE_ORGANIZATION);

    const suffix = crypto.randomUUID().slice(0, 6);

    // User A provisions Org Alpha
    const orgAlphaRes = await app.inject({
      method: 'POST',
      url: '/api/v1/organizations',
      headers: { authorization: `Bearer ${userA.accessToken}` },
      payload: {
        code: `alpha_${suffix}`,
        name: `Alpha Group ${suffix}`,
        defaultCurrency: 'USD',
        timezone: 'America/New_York',
        fiscalYearStartMonth: 4
      }
    });
    expect(orgAlphaRes.statusCode).toBe(201);
    const alphaData = orgAlphaRes.json().data;
    const orgAlphaId = alphaData.organization.id;
    const alphaToken = alphaData.accessToken;
    const alphaCompanyId = alphaData.defaultCompany.id;
    const alphaBranchId = alphaData.defaultBranch.id;

    // User B provisions Org Beta
    const orgBetaRes = await app.inject({
      method: 'POST',
      url: '/api/v1/organizations',
      headers: { authorization: `Bearer ${userB.accessToken}` },
      payload: {
        code: `beta_${suffix}`,
        name: `Beta Corp ${suffix}`,
        defaultCurrency: 'EUR',
        timezone: 'Europe/Berlin'
      }
    });
    expect(orgBetaRes.statusCode).toBe(201);
    const betaData = orgBetaRes.json().data;
    const orgBetaId = betaData.organization.id;
    const betaToken = betaData.accessToken;
    const betaCompanyId = betaData.defaultCompany.id;
    const betaBranchId = betaData.defaultBranch.id;

    // 1. User A builds multi-company/branch/department/location hierarchy + updates settings with If-Match
    const retailCompRes = await app.inject({
      method: 'POST',
      url: '/api/v1/organizations/current/companies',
      headers: { authorization: `Bearer ${alphaToken}` },
      payload: { code: 'RETAIL', name: `SharedProbe Alpha Retail ${suffix}`, baseCurrency: 'USD' }
    });
    expect(retailCompRes.statusCode).toBe(201);

    const storeBranchRes = await app.inject({
      method: 'POST',
      url: '/api/v1/organizations/current/branches',
      headers: { authorization: `Bearer ${alphaToken}` },
      payload: {
        companyId: retailCompRes.json().data.company.id,
        code: 'LHR01',
        name: `SharedProbe Lahore Store ${suffix}`,
        branchType: 'RETAIL_STORE'
      }
    });
    expect(storeBranchRes.statusCode).toBe(201);

    const parentDeptRes = await app.inject({
      method: 'POST',
      url: '/api/v1/organizations/current/departments',
      headers: { authorization: `Bearer ${alphaToken}` },
      payload: { companyId: alphaCompanyId, branchId: alphaBranchId, code: 'FIN', name: 'Finance' }
    });
    expect(parentDeptRes.statusCode).toBe(201);

    const childDeptRes = await app.inject({
      method: 'POST',
      url: '/api/v1/organizations/current/departments',
      headers: { authorization: `Bearer ${alphaToken}` },
      payload: {
        companyId: alphaCompanyId,
        parentDepartmentId: parentDeptRes.json().data.department.id,
        code: 'AP',
        name: 'Accounts Payable'
      }
    });
    expect(childDeptRes.statusCode).toBe(201);

    const locRes = await app.inject({
      method: 'POST',
      url: '/api/v1/organizations/current/locations',
      headers: { authorization: `Bearer ${alphaToken}` },
      payload: {
        companyId: alphaCompanyId,
        branchId: alphaBranchId,
        code: 'HQ_FL2',
        name: 'HQ Floor 2',
        locationType: 'OFFICE'
      }
    });
    expect(locRes.statusCode).toBe(201);

    const settingsUpdate = await app.inject({
      method: 'PATCH',
      url: '/api/v1/organizations/current/settings',
      headers: { authorization: `Bearer ${alphaToken}`, 'if-match': '"v1"' },
      payload: { defaultLanguage: 'en-GB', multiCompanyEnabled: true }
    });
    expect(settingsUpdate.statusCode).toBe(200);
    expect(settingsUpdate.headers.etag).toBe('"v2"');
    expect(settingsUpdate.json().data.defaultLanguage).toBe('en-GB');

    // User B adds similarly named company in Beta for search isolation check
    await app.inject({
      method: 'POST',
      url: '/api/v1/organizations/current/companies',
      headers: { authorization: `Bearer ${betaToken}` },
      payload: { code: 'BETA_RTL', name: `SharedProbe Beta Secret ${suffix}`, baseCurrency: 'EUR' }
    });

    // 2. Forged X-Organization-Id, random guessed org UUID, guessed entity IDs & cross-org FK attempts
    assertErrorContract(
      await app.inject({
        method: 'GET',
        url: '/api/v1/organizations/current',
        headers: { authorization: `Bearer ${alphaToken}`, 'x-organization-id': orgBetaId }
      }),
      403,
      ERROR_CODES.TENANT_ACCESS_DENIED
    );

    assertErrorContract(
      await app.inject({
        method: 'POST',
        url: '/api/v1/organizations/current/companies',
        headers: { authorization: `Bearer ${alphaToken}`, 'x-organization-id': orgBetaId },
        payload: { code: 'FORGED', name: 'Forged Company' }
      }),
      403,
      ERROR_CODES.TENANT_ACCESS_DENIED
    );

    assertErrorContract(
      await app.inject({
        method: 'GET',
        url: '/api/v1/organizations/current',
        headers: {
          authorization: `Bearer ${alphaToken}`,
          'x-organization-id': '00000000-0000-4000-8000-000000000999'
        }
      }),
      403,
      ERROR_CODES.TENANT_ACCESS_DENIED
    );

    // Guessed Beta companyId & branchId via RLS-enforced Alpha routes -> 404 NOT_FOUND
    assertErrorContract(
      await app.inject({
        method: 'GET',
        url: `/api/v1/organizations/current/companies/${betaCompanyId}`,
        headers: { authorization: `Bearer ${alphaToken}` }
      }),
      404,
      ERROR_CODES.NOT_FOUND
    );

    assertErrorContract(
      await app.inject({
        method: 'GET',
        url: `/api/v1/organizations/current/branches/${betaBranchId}`,
        headers: { authorization: `Bearer ${alphaToken}` }
      }),
      404,
      ERROR_CODES.NOT_FOUND
    );

    // Passing Beta's companyId in X-Company-Id or in branch creation is rejected
    assertErrorContract(
      await app.inject({
        method: 'GET',
        url: '/api/v1/organizations/current',
        headers: { authorization: `Bearer ${alphaToken}`, 'x-company-id': betaCompanyId }
      }),
      403,
      ERROR_CODES.INVALID_HIERARCHY_SCOPE
    );

    assertErrorContract(
      await app.inject({
        method: 'POST',
        url: '/api/v1/organizations/current/branches',
        headers: { authorization: `Bearer ${alphaToken}` },
        payload: { companyId: betaCompanyId, code: 'CROSS', name: 'Cross Tenant Branch' }
      }),
      422,
      ERROR_CODES.BUSINESS_RULE_VIOLATION
    );

    // Composite DB FK physically prevents linking Beta's company inside Alpha even bypassing HTTP
    await expect(
      withTenantTransaction(pool, { organizationId: orgAlphaId }, (client) =>
        client.query(
          `INSERT INTO branches (organization_id, company_id, code, name)
           VALUES ($1, $2, 'RAW_SQL_LEAK', 'Raw SQL Cross FK')`,
          [orgAlphaId, betaCompanyId]
        )
      )
    ).rejects.toThrow();

    // 3. Membership role/status isolation: Non-owner User C can read Alpha, cannot mutate; Suspended loses access
    const addMember = await app.inject({
      method: 'POST',
      url: '/api/v1/organizations/current/members',
      headers: { authorization: `Bearer ${alphaToken}` },
      payload: { userId: userC.userId, status: MEMBERSHIP_STATUSES.ACTIVE, isOwner: false }
    });
    expect(addMember.statusCode).toBe(201);

    const memberRead = await app.inject({
      method: 'GET',
      url: '/api/v1/organizations/current',
      headers: { authorization: `Bearer ${userC.accessToken}`, 'x-organization-id': orgAlphaId }
    });
    expect(memberRead.statusCode).toBe(200);

    assertErrorContract(
      await app.inject({
        method: 'POST',
        url: '/api/v1/organizations/current/companies',
        headers: { authorization: `Bearer ${userC.accessToken}`, 'x-organization-id': orgAlphaId },
        payload: { code: 'UNAUTH', name: 'Unauthorized Member Company' }
      }),
      403,
      ERROR_CODES.FORBIDDEN
    );

    // Suspend User C -> immediate denial even with active JWT
    await app.inject({
      method: 'POST',
      url: '/api/v1/organizations/current/members',
      headers: { authorization: `Bearer ${alphaToken}` },
      payload: { userId: userC.userId, status: MEMBERSHIP_STATUSES.SUSPENDED, isOwner: false }
    });

    assertErrorContract(
      await app.inject({
        method: 'GET',
        url: '/api/v1/organizations/current',
        headers: { authorization: `Bearer ${userC.accessToken}`, 'x-organization-id': orgAlphaId }
      }),
      403,
      ERROR_CODES.TENANT_ACCESS_DENIED
    );

    // 4. Tenant-aware Search, JSON & CSV Export (ignoring forged ?organizationId query spoof!)
    const searchAlpha = await app.inject({
      method: 'GET',
      url: '/api/v1/organizations/current/search?q=SharedProbe',
      headers: { authorization: `Bearer ${alphaToken}` }
    });
    expect(searchAlpha.statusCode).toBe(200);
    const searchJson = JSON.stringify(searchAlpha.json().data.results);
    expect(searchJson).toContain(`SharedProbe Alpha Retail ${suffix}`);
    expect(searchJson).not.toContain(`SharedProbe Beta Secret ${suffix}`);

    const exportCsv = await app.inject({
      method: 'GET',
      url: `/api/v1/organizations/current/export?format=csv&organizationId=${orgBetaId}`,
      headers: { authorization: `Bearer ${alphaToken}` }
    });
    expect(exportCsv.statusCode).toBe(200);
    expect(exportCsv.headers['content-type']).toContain('text/csv');
    expect(exportCsv.body).toContain(orgAlphaId);
    expect(exportCsv.body).not.toContain(orgBetaId);
    expect(exportCsv.body).not.toContain(`SharedProbe Beta Secret ${suffix}`);

    // 5. Propagation across Outbox Background Jobs & Tenant Storage Adapter
    const processedAlphaEvents = [];
    const outboxResult = await TenantOutboxRunner.processPendingForOrganization(
      pool,
      orgAlphaId,
      async (event, jobCtx) => {
        expect(jobCtx.organizationId).toBe(orgAlphaId);
        expect(jobCtx.actorType).toBe('SYSTEM_JOB');
        processedAlphaEvents.push(event);
      }
    );
    expect(outboxResult.processedCount).toBeGreaterThanOrEqual(2);
    expect(processedAlphaEvents.every((e) => e.organization_id === orgAlphaId)).toBe(true);

    const storage = new TenantStorageAdapter({ basePath: tempStorageDir });
    const ctxAlpha = createTenantContext({ organizationId: orgAlphaId, userId: userA.userId });
    const ctxBeta = createTenantContext({ organizationId: orgBetaId, userId: userB.userId });
    const savedDoc = await storage.putObject(ctxAlpha, {
      moduleSlug: 'organizations',
      entityId: orgAlphaId,
      filename: 'export.csv',
      content: Buffer.from(exportCsv.body, 'utf8')
    });
    await expect(storage.getObject(ctxBeta, savedDoc.key)).rejects.toMatchObject({
      statusCode: 403
    });

    // 6. Multi-Org Membership + Active Organization Switching + 50-Concurrent Pool Isolation Check
    await app.inject({
      method: 'POST',
      url: '/api/v1/organizations/current/members',
      headers: { authorization: `Bearer ${betaToken}` },
      payload: { userId: userA.userId, status: MEMBERSHIP_STATUSES.ACTIVE, isOwner: false }
    });

    const userAOrgs = await app.inject({
      method: 'GET',
      url: '/api/v1/organizations',
      headers: { authorization: `Bearer ${alphaToken}` }
    });
    expect(
      userAOrgs
        .json()
        .data.organizations.map((o) => o.id)
        .sort()
    ).toEqual([orgAlphaId, orgBetaId].sort());

    const switchRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/switch-organization',
      headers: { authorization: `Bearer ${alphaToken}` },
      payload: { organizationId: orgBetaId }
    });
    expect(switchRes.statusCode).toBe(200);
    expect(switchRes.json().data.activeOrganization.id).toBe(orgBetaId);
    const switchedToken = switchRes.json().data.accessToken;

    const currentAfterSwitch = await app.inject({
      method: 'GET',
      url: '/api/v1/organizations/current',
      headers: { authorization: `Bearer ${switchedToken}` }
    });
    expect(currentAfterSwitch.statusCode).toBe(200);
    expect(currentAfterSwitch.json().data.organization.id).toBe(orgBetaId);
    expect(JSON.stringify(currentAfterSwitch.json().data)).not.toContain(
      `SharedProbe Alpha Retail ${suffix}`
    );

    // Even stale pre-switch JWT reflects authoritative server DB active organization (Beta)
    const staleJwtCheck = await app.inject({
      method: 'GET',
      url: '/api/v1/organizations/current',
      headers: { authorization: `Bearer ${alphaToken}` }
    });
    expect(staleJwtCheck.json().data.organization.id).toBe(orgBetaId);

    // 50 concurrent mixed HTTP requests across Alpha & Beta organizations under pool contention
    const concurrentRequests = Array.from({ length: 50 }, (_, idx) => {
      const useBeta = idx % 2 === 0;
      const reqHeaders = useBeta
        ? { authorization: `Bearer ${betaToken}` }
        : { authorization: `Bearer ${switchedToken}`, 'x-organization-id': orgAlphaId };
      const expectedOrgId = useBeta ? orgBetaId : orgAlphaId;
      return app
        .inject({
          method: 'GET',
          url: '/api/v1/organizations/current/companies',
          headers: reqHeaders
        })
        .then((res) => {
          expect(res.statusCode).toBe(200);
          const companies = res.json().data.companies;
          expect(companies.length).toBeGreaterThanOrEqual(1);
          expect(companies.every((c) => c.organization_id === expectedOrgId)).toBe(true);
        });
    });
    await Promise.all(concurrentRequests);

    // Verify invalid login / user access when organization itself is SUSPENDED
    await withTransaction(pool, async (client) => {
      await client.query("UPDATE organizations SET status = 'SUSPENDED' WHERE id = $1", [
        orgBetaId
      ]);
    });
    assertErrorContract(
      await app.inject({
        method: 'GET',
        url: '/api/v1/organizations/current',
        headers: { authorization: `Bearer ${betaToken}` }
      }),
      403,
      ERROR_CODES.TENANT_ACCESS_DENIED
    );
    await expect(
      TenantOutboxRunner.processPendingForOrganization(pool, orgBetaId, async () => {})
    ).rejects.toMatchObject({ statusCode: 403 });

    await app.close();
  });
});
