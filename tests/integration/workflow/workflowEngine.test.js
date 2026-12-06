'use strict';

const crypto = require('crypto');
const { createApiTestApp, assertErrorContract } = require('../../helpers/apiTestHarness');
const { loadServerConfig } = require('../../../server/src/config/environment');
const { createDbPool, closeDbPool, withTransaction } = require('../../../server/src/database');
const { migrateUp } = require('../../../database/migrator');
const { ERROR_CODES, PERMISSION_SCOPES } = require('../../../shared');
const { TenantCache } = require('../../../server/src/tenancy');
const { registerActionHandler } = require('../../../server/src/modules/workflow');

describe('Phase 17 Live PostgreSQL Workflow Engine, Maker-Checker, Versioning, Delegations, Escalations & Non-Bypass Gate', () => {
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
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@workflow.test`;
    const password = 'Workflow#2026!';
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

  async function assignOrgRole(app, ownerToken, orgId, targetUserId, roleCode) {
    await app.inject({
      method: 'POST',
      url: '/api/v1/organizations/current/members',
      headers: { authorization: `Bearer ${ownerToken}`, 'x-organization-id': orgId },
      payload: { userId: targetUserId, status: 'ACTIVE', isOwner: false }
    });
    const rolesRes = await app.inject({
      method: 'GET',
      url: '/api/v1/roles',
      headers: { authorization: `Bearer ${ownerToken}`, 'x-organization-id': orgId }
    });
    const role = rolesRes.json().data.roles.find((r) => r.code === roleCode);
    expect(role).toBeDefined();
    await app.inject({
      method: 'POST',
      url: `/api/v1/users/${targetUserId}/roles`,
      headers: { authorization: `Bearer ${ownerToken}`, 'x-organization-id': orgId },
      payload: { roleId: role.id, scopeType: PERMISSION_SCOPES.ORGANIZATION }
    });
  }

  it('enforces non-bypassable approvals, maker-checker, authority limits, idempotency, running-instance versioning, delegation, escalation & RLS', async () => {
    const tokens = [];
    const tenantCache = new TenantCache();
    const executedActionEvents = [];
    registerActionHandler('RECORD_APPROVED_HOOK', async ({ instance }) => {
      executedActionEvents.push(instance.id);
      return { handled: true };
    });

    const app = createApiTestApp({
      dbPool: pool,
      tenantCache,
      rateLimit: false,
      onAuthTokenIssued: (ev) => tokens.push(ev)
    });

    const ownerA = await registerVerifyLogin(app, tokens, 'wfOwnerA');
    const financeMgrA = await registerVerifyLogin(app, tokens, 'wfFinanceA');
    const directorA = await registerVerifyLogin(app, tokens, 'wfDirectorA');
    const delegateA = await registerVerifyLogin(app, tokens, 'wfDelegateA');
    const ownerB = await registerVerifyLogin(app, tokens, 'wfOwnerB');

    const orgARes = await app.inject({
      method: 'POST',
      url: '/api/v1/organizations',
      headers: { authorization: `Bearer ${ownerA.accessToken}` },
      payload: {
        code: `wf_org_a_${crypto.randomUUID().slice(0, 6)}`,
        name: 'Workflow Org A',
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
        code: `wf_org_b_${crypto.randomUUID().slice(0, 6)}`,
        name: 'Workflow Org B',
        defaultCurrency: 'USD'
      }
    });
    const orgBId = orgBRes.json().data.organization.id;

    await assignOrgRole(app, ownerA.accessToken, orgAId, financeMgrA.userId, 'FINANCE_MANAGER');
    await assignOrgRole(app, ownerA.accessToken, orgAId, directorA.userId, 'ORG_ADMIN');
    await assignOrgRole(app, ownerA.accessToken, orgAId, delegateA.userId, 'FINANCE_MANAGER');

    // Configure authority limit on FINANCE_MANAGER ($50,000 USD max)
    const limitRes = await app.inject({
      method: 'POST',
      url: '/api/v1/workflows/limits',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        subjectType: 'ROLE',
        roleCode: 'FINANCE_MANAGER',
        entityType: 'PURCHASE_ORDER',
        currency: 'USD',
        maxAmount: 50000
      }
    });
    expect(limitRes.statusCode).toBe(201);

    // 1. Define & Publish Workflow v1 (2-step sequential for >= 10,000, with return/resubmit)
    const defRes = await app.inject({
      method: 'POST',
      url: '/api/v1/workflows/definitions',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        workflowKey: 'po_approval_v1',
        name: 'Purchase Order Multi-Level Governance',
        entityType: 'PURCHASE_ORDER',
        initialState: 'DRAFT',
        enforceMakerChecker: true,
        allowDuplicateApprover: false,
        publishImmediately: true,
        states: [
          { key: 'DRAFT', label: 'Draft', category: 'INITIAL', editableByInitiator: true },
          { key: 'PENDING_APPROVAL', label: 'Pending Approval', category: 'APPROVAL' },
          { key: 'APPROVED', label: 'Approved', category: 'TERMINAL_SUCCESS', isTerminal: true },
          { key: 'RETURNED', label: 'Returned', category: 'RETURNED', editableByInitiator: true },
          { key: 'REJECTED', label: 'Rejected', category: 'TERMINAL_NEGATIVE', isTerminal: true }
        ],
        transitions: [
          {
            key: 'submit',
            label: 'Submit Purchase Order',
            fromState: 'DRAFT',
            toState: 'PENDING_APPROVAL',
            requiresApproval: true,
            approvalRuleKey: 'high_value_po'
          },
          {
            key: 'resubmit',
            label: 'Resubmit Corrected PO',
            fromState: 'RETURNED',
            toState: 'PENDING_APPROVAL',
            requiresApproval: true,
            approvalRuleKey: 'high_value_po'
          }
        ],
        approvalRules: [
          {
            ruleKey: 'high_value_po',
            name: 'Sequential Finance + Director',
            approvalMode: 'SEQUENTIAL',
            minAmount: 1000,
            thresholdCurrency: 'USD',
            approvedNextState: 'APPROVED',
            rejectedNextState: 'REJECTED',
            returnedNextState: 'RETURNED',
            requireCommentOnReject: true,
            steps: [
              {
                stepKey: 'finance_check',
                levelNumber: 1,
                assignmentType: 'ROLE',
                roleCode: 'FINANCE_MANAGER',
                slaHours: 24,
                timeoutAction: 'ESCALATE',
                escalateToRoleCode: 'ORG_ADMIN'
              },
              {
                stepKey: 'director_signoff',
                levelNumber: 2,
                assignmentType: 'ROLE',
                roleCode: 'ORG_ADMIN',
                slaHours: 48,
                timeoutAction: 'ESCALATE',
                escalateToRoleCode: 'OWNER'
              }
            ]
          }
        ]
      }
    });
    expect(defRes.statusCode).toBe(201);
    const definitionId = defRes.json().data.definition.id;

    // 2. Start Workflow Instance #1 under v1
    const po1Id = crypto.randomUUID();
    const startRes = await app.inject({
      method: 'POST',
      url: '/api/v1/workflows/instances',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        workflowKey: 'po_approval_v1',
        entityType: 'PURCHASE_ORDER',
        entityId: po1Id,
        referenceCode: 'PO-2026-1001',
        title: 'Hydraulic Press Equipment',
        amount: 30000,
        currency: 'USD'
      }
    });
    expect(startRes.statusCode).toBe(201);
    const inst1Id = startRes.json().data.instance.id;

    // Direct bypass attempt while DRAFT MUST fail closed (422 WORKFLOW_REQUIRED)
    const gateDraft = await app.inject({
      method: 'POST',
      url: '/api/v1/workflows/gate/verify',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { entityType: 'PURCHASE_ORDER', entityId: po1Id, actionName: 'FINALIZE_PO' }
    });
    expect(gateDraft.statusCode).toBe(422);
    assertErrorContract(gateDraft, 422, ERROR_CODES.WORKFLOW_REQUIRED);

    // Submit PO1 for approval
    const submitRes = await app.inject({
      method: 'POST',
      url: `/api/v1/workflows/instances/${inst1Id}/transition`,
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { transitionKey: 'submit' }
    });
    expect(submitRes.statusCode).toBe(200);
    const reqs1 = submitRes.json().data.approvalRequests;
    expect(reqs1).toHaveLength(2);
    const lvl1Req = reqs1.find((r) => r.level_number === 1);
    const lvl2Req = reqs1.find((r) => r.level_number === 2);
    expect(lvl1Req.status).toBe('PENDING');
    expect(lvl2Req.status).toBe('WAITING');

    // Waiting Level 2 cannot be approved out of order
    const earlyLvl2 = await app.inject({
      method: 'POST',
      url: `/api/v1/workflows/approvals/${lvl2Req.id}/decide`,
      headers: { authorization: `Bearer ${directorA.accessToken}`, 'x-organization-id': orgAId },
      payload: { decision: 'APPROVE' }
    });
    expect(earlyLvl2.statusCode).toBe(422);

    // Role isolation: ownerA does not hold FINANCE_MANAGER role so cannot act on lvl1Req assigned to FINANCE_MANAGER (403 FORBIDDEN)
    const unassignedApprove = await app.inject({
      method: 'POST',
      url: `/api/v1/workflows/approvals/${lvl1Req.id}/decide`,
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { decision: 'APPROVE' }
    });
    expect(unassignedApprove.statusCode).toBe(403);
    assertErrorContract(unassignedApprove, 403, ERROR_CODES.FORBIDDEN);

    // Maker-Checker (SOD_VIOLATION): even when initiator holds the assigned approver role (financeMgrA -> FINANCE_MANAGER),
    // they MUST NOT be able to self-approve their own initiated workflow!
    const selfFlowRes = await app.inject({
      method: 'POST',
      url: '/api/v1/workflows/instances',
      headers: { authorization: `Bearer ${financeMgrA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        workflowKey: 'po_approval_v1',
        entityType: 'PURCHASE_ORDER',
        entityId: crypto.randomUUID(),
        amount: 2000,
        currency: 'USD',
        autoTransitionKey: 'submit'
      }
    });
    expect(selfFlowRes.statusCode).toBe(201);
    const selfReqId = selfFlowRes.json().data.approvalRequests[0].id;
    const selfApprove = await app.inject({
      method: 'POST',
      url: `/api/v1/workflows/approvals/${selfReqId}/decide`,
      headers: { authorization: `Bearer ${financeMgrA.accessToken}`, 'x-organization-id': orgAId },
      payload: { decision: 'APPROVE' }
    });
    expect(selfApprove.statusCode).toBe(403);
    assertErrorContract(selfApprove, 403, ERROR_CODES.SOD_VIOLATION);

    // Return without reason must fail (422), Return with reason succeeds -> Cycle 2 resubmit
    const returnNoReason = await app.inject({
      method: 'POST',
      url: `/api/v1/workflows/approvals/${lvl1Req.id}/decide`,
      headers: { authorization: `Bearer ${financeMgrA.accessToken}`, 'x-organization-id': orgAId },
      payload: { decision: 'RETURN' }
    });
    expect(returnNoReason.statusCode).toBe(422);

    const returnOk = await app.inject({
      method: 'POST',
      url: `/api/v1/workflows/approvals/${lvl1Req.id}/decide`,
      headers: { authorization: `Bearer ${financeMgrA.accessToken}`, 'x-organization-id': orgAId },
      payload: { decision: 'RETURN', reason: 'Attach vendor quotation' }
    });
    expect(returnOk.statusCode).toBe(200);
    expect(returnOk.json().data.instance.status).toBe('RETURNED');

    // Create & Publish v2 while PO1 is still in progress! PO1 stays pinned to v1.
    const ver2Res = await app.inject({
      method: 'POST',
      url: `/api/v1/workflows/definitions/${definitionId}/versions`,
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        initialState: 'DRAFT',
        publishImmediately: true,
        changeNote: 'v2 adds direct action hook on resubmit',
        states: [
          { key: 'DRAFT', label: 'Draft', category: 'INITIAL' },
          { key: 'PENDING_APPROVAL', label: 'Pending Approval', category: 'APPROVAL' },
          { key: 'APPROVED', label: 'Approved', category: 'TERMINAL_SUCCESS', isTerminal: true },
          { key: 'RETURNED', label: 'Returned', category: 'RETURNED' },
          { key: 'REJECTED', label: 'Rejected', category: 'TERMINAL_NEGATIVE', isTerminal: true }
        ],
        transitions: [
          {
            key: 'submit',
            label: 'Submit PO v2',
            fromState: 'DRAFT',
            toState: 'PENDING_APPROVAL',
            requiresApproval: true,
            approvalRuleKey: 'v2_single',
            emitActions: [{ actionType: 'RECORD_APPROVED_HOOK', targetModule: 'procurement' }]
          }
        ],
        approvalRules: [
          {
            ruleKey: 'v2_single',
            name: 'Director Only v2',
            approvalMode: 'SINGLE',
            approvedNextState: 'APPROVED',
            rejectedNextState: 'REJECTED',
            returnedNextState: 'RETURNED',
            steps: [
              {
                stepKey: 'director_v2',
                levelNumber: 1,
                assignmentType: 'ROLE',
                roleCode: 'ORG_ADMIN'
              }
            ]
          }
        ]
      }
    });
    expect(ver2Res.statusCode).toBe(201);
    expect(ver2Res.json().data.version.version_number).toBe(2);

    // PO1 resubmits cleanly under its pinned v1 rules
    const resubmitRes = await app.inject({
      method: 'POST',
      url: `/api/v1/workflows/instances/${inst1Id}/transition`,
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { transitionKey: 'resubmit' }
    });
    expect(resubmitRes.statusCode).toBe(200);
    expect(resubmitRes.json().data.instance.version_number).toBe(1);
    expect(resubmitRes.json().data.instance.cycle_number).toBe(2);
    const cycle2Lvl1 = resubmitRes.json().data.approvalRequests.find((r) => r.level_number === 1);
    const cycle2Lvl2 = resubmitRes.json().data.approvalRequests.find((r) => r.level_number === 2);

    // Finance Manager approves Level 1 with Idempotency-Key & replays identically
    const idempKey = `approve-po1-lvl1-${crypto.randomUUID()}`;
    const app1 = await app.inject({
      method: 'POST',
      url: `/api/v1/workflows/approvals/${cycle2Lvl1.id}/decide`,
      headers: {
        authorization: `Bearer ${financeMgrA.accessToken}`,
        'x-organization-id': orgAId,
        'idempotency-key': idempKey
      },
      payload: { decision: 'APPROVE', comment: 'Within $50k budget' }
    });
    expect(app1.statusCode).toBe(200);
    expect(app1.json().data.cycleOutcome).toBe('IN_PROGRESS');

    const replay1 = await app.inject({
      method: 'POST',
      url: `/api/v1/workflows/approvals/${cycle2Lvl1.id}/decide`,
      headers: {
        authorization: `Bearer ${financeMgrA.accessToken}`,
        'x-organization-id': orgAId,
        'idempotency-key': idempKey
      },
      payload: { decision: 'APPROVE', comment: 'Within $50k budget' }
    });
    expect(replay1.statusCode).toBe(200);
    expect(replay1.json().data.idempotentReplay).toBe(true);

    // Director approves Level 2 -> PO1 completes & Action Gate passes!
    const app2 = await app.inject({
      method: 'POST',
      url: `/api/v1/workflows/approvals/${cycle2Lvl2.id}/decide`,
      headers: { authorization: `Bearer ${directorA.accessToken}`, 'x-organization-id': orgAId },
      payload: { decision: 'APPROVE', reason: 'Final executive sign-off' }
    });
    expect(app2.statusCode).toBe(200);
    expect(app2.json().data.cycleOutcome).toBe('APPROVED');
    expect(app2.json().data.instance.status).toBe('COMPLETED');

    const gatePass = await app.inject({
      method: 'POST',
      url: '/api/v1/workflows/gate/verify',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { entityType: 'PURCHASE_ORDER', entityId: po1Id, actionName: 'FINALIZE_PO' }
    });
    expect(gatePass.statusCode).toBe(200);
    expect(gatePass.json().data.authorized).toBe(true);

    // 3. New PO2 picks up v2 automatically + executes registered action hook
    const po2Id = crypto.randomUUID();
    const start2 = await app.inject({
      method: 'POST',
      url: '/api/v1/workflows/instances',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        workflowKey: 'po_approval_v1',
        entityType: 'PURCHASE_ORDER',
        entityId: po2Id,
        amount: 60000,
        currency: 'USD',
        autoTransitionKey: 'submit'
      }
    });
    expect(start2.statusCode).toBe(201);
    const inst2Id = start2.json().data.instance.id;
    expect(start2.json().data.instance.version_number).toBe(2);
    expect(executedActionEvents).toContain(inst2Id);

    // Finance Manager holds role, try to exceed $50k limit on direct high-value check via delegation -> 403
    const po2ReqId = start2.json().data.approvalRequests[0].id;

    // 4. Time-bounded Delegation & SLA Escalation check
    const delRes = await app.inject({
      method: 'POST',
      url: '/api/v1/workflows/delegations',
      headers: { authorization: `Bearer ${directorA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        delegateUserId: financeMgrA.userId,
        scopeType: 'ORGANIZATION',
        entityTypes: ['PURCHASE_ORDER'],
        maxAmount: 100000,
        startsAt: new Date(Date.now() - 60000).toISOString(),
        endsAt: new Date(Date.now() + 3600000).toISOString(),
        reason: 'Annual leave delegation'
      }
    });
    expect(delRes.statusCode).toBe(201);

    // Finance Manager has a $50,000 role limit on PURCHASE_ORDER -> PO2 ($60,000) still blocked by authority limit!
    const exceedCap = await app.inject({
      method: 'POST',
      url: `/api/v1/workflows/approvals/${po2ReqId}/decide`,
      headers: { authorization: `Bearer ${financeMgrA.accessToken}`, 'x-organization-id': orgAId },
      payload: { decision: 'APPROVE' }
    });
    expect(exceedCap.statusCode).toBe(403);

    // Explicitly migrate running PO2 from v2 back/forward or test explicit admin migration (v1 -> v2) on PO3
    const po3Id = crypto.randomUUID();
    const inst3Start = await app.inject({
      method: 'POST',
      url: '/api/v1/workflows/instances',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        workflowKey: 'po_approval_v1',
        entityType: 'PURCHASE_ORDER',
        entityId: po3Id,
        amount: 20000,
        currency: 'USD',
        autoTransitionKey: 'submit'
      }
    });
    expect(inst3Start.statusCode).toBe(201);
    const po3ReqId = inst3Start.json().data.approvalRequests[0].id;

    // Direct request delegation to delegateA -> delegateA approves within limit cleanly
    const directDelegateRes = await app.inject({
      method: 'POST',
      url: `/api/v1/workflows/approvals/${po3ReqId}/delegate`,
      headers: { authorization: `Bearer ${directorA.accessToken}`, 'x-organization-id': orgAId },
      payload: { delegateUserId: delegateA.userId, reason: 'Covering evening shift sign-off' }
    });
    expect(directDelegateRes.statusCode).toBe(200);

    const delegateDecideRes = await app.inject({
      method: 'POST',
      url: `/api/v1/workflows/approvals/${po3ReqId}/decide`,
      headers: { authorization: `Bearer ${delegateA.accessToken}`, 'x-organization-id': orgAId },
      payload: { decision: 'APPROVE', comment: 'Approved under delegation' }
    });
    expect(delegateDecideRes.statusCode).toBe(200);
    expect(delegateDecideRes.json().data.instance.status).toBe('COMPLETED');

    // Explicit admin version migration check on an in-progress instance (v1 -> v2)
    const ver1Id = defRes.json().data.version.id;
    const ver2Id = ver2Res.json().data.version.id;
    await app.inject({
      method: 'POST',
      url: `/api/v1/workflows/definitions/${definitionId}/versions/${ver1Id}/publish`,
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId }
    });
    const po4Start = await app.inject({
      method: 'POST',
      url: '/api/v1/workflows/instances',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        workflowKey: 'po_approval_v1',
        entityType: 'PURCHASE_ORDER',
        entityId: crypto.randomUUID(),
        amount: 15000,
        currency: 'USD'
      }
    });
    const po4InstId = po4Start.json().data.instance.id;
    expect(po4Start.json().data.instance.version_number).toBe(1);

    await app.inject({
      method: 'POST',
      url: `/api/v1/workflows/definitions/${definitionId}/versions/${ver2Id}/publish`,
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId }
    });
    const migrateRes = await app.inject({
      method: 'POST',
      url: `/api/v1/workflows/instances/${po4InstId}/migrate`,
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        targetVersionId: ver2Id,
        targetState: 'DRAFT',
        reason: 'Upgrading active draft to v2'
      }
    });
    expect(migrateRes.statusCode).toBe(200);
    expect(migrateRes.json().data.instance.version_number).toBe(2);

    // Process overdue escalation sweep cleanly with synthetic future asOfIso
    const escRes = await app.inject({
      method: 'POST',
      url: '/api/v1/workflows/escalations/process',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { asOfIso: new Date(Date.now() + 100 * 3600 * 1000).toISOString() }
    });
    expect(escRes.statusCode).toBe(200);
    expect(escRes.json().data.processedCount).toBeGreaterThanOrEqual(1);

    // Verify complete immutable history events & cross-tenant FORCE RLS isolation (Tenant B sees 404)
    const detailA = await app.inject({
      method: 'GET',
      url: `/api/v1/workflows/instances/${inst1Id}`,
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect(detailA.statusCode).toBe(200);
    expect(detailA.json().data.historyEvents.length).toBeGreaterThanOrEqual(6);

    const crossTenantB = await app.inject({
      method: 'GET',
      url: `/api/v1/workflows/instances/${inst1Id}`,
      headers: { authorization: `Bearer ${ownerB.accessToken}`, 'x-organization-id': orgBId }
    });
    expect(crossTenantB.statusCode).toBe(404);
  }, 20000);
});
