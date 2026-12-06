'use strict';

const crypto = require('crypto');
const { createServerApp } = require('../../../server/src/app');
const { loadServerConfig } = require('../../../server/src/config/environment');
const { createDbPool, closeDbPool, withTransaction } = require('../../../server/src/database');
const { migrateUp } = require('../../../database/migrator');
const { PERMISSIONS, PERMISSION_SCOPES } = require('../../../shared');
const { TenantCache } = require('../../../server/src/tenancy');

describe('Phase 18 Live PostgreSQL Notifications, Permission Filtering, Dedup, Retries, Outbox & RLS', () => {
  let pool;
  let testConfig;
  const createdUserIds = [];

  beforeAll(async () => {
    const envConfig = loadServerConfig();
    testConfig = loadServerConfig({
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
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@notif.test`;
    const password = 'Notify#2026!';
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

  it('enforces permission-aware recipient filtering, masked external payloads, cooldown deduplication, retries/dead-letter, outbox alerts & RLS', async () => {
    const tokens = [];
    const tenantCache = new TenantCache();
    let emailMode = 'TRANSIENT_FAIL';
    const sentEmails = [];

    const mockEmailProvider = {
      name: 'smtp_mock',
      isConfigured: () => true,
      async send(payload) {
        if (emailMode === 'TRANSIENT_FAIL') {
          throw new Error('Temporary SMTP gateway timeout');
        }
        if (emailMode === 'PERMANENT_FAIL') {
          const err = new Error('Permanent mailbox bounce');
          err.permanent = true;
          throw err;
        }
        sentEmails.push(payload);
        return { status: 'SENT', provider: 'smtp_mock', providerMessageId: `em_${Date.now()}` };
      }
    };

    const app = createServerApp({
      config: testConfig,
      logger: false,
      dbPool: pool,
      tenantCache,
      rateLimit: false,
      notificationProviders: { EMAIL: mockEmailProvider },
      onAuthTokenIssued: (ev) => tokens.push(ev)
    });

    const ownerA = await registerVerifyLogin(app, tokens, 'ntfOwnerA');
    const financeA = await registerVerifyLogin(app, tokens, 'ntfFinanceA');
    const viewerA = await registerVerifyLogin(app, tokens, 'ntfViewerA');
    const ownerB = await registerVerifyLogin(app, tokens, 'ntfOwnerB');

    const orgARes = await app.inject({
      method: 'POST',
      url: '/api/v1/organizations',
      headers: { authorization: `Bearer ${ownerA.accessToken}` },
      payload: {
        code: `ntf_org_a_${crypto.randomUUID().slice(0, 6)}`,
        name: 'Notification Org A',
        defaultCurrency: 'USD'
      }
    });
    const orgAId = orgARes.json().data.organization.id;

    const orgBRes = await app.inject({
      method: 'POST',
      url: '/api/v1/organizations',
      headers: { authorization: `Bearer ${ownerB.accessToken}` },
      payload: {
        code: `ntf_org_b_${crypto.randomUUID().slice(0, 6)}`,
        name: 'Notification Org B',
        defaultCurrency: 'USD'
      }
    });
    const orgBId = orgBRes.json().data.organization.id;

    await assignOrgRole(app, ownerA.accessToken, orgAId, financeA.userId, 'FINANCE_MANAGER');
    await assignOrgRole(app, ownerA.accessToken, orgAId, viewerA.userId, 'VIEWER');

    // 1. Permission-aware recipient filtering + High sensitivity external masking + Transient email retry + Unconfigured SMS
    const costEntityId = crypto.randomUUID();
    const dispRes = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications/dispatch',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        eventType: 'products.cost_changed',
        category: 'FINANCE',
        severity: 'WARNING',
        priority: 'HIGH',
        entityType: 'PRODUCT',
        entityId: costEntityId,
        title: 'Product Standard Cost Adjusted',
        summary: 'Product Alpha unit cost adjusted to $985.50 USD',
        actionUrl: '/master-data/products',
        requiredPermission: PERMISSIONS.PRODUCTS_COST_VIEW,
        sensitivityLevel: 'HIGH',
        channels: ['IN_APP', 'EMAIL', 'SMS'],
        recipientUserIds: [financeA.userId, viewerA.userId],
        cooldownSeconds: 300
      }
    });
    expect(dispRes.statusCode).toBe(201);
    expect(dispRes.json().data.recipientCount).toBe(1);
    expect(dispRes.json().data.excludedUnauthorizedCount).toBe(1);
    const deliveries1 = dispRes.json().data.deliveries;
    expect(deliveries1.find((d) => d.channel === 'IN_APP').status).toBe('DELIVERED');
    expect(deliveries1.find((d) => d.channel === 'EMAIL').status).toBe('FAILED');
    expect(deliveries1.find((d) => d.channel === 'SMS').status).toBe('SKIPPED_UNCONFIGURED');

    // ViewerA has zero access to cost-restricted notifications -> inbox count MUST stay 0!
    const viewerInbox = await app.inject({
      method: 'GET',
      url: '/api/v1/notifications',
      headers: { authorization: `Bearer ${viewerA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect(viewerInbox.statusCode).toBe(200);
    expect(viewerInbox.json().data.unreadCount).toBe(0);

    // 2. Cooldown deduplication prevents second identical notification inside cooldown window
    const dupDisp = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications/dispatch',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        eventType: 'products.cost_changed',
        category: 'FINANCE',
        entityType: 'PRODUCT',
        entityId: costEntityId,
        title: 'Product Standard Cost Adjusted',
        summary: 'Product Alpha unit cost adjusted to $985.50 USD',
        channels: ['IN_APP'],
        recipientUserIds: [financeA.userId],
        cooldownSeconds: 300
      }
    });
    expect(dupDisp.statusCode).toBe(201);
    expect(dupDisp.json().data.deduplicated).toBe(true);

    // 3. Recover failed transient EMAIL via scheduled retry sweep & confirm HIGH sensitivity masked external body
    emailMode = 'OK';
    const retryRes = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications/deliveries/process',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { asOfIso: new Date(Date.now() + 120000).toISOString() }
    });
    expect(retryRes.statusCode).toBe(200);
    expect(retryRes.json().data.processedCount).toBe(1);
    expect(retryRes.json().data.deliveries[0].status).toBe('SENT');
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0].summary).not.toContain('985.50');

    // 4. Permanent EMAIL failure transitions straight to DEAD_LETTER & exposes failure visibility + manual retry
    emailMode = 'PERMANENT_FAIL';
    const permRes = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications/dispatch',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        eventType: 'system.bounce_test',
        category: 'SYSTEM',
        title: 'Bounce Test Alert',
        summary: 'Testing dead-letter queue visibility',
        channels: ['IN_APP', 'EMAIL'],
        recipientUserIds: [financeA.userId]
      }
    });
    const deadDelivery = permRes.json().data.deliveries.find((d) => d.channel === 'EMAIL');
    expect(deadDelivery.status).toBe('DEAD_LETTER');

    const failuresRes = await app.inject({
      method: 'GET',
      url: '/api/v1/notifications/deliveries/failures?status=DEAD_LETTER',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect(failuresRes.statusCode).toBe(200);
    expect(failuresRes.json().data.deliveries.some((d) => d.id === deadDelivery.id)).toBe(true);

    emailMode = 'OK';
    const manualRetry = await app.inject({
      method: 'POST',
      url: `/api/v1/notifications/deliveries/${deadDelivery.id}/retry`,
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect(manualRetry.statusCode).toBe(200);
    expect(manualRetry.json().data.delivery.status).toBe('SENT');

    // 5. Preferences opt-out vs Mandatory policy enforcement
    await app.inject({
      method: 'PUT',
      url: '/api/v1/notification-preferences',
      headers: { authorization: `Bearer ${financeA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        category: 'SECURITY',
        channel: 'IN_APP',
        isEnabled: false,
        digestMode: 'IMMEDIATE'
      }
    });
    const mandSecRes = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications/dispatch',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        eventType: 'auth.mfa_disabled',
        category: 'SECURITY',
        severity: 'CRITICAL',
        priority: 'CRITICAL',
        title: 'MFA Disabled on Account',
        summary: 'Security compliance requires immediate alert delivery',
        isMandatory: true,
        channels: ['IN_APP'],
        recipientUserIds: [financeA.userId]
      }
    });
    expect(mandSecRes.json().data.deliveries[0].status).toBe('DELIVERED');

    // 6. Workflow -> Outbox -> Notifications integration
    await app.inject({
      method: 'POST',
      url: '/api/v1/workflows/definitions',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        workflowKey: 'ntf_po_flow',
        name: 'PO Notification Workflow',
        entityType: 'PURCHASE_ORDER',
        initialState: 'DRAFT',
        publishImmediately: true,
        states: [
          { key: 'DRAFT', label: 'Draft', category: 'INITIAL' },
          { key: 'PENDING_APPROVAL', label: 'Pending Approval', category: 'APPROVAL' },
          { key: 'APPROVED', label: 'Approved', category: 'TERMINAL_SUCCESS', isTerminal: true },
          { key: 'REJECTED', label: 'Rejected', category: 'TERMINAL_NEGATIVE', isTerminal: true },
          { key: 'RETURNED', label: 'Returned', category: 'RETURNED' }
        ],
        transitions: [
          {
            key: 'submit',
            label: 'Submit',
            fromState: 'DRAFT',
            toState: 'PENDING_APPROVAL',
            requiresApproval: true,
            approvalRuleKey: 'rule1'
          }
        ],
        approvalRules: [
          {
            ruleKey: 'rule1',
            name: 'Finance Signoff',
            approvalMode: 'SINGLE',
            approvedNextState: 'APPROVED',
            rejectedNextState: 'REJECTED',
            returnedNextState: 'RETURNED',
            steps: [
              {
                stepKey: 'fin',
                levelNumber: 1,
                assignmentType: 'ROLE',
                roleCode: 'FINANCE_MANAGER'
              }
            ]
          }
        ]
      }
    });

    await app.inject({
      method: 'POST',
      url: '/api/v1/workflows/instances',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        workflowKey: 'ntf_po_flow',
        entityType: 'PURCHASE_ORDER',
        entityId: crypto.randomUUID(),
        amount: 5000,
        currency: 'USD',
        autoTransitionKey: 'submit'
      }
    });

    const outboxRes = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications/outbox/process',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect(outboxRes.statusCode).toBe(200);
    expect(outboxRes.json().data.outboxProcessedCount).toBeGreaterThanOrEqual(1);
    expect(outboxRes.json().data.notificationsGenerated).toBeGreaterThanOrEqual(1);

    // 7. Recipient Read/MarkAll/Dismiss + User-level & Cross-Tenant FORCE RLS Isolation
    const finInbox = await app.inject({
      method: 'GET',
      url: '/api/v1/notifications',
      headers: { authorization: `Bearer ${financeA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect(finInbox.statusCode).toBe(200);
    const firstRecipientId = finInbox.json().data.notifications[0].recipient_id;

    // Cross-user (viewerA) and cross-tenant (ownerB) CANNOT access financeA's notification ID
    const viewerSteal = await app.inject({
      method: 'GET',
      url: `/api/v1/notifications/${firstRecipientId}`,
      headers: { authorization: `Bearer ${viewerA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect(viewerSteal.statusCode).toBe(404);

    const tenantBSteal = await app.inject({
      method: 'GET',
      url: `/api/v1/notifications/${firstRecipientId}`,
      headers: { authorization: `Bearer ${ownerB.accessToken}`, 'x-organization-id': orgBId }
    });
    expect(tenantBSteal.statusCode).toBe(404);

    const markOne = await app.inject({
      method: 'POST',
      url: `/api/v1/notifications/${firstRecipientId}/read`,
      headers: { authorization: `Bearer ${financeA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect(markOne.statusCode).toBe(200);

    const markAll = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications/read-all',
      headers: { authorization: `Bearer ${financeA.accessToken}`, 'x-organization-id': orgAId },
      payload: {}
    });
    expect(markAll.statusCode).toBe(200);
    expect(markAll.json().data.unreadCount).toBe(0);
  }, 20000);
});
