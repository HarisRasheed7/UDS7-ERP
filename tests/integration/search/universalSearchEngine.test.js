'use strict';

const crypto = require('crypto');
const { createServerApp } = require('../../../server/src/app');
const { loadServerConfig } = require('../../../server/src/config/environment');
const { createDbPool, closeDbPool, withTransaction } = require('../../../server/src/database');
const { migrateUp } = require('../../../database/migrator');
const { PERMISSIONS, PERMISSION_SCOPES } = require('../../../shared');
const { TenantCache } = require('../../../server/src/tenancy');

describe('Phase 20 Live PostgreSQL Universal Search, Favorites, Recents, Command Center & Security', () => {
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
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@search.test`;
    const password = 'SearchSec#2026!';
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

  async function addMemberWithCustomRole(
    app,
    ownerToken,
    orgId,
    userId,
    permissionCodes,
    ensureMember = true
  ) {
    if (ensureMember) {
      await app.inject({
        method: 'POST',
        url: '/api/v1/organizations/current/members',
        headers: { authorization: `Bearer ${ownerToken}`, 'x-organization-id': orgId },
        payload: { userId, status: 'ACTIVE', isOwner: false }
      });
    }

    const uniq = crypto.randomUUID().slice(0, 8).toUpperCase();
    const roleRes = await app.inject({
      method: 'POST',
      url: '/api/v1/roles',
      headers: { authorization: `Bearer ${ownerToken}`, 'x-organization-id': orgId },
      payload: {
        code: `SEARCH_ROLE_${uniq}`,
        name: `Scoped Search Role ${uniq}`,
        description: 'Custom scoped role for Phase 20 search testing',
        grants: permissionCodes.map((code) => ({ code, effect: 'ALLOW' }))
      }
    });
    expect(roleRes.statusCode).toBe(201);
    const roleId = roleRes.json().data.role.id;

    const assignRes = await app.inject({
      method: 'POST',
      url: `/api/v1/users/${userId}/roles`,
      headers: { authorization: `Bearer ${ownerToken}`, 'x-organization-id': orgId },
      payload: { roleId, scopeType: PERMISSION_SCOPES.ORGANIZATION }
    });
    expect([200, 201]).toContain(assignRes.statusCode);
    return assignRes.json().data.assignment.id;
  }

  it('proves permission-filtered search, zero count/suggest leaks, CRUD indexing consistency, revocation against favorites/recents, rebuild recovery & RLS', async () => {
    const tokens = [];
    const tenantCache = new TenantCache();
    const externalSyncedDocs = [];

    const app = createServerApp({
      config: testConfig,
      logger: false,
      dbPool: pool,
      tenantCache,
      rateLimit: false,
      onAuthTokenIssued: (ev) => tokens.push(ev),
      searchEngineAdapter: {
        name: 'EXTERNAL_SEARCH_MIRROR',
        async upsertDocument(proj) {
          externalSyncedDocs.push(proj.entity_id || proj.entityId);
        },
        async deleteDocument() {}
      }
    });

    const ownerA = await registerVerifyLogin(app, tokens, 'srchOwnerA');
    const productViewerA = await registerVerifyLogin(app, tokens, 'srchProdOnly');
    const revocableUserA = await registerVerifyLogin(app, tokens, 'srchRevocable');
    const ownerB = await registerVerifyLogin(app, tokens, 'srchOwnerB');

    const orgARes = await app.inject({
      method: 'POST',
      url: '/api/v1/organizations',
      headers: { authorization: `Bearer ${ownerA.accessToken}` },
      payload: {
        code: `srch_org_a_${crypto.randomUUID().slice(0, 6)}`,
        name: 'Search Org A',
        defaultCurrency: 'USD'
      }
    });
    const orgAId = orgARes.json().data.organization.id;

    const orgBRes = await app.inject({
      method: 'POST',
      url: '/api/v1/organizations',
      headers: { authorization: `Bearer ${ownerB.accessToken}` },
      payload: {
        code: `srch_org_b_${crypto.randomUUID().slice(0, 6)}`,
        name: 'Search Org B',
        defaultCurrency: 'USD'
      }
    });
    const orgBId = orgBRes.json().data.organization.id;

    await addMemberWithCustomRole(app, ownerA.accessToken, orgAId, productViewerA.userId, [
      PERMISSIONS.SEARCH_GLOBAL_QUERY,
      PERMISSIONS.SEARCH_PREFERENCES_MANAGE,
      PERMISSIONS.PRODUCTS_CATALOG_VIEW
    ]);

    const custRoleAssignId = await addMemberWithCustomRole(
      app,
      ownerA.accessToken,
      orgAId,
      revocableUserA.userId,
      [
        PERMISSIONS.SEARCH_GLOBAL_QUERY,
        PERMISSIONS.SEARCH_PREFERENCES_MANAGE,
        PERMISSIONS.CUSTOMERS_PROFILE_VIEW
      ]
    );

    // Seed UOM + Product (with secret standardCost), Customer, Restricted Document, Normal Document in Org A
    const uomRes = await app.inject({
      method: 'POST',
      url: '/api/v1/master-data/uoms',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { code: 'PCS', name: 'Pieces', uomCategory: 'COUNT', isBase: true }
    });
    expect(uomRes.statusCode).toBe(201);
    const uomId = uomRes.json().data.uom.id;

    const prodRes = await app.inject({
      method: 'POST',
      url: '/api/v1/master-data/products',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        sku: 'SKU-TITAN-900',
        name: 'Industrial Titanium Gearbox',
        description: 'Heavy duty precision rotary actuator',
        productType: 'STOCK_ITEM',
        defaultUomId: uomId,
        sellingPrice: '1500.0000',
        standardCost: '777.9900'
      }
    });
    expect(prodRes.statusCode).toBe(201);
    const productId = prodRes.json().data.product.id;
    const productEtag = prodRes.headers.etag;

    const custRes = await app.inject({
      method: 'POST',
      url: '/api/v1/master-data/customers',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        customerCode: 'CUST-NW-01',
        name: 'Northwind Aerospace Corp',
        customerType: 'COMPANY',
        email: 'procurement@northwind.test'
      }
    });
    expect(custRes.statusCode).toBe(201);
    const customerId = custRes.json().data.customer.id;

    const secretDocRes = await app.inject({
      method: 'POST',
      url: '/api/v1/documents',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        title: 'Board Executive Compensation Review',
        filename: 'exec_salary_review.txt',
        mimeType: 'text/plain',
        contentBase64: Buffer.from('Confidential salary review data').toString('base64'),
        category: 'IDENTITY',
        visibilityScope: 'RESTRICTED'
      }
    });
    expect(secretDocRes.statusCode).toBe(201);
    const secretDocId = secretDocRes.json().data.document.id;
    const secretDocEtag = secretDocRes.headers.etag;

    // 1. Authorized search returns product via full-text + fuzzy trigram; confidential standardCost NEVER leaks!
    const exactProdSearch = await app.inject({
      method: 'GET',
      url: '/api/v1/search?q=Titanium',
      headers: {
        authorization: `Bearer ${productViewerA.accessToken}`,
        'x-organization-id': orgAId
      }
    });
    expect(exactProdSearch.statusCode).toBe(200);
    expect(exactProdSearch.json().data.total).toBe(1);
    expect(exactProdSearch.json().data.items[0].entityId).toBe(productId);
    expect(exactProdSearch.json().data.transportMode).toBe('EXTERNAL_SEARCH_MIRROR');

    // Typo tolerance via pg_trgm (`Titani` -> Titanium Gearbox)
    const fuzzyProdSearch = await app.inject({
      method: 'GET',
      url: '/api/v1/search?q=Titani',
      headers: {
        authorization: `Bearer ${productViewerA.accessToken}`,
        'x-organization-id': orgAId
      }
    });
    expect(fuzzyProdSearch.statusCode).toBe(200);
    expect(fuzzyProdSearch.json().data.items.some((i) => i.entityId === productId)).toBe(true);

    // Searching by confidential standardCost value MUST return 0 items!
    const costLeakSearch = await app.inject({
      method: 'GET',
      url: '/api/v1/search?q=777.9900',
      headers: {
        authorization: `Bearer ${productViewerA.accessToken}`,
        'x-organization-id': orgAId
      }
    });
    expect(costLeakSearch.statusCode).toBe(200);
    expect(costLeakSearch.json().data.total).toBe(0);

    // 2. Zero side-channel leakage on unauthorized CUSTOMER / RESTRICTED DOCUMENT across search, facets & autocomplete!
    const unauthCustSearch = await app.inject({
      method: 'GET',
      url: '/api/v1/search?q=Northwind',
      headers: {
        authorization: `Bearer ${productViewerA.accessToken}`,
        'x-organization-id': orgAId
      }
    });
    expect(unauthCustSearch.statusCode).toBe(200);
    expect(unauthCustSearch.json().data.total).toBe(0);
    expect(unauthCustSearch.json().data.facets.byEntityType.CUSTOMER).toBeUndefined();

    const secretSuggestRes = await app.inject({
      method: 'GET',
      url: '/api/v1/search/suggest?q=Board',
      headers: {
        authorization: `Bearer ${productViewerA.accessToken}`,
        'x-organization-id': orgAId
      }
    });
    expect(secretSuggestRes.statusCode).toBe(200);
    expect(secretSuggestRes.json().data.suggestions.length).toBe(0);

    // Command center hides unauthorized quick creates for read-only product viewer
    const cmdViewerRes = await app.inject({
      method: 'GET',
      url: '/api/v1/command-center',
      headers: {
        authorization: `Bearer ${productViewerA.accessToken}`,
        'x-organization-id': orgAId
      }
    });
    expect(cmdViewerRes.statusCode).toBe(200);
    expect(cmdViewerRes.json().data.commands.some((c) => c.label === 'Create Product')).toBe(false);
    expect(cmdViewerRes.json().data.commands.some((c) => c.label === 'Rebuild Search Index')).toBe(
      false
    );

    // Unauthorized bookmark attempt fails fail-closed 403!
    const unauthFavRes = await app.inject({
      method: 'POST',
      url: '/api/v1/favorites',
      headers: {
        authorization: `Bearer ${productViewerA.accessToken}`,
        'x-organization-id': orgAId
      },
      payload: {
        itemType: 'RECORD',
        entityType: 'CUSTOMER',
        entityId: customerId,
        title: 'Northwind Secret Pin',
        actionUrl: '/master-data/customers'
      }
    });
    expect(unauthFavRes.statusCode).toBe(403);

    // 3. Indexing consistency across Update -> Archive -> Permanent Purge!
    const updProdRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/master-data/products/${productId}`,
      headers: {
        authorization: `Bearer ${ownerA.accessToken}`,
        'x-organization-id': orgAId,
        'if-match': productEtag
      },
      payload: { name: 'Tungsten Carbide Actuator' }
    });
    expect(updProdRes.statusCode).toBe(200);

    // Old removed word ("Gearbox") is no longer indexed, while updated name ("Tungsten") is immediately searchable
    const afterUpdateOldQuery = await app.inject({
      method: 'GET',
      url: '/api/v1/search?q=Gearbox',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect(afterUpdateOldQuery.json().data.total).toBe(0);

    const afterUpdateNewQuery = await app.inject({
      method: 'GET',
      url: '/api/v1/search?q=Tungsten',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect(afterUpdateNewQuery.json().data.total).toBe(1);

    // Archive and then permanently purge restricted doc -> vanishes completely from owner search too!
    const archDocRes = await app.inject({
      method: 'POST',
      url: `/api/v1/documents/${secretDocId}/archive`,
      headers: {
        authorization: `Bearer ${ownerA.accessToken}`,
        'x-organization-id': orgAId,
        'if-match': secretDocEtag
      },
      payload: {}
    });
    expect(archDocRes.statusCode).toBe(200);
    const purgedDocRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/documents/${secretDocId}`,
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect([200, 204]).toContain(purgedDocRes.statusCode);

    const ownerPurgedSearch = await app.inject({
      method: 'GET',
      url: '/api/v1/search?q=Compensation',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect(ownerPurgedSearch.json().data.total).toBe(0);

    // 4. Live permission revocation against Favorites (`Access Revoked` masking) and Recents (`docs/26` Sec 156-157)!
    const pinFavRes = await app.inject({
      method: 'POST',
      url: '/api/v1/favorites',
      headers: {
        authorization: `Bearer ${revocableUserA.accessToken}`,
        'x-organization-id': orgAId
      },
      payload: {
        itemType: 'RECORD',
        entityType: 'CUSTOMER',
        entityId: customerId,
        title: 'Northwind Aerospace Corp',
        actionUrl: '/master-data/customers'
      }
    });
    expect(pinFavRes.statusCode).toBe(201);
    const favoriteId = pinFavRes.json().data.favorite.id;

    // Open favorite cleanly before revocation -> adds to Recents!
    const openFavBefore = await app.inject({
      method: 'GET',
      url: `/api/v1/favorites/${favoriteId}/open`,
      headers: {
        authorization: `Bearer ${revocableUserA.accessToken}`,
        'x-organization-id': orgAId
      }
    });
    expect(openFavBefore.statusCode).toBe(200);

    const recentsBefore = await app.inject({
      method: 'GET',
      url: '/api/v1/recents',
      headers: {
        authorization: `Bearer ${revocableUserA.accessToken}`,
        'x-organization-id': orgAId
      }
    });
    expect(recentsBefore.json().data.items.some((r) => r.entityId === customerId)).toBe(true);

    // REVOKE customer view permission from revocableUserA!
    const revokeRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/users/${revocableUserA.userId}/roles/${custRoleAssignId}`,
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect([200, 204]).toContain(revokeRes.statusCode);

    // Wait: user STILL can call /favorites (since role removed search too? Wait: check VIEWER fallback? Wait if ALL roles revoked, revocableUserA has NO search.global.query unless granted SEARCH role separately!)
    // Grant ONLY search.global.query back so we verify /search, /favorites, and /recents mask CUSTOMER specifically!
    await addMemberWithCustomRole(
      app,
      ownerA.accessToken,
      orgAId,
      revocableUserA.userId,
      [PERMISSIONS.SEARCH_GLOBAL_QUERY, PERMISSIONS.SEARCH_PREFERENCES_MANAGE],
      false
    );

    const searchAfterRevoke = await app.inject({
      method: 'GET',
      url: '/api/v1/search?q=Northwind',
      headers: {
        authorization: `Bearer ${revocableUserA.accessToken}`,
        'x-organization-id': orgAId
      }
    });
    expect(searchAfterRevoke.json().data.total).toBe(0);

    const recentsAfterRevoke = await app.inject({
      method: 'GET',
      url: '/api/v1/recents',
      headers: {
        authorization: `Bearer ${revocableUserA.accessToken}`,
        'x-organization-id': orgAId
      }
    });
    expect(recentsAfterRevoke.json().data.items.some((r) => r.entityId === customerId)).toBe(false);

    const favsAfterRevoke = await app.inject({
      method: 'GET',
      url: '/api/v1/favorites',
      headers: {
        authorization: `Bearer ${revocableUserA.accessToken}`,
        'x-organization-id': orgAId
      }
    });
    const revokedFav = favsAfterRevoke.json().data.items.find((f) => f.id === favoriteId);
    expect(revokedFav).toBeDefined();
    expect(revokedFav.accessible).toBe(false);
    expect(revokedFav.accessRevoked).toBe(true);
    expect(revokedFav.title).toBe('Restricted Item (Access Revoked)');
    expect(revokedFav.actionUrl).toBeNull();

    const openFavAfterRevoke = await app.inject({
      method: 'GET',
      url: `/api/v1/favorites/${favoriteId}/open`,
      headers: {
        authorization: `Bearer ${revocableUserA.accessToken}`,
        'x-organization-id': orgAId
      }
    });
    expect(openFavAfterRevoke.statusCode).toBe(403);

    // 5. Index failure simulation + Phase 19 background job `search.index.rebuild` recovery
    const failSync = await app.inject({
      method: 'POST',
      url: '/api/v1/search/index/sync',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { mode: 'INCREMENTAL', simulateFailure: true }
    });
    expect(failSync.statusCode).toBe(200);
    expect(failSync.json().data.checkpoint.lastSyncStatus).toBe('FAILED');

    const enqueueRebuild = await app.inject({
      method: 'POST',
      url: '/api/v1/jobs',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { jobType: 'search.index.rebuild', payload: {} }
    });
    expect(enqueueRebuild.statusCode).toBe(202);

    const workerRun = await app.inject({
      method: 'POST',
      url: '/api/v1/jobs/worker/process',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {}
    });
    expect(workerRun.statusCode).toBe(200);
    expect(workerRun.json().data.completedCount).toBe(1);

    const statusAfterRebuild = await app.inject({
      method: 'GET',
      url: '/api/v1/search/index/status',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect(statusAfterRebuild.json().data.checkpoint.lastSyncStatus).toBe('SUCCEEDED');
    expect(statusAfterRebuild.json().data.checkpoint.failedCount).toBe(0);
    expect(statusAfterRebuild.json().data.checkpoint.indexedCount).toBeGreaterThanOrEqual(4);

    // 6. Cross-tenant isolation (Org B receives 0 matches and 404 on Org A favorites under FORCE RLS)
    const crossSearch = await app.inject({
      method: 'GET',
      url: '/api/v1/search?q=Tungsten',
      headers: { authorization: `Bearer ${ownerB.accessToken}`, 'x-organization-id': orgBId }
    });
    expect(crossSearch.statusCode).toBe(200);
    expect(crossSearch.json().data.total).toBe(0);

    const crossFavOpen = await app.inject({
      method: 'GET',
      url: `/api/v1/favorites/${favoriteId}/open`,
      headers: { authorization: `Bearer ${ownerB.accessToken}`, 'x-organization-id': orgBId }
    });
    expect(crossFavOpen.statusCode).toBe(404);

    await app.close();
  }, 20000);
});
