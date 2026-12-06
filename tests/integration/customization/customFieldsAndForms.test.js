'use strict';

const crypto = require('crypto');
const { createApiTestApp, assertErrorContract } = require('../../helpers/apiTestHarness');
const { loadServerConfig } = require('../../../server/src/config/environment');
const { createDbPool, closeDbPool, withTransaction } = require('../../../server/src/database');
const { migrateUp } = require('../../../database/migrator');
const { ERROR_CODES, PERMISSIONS, PERMISSION_SCOPES } = require('../../../shared');
const { TenantCache } = require('../../../server/src/tenancy');

describe('Phase 16 Live PostgreSQL Custom Fields, Form Layouts, Formula Sandbox, Search, Export & RLS', () => {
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
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@custom.test`;
    const password = 'CustomEngine#2026!';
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

  it('enforces typed custom fields, requiredness, formula sandboxing, permission visibility, evolution, search/export & tenant RLS', async () => {
    const tokens = [];
    const tenantCache = new TenantCache();
    const app = createApiTestApp({
      dbPool: pool,
      tenantCache,
      rateLimit: false,
      onAuthTokenIssued: (ev) => tokens.push(ev)
    });

    const ownerA = await registerVerifyLogin(app, tokens, 'custOwnerA');
    const catalogUserA = await registerVerifyLogin(app, tokens, 'custCatalogA');
    const ownerB = await registerVerifyLogin(app, tokens, 'custOwnerB');

    const orgARes = await app.inject({
      method: 'POST',
      url: '/api/v1/organizations',
      headers: { authorization: `Bearer ${ownerA.accessToken}` },
      payload: {
        code: `cf_org_a_${crypto.randomUUID().slice(0, 6)}`,
        name: 'Custom Org A',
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
        code: `cf_org_b_${crypto.randomUUID().slice(0, 6)}`,
        name: 'Custom Org B',
        defaultCurrency: 'USD'
      }
    });
    const orgBId = orgBRes.json().data.organization.id;

    // Member without products.cost.view/edit or customization.fields.manage
    await app.inject({
      method: 'POST',
      url: '/api/v1/organizations/current/members',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { userId: catalogUserA.userId, status: 'ACTIVE', isOwner: false }
    });
    const roleRes = await app.inject({
      method: 'POST',
      url: '/api/v1/roles',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        code: `CAT_OP_${crypto.randomUUID().slice(0, 4)}`,
        name: 'Catalog Without Cost',
        grants: [
          PERMISSIONS.MASTER_DATA_REFERENCE_VIEW,
          PERMISSIONS.PRODUCTS_CATALOG_VIEW,
          PERMISSIONS.PRODUCTS_CATALOG_CREATE,
          PERMISSIONS.PRODUCTS_CATALOG_EDIT,
          PERMISSIONS.CUSTOMIZATION_FIELDS_VIEW,
          PERMISSIONS.CUSTOMIZATION_VALUES_EDIT,
          PERMISSIONS.CUSTOMIZATION_VALUES_EXPORT
        ].map((p) => ({ code: p, effect: 'ALLOW' }))
      }
    });
    await app.inject({
      method: 'POST',
      url: `/api/v1/users/${catalogUserA.userId}/roles`,
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { roleId: roleRes.json().data.role.id, scopeType: PERMISSION_SCOPES.ORGANIZATION }
    });

    // Seed UOM for Product creation
    const uomRes = await app.inject({
      method: 'POST',
      url: '/api/v1/master-data/uoms',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { code: 'PCS', name: 'Pieces', category: 'UNIT', isBase: true }
    });
    const uomId = uomRes.json().data.uom.id;

    // 1. Unsafe Formula Injection Blocked (422) + Safe Formula Created (201)
    const unsafeFormula = await app.inject({
      method: 'POST',
      url: '/api/v1/customization/fields',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        entityType: 'PRODUCT',
        fieldKey: 'bad_formula',
        label: 'Exploit Formula',
        fieldType: 'FORMULA',
        formulaExpression: 'process.exit(1)'
      }
    });
    assertErrorContract(unsafeFormula, 422, ERROR_CODES.BUSINESS_RULE_VIOLATION);

    const safeFormulaRes = await app.inject({
      method: 'POST',
      url: '/api/v1/customization/fields',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        entityType: 'PRODUCT',
        fieldKey: 'computed_margin',
        label: 'Computed Margin',
        fieldType: 'FORMULA',
        formulaExpression: 'ROUND(sellingPrice - standardCost, 2)'
      }
    });
    expect(safeFormulaRes.statusCode).toBe(201);

    // 2. Define Required SELECT Field + DECIMAL Field + Cost-Restricted Custom Field + TEXT Field
    const hazardRes = await app.inject({
      method: 'POST',
      url: '/api/v1/customization/fields',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        entityType: 'PRODUCT',
        fieldKey: 'hazard_level',
        label: 'Hazard Level',
        fieldType: 'SELECT',
        isRequired: true,
        options: [
          { value: 'NONE', label: 'Non-Hazardous' },
          { value: 'HIGH', label: 'High Hazard' }
        ]
      }
    });
    expect(hazardRes.statusCode).toBe(201);
    const hazardFieldId = hazardRes.json().data.field.id;
    const hazardEtag = hazardRes.headers.etag;

    const warrantyRes = await app.inject({
      method: 'POST',
      url: '/api/v1/customization/fields',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        entityType: 'PRODUCT',
        fieldKey: 'warranty_years',
        label: 'Warranty Years',
        fieldType: 'DECIMAL',
        validationRules: { min: 0, max: 25, decimalPlaces: 2 }
      }
    });
    expect(warrantyRes.statusCode).toBe(201);
    const warrantyFieldId = warrantyRes.json().data.field.id;
    const warrantyEtag = warrantyRes.headers.etag;

    const secretFieldRes = await app.inject({
      method: 'POST',
      url: '/api/v1/customization/fields',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        entityType: 'PRODUCT',
        fieldKey: 'secret_rebate',
        label: 'Supplier Rebate Code',
        fieldType: 'TEXT',
        viewPermission: PERMISSIONS.PRODUCTS_COST_VIEW,
        editPermission: PERMISSIONS.PRODUCTS_COST_EDIT
      }
    });
    expect(secretFieldRes.statusCode).toBe(201);

    // 3. Publish Versioned Form Layout
    const formV1 = await app.inject({
      method: 'POST',
      url: '/api/v1/customization/forms',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        entityType: 'PRODUCT',
        formKey: 'default_form',
        name: 'Catalog Spec Form',
        layoutMode: 'TWO_COLUMN',
        sections: [
          {
            key: 'compliance',
            title: 'Compliance & Warranty',
            columns: 2,
            fieldKeys: ['hazard_level', 'warranty_years']
          }
        ]
      }
    });
    expect(formV1.statusCode).toBe(200);
    expect(formV1.json().data.form.currentVersion).toBe(1);

    // 4. Master Data Create Enforces Custom Field Requiredness & Validation
    const missingRequiredProd = await app.inject({
      method: 'POST',
      url: '/api/v1/master-data/products',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        sku: `CF-ERR-${crypto.randomUUID().slice(0, 6)}`,
        name: 'Missing Custom Field Item',
        defaultUomId: uomId,
        sellingPrice: '150.0000'
      }
    });
    assertErrorContract(missingRequiredProd, 400, ERROR_CODES.VALIDATION_ERROR);

    const createProdOk = await app.inject({
      method: 'POST',
      url: '/api/v1/master-data/products',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        sku: `CF-OK-${crypto.randomUUID().slice(0, 6)}`,
        name: 'Industrial Lithium Battery',
        defaultUomId: uomId,
        sellingPrice: '200.0000',
        standardCost: '125.0000',
        customFields: {
          hazard_level: 'HIGH',
          warranty_years: '3.5',
          secret_rebate: '=REBATE-15PCT'
        }
      }
    });
    expect(createProdOk.statusCode).toBe(201);
    const prodId = createProdOk.json().data.product.id;

    // Owner sees full values + formula computed margin (200 - 125 = 75)
    const ownerGet = await app.inject({
      method: 'GET',
      url: `/api/v1/master-data/products/${prodId}`,
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect(ownerGet.statusCode).toBe(200);
    expect(ownerGet.json().data.product.customFields.hazard_level).toBe('HIGH');
    expect(ownerGet.json().data.product.customFields.warranty_years).toBe('3.50');
    expect(ownerGet.json().data.product.customFields.computed_margin).toBe(75);
    expect(ownerGet.json().data.product.customFields.secret_rebate).toBe('=REBATE-15PCT');

    // Catalog user WITHOUT cost perms gets stripped of secret_rebate & denied direct edit
    const catalogGet = await app.inject({
      method: 'GET',
      url: `/api/v1/master-data/products/${prodId}`,
      headers: { authorization: `Bearer ${catalogUserA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect(catalogGet.statusCode).toBe(200);
    expect(catalogGet.json().data.product.customFields.hazard_level).toBe('HIGH');
    expect('secret_rebate' in catalogGet.json().data.product.customFields).toBe(false);

    const deniedCustomWrite = await app.inject({
      method: 'PUT',
      url: `/api/v1/customization/values/PRODUCT/${prodId}`,
      headers: { authorization: `Bearer ${catalogUserA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        values: { secret_rebate: 'TAMPER' },
        validateRequired: false
      }
    });
    assertErrorContract(deniedCustomWrite, 403, ERROR_CODES.FORBIDDEN);

    // 5. Search & CSV Export (Filtered by Permissions + Formula Injection Sanitized)
    const searchPublic = await app.inject({
      method: 'GET',
      url: '/api/v1/customization/search?entityType=PRODUCT&fieldKey=hazard_level&q=high',
      headers: { authorization: `Bearer ${catalogUserA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect(searchPublic.statusCode).toBe(200);
    expect(searchPublic.json().data.entityIds).toContain(prodId);

    const searchRestricted = await app.inject({
      method: 'GET',
      url: '/api/v1/customization/search?entityType=PRODUCT&fieldKey=secret_rebate&q=rebate',
      headers: { authorization: `Bearer ${catalogUserA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect(searchRestricted.statusCode).toBe(200);
    expect(searchRestricted.json().data.matches).toHaveLength(0);

    const exportCsvRes = await app.inject({
      method: 'GET',
      url: '/api/v1/customization/export?entityType=PRODUCT&format=csv',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect(exportCsvRes.statusCode).toBe(200);
    expect(exportCsvRes.body).toContain("'=REBATE-15PCT");

    const exportCatalogUser = await app.inject({
      method: 'GET',
      url: '/api/v1/customization/export?entityType=PRODUCT&format=json',
      headers: { authorization: `Bearer ${catalogUserA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect(exportCatalogUser.statusCode).toBe(200);
    expect(exportCatalogUser.json().data.columns).not.toContain('secret_rebate');

    // 6. Schema Evolution Protection & Non-Destructive Archival
    const incompatibleChange = await app.inject({
      method: 'PATCH',
      url: `/api/v1/customization/fields/${warrantyFieldId}`,
      headers: {
        authorization: `Bearer ${ownerA.accessToken}`,
        'x-organization-id': orgAId,
        'if-match': warrantyEtag
      },
      payload: { fieldType: 'BOOLEAN' }
    });
    assertErrorContract(incompatibleChange, 422, ERROR_CODES.BUSINESS_RULE_VIOLATION);

    const archiveHazard = await app.inject({
      method: 'POST',
      url: `/api/v1/customization/fields/${hazardFieldId}/archive`,
      headers: {
        authorization: `Bearer ${ownerA.accessToken}`,
        'x-organization-id': orgAId,
        'if-match': hazardEtag
      }
    });
    expect(archiveHazard.statusCode).toBe(200);
    expect(archiveHazard.json().data.field.status).toBe('ARCHIVED');

    // 7. Cross-Tenant Isolation (`FORCE RLS`) & Audit Verification
    const crossTenantGet = await app.inject({
      method: 'GET',
      url: `/api/v1/customization/values/PRODUCT/${prodId}`,
      headers: { authorization: `Bearer ${ownerB.accessToken}`, 'x-organization-id': orgBId }
    });
    assertErrorContract(crossTenantGet, 404, ERROR_CODES.NOT_FOUND);

    const auditRes = await app.inject({
      method: 'GET',
      url: '/api/v1/audit-logs?module=customization&pageSize=25',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect(auditRes.statusCode).toBe(200);
    const actions = (auditRes.json().data.auditLogs || []).map((a) => a.action);
    expect(actions).toContain('CUSTOM_FIELD_CREATED');
    expect(actions).toContain('CUSTOM_FORM_CREATED');
    expect(actions).toContain('CUSTOM_FIELD_VALUES_UPDATED');
    expect(actions).toContain('CUSTOM_FIELD_DATASET_EXPORTED');
  }, 20000);
});
