'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const {
  createTenantContext,
  assertValidOrganizationId,
  buildOrgCacheKey,
  buildPlatformCacheKey,
  buildOrgStoragePath,
  buildTenantJobEnvelope,
  TenantCache,
  TenantStorageAdapter
} = require('../../../server/src/tenancy');
const { ForbiddenError, ValidationError } = require('../../../server/src/utils/errors');

describe('Phase 08 Tenant Context Propagation, Cache, Storage & Job Envelopes', () => {
  const orgAId = crypto.randomUUID();
  const orgBId = crypto.randomUUID();
  const userId = crypto.randomUUID();

  it('constructs immutable tenantContext and fails closed without a valid UUID', () => {
    const ctx = createTenantContext({
      organizationId: orgAId,
      userId,
      isOwner: true,
      requestId: 'req_1',
      correlationId: 'corr_1'
    });

    expect(Object.isFrozen(ctx)).toBe(true);
    expect(ctx.organizationId).toBe(orgAId);
    expect(ctx.isOwner).toBe(true);

    expect(() => assertValidOrganizationId(null)).toThrow(ForbiddenError);
    expect(() => assertValidOrganizationId('not-a-uuid')).toThrow(ForbiddenError);
    expect(() => createTenantContext({ organizationId: 'invalid' })).toThrow(ForbiddenError);
  });

  it('enforces tenant-prefixed cache keys and isolates invalidation between organizations', () => {
    const cache = new TenantCache();
    const ctxA = createTenantContext({ organizationId: orgAId });
    const ctxB = createTenantContext({ organizationId: orgBId });

    const keyA = cache.set(ctxA, ['overview'], { name: 'Alpha' });
    const keyB = cache.set(ctxB, ['overview'], { name: 'Beta' });

    expect(keyA).toBe(`org:${orgAId}:overview`);
    expect(keyB).toBe(`org:${orgBId}:overview`);
    expect(buildPlatformCacheKey('locales')).toBe('platform:locales');
    expect(() => buildOrgCacheKey({ organizationId: orgAId })).toThrow(ValidationError);

    cache.invalidateOrganization(orgAId);
    expect(cache.get(ctxA, ['overview'])).toBeUndefined();
    expect(cache.get(ctxB, ['overview'])).toEqual({ name: 'Beta' });
  });

  it('partitions tenant storage paths safely and blocks traversal and cross-tenant object reads', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-tenant-storage-'));
    try {
      const storage = new TenantStorageAdapter({ basePath: tempDir });
      const ctxA = createTenantContext({ organizationId: orgAId });
      const ctxB = createTenantContext({ organizationId: orgBId });

      expect(() => buildOrgStoragePath(ctxA, 'invoices', '123', '../secret.txt')).toThrow(
        ValidationError
      );

      const saved = await storage.putObject(ctxA, {
        moduleSlug: 'organizations',
        entityId: orgAId,
        filename: 'charter.json',
        content: Buffer.from('{"confidential":"alpha"}', 'utf8')
      });

      expect(saved.key).toBe(`orgs/${orgAId}/organizations/${orgAId}/charter.json`);
      const content = await storage.getObject(ctxA, saved.key);
      expect(content.toString('utf8')).toContain('alpha');

      await expect(storage.getObject(ctxB, saved.key)).rejects.toThrow(ForbiddenError);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('preserves trusted organization context in asynchronous job envelopes', () => {
    const companyId = crypto.randomUUID();
    const ctx = createTenantContext({
      organizationId: orgAId,
      userId,
      companyId,
      correlationId: 'corr_job_01'
    });

    const envelope = buildTenantJobEnvelope(ctx, {
      jobType: 'EXPORT_ORG',
      aggregateType: 'organization',
      aggregateId: orgAId,
      payload: { format: 'csv' }
    });

    expect(envelope.organizationId).toBe(orgAId);
    expect(envelope.companyId).toBe(companyId);
    expect(envelope.actorUserId).toBe(userId);
    expect(envelope.correlationId).toBe('corr_job_01');
  });
});
