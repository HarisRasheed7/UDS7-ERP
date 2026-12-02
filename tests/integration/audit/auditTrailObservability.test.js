'use strict';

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
const { ERROR_CODES, AUDIT_OUTCOMES, PERMISSIONS } = require('../../../shared');
const { TenantCache } = require('../../../server/src/tenancy');
const { recordAuditEvent } = require('../../../server/src/audit');

describe('Phase 12 Live PostgreSQL Audit Immutability, Redaction, RLS & Error Sanitization', () => {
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
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@audit.test`;
    const password = 'AuditStrong#2026';
    const reg = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email, password, fullName: `${prefix} Auditor` }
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

  it('enforces audit immutability, sensitive-field redaction, RBAC, tenant RLS isolation, CSV export auditing, and safe 5xx responses', async () => {
    const tokens = [];
    const tenantCache = new TenantCache();

    const app = createApiTestApp({
      dbPool: pool,
      tenantCache,
      rateLimit: false,
      onAuthTokenIssued: (ev) => tokens.push(ev),
      registerV1Routes(v1) {
        v1.get('/test-internal-fault', async () => {
          throw new Error(
            'Simulated failure postgres://dbadmin:SuperSecretDbPass@127.0.0.1:5432/erp_prod'
          );
        });
      }
    });

    try {
      const ownerA = await registerAndLogin(app, tokens, 'ownera');
      const ownerB = await registerAndLogin(app, tokens, 'ownerb');
      const viewerUser = await registerAndLogin(app, tokens, 'viewer');

      // 1. Provision Org A & Org B (automatically writes redacted correlated audit logs)
      const orgARes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: {
          authorization: `Bearer ${ownerA.accessToken}`,
          'x-correlation-id': 'corr-phase12-org-a'
        },
        payload: {
          code: `aud-a-${crypto.randomUUID().slice(0, 6)}`,
          name: 'Audit Alpha Corp'
        }
      });
      expect(orgARes.statusCode).toBe(201);
      const orgAId = orgARes.json().data.organization.id;

      const switchARes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/switch-organization',
        headers: { authorization: `Bearer ${ownerA.accessToken}` },
        payload: { organizationId: orgAId }
      });
      const tokenA = switchARes.json().data.accessToken;

      const orgBRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${ownerB.accessToken}` },
        payload: {
          code: `aud-b-${crypto.randomUUID().slice(0, 6)}`,
          name: 'Audit Beta Corp'
        }
      });
      const orgBId = orgBRes.json().data.organization.id;
      const switchBRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/switch-organization',
        headers: { authorization: `Bearer ${ownerB.accessToken}` },
        payload: { organizationId: orgBId }
      });
      const tokenB = switchBRes.json().data.accessToken;

      // 2. Write a custom audit entry with embedded sensitive fields & inspect persistence + immutability
      const entityId = crypto.randomUUID();
      const recorded = await withTenantTransaction(pool, { organizationId: orgAId }, (client) =>
        recordAuditEvent(
          client,
          {
            organizationId: orgAId,
            userId: ownerA.userId,
            requestId: 'req-redaction-test',
            correlationId: 'corr-redaction-test'
          },
          {
            action: 'WEBHOOK_SECRET_ROTATED',
            entityType: 'integration_webhook',
            entityId,
            outcome: AUDIT_OUTCOMES.SUCCESS,
            module: 'integrations',
            summary: '=CMD_INJECT Updated with Bearer secretTokenValue99',
            previousState: { apiKey: 'old-plain-secret', endpoint: 'https://hooks.acme.test' },
            newState: {
              apiKey: 'new-plain-secret',
              password: 'rawPassword!',
              endpoint: 'https://hooks.acme.test/v2'
            },
            ipAddress: '10.10.1.44'
          }
        )
      );

      expect(recorded.previousState.apiKey).toBe('[REDACTED]');
      expect(recorded.newState.apiKey).toBe('[REDACTED]');
      expect(recorded.newState.password).toBe('[REDACTED]');
      expect(recorded.summary).toContain('Bearer [REDACTED]');

      // 3. Prove database trigger prevents UPDATE and DELETE on immutable audit_logs
      await expect(
        withTransaction(pool, (client) =>
          client.query("UPDATE audit_logs SET action = 'TAMPERED' WHERE id = $1", [recorded.id])
        )
      ).rejects.toThrow(/IMMUTABLE_RECORD/);

      await expect(
        withTransaction(pool, (client) =>
          client.query('DELETE FROM audit_logs WHERE id = $1', [recorded.id])
        )
      ).rejects.toThrow(/IMMUTABLE_RECORD/);

      // 4. Add viewerUser to Org A with VIEWER role (lacks audit.logs.view & audit.logs.export)
      const addMemberRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations/current/members',
        headers: {
          authorization: `Bearer ${tokenA}`,
          'x-organization-id': orgAId
        },
        payload: { userId: viewerUser.userId, status: 'ACTIVE', isOwner: false }
      });
      expect(addMemberRes.statusCode).toBe(201);

      const rolesRes = await app.inject({
        method: 'GET',
        url: '/api/v1/roles',
        headers: { authorization: `Bearer ${tokenA}`, 'x-organization-id': orgAId }
      });
      const viewerRole = rolesRes.json().data.roles.find((r) => r.code === 'VIEWER');

      await app.inject({
        method: 'POST',
        url: `/api/v1/users/${viewerUser.userId}/roles`,
        headers: { authorization: `Bearer ${tokenA}`, 'x-organization-id': orgAId },
        payload: { roleId: viewerRole.id, scopeType: 'ORGANIZATION' }
      });

      const viewerSwitch = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/switch-organization',
        headers: { authorization: `Bearer ${viewerUser.accessToken}` },
        payload: { organizationId: orgAId }
      });
      const viewerTokenA = viewerSwitch.json().data.accessToken;

      const deniedRead = await app.inject({
        method: 'GET',
        url: '/api/v1/audit-logs',
        headers: { authorization: `Bearer ${viewerTokenA}`, 'x-organization-id': orgAId }
      });
      assertErrorContract(deniedRead, 403, ERROR_CODES.FORBIDDEN);

      const deniedExport = await app.inject({
        method: 'GET',
        url: '/api/v1/audit-logs/export?format=csv',
        headers: { authorization: `Bearer ${viewerTokenA}`, 'x-organization-id': orgAId }
      });
      assertErrorContract(deniedExport, 403, ERROR_CODES.FORBIDDEN);

      // 5. Cross-tenant isolation: Org B owner cannot see Org A's correlated webhook event
      const orgBLogsRes = await app.inject({
        method: 'GET',
        url: '/api/v1/audit-logs?action=WEBHOOK_SECRET_ROTATED',
        headers: { authorization: `Bearer ${tokenB}`, 'x-organization-id': orgBId }
      });
      expect(orgBLogsRes.statusCode).toBe(200);
      expect(orgBLogsRes.json().data.auditLogs).toHaveLength(0);

      // 6. Org A Owner queries correlated logs, exports CSV safely, and updates IP redaction retention
      const orgALogsRes = await app.inject({
        method: 'GET',
        url: '/api/v1/audit-logs?correlationId=corr-redaction-test',
        headers: { authorization: `Bearer ${tokenA}`, 'x-organization-id': orgAId }
      });
      expect(orgALogsRes.statusCode).toBe(200);
      expect(orgALogsRes.json().data.auditLogs).toHaveLength(1);
      expect(orgALogsRes.json().data.auditLogs[0].ipAddress).toBe('10.10.1.44');

      const csvExportRes = await app.inject({
        method: 'GET',
        url: '/api/v1/audit-logs/export?format=csv',
        headers: { authorization: `Bearer ${tokenA}`, 'x-organization-id': orgAId }
      });
      expect(csvExportRes.statusCode).toBe(200);
      expect(csvExportRes.headers['content-type']).toContain('text/csv');
      expect(csvExportRes.body).toContain("'=CMD_INJECT");
      expect(csvExportRes.body).not.toContain('secretTokenValue99');

      // Verify export itself was audited
      const postExportLogs = await app.inject({
        method: 'GET',
        url: '/api/v1/audit-logs?action=AUDIT_LOG_EXPORTED',
        headers: { authorization: `Bearer ${tokenA}`, 'x-organization-id': orgAId }
      });
      expect(postExportLogs.json().data.auditLogs.length).toBeGreaterThanOrEqual(1);

      // Enable redactIpAddresses via retention policy
      const retRes = await app.inject({
        method: 'PUT',
        url: '/api/v1/audit-logs/retention',
        headers: { authorization: `Bearer ${tokenA}`, 'x-organization-id': orgAId },
        payload: { retentionDays: 3650, archiveEnabled: true, redactIpAddresses: true }
      });
      expect(retRes.statusCode).toBe(200);

      const redactedIpLogs = await app.inject({
        method: 'GET',
        url: '/api/v1/audit-logs?correlationId=corr-redaction-test',
        headers: { authorization: `Bearer ${tokenA}`, 'x-organization-id': orgAId }
      });
      expect(redactedIpLogs.json().data.auditLogs[0].ipAddress).toBeNull();

      // 7. 5xx error response strips database DSN / secret and increments operational telemetry
      const faultRes = await app.inject({
        method: 'GET',
        url: '/api/v1/test-internal-fault',
        headers: { 'x-correlation-id': 'corr-fault-check' }
      });
      const faultBody = assertErrorContract(faultRes, 500, ERROR_CODES.INTERNAL_ERROR);
      expect(faultBody.error.message).toBe('An internal server error occurred.');
      expect(faultRes.body).not.toContain('SuperSecretDbPass');

      const healthRes = await app.inject({ method: 'GET', url: '/api/v1/health/ready' });
      expect(healthRes.statusCode).toBe(200);
      expect(healthRes.json().data.telemetry.statusBuckets['5xx']).toBeGreaterThanOrEqual(1);
      expect(healthRes.json().data.telemetry.errorsByCategory.INTERNAL_FAULT).toBeGreaterThanOrEqual(
        1
      );
      expect(PERMISSIONS.AUDIT_LOGS_VIEW).toBe('audit.logs.view');
    } finally {
      await app.close();
    }
  });
});
