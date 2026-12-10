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
const { PERMISSIONS } = require('../../../shared');
const { TenantCache } = require('../../../server/src/tenancy');

describe('Phase 24 Live PostgreSQL Supplier Lifecycle, Restricted Fields, Performance & Purchasing Integration', () => {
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
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@sup.test`;
    const password = 'SupSecure#2026!';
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

  test('enforces single supplier identity, restricted banking access, duplicate detection, SoD approvals, live KPIs, purchasing credit holds & RLS', async () => {
    const tokens = [];
    const app = createServerApp({
      config: testConfig,
      dbPool: pool,
      tenantCache: new TenantCache(),
      onAuthTokenIssued: (ev) => tokens.push(ev)
    });

    try {
      const owner = await registerVerifyLogin(app, tokens, 'sup_owner');
      const buyer = await registerVerifyLogin(app, tokens, 'sup_buyer');
      const approver = await registerVerifyLogin(app, tokens, 'sup_fin');
      const tenantBUser = await registerVerifyLogin(app, tokens, 'sup_tenant_b');

      const orgRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${owner.accessToken}` },
        payload: { name: 'Vanguard Sourcing', code: `VNG_${crypto.randomUUID().slice(0, 6)}` }
      });
      const orgId = orgRes.json().data.organization.id;

      const orgBRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${tenantBUser.accessToken}` },
        payload: { name: 'Other Sourcing', code: `OTH_${crypto.randomUUID().slice(0, 6)}` }
      });
      const orgBId = orgBRes.json().data.organization.id;

      const hOwner = { authorization: `Bearer ${owner.accessToken}`, 'x-organization-id': orgId };
      const hBuyer = { authorization: `Bearer ${buyer.accessToken}`, 'x-organization-id': orgId };
      const hFin = { authorization: `Bearer ${approver.accessToken}`, 'x-organization-id': orgId };
      const hTenantB = {
        authorization: `Bearer ${tenantBUser.accessToken}`,
        'x-organization-id': orgBId
      };

      await app.inject({
        method: 'POST',
        url: '/api/v1/organizations/current/members',
        headers: hOwner,
        payload: { userId: buyer.userId, status: 'ACTIVE', isOwner: false }
      });
      await app.inject({
        method: 'POST',
        url: '/api/v1/organizations/current/members',
        headers: hOwner,
        payload: { userId: approver.userId, status: 'ACTIVE', isOwner: false }
      });

      const rolesRes = await app.inject({ method: 'GET', url: '/api/v1/roles', headers: hOwner });
      const finRole = (rolesRes.json().data.roles || []).find((r) => r.code === 'FINANCE_MANAGER');

      // Custom Buyer role WITHOUT restricted financial permissions
      const buyerRoleRes = await app.inject({
        method: 'POST',
        url: '/api/v1/roles',
        headers: hOwner,
        payload: {
          code: `BUYER_${crypto.randomUUID().slice(0, 6).toUpperCase()}`,
          name: 'Procurement Buyer',
          description: 'Manages suppliers/POs without restricted banking',
          grants: [
            PERMISSIONS.SUPPLIERS_PROFILE_VIEW,
            PERMISSIONS.SUPPLIERS_PROFILE_CREATE,
            PERMISSIONS.SUPPLIERS_PROFILE_EDIT,
            PERMISSIONS.SUPPLIERS_CATALOG_MANAGE,
            PERMISSIONS.SUPPLIERS_DOCUMENTS_MANAGE,
            PERMISSIONS.SUPPLIERS_PERFORMANCE_VIEW,
            PERMISSIONS.PURCHASE_ORDER_VIEW,
            PERMISSIONS.PURCHASE_ORDER_CREATE,
            PERMISSIONS.PURCHASE_RECEIPT_VIEW,
            PERMISSIONS.PURCHASE_RECEIPT_POST
          ].map((code) => ({ code, effect: 'ALLOW' }))
        }
      });
      expect(buyerRoleRes.statusCode).toBe(201);
      await app.inject({
        method: 'POST',
        url: `/api/v1/users/${buyer.userId}/roles`,
        headers: hOwner,
        payload: { roleId: buyerRoleRes.json().data.role.id, scopeType: 'ORGANIZATION' }
      });
      await app.inject({
        method: 'POST',
        url: `/api/v1/users/${approver.userId}/roles`,
        headers: hOwner,
        payload: { roleId: finRole.id, scopeType: 'ORGANIZATION' }
      });

      // Seed UOM, Product, Location & two canonical Suppliers (zero duplicated identities)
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
          sku: 'MAT-VALVE-9',
          name: 'Alloy Control Valve',
          productType: 'STOCK_ITEM',
          defaultUomId: uomId,
          sellingPrice: '120.0000',
          standardCost: '40.0000'
        }
      });
      const productId = prodRes.json().data.product.id;

      const whRes = await app.inject({
        method: 'POST',
        url: '/api/v1/warehouses',
        headers: hOwner,
        payload: {
          code: 'WH-PLANT',
          name: 'Main Plant Warehouse',
          warehouseType: 'FULFILLMENT',
          pickingStrategy: 'FEFO'
        }
      });
      expect(whRes.statusCode).toBe(201);
      const locationId = whRes.json().data.locationId;

      const sup1Res = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/suppliers',
        headers: hBuyer,
        payload: {
          supplierCode: 'SUP-ALLOY-01',
          name: 'AlloyWorks Industries',
          supplierType: 'COMPANY',
          taxNumber: 'TAX-99100',
          email: 'orders@alloyworks.test',
          leadTimeDays: 5
        }
      });
      expect(sup1Res.statusCode).toBe(201);
      const supplierId = sup1Res.json().data.supplier.id;

      const sup2Res = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/suppliers',
        headers: hOwner,
        payload: {
          supplierCode: 'SUP-SECOND-02',
          name: 'Second Source Co',
          supplierType: 'COMPANY',
          taxNumber: 'TAX-99200'
        }
      });
      const supplier2Id = sup2Res.json().data.supplier.id;

      // 1. Restricted-field access control: Buyer cannot write banking/credit fields -> 403
      const buyerBankAttempt = await app.inject({
        method: 'PUT',
        url: `/api/v1/suppliers/${supplierId}/governance`,
        headers: hBuyer,
        payload: { iban: 'GB82WEST12345698765432', creditLimit: '50000' }
      });
      expect(buyerBankAttempt.statusCode).toBe(403);

      // Finance Manager (holds suppliers.financial.manage + view) sets banking & credit limit
      const finBankSet = await app.inject({
        method: 'PUT',
        url: `/api/v1/suppliers/${supplierId}/governance`,
        headers: hFin,
        payload: {
          riskTier: 'LOW',
          creditLimit: '50000.0000',
          bankName: 'First Merchant Bank',
          bankAccountNumber: 'ACCT-778899',
          bankRoutingCode: '021000021',
          iban: 'GB82WEST12345698765432',
          withholdingTaxRatePct: '2.5000'
        }
      });
      expect(finBankSet.statusCode).toBe(200);
      expect(finBankSet.json().data.iban).toBe('GB82WEST12345698765432');

      // Restricted fields are redacted cleanly for Buyer while visible cleanly to Finance Manager
      const buyerRead = await app.inject({
        method: 'GET',
        url: `/api/v1/suppliers/${supplierId}`,
        headers: hBuyer
      });
      expect(buyerRead.statusCode).toBe(200);
      expect(buyerRead.json().data.restrictedFieldsRedacted).toBe(true);
      expect(buyerRead.json().data.taxNumber).toBe('[RESTRICTED]');
      expect(buyerRead.json().data.governance.iban).toBeUndefined();
      expect(buyerRead.json().data.governance.bankAccountNumber).toBeUndefined();

      const finRead = await app.inject({
        method: 'GET',
        url: `/api/v1/suppliers/${supplierId}`,
        headers: hFin
      });
      expect(finRead.statusCode).toBe(200);
      expect(finRead.json().data.restrictedFieldsRedacted).toBe(false);
      expect(finRead.json().data.taxNumber).toBe('TAX-99100');
      expect(finRead.json().data.governance.iban).toBe('GB82WEST12345698765432');

      // 2. Duplicate IBAN / Tax / Bank Account Detection
      const dupCheck = await app.inject({
        method: 'POST',
        url: '/api/v1/suppliers/duplicate-check',
        headers: hBuyer,
        payload: { iban: 'GB82WEST12345698765432', taxNumber: 'TAX-99100' }
      });
      expect(dupCheck.statusCode).toBe(200);
      expect(dupCheck.json().data.hasDuplicates).toBe(true);

      const dupBankFail = await app.inject({
        method: 'PUT',
        url: `/api/v1/suppliers/${supplier2Id}/governance`,
        headers: hFin,
        payload: { iban: 'GB82WEST12345698765432' }
      });
      expect(dupBankFail.statusCode).toBe(409);

      // 3. Submit -> SoD Approval -> Bank Change Resets Approval -> Re-approve
      const subRes = await app.inject({
        method: 'POST',
        url: `/api/v1/suppliers/${supplierId}/submit`,
        headers: hBuyer
      });
      expect(subRes.statusCode).toBe(200);
      expect(subRes.json().data.onboardingStatus).toBe('PENDING_APPROVAL');

      // Owner cannot self-approve if granted same identity; let's grant buyer temporary approve test via Owner
      const apprRes = await app.inject({
        method: 'POST',
        url: `/api/v1/suppliers/${supplierId}/decision`,
        headers: hFin,
        payload: { decision: 'APPROVE', reason: 'Verified vendor KYB' }
      });
      expect(apprRes.statusCode).toBe(200);
      expect(apprRes.json().data.onboardingStatus).toBe('APPROVED');

      // Changing IBAN on an APPROVED supplier resets status back to PENDING_APPROVAL
      const bankEditReset = await app.inject({
        method: 'PUT',
        url: `/api/v1/suppliers/${supplierId}/governance`,
        headers: hFin,
        payload: { iban: 'GB82WEST12345698769999' }
      });
      expect(bankEditReset.statusCode).toBe(200);
      expect(bankEditReset.json().data.onboardingStatus).toBe('PENDING_APPROVAL');

      const selfApproveBlocked = await app.inject({
        method: 'POST',
        url: `/api/v1/suppliers/${supplierId}/decision`,
        headers: hFin,
        payload: { decision: 'APPROVE' }
      });
      expect(selfApproveBlocked.statusCode).toBe(403);
      expect(selfApproveBlocked.json().error.code).toBe('SOD_VIOLATION');

      const reApprove = await app.inject({
        method: 'POST',
        url: `/api/v1/suppliers/${supplierId}/decision`,
        headers: hOwner,
        payload: { decision: 'APPROVE', reason: 'Confirmed updated bank letter' }
      });
      expect(reApprove.statusCode).toBe(200);

      // 4. Attach Contacts, Addresses, Catalog Contracts & Compliance Documents
      const contactRes = await app.inject({
        method: 'POST',
        url: `/api/v1/suppliers/${supplierId}/contacts`,
        headers: hBuyer,
        payload: {
          fullName: 'Sara Patel',
          email: 'sara@alloyworks.test',
          roleLabel: 'ACCOUNT_MANAGER',
          isPrimary: true
        }
      });
      expect(contactRes.statusCode).toBe(201);

      const addrRes = await app.inject({
        method: 'POST',
        url: `/api/v1/suppliers/${supplierId}/addresses`,
        headers: hBuyer,
        payload: {
          label: 'Foundry Dispatch',
          addressType: 'SHIPPING',
          line1: '400 Foundry Rd',
          city: 'Pittsburgh',
          countryCode: 'US',
          isDefaultShipping: true
        }
      });
      expect(addrRes.statusCode).toBe(201);

      const catRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/suppliers/${supplierId}/catalog-items`,
        headers: hBuyer,
        payload: {
          productId,
          supplierSku: 'AW-VLV-9',
          agreedUnitPrice: '38.5000',
          minOrderQty: '5',
          contractLeadTimeDays: 4,
          isPreferred: true
        }
      });
      expect(catRes.statusCode).toBe(200);

      const docRes = await app.inject({
        method: 'POST',
        url: `/api/v1/suppliers/${supplierId}/compliance-documents`,
        headers: hBuyer,
        payload: {
          docType: 'ISO_CERT',
          title: 'ISO 9001:2015 Quality Certificate',
          referenceNumber: 'ISO-8831',
          expiryDate: '2027-12-31'
        }
      });
      expect(docRes.statusCode).toBe(201);

      // 5. Purchasing + Live Performance KPI Integration & Credit Hold Blocking
      const poRes = await app.inject({
        method: 'POST',
        url: '/api/v1/purchasing/purchase-orders',
        headers: hBuyer,
        payload: {
          supplierId,
          destinationLocationId: locationId,
          submitForApproval: true,
          lines: [{ productId, orderedQty: '5', unitPrice: '40.00' }]
        }
      });
      expect(poRes.statusCode).toBe(201);
      const poId = poRes.json().data.id;
      const poLineId = poRes.json().data.lines[0].id;

      await app.inject({
        method: 'POST',
        url: `/api/v1/purchasing/purchase-orders/${poId}/decision`,
        headers: hFin,
        payload: { decision: 'APPROVE' }
      });

      await app.inject({
        method: 'POST',
        url: `/api/v1/purchasing/purchase-orders/${poId}/receipts`,
        headers: { ...hBuyer, 'idempotency-key': 'sup-kpi-grn-1' },
        payload: {
          lines: [
            {
              purchaseOrderLineId: poLineId,
              receivedQty: '5',
              acceptedQty: '4',
              rejectedQty: '1',
              discrepancyType: 'DAMAGED'
            }
          ]
        }
      });

      const perfRes = await app.inject({
        method: 'GET',
        url: `/api/v1/suppliers/${supplierId}/performance`,
        headers: hBuyer
      });
      expect(perfRes.statusCode).toBe(200);
      expect(perfRes.json().data.metrics.totalOrders).toBe(1);
      expect(perfRes.json().data.metrics.rejectionRatePct).toBe('20.00');

      const revRes = await app.inject({
        method: 'POST',
        url: `/api/v1/suppliers/${supplierId}/performance-reviews`,
        headers: hOwner,
        payload: {
          reviewPeriod: '2026-Q4',
          onTimeScore: '90',
          qualityScore: '80',
          costScore: '100',
          responsivenessScore: '90',
          reviewNotes: 'Consistent lead time; watch packaging quality'
        }
      });
      expect(revRes.statusCode).toBe(201);

      // Finance places supplier on Credit Hold -> Purchasing immediately blocks new POs (422)
      await app.inject({
        method: 'PUT',
        url: `/api/v1/suppliers/${supplierId}/governance`,
        headers: hFin,
        payload: { creditHold: true, holdReason: 'Pending discrepancy settlement' }
      });

      const poWhileOnHold = await app.inject({
        method: 'POST',
        url: '/api/v1/purchasing/purchase-orders',
        headers: hBuyer,
        payload: {
          supplierId,
          destinationLocationId: locationId,
          lines: [{ productId, orderedQty: '2', unitPrice: '40.00' }]
        }
      });
      expect(poWhileOnHold.statusCode).toBe(422);

      // 6. Verify Immutable Supplier History & Cross-Tenant Isolation (RLS)
      const histRead = await app.inject({
        method: 'GET',
        url: `/api/v1/suppliers/${supplierId}`,
        headers: hFin
      });
      const events = histRead.json().data.history.map((e) => e.eventType);
      expect(events).toContain('SUPPLIER_BANKING_UPDATED');
      expect(events).toContain('SUPPLIER_APPROVED');

      await withTenantTransaction(pool, { organizationId: orgId }, async (client) => {
        await expect(
          client.query(
            `UPDATE supplier_change_events SET summary = 'tamper' WHERE supplier_id = $1`,
            [supplierId]
          )
        ).rejects.toThrow(/append-only|permission denied/i);
      });

      const crossTenantRead = await app.inject({
        method: 'GET',
        url: `/api/v1/suppliers/${supplierId}`,
        headers: hTenantB
      });
      expect(crossTenantRead.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
});
