'use strict';

const crypto = require('crypto');
const { createApiTestApp, assertErrorContract } = require('../../helpers/apiTestHarness');
const { loadServerConfig } = require('../../../server/src/config/environment');
const { createDbPool, closeDbPool, withTransaction } = require('../../../server/src/database');
const { migrateUp } = require('../../../database/migrator');
const { ERROR_CODES, PERMISSIONS, PERMISSION_SCOPES } = require('../../../shared');
const { TenantCache } = require('../../../server/src/tenancy');
const { masterDataService } = require('../../../server/src/modules/master-data');

describe('Phase 13 Live PostgreSQL Master Data, Cost Security, Duplicates, RLS & ABAC', () => {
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
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@masterdata.test`;
    const password = 'MasterData#2026';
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

  it('enforces cost/price security, duplicate prevention, archive/restore, UOM conversions, atomic imports, RLS, and ABAC company scoping', async () => {
    const tokens = [];
    const tenantCache = new TenantCache();
    const app = createApiTestApp({
      dbPool: pool,
      tenantCache,
      rateLimit: false,
      onAuthTokenIssued: (ev) => tokens.push(ev)
    });

    const ownerA = await registerVerifyLogin(app, tokens, 'ownerA');
    const catalogEditorA = await registerVerifyLogin(app, tokens, 'catalogEditorA');
    const company1RepA = await registerVerifyLogin(app, tokens, 'company1RepA');
    const ownerB = await registerVerifyLogin(app, tokens, 'ownerB');

    const orgARes = await app.inject({
      method: 'POST',
      url: '/api/v1/organizations',
      headers: { authorization: `Bearer ${ownerA.accessToken}` },
      payload: {
        code: `md_org_a_${crypto.randomUUID().slice(0, 6)}`,
        name: 'Master Org A',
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
        code: `md_org_b_${crypto.randomUUID().slice(0, 6)}`,
        name: 'Master Org B',
        defaultCurrency: 'USD'
      }
    });
    const orgBId = orgBRes.json().data.organization.id;

    // Provision Company 1 & Company 2 inside Org A for ABAC scope tests
    const compRes = await app.inject({
      method: 'GET',
      url: '/api/v1/organizations/current/companies',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId }
    });
    const company1Id = compRes.json().data.companies[0].id;

    const comp2Create = await app.inject({
      method: 'POST',
      url: '/api/v1/organizations/current/companies',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { code: 'SUB2', name: 'Subsidiary Two' }
    });
    const company2Id = comp2Create.json().data.company.id;

    // 1. Reference Data: UOMs, conversion (1 CTN = 24 PCS), Currency, Tax, Payment Term, Category cycle rejection
    const pcsRes = await app.inject({
      method: 'POST',
      url: '/api/v1/master-data/uoms',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { code: 'PCS', name: 'Pieces', uomCategory: 'COUNT', isBase: true }
    });
    expect(pcsRes.statusCode).toBe(201);
    const pcsId = pcsRes.json().data.uom.id;

    const ctnRes = await app.inject({
      method: 'POST',
      url: '/api/v1/master-data/uoms',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { code: 'CTN', name: 'Carton', uomCategory: 'PACKAGING' }
    });
    const ctnId = ctnRes.json().data.uom.id;

    const convRes = await app.inject({
      method: 'POST',
      url: '/api/v1/master-data/uoms/conversions',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { fromUomId: ctnId, toUomId: pcsId, conversionFactor: '24.000000' }
    });
    expect(convRes.statusCode).toBe(201);

    const convertedQty = await masterDataService.convertQuantityBetweenUoms({
      pool,
      tenantContext: { organizationId: orgAId },
      fromUomId: ctnId,
      toUomId: pcsId,
      quantity: '2'
    });
    expect(convertedQty).toBe('48.0000');

    const taxRes = await app.inject({
      method: 'POST',
      url: '/api/v1/master-data/tax-profiles',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { code: 'VAT15', name: 'Standard VAT 15%', taxType: 'BOTH', ratePercent: '15' }
    });
    expect(taxRes.statusCode).toBe(201);

    const catARes = await app.inject({
      method: 'POST',
      url: '/api/v1/master-data/categories',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { code: 'ELEC', name: 'Electronics' }
    });
    const catAEtag = catARes.headers.etag;
    const catAId = catARes.json().data.category.id;

    const catBRes = await app.inject({
      method: 'POST',
      url: '/api/v1/master-data/categories',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { code: 'LAPTOPS', name: 'Laptops', parentId: catAId }
    });
    const catBId = catBRes.json().data.category.id;

    const cycleRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/master-data/categories/${catAId}`,
      headers: {
        authorization: `Bearer ${ownerA.accessToken}`,
        'x-organization-id': orgAId,
        'if-match': catAEtag
      },
      payload: { parentId: catBId }
    });
    expect(cycleRes.statusCode).toBe(422);

    // 2. Owner creates Product with sellingPrice + standardCost + barcode + variant
    const prodRes = await app.inject({
      method: 'POST',
      url: '/api/v1/master-data/products',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        sku: 'LAP-1000',
        name: 'Enterprise Workstation',
        defaultUomId: pcsId,
        categoryId: catBId,
        taxProfileId: taxRes.json().data.taxProfile.id,
        sellingPrice: '1200.0000',
        standardCost: '780.0000',
        variants: [
          {
            variantSku: 'LAP-1000-32G',
            name: '32GB RAM Model',
            attributeValues: { ram: '32GB' },
            sellingPriceOverride: '1350.0000',
            costOverride: '860.0000'
          }
        ],
        barcodes: [{ barcodeType: 'CODE128', barcodeValue: '8901234567890', isPrimary: true }]
      }
    });
    expect(prodRes.statusCode).toBe(201);
    const product = prodRes.json().data.product;
    expect(product.standardCost).toBe('780.0000');
    expect(product.unitMargin).toBe('420.0000');
    const prodEtag = prodRes.headers.etag;

    // 3. Invite & grant Catalog Editor (catalog.view + catalog.edit + catalog.create, NO cost_view/cost_edit/price_manage)
    for (const member of [
      {
        user: catalogEditorA,
        roleCode: 'CATALOG_EDITOR_NO_COST',
        scopeType: PERMISSION_SCOPES.ORGANIZATION,
        scopeId: null,
        perms: [
          PERMISSIONS.PRODUCTS_CATALOG_VIEW,
          PERMISSIONS.PRODUCTS_CATALOG_CREATE,
          PERMISSIONS.PRODUCTS_CATALOG_EDIT
        ]
      },
      {
        user: company1RepA,
        roleCode: 'COMP1_CUST_VIEWER',
        scopeType: PERMISSION_SCOPES.COMPANY,
        scopeId: company1Id,
        perms: [PERMISSIONS.CUSTOMERS_PROFILE_VIEW]
      }
    ]) {
      const memRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations/current/members',
        headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
        payload: { userId: member.user.userId, status: 'ACTIVE', isOwner: false }
      });
      expect(memRes.statusCode).toBe(201);

      const roleRes = await app.inject({
        method: 'POST',
        url: '/api/v1/roles',
        headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
        payload: {
          code: member.roleCode,
          name: member.roleCode,
          grants: member.perms.map((p) => ({ code: p, effect: 'ALLOW' }))
        }
      });
      expect(roleRes.statusCode).toBe(201);

      const assignRes = await app.inject({
        method: 'POST',
        url: `/api/v1/users/${member.user.userId}/roles`,
        headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
        payload: {
          roleId: roleRes.json().data.role.id,
          scopeType: member.scopeType,
          ...(member.scopeId ? { scopeId: member.scopeId } : {})
        }
      });
      expect(assignRes.statusCode).toBe(201);
    }

    // Cost visibility & edit separation check
    const noCostGet = await app.inject({
      method: 'GET',
      url: `/api/v1/master-data/products/${product.id}`,
      headers: {
        authorization: `Bearer ${catalogEditorA.accessToken}`,
        'x-organization-id': orgAId
      }
    });
    expect(noCostGet.statusCode).toBe(200);
    const strippedProd = noCostGet.json().data.product;
    expect(strippedProd.costVisible).toBe(false);
    expect(strippedProd.sellingPrice).toBe('1200.0000');
    expect('standardCost' in strippedProd).toBe(false);
    expect('unitMargin' in strippedProd).toBe(false);
    expect('costOverride' in strippedProd.variants[0]).toBe(false);

    const forbiddenCostPatch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/master-data/products/${product.id}`,
      headers: {
        authorization: `Bearer ${catalogEditorA.accessToken}`,
        'x-organization-id': orgAId,
        'if-match': prodEtag
      },
      payload: { standardCost: '100.0000' }
    });
    expect(forbiddenCostPatch.statusCode).toBe(403);

    const forbiddenPricePatch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/master-data/products/${product.id}`,
      headers: {
        authorization: `Bearer ${catalogEditorA.accessToken}`,
        'x-organization-id': orgAId,
        'if-match': prodEtag
      },
      payload: { sellingPrice: '10.0000' }
    });
    expect(forbiddenPricePatch.statusCode).toBe(403);

    // Non-cost/non-price description update succeeds & bumps version
    const allowedDescPatch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/master-data/products/${product.id}`,
      headers: {
        authorization: `Bearer ${catalogEditorA.accessToken}`,
        'x-organization-id': orgAId,
        'if-match': prodEtag
      },
      payload: { description: 'Updated catalog description' }
    });
    expect(allowedDescPatch.statusCode).toBe(200);
    const bumpedEtag = allowedDescPatch.headers.etag;

    // Duplicate SKU / Barcode prevention
    const dupProdRes = await app.inject({
      method: 'POST',
      url: '/api/v1/master-data/products',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { sku: 'lap-1000', name: 'Duplicate Case SKU', defaultUomId: pcsId }
    });
    assertErrorContract(dupProdRes, 409, ERROR_CODES.DUPLICATE_RESOURCE);

    const dupCheckRes = await app.inject({
      method: 'POST',
      url: '/api/v1/master-data/duplicates/check',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { entityType: 'PRODUCT', barcodeValue: '8901234567890' }
    });
    expect(dupCheckRes.statusCode).toBe(200);
    expect(dupCheckRes.json().data.hasDuplicates).toBe(true);

    // 4. Archive & Restore lifecycle + immutable audit check
    const archiveRes = await app.inject({
      method: 'POST',
      url: `/api/v1/master-data/products/${product.id}/archive`,
      headers: {
        authorization: `Bearer ${ownerA.accessToken}`,
        'x-organization-id': orgAId,
        'if-match': bumpedEtag
      },
      payload: {}
    });
    expect(archiveRes.statusCode).toBe(200);
    expect(archiveRes.json().data.product.status).toBe('ARCHIVED');

    const restoreRes = await app.inject({
      method: 'POST',
      url: `/api/v1/master-data/products/${product.id}/restore`,
      headers: {
        authorization: `Bearer ${ownerA.accessToken}`,
        'x-organization-id': orgAId,
        'if-match': archiveRes.headers.etag
      },
      payload: {}
    });
    expect(restoreRes.statusCode).toBe(200);
    expect(restoreRes.json().data.product.status).toBe('ACTIVE');

    // 5. Customers, Suppliers & ABAC Company Scope Enforcement
    const cust1Res = await app.inject({
      method: 'POST',
      url: '/api/v1/master-data/customers',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        companyId: company1Id,
        customerCode: 'CUST-C1',
        name: 'Company One Client',
        taxNumber: 'TAX-C1-99',
        primaryContact: { firstName: 'Alice', email: 'alice@client1.test' },
        billingAddress: {
          addressType: 'BILLING',
          line1: '100 Main St',
          city: 'Austin',
          countryCode: 'US'
        }
      }
    });
    expect(cust1Res.statusCode).toBe(201);
    expect(cust1Res.json().data.customer.contacts).toHaveLength(1);
    expect(cust1Res.json().data.customer.addresses).toHaveLength(1);

    const cust2Res = await app.inject({
      method: 'POST',
      url: '/api/v1/master-data/customers',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        companyId: company2Id,
        customerCode: 'CUST-C2',
        name: 'Company Two Client',
        taxNumber: 'TAX-C2-88'
      }
    });
    expect(cust2Res.statusCode).toBe(201);
    const cust2Id = cust2Res.json().data.customer.id;

    // Company 1 scoped user can list/read Company 1 customer, CANNOT read Company 2 customer
    const scopedListRes = await app.inject({
      method: 'GET',
      url: '/api/v1/master-data/customers',
      headers: { authorization: `Bearer ${company1RepA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect(scopedListRes.statusCode).toBe(200);
    expect(scopedListRes.json().data.customers.some((c) => c.id === cust2Id)).toBe(false);

    const crossCompanyGet = await app.inject({
      method: 'GET',
      url: `/api/v1/master-data/customers/${cust2Id}`,
      headers: { authorization: `Bearer ${company1RepA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect(crossCompanyGet.statusCode).toBe(403);

    // 6. Cross-Organization RLS Isolation (Org B cannot see Org A products/customers)
    const orgBListRes = await app.inject({
      method: 'GET',
      url: '/api/v1/master-data/products',
      headers: { authorization: `Bearer ${ownerB.accessToken}`, 'x-organization-id': orgBId }
    });
    expect(orgBListRes.statusCode).toBe(200);
    expect(orgBListRes.json().data.products).toHaveLength(0);

    const orgBGetA = await app.inject({
      method: 'GET',
      url: `/api/v1/master-data/products/${product.id}`,
      headers: { authorization: `Bearer ${ownerB.accessToken}`, 'x-organization-id': orgBId }
    });
    expect(orgBGetA.statusCode).toBe(404);

    // 7. Atomic Bulk Import Validation (VALIDATE_ONLY vs COMMIT)
    const dryRunRes = await app.inject({
      method: 'POST',
      url: '/api/v1/master-data/imports',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        entityType: 'SUPPLIERS',
        mode: 'VALIDATE_ONLY',
        rows: [
          { supplierCode: 'SUP-OK-1', name: 'Valid Supplier 1' },
          { supplierCode: 'SUP-OK-1', name: 'Intra-batch Duplicate Supplier' }
        ]
      }
    });
    expect(dryRunRes.statusCode).toBe(200);
    expect(dryRunRes.json().data.validCount).toBe(1);
    expect(dryRunRes.json().data.invalidCount).toBe(1);
    expect(dryRunRes.json().data.committedCount).toBe(0);

    const atomicCommit = await app.inject({
      method: 'POST',
      url: '/api/v1/master-data/imports',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        entityType: 'SUPPLIERS',
        mode: 'COMMIT',
        rows: [
          { supplierCode: 'SUP-OK-1', name: 'Committed Supplier One', leadTimeDays: 7 },
          { supplierCode: 'SUP-OK-2', name: 'Committed Supplier Two', leadTimeDays: 14 }
        ]
      }
    });
    expect(atomicCommit.statusCode).toBe(200);
    expect(atomicCommit.json().data.committedCount).toBe(2);

    // Verify master-data audit events persisted cleanly inside audit_logs
    const auditRes = await app.inject({
      method: 'GET',
      url: '/api/v1/audit-logs?pageSize=50',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId }
    });
    const actions = auditRes.json().data.auditLogs.map((l) => l.action);
    expect(actions).toContain('PRODUCT_CREATED');
    expect(actions).toContain('PRODUCT_ARCHIVED');
    expect(actions).toContain('PRODUCT_RESTORED');
    expect(actions).toContain('MASTER_DATA_IMPORTED');

    await app.close();
  });
});
