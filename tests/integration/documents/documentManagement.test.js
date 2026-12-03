'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { createApiTestApp, assertErrorContract } = require('../../helpers/apiTestHarness');
const { loadServerConfig } = require('../../../server/src/config/environment');
const { createDbPool, closeDbPool, withTransaction } = require('../../../server/src/database');
const { migrateUp } = require('../../../database/migrator');
const {
  DOCUMENT_SCAN_STATUSES,
  ERROR_CODES,
  PERMISSIONS,
  PERMISSION_SCOPES
} = require('../../../shared');
const { TenantCache } = require('../../../server/src/tenancy');

describe('Phase 14 Live PostgreSQL Document Security, Versioning, Quarantine & Linking', () => {
  let pool;
  let tempStorageDir;
  const createdUserIds = [];

  beforeAll(async () => {
    tempStorageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uds7-phase14-docs-'));
    const envConfig = loadServerConfig();
    const testConfig = loadServerConfig({
      ...process.env,
      NODE_ENV: 'test',
      DB_POOL_MAX: '10',
      TEST_DATABASE_URL: envConfig.TEST_DATABASE_URL || process.env.TEST_DATABASE_URL,
      LOCAL_STORAGE_PATH: tempStorageDir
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
    if (tempStorageDir && fs.existsSync(tempStorageDir)) {
      fs.rmSync(tempStorageDir, { recursive: true, force: true });
    }
  });

  async function registerVerifyLogin(app, tokens, prefix) {
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@documents.test`;
    const password = 'DocVault#2026!';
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

  it('enforces untrusted upload validation, private storage, AV quarantine, versioning, record linking, RBAC, and tenant isolation', async () => {
    const tokens = [];
    const tenantCache = new TenantCache();
    const app = createApiTestApp({
      dbPool: pool,
      tenantCache,
      rateLimit: false,
      configOverrides: {
        LOCAL_STORAGE_PATH: tempStorageDir
      },
      onAuthTokenIssued: (ev) => tokens.push(ev)
    });

    const ownerA = await registerVerifyLogin(app, tokens, 'docOwnerA');
    const limitedViewerA = await registerVerifyLogin(app, tokens, 'docLimitedA');
    const orgMemberDownloadOnly = await registerVerifyLogin(app, tokens, 'docDlUserA');
    const ownerB = await registerVerifyLogin(app, tokens, 'docOwnerB');

    const orgARes = await app.inject({
      method: 'POST',
      url: '/api/v1/organizations',
      headers: { authorization: `Bearer ${ownerA.accessToken}` },
      payload: {
        code: `doc_org_a_${crypto.randomUUID().slice(0, 6)}`,
        name: 'Doc Org A',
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
        code: `doc_org_b_${crypto.randomUUID().slice(0, 6)}`,
        name: 'Doc Org B',
        defaultCurrency: 'USD'
      }
    });
    expect(orgBRes.statusCode).toBe(201);
    const orgBId = orgBRes.json().data.organization.id;

    // Assign restricted-scope members in Org A
    for (const member of [
      {
        user: limitedViewerA,
        roleCode: `VIEW_META_ONLY_${crypto.randomUUID().slice(0, 4)}`,
        perms: [PERMISSIONS.DOCUMENTS_FILE_VIEW]
      },
      {
        user: orgMemberDownloadOnly,
        roleCode: `VIEW_AND_DL_${crypto.randomUUID().slice(0, 4)}`,
        perms: [PERMISSIONS.DOCUMENTS_FILE_VIEW, PERMISSIONS.DOCUMENTS_FILE_DOWNLOAD]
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
          scopeType: PERMISSION_SCOPES.ORGANIZATION
        }
      });
      expect(assignRes.statusCode).toBe(201);
    }

    // Seed Product in Org A via Master Data so we test concrete ERP record attachment
    const uomRes = await app.inject({
      method: 'POST',
      url: '/api/v1/master-data/uoms',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { code: 'PCS', name: 'Pieces', category: 'UNIT', isBase: true }
    });
    expect(uomRes.statusCode).toBe(201);
    const uomId = uomRes.json().data.uom.id;

    const prodRes = await app.inject({
      method: 'POST',
      url: '/api/v1/master-data/products',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        sku: `DOC-SKU-${crypto.randomUUID().slice(0, 6)}`,
        name: 'Attached Industrial Valve',
        defaultUomId: uomId,
        sellingPrice: '199.0000'
      }
    });
    expect(prodRes.statusCode).toBe(201);
    const productA = prodRes.json().data.product;

    // 1. Folders & Hierarchy Cycle Prevention
    const parentFolderRes = await app.inject({
      method: 'POST',
      url: '/api/v1/documents/folders',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { name: 'Engineering Specs', description: 'QA and spec sheets' }
    });
    expect(parentFolderRes.statusCode).toBe(201);
    const parentFolder = parentFolderRes.json().data.folder;

    const childFolderRes = await app.inject({
      method: 'POST',
      url: '/api/v1/documents/folders',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: { name: 'Valves Subfolder', parentFolderId: parentFolder.id }
    });
    expect(childFolderRes.statusCode).toBe(201);
    const childFolder = childFolderRes.json().data.folder;

    const cycleRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/documents/folders/${parentFolder.id}`,
      headers: {
        authorization: `Bearer ${ownerA.accessToken}`,
        'x-organization-id': orgAId,
        'if-match': `"${parentFolder.version}"`
      },
      payload: { parentFolderId: childFolder.id }
    });
    assertErrorContract(cycleRes, 422, ERROR_CODES.BUSINESS_RULE_VIOLATION);

    // 2. Negative Security Upload Rejections
    const traversalUpload = await app.inject({
      method: 'POST',
      url: '/api/v1/documents',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        filename: '../../etc/passwd.txt',
        mimeType: 'text/plain',
        contentBase64: Buffer.from('nope', 'utf8').toString('base64')
      }
    });
    assertErrorContract(traversalUpload, 400, ERROR_CODES.VALIDATION_ERROR);

    const exeUpload = await app.inject({
      method: 'POST',
      url: '/api/v1/documents',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        filename: 'dropper.exe',
        mimeType: 'application/octet-stream',
        contentBase64: Buffer.from('MZfakeexe', 'utf8').toString('base64')
      }
    });
    assertErrorContract(exeUpload, 400, ERROR_CODES.VALIDATION_ERROR);

    const spoofedPng = await app.inject({
      method: 'POST',
      url: '/api/v1/documents',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        filename: 'spoof.png',
        mimeType: 'image/png',
        contentBase64: Buffer.from('MZ\x90\x00not-a-real-png', 'latin1').toString('base64')
      }
    });
    assertErrorContract(spoofedPng, 422, ERROR_CODES.BUSINESS_RULE_VIOLATION);

    const oversizedPayload = Buffer.alloc(600000, 0x41).toString('base64');
    const oversizedUpload = await app.inject({
      method: 'POST',
      url: '/api/v1/documents',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        filename: 'too-big.txt',
        mimeType: 'text/plain',
        contentBase64: oversizedPayload
      }
    });
    assertErrorContract(oversizedUpload, 413, ERROR_CODES.PAYLOAD_TOO_LARGE);

    // 3. Valid PDF Upload + Immediate Product Linking + Private Storage Check
    const pdfV1 = Buffer.from('%PDF-1.7\n% Valid spec revision 1\n', 'utf8');
    const uploadRes = await app.inject({
      method: 'POST',
      url: '/api/v1/documents',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        title: 'Valve Engineering Spec',
        filename: 'valve-spec.pdf',
        mimeType: 'application/pdf',
        contentBase64: pdfV1.toString('base64'),
        category: 'SPECIFICATION',
        folderId: childFolder.id,
        retentionDays: 365,
        tags: ['ISO9001', 'Spec'],
        entityType: 'PRODUCT',
        entityId: productA.id,
        linkRole: 'SPEC_SHEET'
      }
    });
    expect(uploadRes.statusCode).toBe(201);
    const docA = uploadRes.json().data.document;
    let docAEtag = uploadRes.headers.etag;
    expect(docA.scanStatus).toBe(DOCUMENT_SCAN_STATUSES.CLEAN);
    expect(docA.currentVersion).toBe(1);
    expect(docA.storageKey).toBeUndefined();
    expect(docA.versions[0].storageKey).toBeUndefined();

    // Confirm binary actually lives in private org-scoped temp directory
    const orgDiskDir = path.join(tempStorageDir, 'orgs', orgAId, 'documents', docA.id);
    expect(fs.existsSync(orgDiskDir)).toBe(true);
    expect(fs.readdirSync(orgDiskDir).length).toBe(1);

    // Confirm attachment query on Product returns linked document
    const prodLinksRes = await app.inject({
      method: 'GET',
      url: `/api/v1/documents/links/PRODUCT/${productA.id}`,
      headers: {
        authorization: `Bearer ${orgMemberDownloadOnly.accessToken}`,
        'x-organization-id': orgAId
      }
    });
    expect(prodLinksRes.statusCode).toBe(200);
    expect(prodLinksRes.json().data.attachments).toHaveLength(1);
    expect(prodLinksRes.json().data.attachments[0].linkRole).toBe('SPEC_SHEET');

    // Cross-tenant link target attempt fails closed (Org B cannot link to Org A product)
    const crossTenantUpload = await app.inject({
      method: 'POST',
      url: '/api/v1/documents',
      headers: { authorization: `Bearer ${ownerB.accessToken}`, 'x-organization-id': orgBId },
      payload: {
        filename: 'orgb.txt',
        mimeType: 'text/plain',
        contentBase64: Buffer.from('orgb clean note', 'utf8').toString('base64'),
        entityType: 'PRODUCT',
        entityId: productA.id
      }
    });
    assertErrorContract(crossTenantUpload, 404, ERROR_CODES.NOT_FOUND);

    // 4. Versioning (v1 -> v2) + Immutable History Verification
    const pdfV2 = Buffer.from('%PDF-1.7\n% Updated spec revision 2 with CAD refs\n', 'utf8');
    const ver2Res = await app.inject({
      method: 'POST',
      url: `/api/v1/documents/${docA.id}/versions`,
      headers: {
        authorization: `Bearer ${ownerA.accessToken}`,
        'x-organization-id': orgAId,
        'if-match': docAEtag
      },
      payload: {
        filename: 'valve-spec-rev2.pdf',
        mimeType: 'application/pdf',
        contentBase64: pdfV2.toString('base64'),
        changeNote: 'Added thermal tolerances'
      }
    });
    expect(ver2Res.statusCode).toBe(201);
    docAEtag = ver2Res.headers.etag;
    const updatedDocA = ver2Res.json().data.document;
    expect(updatedDocA.currentVersion).toBe(2);
    expect(updatedDocA.versions).toHaveLength(2);

    // Download latest (v2) vs historical (v1)
    const dlV2 = await app.inject({
      method: 'GET',
      url: `/api/v1/documents/${docA.id}/download`,
      headers: {
        authorization: `Bearer ${orgMemberDownloadOnly.accessToken}`,
        'x-organization-id': orgAId
      }
    });
    expect(dlV2.statusCode).toBe(200);
    expect(dlV2.headers['x-content-type-options']).toBe('nosniff');
    expect(dlV2.headers['content-security-policy']).toContain('sandbox');
    expect(dlV2.rawPayload.equals(pdfV2)).toBe(true);

    const dlV1 = await app.inject({
      method: 'GET',
      url: `/api/v1/documents/${docA.id}/versions/1/download`,
      headers: {
        authorization: `Bearer ${orgMemberDownloadOnly.accessToken}`,
        'x-organization-id': orgAId
      }
    });
    expect(dlV1.statusCode).toBe(200);
    expect(dlV1.rawPayload.equals(pdfV1)).toBe(true);

    // 5. Short-Lived Signed URL Access + Anti-Guessed-URL / Cross-Tenant / Unauth / RBAC Denials
    const unauthDl = await app.inject({
      method: 'GET',
      url: `/api/v1/documents/${docA.id}/download`
    });
    assertErrorContract(unauthDl, 401, ERROR_CODES.AUTHENTICATION_REQUIRED);

    const noDownloadPerm = await app.inject({
      method: 'GET',
      url: `/api/v1/documents/${docA.id}/download`,
      headers: {
        authorization: `Bearer ${limitedViewerA.accessToken}`,
        'x-organization-id': orgAId
      }
    });
    assertErrorContract(noDownloadPerm, 403, ERROR_CODES.FORBIDDEN);

    const crossTenantGet = await app.inject({
      method: 'GET',
      url: `/api/v1/documents/${docA.id}`,
      headers: { authorization: `Bearer ${ownerB.accessToken}`, 'x-organization-id': orgBId }
    });
    assertErrorContract(crossTenantGet, 404, ERROR_CODES.NOT_FOUND);

    const signedIssue = await app.inject({
      method: 'POST',
      url: `/api/v1/documents/${docA.id}/signed-url`,
      headers: {
        authorization: `Bearer ${orgMemberDownloadOnly.accessToken}`,
        'x-organization-id': orgAId
      },
      payload: { versionNumber: 2, ttlSeconds: 60 }
    });
    expect(signedIssue.statusCode).toBe(200);
    const { downloadPath, token: signedToken } = signedIssue.json().data.signedDownload;

    const signedFetch = await app.inject({
      method: 'GET',
      url: downloadPath,
      headers: {
        authorization: `Bearer ${orgMemberDownloadOnly.accessToken}`,
        'x-organization-id': orgAId
      }
    });
    expect(signedFetch.statusCode).toBe(200);
    expect(signedFetch.rawPayload.equals(pdfV2)).toBe(true);

    // Token issued for orgMemberDownloadOnly cannot be redeemed by ownerA or across Org B
    const wrongPrincipalSigned = await app.inject({
      method: 'GET',
      url: `/api/v1/documents/${docA.id}/download?token=${encodeURIComponent(signedToken)}`,
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId }
    });
    assertErrorContract(wrongPrincipalSigned, 403, ERROR_CODES.FORBIDDEN);

    // Restricted document visibility isolation
    const restrictedRes = await app.inject({
      method: 'POST',
      url: '/api/v1/documents',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        title: 'Board Confidential Memo',
        filename: 'board-memo.txt',
        mimeType: 'text/plain',
        contentBase64: Buffer.from('Executive compensation notes', 'utf8').toString('base64'),
        visibilityScope: 'RESTRICTED'
      }
    });
    expect(restrictedRes.statusCode).toBe(201);
    const restrictedId = restrictedRes.json().data.document.id;

    const deniedRestricted = await app.inject({
      method: 'GET',
      url: `/api/v1/documents/${restrictedId}`,
      headers: {
        authorization: `Bearer ${orgMemberDownloadOnly.accessToken}`,
        'x-organization-id': orgAId
      }
    });
    assertErrorContract(deniedRestricted, 403, ERROR_CODES.FORBIDDEN);

    // 6. Malware Scan Hook Quarantine Enforcement
    const eicarRes = await app.inject({
      method: 'POST',
      url: '/api/v1/documents',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId },
      payload: {
        title: 'Suspicious Vendor Invoice',
        filename: 'eicar-test.txt',
        mimeType: 'text/plain',
        contentBase64: Buffer.from(
          'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*',
          'ascii'
        ).toString('base64')
      }
    });
    expect(eicarRes.statusCode).toBe(201);
    const quarantinedDoc = eicarRes.json().data.document;
    expect(quarantinedDoc.scanStatus).toBe(DOCUMENT_SCAN_STATUSES.QUARANTINED);

    const blockedQuarantineDl = await app.inject({
      method: 'GET',
      url: `/api/v1/documents/${quarantinedDoc.id}/download`,
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId }
    });
    assertErrorContract(blockedQuarantineDl, 422, ERROR_CODES.BUSINESS_RULE_VIOLATION);

    // 7. Archive -> Blocked Download -> Restore -> Re-Archive -> Permanent Purge cleans files on disk
    const archiveRes = await app.inject({
      method: 'POST',
      url: `/api/v1/documents/${docA.id}/archive`,
      headers: {
        authorization: `Bearer ${ownerA.accessToken}`,
        'x-organization-id': orgAId,
        'if-match': docAEtag
      }
    });
    expect(archiveRes.statusCode).toBe(200);
    docAEtag = archiveRes.headers.etag;

    const dlWhileArchived = await app.inject({
      method: 'GET',
      url: `/api/v1/documents/${docA.id}/download`,
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId }
    });
    assertErrorContract(dlWhileArchived, 422, ERROR_CODES.BUSINESS_RULE_VIOLATION);

    const restoreRes = await app.inject({
      method: 'POST',
      url: `/api/v1/documents/${docA.id}/restore`,
      headers: {
        authorization: `Bearer ${ownerA.accessToken}`,
        'x-organization-id': orgAId,
        'if-match': docAEtag
      }
    });
    expect(restoreRes.statusCode).toBe(200);
    docAEtag = restoreRes.headers.etag;

    // Cannot purge ACTIVE doc
    const purgeActiveErr = await app.inject({
      method: 'DELETE',
      url: `/api/v1/documents/${docA.id}`,
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId }
    });
    assertErrorContract(purgeActiveErr, 422, ERROR_CODES.BUSINESS_RULE_VIOLATION);

    // Archive and Purge cleanly removes all version binaries on disk
    const archive2Res = await app.inject({
      method: 'POST',
      url: `/api/v1/documents/${docA.id}/archive`,
      headers: {
        authorization: `Bearer ${ownerA.accessToken}`,
        'x-organization-id': orgAId,
        'if-match': docAEtag
      }
    });
    expect(archive2Res.statusCode).toBe(200);

    const purgeOk = await app.inject({
      method: 'DELETE',
      url: `/api/v1/documents/${docA.id}`,
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect(purgeOk.statusCode).toBe(200);
    expect(purgeOk.json().data.removedVersions).toBe(2);
    expect(fs.readdirSync(orgDiskDir)).toHaveLength(0);

    // Confirm audit trail contains lifecycle events
    const auditRes = await app.inject({
      method: 'GET',
      url: '/api/v1/audit-logs?module=documents&pageSize=25',
      headers: { authorization: `Bearer ${ownerA.accessToken}`, 'x-organization-id': orgAId }
    });
    expect(auditRes.statusCode).toBe(200);
    const actions = (auditRes.json().data.auditLogs || []).map((a) => a.action);
    expect(actions).toContain('DOCUMENT_UPLOADED');
    expect(actions).toContain('DOCUMENT_VERSION_UPLOADED');
    expect(actions).toContain('DOCUMENT_DOWNLOADED');
    expect(actions).toContain('DOCUMENT_UPLOAD_QUARANTINED');
    expect(actions).toContain('DOCUMENT_PURGED');
  });
});
