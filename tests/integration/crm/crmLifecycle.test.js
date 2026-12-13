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

describe('Phase 28 Live PostgreSQL CRM Lifecycle, Duplicate Prevention, Consent, Assign RBAC & Sales Handoff', () => {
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
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@crm.test`;
    const password = 'CrmSecure#2026!';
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

  test('verifies duplicate-safe lead conversion, distinct crm.opportunity.assign permission, DNC consent enforcement, Sales quotation handoff, immutability & RLS', async () => {
    const tokens = [];
    const app = createServerApp({
      config: testConfig,
      dbPool: pool,
      tenantCache: new TenantCache(),
      onAuthTokenIssued: (ev) => tokens.push(ev)
    });

    try {
      const owner = await registerVerifyLogin(app, tokens, 'crm_owner');
      const limitedRep = await registerVerifyLogin(app, tokens, 'crm_limited_rep');
      const manager = await registerVerifyLogin(app, tokens, 'crm_manager');
      const tenantB = await registerVerifyLogin(app, tokens, 'crm_tenant_b');

      const orgRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${owner.accessToken}` },
        payload: { name: 'UDS7 Commercial CRM', code: `CRM_${crypto.randomUUID().slice(0, 6)}` }
      });
      expect(orgRes.statusCode).toBe(201);
      const orgId = orgRes.json().data.organization.id;

      const orgBRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${tenantB.accessToken}` },
        payload: { name: 'Other CRM Tenant', code: `OTB_${crypto.randomUUID().slice(0, 6)}` }
      });
      const orgBId = orgBRes.json().data.organization.id;

      const hOwner = { authorization: `Bearer ${owner.accessToken}`, 'x-organization-id': orgId };
      const hLimited = {
        authorization: `Bearer ${limitedRep.accessToken}`,
        'x-organization-id': orgId
      };
      const hManager = {
        authorization: `Bearer ${manager.accessToken}`,
        'x-organization-id': orgId
      };
      const hTenantB = {
        authorization: `Bearer ${tenantB.accessToken}`,
        'x-organization-id': orgBId
      };

      for (const uid of [limitedRep.userId, manager.userId]) {
        await app.inject({
          method: 'POST',
          url: '/api/v1/organizations/current/members',
          headers: hOwner,
          payload: { userId: uid, status: 'ACTIVE', isOwner: false }
        });
      }

      // Grant manager ORG_ADMIN; grant limitedRep a custom role WITH edit perms but WITHOUT crm.opportunity.assign
      const rolesRes = await app.inject({ method: 'GET', url: '/api/v1/roles', headers: hOwner });
      const orgAdminRole = (rolesRes.json().data.roles || []).find((r) => r.code === 'ORG_ADMIN');
      await app.inject({
        method: 'POST',
        url: `/api/v1/users/${manager.userId}/roles`,
        headers: hOwner,
        payload: { roleId: orgAdminRole.id, scopeType: 'ORGANIZATION' }
      });

      const customRoleRes = await app.inject({
        method: 'POST',
        url: '/api/v1/roles',
        headers: hOwner,
        payload: {
          code: 'CRM_REP_NO_ASSIGN',
          name: 'CRM Rep Without Ownership Transfer',
          grants: [
            'crm.lead.view',
            'crm.lead.manage',
            'crm.contact.view',
            'crm.opportunity.view',
            'crm.opportunity.manage',
            'crm.activity.manage',
            'crm.segment.manage'
          ].map((code) => ({ code, effect: 'ALLOW' }))
        }
      });
      expect(customRoleRes.statusCode).toBe(201);
      await app.inject({
        method: 'POST',
        url: `/api/v1/users/${limitedRep.userId}/roles`,
        headers: hOwner,
        payload: { roleId: customRoleRes.json().data.role.id, scopeType: 'ORGANIZATION' }
      });

      // Seed UOM, Product, and Location/Warehouse for Quotation handoff
      const uomRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/uoms',
        headers: hOwner,
        payload: { code: 'EA', name: 'Each', uomCategory: 'COUNT', isBase: true }
      });
      const uomId = uomRes.json().data.uom.id;

      const prodRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/products',
        headers: hOwner,
        payload: {
          sku: 'CRM-BUNDLE-1',
          name: 'Enterprise Suite License',
          productType: 'SERVICE',
          defaultUomId: uomId,
          sellingPrice: '2500.0000'
        }
      });
      const productId = prodRes.json().data.product.id;

      const whRes = await app.inject({
        method: 'POST',
        url: '/api/v1/warehouses',
        headers: hOwner,
        payload: {
          code: 'WH-CRM-HQ',
          name: 'HQ Sales Branch',
          warehouseType: 'FULFILLMENT',
          pickingStrategy: 'FEFO',
          restrictToAssignedUsers: false,
          createDefaultStructure: true
        }
      });
      const warehouseId = whRes.json().data.id;
      const locationId = whRes.json().data.locationId;

      // 1. Lead Creation & Duplicate Conflict Prevention
      const lead1Res = await app.inject({
        method: 'POST',
        url: '/api/v1/crm/leads',
        headers: hLimited,
        payload: {
          fullName: 'Sara Malik',
          companyName: 'Horizon Logistics',
          email: 'sara@horizon.example',
          phone: '+1-555-300-4000',
          estimatedValue: '15000.00'
        }
      });
      expect(lead1Res.statusCode).toBe(201);
      const lead1Id = lead1Res.json().data.id;

      const dupLeadRes = await app.inject({
        method: 'POST',
        url: '/api/v1/crm/leads',
        headers: hLimited,
        payload: {
          fullName: 'Sara M.',
          email: 'SARA@HORIZON.EXAMPLE'
        }
      });
      expect(dupLeadRes.statusCode).toBe(409);

      // 2. Qualify & Convert Lead 1 -> creates Shared Customer + Contact + Opportunity
      await app.inject({
        method: 'PATCH',
        url: `/api/v1/crm/leads/${lead1Id}`,
        headers: hLimited,
        payload: { status: 'QUALIFIED', qualificationScore: 85, expectedVersion: 1 }
      });

      const convert1Res = await app.inject({
        method: 'POST',
        url: `/api/v1/crm/leads/${lead1Id}/convert`,
        headers: hOwner,
        payload: { createCustomerIfMissing: true, createOpportunity: true }
      });
      expect(convert1Res.statusCode).toBe(201);
      const customerId = convert1Res.json().data.customerId;
      const oppId = convert1Res.json().data.opportunity.id;
      expect(convert1Res.json().data.resolutionMode).toBe('CREATE_SHARED_CUSTOMER');

      // 3. Lead #2 sharing same email links directly to existing Customer without creating duplicate customer row
      const lead2Res = await app.inject({
        method: 'POST',
        url: '/api/v1/crm/leads',
        headers: hOwner,
        payload: {
          fullName: 'Horizon Procurement',
          email: 'sara@horizon.example',
          allowDuplicateWarningBypass: true
        }
      });
      const convert2Res = await app.inject({
        method: 'POST',
        url: `/api/v1/crm/leads/${lead2Res.json().data.id}/convert`,
        headers: hOwner,
        payload: { createCustomerIfMissing: true, createOpportunity: false }
      });
      expect(convert2Res.statusCode).toBe(201);
      expect(convert2Res.json().data.resolutionMode).toBe('LINK_EXISTING');
      expect(convert2Res.json().data.customerId).toBe(customerId);

      // 4. Distinct crm.opportunity.assign check: limitedRep can edit stage but CANNOT reassign owner
      const stageUpdateRes = await app.inject({
        method: 'PATCH',
        url: `/api/v1/crm/opportunities/${oppId}`,
        headers: hLimited,
        payload: { stage: 'PROPOSAL', expectedVersion: 1 }
      });
      expect(stageUpdateRes.statusCode).toBe(200);
      expect(stageUpdateRes.json().data.probability_pct).toBe('50.0000');

      const assignDeniedRes = await app.inject({
        method: 'POST',
        url: `/api/v1/crm/opportunities/${oppId}/assign`,
        headers: hLimited,
        payload: { ownerUserId: manager.userId, reason: 'Unauthorized self reassign' }
      });
      expect(assignDeniedRes.statusCode).toBe(403);

      const assignAllowedRes = await app.inject({
        method: 'POST',
        url: `/api/v1/crm/opportunities/${oppId}/assign`,
        headers: hManager,
        payload: { ownerUserId: manager.userId, reason: 'Assigned to enterprise account manager' }
      });
      expect(assignAllowedRes.statusCode).toBe(200);
      expect(assignAllowedRes.json().data.owner_user_id).toBe(manager.userId);

      // 5. Privacy / Consent & Do-Not-Contact enforcement
      const dncContactRes = await app.inject({
        method: 'POST',
        url: '/api/v1/crm/contacts',
        headers: hOwner,
        payload: {
          customerId,
          fullName: 'Opted Out Exec',
          email: 'optout@horizon.example',
          consentEmail: false,
          doNotContact: true
        }
      });
      expect(dncContactRes.statusCode).toBe(201);
      const dncContactId = dncContactRes.json().data.id;

      // Without crm.privacy.override permission -> Do-Not-Contact blocks outreach (403)
      const blockedEmailAct = await app.inject({
        method: 'POST',
        url: '/api/v1/crm/activities',
        headers: hLimited,
        payload: {
          activityType: 'CALL',
          subject: 'Follow-up call',
          contactId: dncContactId
        }
      });
      expect(blockedEmailAct.statusCode).toBe(403);

      // Verify campaign segment blocks DNC / opted-out member without privacy override (422)
      const segRes = await app.inject({
        method: 'POST',
        url: '/api/v1/crm/segments',
        headers: hOwner,
        payload: { segmentCode: 'Q4-PROMO', name: 'Q4 Promo Outreach', segmentType: 'CAMPAIGN' }
      });
      expect(segRes.statusCode).toBe(201);
      const blockedMemberRes = await app.inject({
        method: 'POST',
        url: `/api/v1/crm/segments/${segRes.json().data.id}/members`,
        headers: hLimited,
        payload: { contactId: dncContactId }
      });
      expect(blockedMemberRes.statusCode).toBe(422);

      const okActRes = await app.inject({
        method: 'POST',
        url: '/api/v1/crm/activities',
        headers: hOwner,
        payload: {
          activityType: 'MEETING',
          subject: 'Solution discovery demo',
          customerId,
          opportunityId: oppId
        }
      });
      expect(okActRes.statusCode).toBe(201);

      // 6. Opportunity -> Phase 25 Sales Quotation Handoff + Customer 360 History
      const handoffRes = await app.inject({
        method: 'POST',
        url: `/api/v1/crm/opportunities/${oppId}/convert-to-quote`,
        headers: hManager,
        payload: {
          sourceWarehouseId: warehouseId,
          sourceLocationId: locationId,
          lines: [{ productId, uomId, quantity: '2', unitPrice: '2500.0000' }]
        }
      });
      expect(handoffRes.statusCode).toBe(201);
      expect(handoffRes.json().data.quotation.quotationNumber).toBeTruthy();
      expect(handoffRes.json().data.opportunity.sales_quotation_id).toBe(
        handoffRes.json().data.quotation.id
      );

      const historyRes = await app.inject({
        method: 'GET',
        url: `/api/v1/crm/customers/${customerId}/history`,
        headers: hLimited
      });
      expect(historyRes.statusCode).toBe(200);
      expect(historyRes.json().data.opportunities.length).toBeGreaterThanOrEqual(1);
      expect(historyRes.json().data.contacts.length).toBeGreaterThanOrEqual(1);

      // 7. Dual immutability on crm_audit_events & Tenant B RLS isolation
      await withTenantTransaction(pool, { organizationId: orgId }, async (client) => {
        await expect(
          client.query("UPDATE crm_audit_events SET summary = 'tampered'")
        ).rejects.toThrow(/permission denied|append-only/);
      });
      await withTransaction(pool, async (client) => {
        await expect(
          client.query("UPDATE crm_audit_events SET summary = 'tampered'")
        ).rejects.toThrow(/append-only/);
      });

      const tenantBLeads = await app.inject({
        method: 'GET',
        url: '/api/v1/crm/leads',
        headers: hTenantB
      });
      expect(tenantBLeads.statusCode).toBe(200);
      expect(tenantBLeads.json().data.length).toBe(0);
    } finally {
      await app.close();
    }
  });
});
