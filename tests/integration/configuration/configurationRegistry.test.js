'use strict';

const crypto = require('crypto');
const { createApiTestApp, assertErrorContract } = require('../../helpers/apiTestHarness');
const { loadServerConfig } = require('../../../server/src/config/environment');
const { createDbPool, closeDbPool, withTransaction } = require('../../../server/src/database');
const { migrateUp } = require('../../../database/migrator');
const { ERROR_CODES, PERMISSIONS, PERMISSION_SCOPES } = require('../../../shared');
const { TenantCache } = require('../../../server/src/tenancy');

describe('Phase 15 Live PostgreSQL Configuration Registry, Module DAG, Feature Flags, Atomic Numbering & RLS', () => {
  let pool;
  const createdUserIds = [];

  beforeAll(async () => {
    const envConfig = loadServerConfig();
    const testConfig = loadServerConfig({
      ...process.env,
      NODE_ENV: 'test',
      DB_POOL_MAX: '10',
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
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@config.test`;
    const password = 'ConfigRegistry#2026!';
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

  it('enforces scoped inheritance, non-bypassable security invariants, locks, revision rollback, module DAG, feature flags, concurrent numbering, RBAC & RLS', async () => {
    const tokens = [];
    const tenantCache = new TenantCache();
    const app = createApiTestApp({
      dbPool: pool,
      tenantCache,
      rateLimit: false,
      onAuthTokenIssued: (ev) => tokens.push(ev)
    });

    const ownerA = await registerVerifyLogin(app, tokens, 'cfgOwnerA');
    const viewerA = await registerVerifyLogin(app, tokens, 'cfgViewerA');
    const comp1AdminA = await registerVerifyLogin(app, tokens, 'cfgComp1AdminA');
    const ownerB = await registerVerifyLogin(app, tokens, 'cfgOwnerB');

    const orgARes = await app.inject({
      method: 'POST',
      url: '/api/v1/organizations',
      headers: { authorization: `Bearer ${ownerA.accessToken}` },
      payload: {
        code: `cfg_org_a_${crypto.randomUUID().slice(0, 6)}`,
        name: 'Config Org A',
        defaultCurrency: 'USD'
      }
    });
    expect(orgARes.statusCode).toBe(201);
    const orgAId = orgARes.json().data.organization.id;

    const orgBRes = await app.inject({
      method: 'POST',
      url: '/api/v1/organizations',
      headers: { authorization: `Bearer ${ownerB.accessToken}` },
      payload: {
        code: `cfg_org_b_${crypto.randomUUID().slice(0, 6)}`,
        name: 'Config Org B',
        defaultCurrency: 'USD'
      }
    });
    const orgBId = orgBRes.json().data.organization.id;

    // Fetch default Company 1 & create Company 2 + Branch 1A inside Org A
    const compList = await app.inject({
      method: 'GET',
      url: '/api/v1/organizations/current/companies',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId }
    });
    const company1Id = compList.json().data.companies[0].id;

    const comp2Res = await app.inject({
      method: 'POST',
      url: '/api/v1/organizations/current/companies',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { code: 'SUB_C2', name: 'Subsidiary Two' }
    });
    const company2Id = comp2Res.json().data.company.id;

    const branchRes = await app.inject({
      method: 'POST',
      url: '/api/v1/organizations/current/branches',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { companyId: company1Id, code: 'BR1', name: 'Main Branch' }
    });
    const branch1Id = branchRes.json().data.branch.id;

    // Provision custom viewer & ABAC company1-scoped settings editor
    const viewerRoleCode = `VIEW_${crypto.randomUUID().slice(0, 4)}`;
    const compRoleCode = `C1_EDIT_${crypto.randomUUID().slice(0, 4)}`;
    for (const m of [
      {
        user: viewerA,
        roleCode: viewerRoleCode,
        scopeType: PERMISSION_SCOPES.ORGANIZATION,
        perms: [PERMISSIONS.SYSTEM_SETTINGS_VIEW]
      },
      {
        user: comp1AdminA,
        roleCode: compRoleCode,
        scopeType: PERMISSION_SCOPES.COMPANY,
        scopeId: company1Id,
        perms: [PERMISSIONS.SYSTEM_SETTINGS_VIEW, PERMISSIONS.SYSTEM_SETTINGS_EDIT]
      }
    ]) {
      await app.inject({
        method: 'POST',
        url: '/api/v1/organizations/current/members',
        headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
        payload: { userId: m.user.userId, status: 'ACTIVE', isOwner: false }
      });
      const rRes = await app.inject({
        method: 'POST',
        url: '/api/v1/roles',
        headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
        payload: {
          code: m.roleCode,
          name: m.roleCode,
          grants: m.perms.map((p) => ({ code: p, effect: 'ALLOW' }))
        }
      });
      await app.inject({
        method: 'POST',
        url: `/api/v1/users/${m.user.userId}/roles`,
        headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
        payload: {
          roleId: rRes.json().data.role.id,
          scopeType: m.scopeType,
          ...(m.scopeId ? { scopeId: m.scopeId } : {})
        }
      });
    }

    // 1. Pre-activation dry-run validation & Security Invariant enforcement
    const dryRunOk = await app.inject({
      method: 'POST',
      url: '/api/v1/configuration/entries',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        configKey: 'sales.default_quote_validity_days',
        scopeType: 'ORGANIZATION',
        value: 45,
        validateOnly: true
      }
    });
    expect(dryRunOk.statusCode).toBe(200);
    expect(dryRunOk.json().data.dryRun).toBe(true);
    expect(dryRunOk.json().data.normalizedValue).toBe(45);

    const disableRbacErr = await app.inject({
      method: 'POST',
      url: '/api/v1/configuration/entries',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        configKey: 'security.rbac.fail_closed',
        scopeType: 'ORGANIZATION',
        value: false
      }
    });
    assertErrorContract(disableRbacErr, 422, ERROR_CODES.BUSINESS_RULE_VIOLATION);

    const disableAuditErr = await app.inject({
      method: 'POST',
      url: '/api/v1/configuration/entries',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        configKey: 'security.audit.immutable_logs',
        scopeType: 'ORGANIZATION',
        value: false
      }
    });
    assertErrorContract(disableAuditErr, 422, ERROR_CODES.BUSINESS_RULE_VIOLATION);

    // 2. Multi-scope configuration hierarchy (ORG -> COMPANY -> BRANCH -> USER) & Inspector
    await app.inject({
      method: 'POST',
      url: '/api/v1/configuration/entries',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        configKey: 'localization.date_format',
        scopeType: 'ORGANIZATION',
        value: 'DD/MM/YYYY',
        changeReason: 'Org regional default'
      }
    });
    await app.inject({
      method: 'POST',
      url: '/api/v1/configuration/entries',
      headers: { authorization: `Bearer ${comp1AdminA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        configKey: 'localization.date_format',
        scopeType: 'COMPANY',
        scopeId: company1Id,
        value: 'MM/DD/YYYY',
        changeReason: 'US subsidiary format'
      }
    });
    await app.inject({
      method: 'POST',
      url: '/api/v1/configuration/entries',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        configKey: 'localization.date_format',
        scopeType: 'BRANCH',
        scopeId: branch1Id,
        value: 'DD-MMM-YYYY',
        changeReason: 'Branch override'
      }
    });

    // ABAC check: comp1AdminA cannot set override on Company 2
    const crossCompDenied = await app.inject({
      method: 'POST',
      url: '/api/v1/configuration/entries',
      headers: { authorization: `Bearer ${comp1AdminA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        configKey: 'localization.date_format',
        scopeType: 'COMPANY',
        scopeId: company2Id,
        value: 'YYYY-MM-DD'
      }
    });
    assertErrorContract(crossCompDenied, 403, ERROR_CODES.FORBIDDEN);

    const inspectComp = await app.inject({
      method: 'GET',
      url: `/api/v1/configuration/inspect?configKey=localization.date_format&companyId=${company1Id}`,
      headers: { authorization: `Bearer ${viewerA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect(inspectComp.statusCode).toBe(200);
    expect(inspectComp.json().data.items[0].effectiveValue).toBe('MM/DD/YYYY');
    expect(inspectComp.json().data.items[0].resolvedFromScope).toBe('COMPANY');

    const inspectBranch = await app.inject({
      method: 'GET',
      url: `/api/v1/configuration/inspect?configKey=localization.date_format&companyId=${company1Id}&branchId=${branch1Id}`,
      headers: { authorization: `Bearer ${viewerA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect(inspectBranch.json().data.items[0].effectiveValue).toBe('DD-MMM-YYYY');
    expect(inspectBranch.json().data.items[0].resolvedFromScope).toBe('BRANCH');

    // 3. Locking + Versioning + Safe Rollback Recovery
    const lockSet = await app.inject({
      method: 'POST',
      url: '/api/v1/configuration/entries',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        configKey: 'inventory.valuation_method',
        scopeType: 'ORGANIZATION',
        value: 'FIFO',
        isLocked: true,
        changeReason: 'Locked after opening inventory balances'
      }
    });
    expect(lockSet.statusCode).toBe(201);

    const editLockedErr = await app.inject({
      method: 'POST',
      url: '/api/v1/configuration/entries',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        configKey: 'inventory.valuation_method',
        scopeType: 'ORGANIZATION',
        value: 'STANDARD_COST'
      }
    });
    assertErrorContract(editLockedErr, 422, ERROR_CODES.BUSINESS_RULE_VIOLATION);

    const v1Create = await app.inject({
      method: 'POST',
      url: '/api/v1/configuration/entries',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        configKey: 'sales.default_quote_validity_days',
        scopeType: 'ORGANIZATION',
        value: 15,
        changeReason: 'Tight Q1 SLA'
      }
    });
    expect(v1Create.statusCode).toBe(201);
    const quoteEntryId = v1Create.json().data.entry.id;

    const v2Update = await app.inject({
      method: 'POST',
      url: '/api/v1/configuration/entries',
      headers: {
        authorization: `Bearer ${ownerA.accessToken}`,
        'x-organization-id': orgAId,
        'if-match': v1Create.headers.etag
      },
      payload: {
        configKey: 'sales.default_quote_validity_days',
        scopeType: 'ORGANIZATION',
        value: 60,
        changeReason: 'Extended enterprise cycle'
      }
    });
    expect(v2Update.statusCode).toBe(200);
    const v2Etag = v2Update.headers.etag;

    const rollbackRes = await app.inject({
      method: 'POST',
      url: `/api/v1/configuration/entries/${quoteEntryId}/rollback`,
      headers: {
        authorization: `Bearer ${ownerA.accessToken}`,
        'x-organization-id': orgAId,
        'if-match': v2Etag
      },
      payload: { targetVersionNumber: 1, changeReason: 'Revert to 15 days cleanly' }
    });
    expect(rollbackRes.statusCode).toBe(200);
    expect(rollbackRes.json().data.entry.value).toBe(15);
    expect(rollbackRes.json().data.entry.version).toBe(3);

    // 4. Module Registry & Dependency Graph Validation
    // Enable POS cleanly (requires SALES, INVENTORY, MASTER_DATA which are default enabled)
    const enablePos = await app.inject({
      method: 'PUT',
      url: '/api/v1/configuration/modules/POS',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { enabled: true }
    });
    expect(enablePos.statusCode).toBe(200);

    // Cannot disable INVENTORY while POS is enabled
    const disableInvErr = await app.inject({
      method: 'PUT',
      url: '/api/v1/configuration/modules/INVENTORY',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { enabled: false }
    });
    assertErrorContract(disableInvErr, 422, ERROR_CODES.BUSINESS_RULE_VIOLATION);

    // Cannot disable core platform module
    const disableCoreErr = await app.inject({
      method: 'PUT',
      url: '/api/v1/configuration/modules/CORE_PLATFORM',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { enabled: false }
    });
    assertErrorContract(disableCoreErr, 422, ERROR_CODES.BUSINESS_RULE_VIOLATION);

    // Disable POS first -> then disabling INVENTORY succeeds cleanly (and non-destructively)
    await app.inject({
      method: 'PUT',
      url: '/api/v1/configuration/modules/POS',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { enabled: false }
    });
    const disableInvOk = await app.inject({
      method: 'PUT',
      url: '/api/v1/configuration/modules/INVENTORY',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { enabled: false }
    });
    expect(disableInvOk.statusCode).toBe(200);

    // Re-enabling POS without INVENTORY fails unless cascadePrerequisites is true
    const posMissingDep = await app.inject({
      method: 'PUT',
      url: '/api/v1/configuration/modules/POS',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { enabled: true, cascadePrerequisites: false }
    });
    assertErrorContract(posMissingDep, 422, ERROR_CODES.BUSINESS_RULE_VIOLATION);

    const posCascadeOk = await app.inject({
      method: 'PUT',
      url: '/api/v1/configuration/modules/POS',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { enabled: true, cascadePrerequisites: true }
    });
    expect(posCascadeOk.statusCode).toBe(200);
    expect(posCascadeOk.json().data.changedModules).toContain('INVENTORY');
    expect(posCascadeOk.json().data.changedModules).toContain('POS');

    // 5. Scoped Feature Flags & Viewer Permission Separation
    await app.inject({
      method: 'POST',
      url: '/api/v1/configuration/feature-flags',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        flagKey: 'master_data.smart_merge',
        name: 'Smart Duplicate Merge UI',
        scopeType: 'ORGANIZATION',
        isEnabled: false
      }
    });
    await app.inject({
      method: 'POST',
      url: '/api/v1/configuration/feature-flags',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        flagKey: 'master_data.smart_merge',
        scopeType: 'COMPANY',
        scopeId: company1Id,
        isEnabled: true
      }
    });

    const evalFlagC1 = await app.inject({
      method: 'GET',
      url: `/api/v1/configuration/feature-flags/master_data.smart_merge/evaluate?companyId=${company1Id}`,
      headers: { authorization: `Bearer ${viewerA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect(evalFlagC1.statusCode).toBe(200);
    expect(evalFlagC1.json().data.evaluation.enabled).toBe(true);
    expect(evalFlagC1.json().data.evaluation.resolvedFromScope).toBe('COMPANY');

    // Viewer cannot mutate config or flags
    const viewerEditDenied = await app.inject({
      method: 'POST',
      url: '/api/v1/configuration/feature-flags',
      headers: { authorization: `Bearer ${viewerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        flagKey: 'unauthorized.flag',
        scopeType: 'ORGANIZATION',
        isEnabled: true
      }
    });
    assertErrorContract(viewerEditDenied, 403, ERROR_CODES.FORBIDDEN);

    // 6. Concurrent Atomic Numbering Series Allocation (10 parallel allocations -> 0 collisions)
    const seriesCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/configuration/numbering',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        documentType: 'INVOICE',
        scopeType: 'ORGANIZATION',
        prefix: 'INV-',
        paddingLength: 5,
        includeFiscalYear: true,
        resetPolicy: 'YEARLY'
      }
    });
    expect(seriesCreate.statusCode).toBe(200);

    const parallelAllocations = await Promise.all(
      Array.from({ length: 10 }, () =>
        app.inject({
          method: 'POST',
          url: '/api/v1/configuration/numbering/allocate',
          headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
          payload: { documentType: 'INVOICE', fiscalYear: 2026 }
        })
      )
    );
    const allocatedNumbers = parallelAllocations.map((r) => {
      expect(r.statusCode).toBe(201);
      return r.json().data.allocation.formattedNumber;
    });
    expect(new Set(allocatedNumbers).size).toBe(10);
    expect(allocatedNumbers).toContain('INV-2026-00001');
    expect(allocatedNumbers).toContain('INV-2026-00010');

    // 7. Cross-Tenant Isolation (`FORCE RLS`) & Audit Trail Verification
    const crossOrgRevisions = await app.inject({
      method: 'GET',
      url: `/api/v1/configuration/entries/${quoteEntryId}/revisions`,
      headers: { authorization: `Bearer ${ownerB.accessToken}`, 'x-organization-id': orgBId }
    });
    assertErrorContract(crossOrgRevisions, 404, ERROR_CODES.NOT_FOUND);

    const auditRes = await app.inject({
      method: 'GET',
      url: '/api/v1/audit-logs?module=configuration&pageSize=25',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect(auditRes.statusCode).toBe(200);
    const auditActions = (auditRes.json().data.auditLogs || []).map((a) => a.action);
    expect(auditActions).toContain('CONFIGURATION_ENTRY_CREATED');
    expect(auditActions).toContain('CONFIGURATION_ENTRY_ROLLED_BACK');
    expect(auditActions).toContain('MODULE_ENABLED');
    expect(auditActions).toContain('FEATURE_FLAG_UPDATED');
    expect(auditActions).toContain('NUMBERING_SEQUENCE_ALLOCATED');
  });
});
