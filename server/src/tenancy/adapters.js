'use strict';

const fs = require('fs');
const path = require('path');
const { withTenantTransaction } = require('../database');
const { ForbiddenError, NotFoundError } = require('../utils/errors');
const {
  assertValidOrganizationId,
  createTenantContext,
  buildOrgCacheKey,
  buildOrgStoragePath,
  buildTenantJobEnvelope
} = require('./context');

/**
 * Tenant-partitioned cache abstraction (Phase 08 in-memory adapter; Redis-ready in Phase 19).
 * All tenant keys are forcibly prefixed with `org:{organizationId}:`.
 */
class TenantCache {
  constructor() {
    this.store = new Map();
  }

  set(tenantContext, keySegments, value, ttlMs = 300000) {
    const key = buildOrgCacheKey(
      tenantContext,
      ...(Array.isArray(keySegments) ? keySegments : [keySegments])
    );
    const expiresAt = ttlMs > 0 ? Date.now() + ttlMs : null;
    this.store.set(key, { value, expiresAt });
    return key;
  }

  get(tenantContext, keySegments) {
    const key = buildOrgCacheKey(
      tenantContext,
      ...(Array.isArray(keySegments) ? keySegments : [keySegments])
    );
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
      this.store.delete(key);
      return undefined;
    }
    return entry.value;
  }

  del(tenantContext, keySegments) {
    const key = buildOrgCacheKey(
      tenantContext,
      ...(Array.isArray(keySegments) ? keySegments : [keySegments])
    );
    return this.store.delete(key);
  }

  /**
   * Invalidates ONLY entries belonging to the specified organization without disturbing any other tenant.
   */
  invalidateOrganization(organizationId) {
    const safeOrgId = assertValidOrganizationId(organizationId);
    const prefix = `org:${safeOrgId}:`;
    let removed = 0;
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
        removed++;
      }
    }
    return removed;
  }
}

/**
 * Tenant-partitioned local file storage adapter enforcing `orgs/{organizationId}/...` confinement.
 */
class TenantStorageAdapter {
  /**
   * @param {{ basePath: string }} options
   */
  constructor({ basePath }) {
    this.basePath = path.resolve(basePath);
  }

  resolveSafeAbsolutePath(relativeStorageKey, tenantContext) {
    const organizationId = assertValidOrganizationId(tenantContext);
    const expectedPrefix = `orgs/${organizationId}/`;
    if (
      typeof relativeStorageKey !== 'string' ||
      !relativeStorageKey.startsWith(expectedPrefix) ||
      relativeStorageKey.includes('..')
    ) {
      throw new ForbiddenError('Cross-tenant or unsafe storage object key access denied.');
    }

    const fullPath = path.resolve(this.basePath, relativeStorageKey);
    const orgRoot = path.resolve(this.basePath, 'orgs', organizationId);
    if (!fullPath.startsWith(orgRoot + path.sep)) {
      throw new ForbiddenError('Resolved storage path escaped tenant sandbox.');
    }
    return fullPath;
  }

  async putObject(tenantContext, { moduleSlug, entityId, filename, content }) {
    const relativeKey = buildOrgStoragePath(tenantContext, moduleSlug, entityId, filename);
    const absPath = this.resolveSafeAbsolutePath(relativeKey, tenantContext);
    await fs.promises.mkdir(path.dirname(absPath), { recursive: true });
    await fs.promises.writeFile(absPath, content);
    return { key: relativeKey, bytes: Buffer.byteLength(content) };
  }

  async getObject(tenantContext, relativeStorageKey) {
    const absPath = this.resolveSafeAbsolutePath(relativeStorageKey, tenantContext);
    if (!fs.existsSync(absPath)) {
      throw new NotFoundError('Requested storage object was not found.');
    }
    return fs.promises.readFile(absPath);
  }
}

/**
 * Enqueues and dispatches tenant-scoped transactional outbox events/background tasks
 * strictly re-validating active tenant status and establishing PostgreSQL RLS on execution.
 */
const TenantOutboxRunner = {
  async enqueue(client, tenantContext, { eventType, aggregateType, aggregateId, payload = {} }) {
    const envelope = buildTenantJobEnvelope(tenantContext, {
      jobType: eventType,
      aggregateType,
      aggregateId,
      payload
    });

    const res = await client.query(
      `INSERT INTO domain_outbox_events
         (organization_id, event_type, aggregate_type, aggregate_id, payload, correlation_id)
       VALUES
         ($1, $2, $3, $4, $5::jsonb, $6)
       RETURNING id, organization_id, event_type, aggregate_type, aggregate_id, status, correlation_id, created_at`,
      [
        envelope.organizationId,
        eventType,
        aggregateType,
        aggregateId,
        JSON.stringify({
          ...envelope.payload,
          __tenantMeta: {
            organizationId: envelope.organizationId,
            companyId: envelope.companyId,
            branchId: envelope.branchId,
            actorUserId: envelope.actorUserId
          }
        }),
        envelope.correlationId
      ]
    );
    return res.rows[0];
  },

  /**
   * Executes pending outbox jobs strictly inside an RLS-isolated transaction for a single tenant,
   * verifying organization is ACTIVE before allowing job handlers to execute.
   */
  async processPendingForOrganization(pool, organizationId, handler) {
    const safeOrgId = assertValidOrganizationId(organizationId);
    return withTenantTransaction(pool, { organizationId: safeOrgId }, async (client) => {
      const orgRes = await client.query(
        'SELECT id, status, default_currency, timezone, locale FROM organizations WHERE id = $1 AND deleted_at IS NULL',
        [safeOrgId]
      );
      if (orgRes.rowCount === 0 || orgRes.rows[0].status !== 'ACTIVE') {
        throw new ForbiddenError(
          'Cannot execute background jobs for inactive or missing organization.'
        );
      }

      const org = orgRes.rows[0];
      const pendingRes = await client.query(
        `SELECT *
         FROM domain_outbox_events
         WHERE organization_id = $1
           AND status IN ('PENDING', 'FAILED')
           AND available_at <= NOW()
         ORDER BY created_at ASC
         FOR UPDATE SKIP LOCKED
         LIMIT 50`,
        [safeOrgId]
      );

      const processedIds = [];
      for (const row of pendingRes.rows) {
        const meta = (row.payload && row.payload.__tenantMeta) || {};
        const jobTenantContext = createTenantContext({
          organizationId: row.organization_id,
          userId: meta.actorUserId || null,
          companyId: meta.companyId || null,
          branchId: meta.branchId || null,
          actorType: 'SYSTEM_JOB',
          correlationId: row.correlation_id,
          defaultCurrency: org.default_currency,
          timezone: org.timezone,
          locale: org.locale
        });

        await handler(row, jobTenantContext, client);

        await client.query(
          `UPDATE domain_outbox_events
           SET status = 'PUBLISHED',
               attempts = attempts + 1,
               processed_at = NOW()
           WHERE id = $1`,
          [row.id]
        );
        processedIds.push(row.id);
      }

      return { organizationId: safeOrgId, processedCount: processedIds.length, processedIds };
    });
  }
};

module.exports = {
  TenantCache,
  TenantStorageAdapter,
  TenantOutboxRunner
};
