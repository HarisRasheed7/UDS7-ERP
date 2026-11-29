'use strict';

const crypto = require('crypto');
const { createApiTestApp, assertErrorContract } = require('../../helpers/apiTestHarness');
const { loadServerConfig } = require('../../../server/src/config/environment');
const { createDbPool, closeDbPool, withTransaction } = require('../../../server/src/database');
const { migrateUp } = require('../../../database/migrator');
const {
  ERROR_CODES,
  MEMBERSHIP_STATUSES,
  PERMISSIONS,
  PERMISSION_SCOPES,
  PERMISSION_EFFECTS
} = require('../../../shared');
const { TenantCache } = require('../../../server/src/tenancy');
const {
  authenticateRequest,
  resolveTenantContext,
  createAuthorizationGuard
} = require('../../../server/src/middleware');
const { sendSuccess, sendCreated } = require('../../../server/src/api/responses/envelope');

describe('Phase 09 Live PostgreSQL RBAC, ABAC Scopes, Privilege Escalation & SoD', () => {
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

  async function registerAndLogin(app, tokens, prefix) {
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@rbac.test`;
    const password = 'RbacStrong#2026';
    const reg = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email, password, fullName: `${prefix} User` }
    });
    const userId = reg.json().data.user.id;
    createdUserIds.push(userId);

    const tokenEv = tokens
      .filter((t) => t.user.id === userId && t.type === 'EMAIL_VERIFICATION')
      .pop();
    await app.inject({
      method: 'POST',
      url: '/api/v1/auth/verify-email',
      payload: { token: tokenEv.token }
    });

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email, password }
    });
    return { userId, email, accessToken: loginRes.json().data.accessToken };
  }

  it('enforces default-deny, ABAC company/branch scopes, explicit DENY, privilege escalation prevention, instant revocation, and maker-checker SoD', async () => {
    const tokens = [];
    const tenantCache = new TenantCache();
    const journalStore = new Map();

    const app = createApiTestApp({
      dbPool: pool,
      tenantCache,
      rateLimit: false,
      onAuthTokenIssued: (ev) => tokens.push(ev),
      registerV1Routes(v1, { config }) {
        const requireAuth = authenticateRequest({ pool, config });
        const requireTenant = resolveTenantContext({ pool, tenantCache });
        const requirePermission = createAuthorizationGuard({ pool, tenantCache });

        v1.post(
          '/test-journals',
          {
            preHandler: [
              requireAuth,
              requireTenant,
              requirePermission(PERMISSIONS.FINANCE_JOURNAL_CREATE)
            ]
          },
          async (req, reply) => {
            const id = crypto.randomUUID();
            journalStore.set(id, { id, createdByUserId: req.user.id, status: 'DRAFT' });
            return sendCreated(reply, req, journalStore.get(id));
          }
        );

        v1.post(
          '/test-journals/:id/approve',
          {
            preHandler: [
              requireAuth,
              requireTenant,
              requirePermission(PERMISSIONS.FINANCE_JOURNAL_APPROVE, {
                recordResolver: (req) => journalStore.get(req.params.id) || {}
              })
            ]
          },
          async (req, reply) => {
            const j = journalStore.get(req.params.id);
            j.status = 'APPROVED';
            return sendSuccess(reply, req, j);
          }
        );
      }
    });

    const owner = await registerAndLogin(app, tokens, 'owner');
    const clerk = await registerAndLogin(app, tokens, 'clerk');
    const subAdmin = await registerAndLogin(app, tokens, 'subadmin');
    const checker = await registerAndLogin(app, tokens, 'checker');
    const otherOrgOwner = await registerAndLogin(app, tokens, 'otherOwner');

    const suffix = crypto.randomUUID().slice(0, 6);
    const orgAlphaRes = await app.inject({
      method: 'POST',
      url: '/api/v1/organizations',
      headers: { authorization: `Bearer ${owner.accessToken}` },
      payload: { code: `rbac_${suffix}`, name: `RBAC Org ${suffix}` }
    });
    expect(orgAlphaRes.statusCode).toBe(201);
    const orgAlphaId = orgAlphaRes.json().data.organization.id;
    const ownerToken = orgAlphaRes.json().data.accessToken;
    const companyAId = orgAlphaRes.json().data.defaultCompany.id;
    const branchAId = orgAlphaRes.json().data.defaultBranch.id;

    // Create second company & branch inside Org Alpha for ABAC scope isolation tests
    const companyBRes = await app.inject({
      method: 'POST',
      url: '/api/v1/organizations/current/companies',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { code: 'COMP_B', name: 'Company Beta Div' }
    });
    const companyBId = companyBRes.json().data.company.id;

    const branchBRes = await app.inject({
      method: 'POST',
      url: '/api/v1/organizations/current/branches',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { companyId: companyBId, code: 'BR_B', name: 'Branch Beta Div' }
    });
    const branchBId = branchBRes.json().data.branch.id;

    // Separate Org Beta for cross-tenant role attack test
    const orgBetaRes = await app.inject({
      method: 'POST',
      url: '/api/v1/organizations',
      headers: { authorization: `Bearer ${otherOrgOwner.accessToken}` },
      payload: { code: `beta_${suffix}`, name: `Beta Org ${suffix}` }
    });
    const betaOwnerToken = orgBetaRes.json().data.accessToken;
    const betaRoles = await app.inject({
      method: 'GET',
      url: '/api/v1/roles',
      headers: { authorization: `Bearer ${betaOwnerToken}` }
    });
    const betaOwnerRoleId = betaRoles.json().data.roles[0].id;

    // 1. Owner sees seeded roles & SoD policies
    const rolesRes = await app.inject({
      method: 'GET',
      url: '/api/v1/roles',
      headers: { authorization: `Bearer ${ownerToken}` }
    });
    expect(rolesRes.statusCode).toBe(200);
    const roleMap = new Map(rolesRes.json().data.roles.map((r) => [r.code, r]));
    expect(roleMap.has('OWNER')).toBe(true);
    expect(roleMap.has('FINANCE_MANAGER')).toBe(true);
    expect(roleMap.has('VIEWER')).toBe(true);

    // Add clerk, subAdmin, checker as active members (initially zero roles)
    for (const memberId of [clerk.userId, subAdmin.userId, checker.userId]) {
      await app.inject({
        method: 'POST',
        url: '/api/v1/organizations/current/members',
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: { userId: memberId, status: MEMBERSHIP_STATUSES.ACTIVE, isOwner: false }
      });
    }

    // 2. Default-deny: clerk with zero roles gets 403 on ALL protected routes (even knowing IDs)
    assertErrorContract(
      await app.inject({
        method: 'GET',
        url: '/api/v1/organizations/current/companies',
        headers: { authorization: `Bearer ${clerk.accessToken}`, 'x-organization-id': orgAlphaId }
      }),
      403,
      ERROR_CODES.FORBIDDEN
    );

    assertErrorContract(
      await app.inject({
        method: 'GET',
        url: '/api/v1/roles',
        headers: { authorization: `Bearer ${clerk.accessToken}`, 'x-organization-id': orgAlphaId }
      }),
      403,
      ERROR_CODES.FORBIDDEN
    );

    // 3. ABAC Scope Isolation: Branch & Company scoping
    const companyScopedRoleRes = await app.inject({
      method: 'POST',
      url: '/api/v1/roles',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        code: 'DIVISION_MGR',
        name: 'Division Manager',
        parentRoleId: roleMap.get('VIEWER').id,
        grants: [
          { code: PERMISSIONS.ORGANIZATION_BRANCHES_MANAGE, effect: PERMISSION_EFFECTS.ALLOW },
          { code: PERMISSIONS.INVENTORY_STOCK_VIEW, effect: PERMISSION_EFFECTS.DENY }
        ]
      }
    });
    expect(companyScopedRoleRes.statusCode).toBe(201);
    const divisionMgrRoleId = companyScopedRoleRes.json().data.role.id;

    // Assign DIVISION_MGR to clerk scoped ONLY to companyAId
    const assignClerkRes = await app.inject({
      method: 'POST',
      url: `/api/v1/users/${clerk.userId}/roles`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        roleId: divisionMgrRoleId,
        scopeType: PERMISSION_SCOPES.COMPANY,
        scopeId: companyAId
      }
    });
    expect(assignClerkRes.statusCode).toBe(201);
    const clerkAssignmentId = assignClerkRes.json().data.assignment.id;

    // Clerk CAN view companyAId, gets 403 on companyBId
    const compAOk = await app.inject({
      method: 'GET',
      url: `/api/v1/organizations/current/companies/${companyAId}`,
      headers: { authorization: `Bearer ${clerk.accessToken}`, 'x-organization-id': orgAlphaId }
    });
    expect(compAOk.statusCode).toBe(200);

    assertErrorContract(
      await app.inject({
        method: 'GET',
        url: `/api/v1/organizations/current/companies/${companyBId}`,
        headers: { authorization: `Bearer ${clerk.accessToken}`, 'x-organization-id': orgAlphaId }
      }),
      403,
      ERROR_CODES.FORBIDDEN
    );

    // Clerk CAN create a branch inside companyAId, gets 403 creating branch in companyBId
    const createBrA = await app.inject({
      method: 'POST',
      url: '/api/v1/organizations/current/branches',
      headers: { authorization: `Bearer ${clerk.accessToken}`, 'x-organization-id': orgAlphaId },
      payload: { companyId: companyAId, code: 'BR_A2', name: 'Branch Alpha 2' }
    });
    expect(createBrA.statusCode).toBe(201);

    assertErrorContract(
      await app.inject({
        method: 'POST',
        url: '/api/v1/organizations/current/branches',
        headers: { authorization: `Bearer ${clerk.accessToken}`, 'x-organization-id': orgAlphaId },
        payload: { companyId: companyBId, code: 'BR_B_HIJACK', name: 'Blocked Cross Company' }
      }),
      403,
      ERROR_CODES.FORBIDDEN
    );

    // Explicit DENY check overrides inherited VIEWER permission (`inventory.stock.view`)
    const clerkPreview = await app.inject({
      method: 'GET',
      url: `/api/v1/users/${clerk.userId}/effective-permissions`,
      headers: { authorization: `Bearer ${ownerToken}` }
    });
    expect(clerkPreview.statusCode).toBe(200);
    expect(clerkPreview.json().data.permissions).toContain(
      PERMISSIONS.ORGANIZATION_BRANCHES_MANAGE
    );
    expect(clerkPreview.json().data.permissions).not.toContain(PERMISSIONS.INVENTORY_STOCK_VIEW);
    expect(clerkPreview.json().data.deniedPermissions).toContain(PERMISSIONS.INVENTORY_STOCK_VIEW);

    // 4. Real-Time Revocation + Cache Invalidation: revoke clerk's assignment -> immediate 403
    const revokeRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/users/${clerk.userId}/roles/${clerkAssignmentId}`,
      headers: { authorization: `Bearer ${ownerToken}` }
    });
    expect(revokeRes.statusCode).toBe(200);

    assertErrorContract(
      await app.inject({
        method: 'GET',
        url: `/api/v1/organizations/current/companies/${companyAId}`,
        headers: { authorization: `Bearer ${clerk.accessToken}`, 'x-organization-id': orgAlphaId }
      }),
      403,
      ERROR_CODES.FORBIDDEN
    );

    // Assign clerk branch-scoped VIEWER strictly to branchAId -> allowed on branchAId, 403 on branchBId
    await app.inject({
      method: 'POST',
      url: `/api/v1/users/${clerk.userId}/roles`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        roleId: roleMap.get('VIEWER').id,
        scopeType: PERMISSION_SCOPES.BRANCH,
        scopeId: branchAId
      }
    });
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/organizations/current/branches/${branchAId}`,
          headers: { authorization: `Bearer ${clerk.accessToken}`, 'x-organization-id': orgAlphaId }
        })
      ).statusCode
    ).toBe(200);
    assertErrorContract(
      await app.inject({
        method: 'GET',
        url: `/api/v1/organizations/current/branches/${branchBId}`,
        headers: { authorization: `Bearer ${clerk.accessToken}`, 'x-organization-id': orgAlphaId }
      }),
      403,
      ERROR_CODES.FORBIDDEN
    );

    // 5. Anti-Privilege-Escalation & Cross-Tenant Role Protection
    const subAdminRole = await app.inject({
      method: 'POST',
      url: '/api/v1/roles',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        code: 'USER_ADMIN',
        name: 'User Administrator',
        grants: [
          { code: PERMISSIONS.USERS_ROLES_VIEW, effect: PERMISSION_EFFECTS.ALLOW },
          { code: PERMISSIONS.USERS_ROLES_MANAGE, effect: PERMISSION_EFFECTS.ALLOW },
          { code: PERMISSIONS.USERS_ROLES_ASSIGN, effect: PERMISSION_EFFECTS.ALLOW }
        ]
      }
    });
    await app.inject({
      method: 'POST',
      url: `/api/v1/users/${subAdmin.userId}/roles`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        roleId: subAdminRole.json().data.role.id,
        scopeType: PERMISSION_SCOPES.ORGANIZATION
      }
    });

    // SubAdmin tries to create a role containing `finance.journal.post` (which they lack) -> 403
    assertErrorContract(
      await app.inject({
        method: 'POST',
        url: '/api/v1/roles',
        headers: {
          authorization: `Bearer ${subAdmin.accessToken}`,
          'x-organization-id': orgAlphaId
        },
        payload: {
          code: 'ESCALATED',
          name: 'Escalated',
          grants: [{ code: PERMISSIONS.FINANCE_JOURNAL_POST, effect: PERMISSION_EFFECTS.ALLOW }]
        }
      }),
      403,
      ERROR_CODES.PRIVILEGE_ESCALATION_DENIED
    );

    // SubAdmin tries to assign OWNER or FINANCE_MANAGER to themselves -> 403
    assertErrorContract(
      await app.inject({
        method: 'POST',
        url: `/api/v1/users/${subAdmin.userId}/roles`,
        headers: {
          authorization: `Bearer ${subAdmin.accessToken}`,
          'x-organization-id': orgAlphaId
        },
        payload: { roleId: roleMap.get('OWNER').id, scopeType: PERMISSION_SCOPES.ORGANIZATION }
      }),
      403,
      ERROR_CODES.PRIVILEGE_ESCALATION_DENIED
    );

    // Cross-tenant role assignment blocked (Beta role cannot be assigned in Alpha)
    assertErrorContract(
      await app.inject({
        method: 'POST',
        url: `/api/v1/users/${clerk.userId}/roles`,
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: { roleId: betaOwnerRoleId, scopeType: PERMISSION_SCOPES.ORGANIZATION }
      }),
      404,
      ERROR_CODES.NOT_FOUND
    );

    // Disabling custom role OWNER is rejected cleanly (422)
    assertErrorContract(
      await app.inject({
        method: 'POST',
        url: `/api/v1/roles/${roleMap.get('OWNER').id}/disable`,
        headers: { authorization: `Bearer ${ownerToken}` }
      }),
      422,
      ERROR_CODES.BUSINESS_RULE_VIOLATION
    );

    // 6. Maker-Checker & Segregation of Duties Enforcement on Real Routes & /authorization/check
    for (const userObj of [owner, checker]) {
      if (userObj.userId !== owner.userId) {
        await app.inject({
          method: 'POST',
          url: `/api/v1/users/${userObj.userId}/roles`,
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: {
            roleId: roleMap.get('FINANCE_MANAGER').id,
            scopeType: PERMISSION_SCOPES.ORGANIZATION
          }
        });
      }
    }

    const draftJournal = await app.inject({
      method: 'POST',
      url: '/api/v1/test-journals',
      headers: { authorization: `Bearer ${ownerToken}` }
    });
    expect(draftJournal.statusCode).toBe(201);
    const journalId = draftJournal.json().data.id;

    // Self-approval by creator (owner) MUST fail with 403 SOD_VIOLATION
    assertErrorContract(
      await app.inject({
        method: 'POST',
        url: `/api/v1/test-journals/${journalId}/approve`,
        headers: { authorization: `Bearer ${ownerToken}` }
      }),
      403,
      ERROR_CODES.SOD_VIOLATION
    );

    // Independent checker (holding FINANCE_MANAGER) approves cleanly -> 200
    const approved = await app.inject({
      method: 'POST',
      url: `/api/v1/test-journals/${journalId}/approve`,
      headers: { authorization: `Bearer ${checker.accessToken}`, 'x-organization-id': orgAlphaId }
    });
    expect(approved.statusCode).toBe(200);
    expect(approved.json().data.status).toBe('APPROVED');

    // Preview diagnostic endpoint also flags SoD violation cleanly
    const checkSod = await app.inject({
      method: 'POST',
      url: '/api/v1/authorization/check',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        permissionCode: PERMISSIONS.FINANCE_JOURNAL_APPROVE,
        recordContext: { createdByUserId: owner.userId }
      }
    });
    expect(checkSod.statusCode).toBe(200);
    expect(checkSod.json().data.allowed).toBe(false);
    expect(checkSod.json().data.code).toBe(ERROR_CODES.SOD_VIOLATION);

    await app.close();
  });
});
