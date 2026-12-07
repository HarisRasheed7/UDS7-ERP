'use strict';

const { AUDIT_OUTCOMES } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { evaluateAuthorization } = require('../../../authorization');
const { recordAuditEvent } = require('../../../audit');
const { ForbiddenError, NotFoundError } = require('../../../utils/errors');
const projection = require('../domain/projection');
const repo = require('../infrastructure/repositories/search.repository');

function serializeSearchEntry(row) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    entityType: row.entity_type,
    entityId: row.entity_id,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    title: row.title,
    subtitle: row.subtitle || null,
    identifier: row.identifier || null,
    category: row.category || null,
    status: row.status,
    sensitivityLevel: row.sensitivity_level,
    actionUrl: row.action_url,
    metadata: row.metadata || {},
    entityUpdatedAt: row.entity_updated_at,
    indexedAt: row.indexed_at
  };
}

function serializeCheckpoint(row, organizationId) {
  if (!row) {
    return {
      organizationId,
      lastSyncStatus: 'IDLE',
      lastSyncedAt: null,
      lastRebuiltAt: null,
      indexedCount: 0,
      failedCount: 0,
      lastErrorMessage: null
    };
  }
  return {
    organizationId: row.organization_id,
    lastSyncStatus: row.last_sync_status,
    lastSyncedAt: row.last_synced_at,
    lastRebuiltAt: row.last_rebuilt_at,
    indexedCount: Number(row.indexed_count || 0),
    failedCount: Number(row.failed_count || 0),
    lastErrorMessage: row.last_error_message || null
  };
}

function serializeFavorite(row, accessInfo = {}) {
  const revoked = Boolean(accessInfo.accessRevoked);
  return {
    id: row.id,
    organizationId: row.organization_id,
    userId: row.user_id,
    itemType: row.item_type,
    entityType: row.entity_type || null,
    entityId: row.entity_id || null,
    title: revoked && row.item_type === 'RECORD' ? 'Restricted Item (Access Revoked)' : row.title,
    subtitle: revoked ? 'Access revoked or record unavailable' : row.subtitle || null,
    actionUrl: revoked ? null : row.action_url,
    pinnedOrder: Number(row.pinned_order || 0),
    accessible: !revoked,
    accessRevoked: revoked,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function serializeRecentItem(row) {
  return {
    id: row.id,
    organizationId: row.organization_id,
    userId: row.user_id,
    itemType: row.item_type,
    entityType: row.entity_type || null,
    entityId: row.entity_id || null,
    title: row.title,
    subtitle: row.subtitle || null,
    actionUrl: row.action_url || null,
    searchQuery: row.search_query || null,
    accessCount: Number(row.access_count || 1),
    lastAccessedAt: row.last_accessed_at
  };
}

/**
 * Evaluates live RBAC + ABAC company/branch authorization with per-request memoization
 * so unauthorized search entries, counts, facets, and autocomplete hints NEVER leak.
 */
async function evaluatePermissionCached(
  { pool, tenantContext, tenantCache = null, authCache = new Map() },
  {
    permissionCode,
    companyId = null,
    branchId = null,
    sensitivityLevel = 'NORMAL',
    ownerUserId = null
  }
) {
  if (
    sensitivityLevel === 'HIGH' &&
    ownerUserId &&
    String(ownerUserId) !== String(tenantContext.userId)
  ) {
    return false;
  }
  if (!permissionCode) {
    return true;
  }

  const key = `${permissionCode}|${companyId || ''}|${branchId || ''}`;
  if (authCache.has(key)) {
    return authCache.get(key);
  }

  const decision = await evaluateAuthorization({
    pool,
    tenantContext,
    permissionCode,
    scope: {
      companyId: companyId || undefined,
      branchId: branchId || undefined
    },
    tenantCache
  });
  const allowed = Boolean(decision.allowed);
  authCache.set(key, allowed);
  return allowed;
}

async function filterAuthorizedRows(rows, ctx) {
  const authCache = ctx.authCache || new Map();
  const visible = [];
  for (const row of rows || []) {
    const allowed = await evaluatePermissionCached(
      { ...ctx, authCache },
      {
        permissionCode: row.required_permission,
        companyId: row.company_id || null,
        branchId: row.branch_id || null,
        sensitivityLevel: row.sensitivity_level || 'NORMAL',
        ownerUserId: row.owner_user_id || null
      }
    );
    if (allowed) {
      visible.push(row);
    }
  }
  return visible;
}

function buildFacetsFromAuthorizedRows(rows) {
  const byEntityType = {};
  const byStatus = {};
  for (const row of rows) {
    byEntityType[row.entity_type] = (byEntityType[row.entity_type] || 0) + 1;
    byStatus[row.status] = (byStatus[row.status] || 0) + 1;
  }
  return { byEntityType, byStatus };
}

/**
 * Synchronous transactional projection helper invoked by domain modules cleanly
 * within the originating PostgreSQL transaction so creates/updates/archives roll back atomically.
 */
async function syncEntityInTx(client, organizationId, entry, searchAdapter = null) {
  const saved = await repo.upsertSearchEntry(client, organizationId, entry);
  if (searchAdapter) {
    await searchAdapter.notifyUpsert(saved);
  }
  return saved;
}

async function removeEntityInTx(
  client,
  organizationId,
  entityType,
  entityId,
  searchAdapter = null
) {
  const removed = await repo.deleteSearchEntry(client, organizationId, entityType, entityId);
  if (searchAdapter) {
    await searchAdapter.notifyDelete(organizationId, entityType, entityId);
  }
  return removed;
}

/**
 * Executes permission-aware global search across tenant projections, computing facets,
 * totals, and paginated slices strictly AFTER per-record RBAC/ABAC filtering.
 */
async function globalSearch({
  pool,
  tenantContext,
  tenantCache = null,
  searchAdapter = null,
  query = {}
}) {
  const q = String(query.q || '').trim();
  const page = Math.max(1, Number(query.page || 1));
  const pageSize = Math.min(Math.max(1, Number(query.pageSize || 20)), 50);

  const rawCandidates = await withTenantTransaction(pool, tenantContext, async (client) => {
    const candidates = await repo.querySearchCandidates(
      client,
      tenantContext.organizationId,
      query
    );
    if (q.length >= 2 && tenantContext.userId) {
      await repo.upsertRecentItem(client, tenantContext.organizationId, tenantContext.userId, {
        itemType: 'SEARCH_QUERY',
        title: `Search: ${q}`,
        searchQuery: q,
        actionUrl: `/search?q=${encodeURIComponent(q)}`
      });
    }
    return candidates;
  });

  const authorized = await filterAuthorizedRows(rawCandidates, {
    pool,
    tenantContext,
    tenantCache
  });
  const facets = buildFacetsFromAuthorizedRows(authorized);
  const total = authorized.length;
  const start = (page - 1) * pageSize;
  const pageItems = authorized.slice(start, start + pageSize).map(serializeSearchEntry);

  return {
    items: pageItems,
    total,
    page,
    pageSize,
    facets,
    transportMode: searchAdapter ? searchAdapter.mode : 'POSTGRES_PGTRGM_FTS'
  };
}

/**
 * Returns permission-filtered autocomplete suggestions without revealing unauthorized records.
 */
async function suggestSearch({ pool, tenantContext, tenantCache = null, query = {} }) {
  const q = String(query.q || '').trim();
  const limit = Math.min(Math.max(1, Number(query.limit || 8)), 20);
  if (!q) {
    return { suggestions: [] };
  }

  const rawCandidates = await withTenantTransaction(pool, tenantContext, (client) =>
    repo.querySuggestCandidates(client, tenantContext.organizationId, q)
  );
  const authorized = await filterAuthorizedRows(rawCandidates, {
    pool,
    tenantContext,
    tenantCache
  });

  return {
    suggestions: authorized.slice(0, limit).map((row) => ({
      id: row.id,
      entityType: row.entity_type,
      entityId: row.entity_id,
      title: row.title,
      identifier: row.identifier || null,
      subtitle: row.subtitle || null,
      actionUrl: row.action_url
    }))
  };
}

async function listFavorites({ pool, tenantContext, tenantCache = null }) {
  const { rows, entryByKey } = await withTenantTransaction(pool, tenantContext, async (client) => {
    const favRows = await repo.listUserFavorites(
      client,
      tenantContext.organizationId,
      tenantContext.userId
    );
    const map = new Map();
    for (const r of favRows) {
      if (r.item_type === 'RECORD' && r.entity_type && r.entity_id) {
        const entry = await repo.findSearchEntryByEntity(
          client,
          tenantContext.organizationId,
          r.entity_type,
          r.entity_id
        );
        map.set(`${r.entity_type}:${r.entity_id}`, entry);
      }
    }
    return { rows: favRows, entryByKey: map };
  });

  const authCache = new Map();
  const checked = [];
  for (const row of rows) {
    let allowed = await evaluatePermissionCached(
      { pool, tenantContext, tenantCache, authCache },
      {
        permissionCode: row.required_permission || null,
        companyId: row.company_id || null,
        branchId: row.branch_id || null
      }
    );

    if (allowed && row.item_type === 'RECORD' && row.entity_type && row.entity_id) {
      const projectionRow = entryByKey.get(`${row.entity_type}:${row.entity_id}`);
      if (!projectionRow || projectionRow.status === 'ARCHIVED') {
        allowed = false;
      } else {
        allowed = await evaluatePermissionCached(
          { pool, tenantContext, tenantCache, authCache },
          {
            permissionCode: projectionRow.required_permission,
            companyId: projectionRow.company_id || null,
            branchId: projectionRow.branch_id || null,
            sensitivityLevel: projectionRow.sensitivity_level || 'NORMAL',
            ownerUserId: projectionRow.owner_user_id || null
          }
        );
      }
    }

    checked.push(serializeFavorite(row, { accessRevoked: !allowed }));
  }

  return { items: checked };
}

async function addFavorite({ pool, tenantContext, tenantCache = null, payload }) {
  if (payload.itemType === 'RECORD' && payload.entityType && payload.entityId) {
    const entry = await withTenantTransaction(pool, tenantContext, (client) =>
      repo.findSearchEntryByEntity(
        client,
        tenantContext.organizationId,
        payload.entityType,
        payload.entityId
      )
    );
    if (!entry) {
      throw new NotFoundError('Referenced record was not found in active organization.');
    }

    const allowed = await evaluatePermissionCached(
      { pool, tenantContext, tenantCache },
      {
        permissionCode: entry.required_permission,
        companyId: entry.company_id || null,
        branchId: entry.branch_id || null,
        sensitivityLevel: entry.sensitivity_level || 'NORMAL',
        ownerUserId: entry.owner_user_id || null
      }
    );
    if (!allowed) {
      throw new ForbiddenError('Cannot favorite a record without view permission.');
    }

    payload = {
      ...payload,
      requiredPermission: entry.required_permission,
      companyId: entry.company_id || null,
      branchId: entry.branch_id || null,
      actionUrl: entry.action_url
    };
  }

  const saved = await withTenantTransaction(pool, tenantContext, (client) =>
    repo.upsertFavorite(client, tenantContext.organizationId, tenantContext.userId, payload)
  );
  return { favorite: serializeFavorite(saved, { accessRevoked: false }) };
}

async function openFavorite({ pool, tenantContext, tenantCache = null, favoriteId }) {
  const fav = await withTenantTransaction(pool, tenantContext, (client) =>
    repo.findFavoriteById(client, tenantContext.organizationId, tenantContext.userId, favoriteId)
  );
  if (!fav) {
    throw new NotFoundError('Favorite bookmark was not found.');
  }

  let permissionCode = fav.required_permission || null;
  let companyId = fav.company_id || null;
  let branchId = fav.branch_id || null;

  if (fav.item_type === 'RECORD' && fav.entity_type && fav.entity_id) {
    const projectionRow = await withTenantTransaction(pool, tenantContext, (client) =>
      repo.findSearchEntryByEntity(
        client,
        tenantContext.organizationId,
        fav.entity_type,
        fav.entity_id
      )
    );
    if (!projectionRow || projectionRow.status === 'ARCHIVED') {
      throw new ForbiddenError('Access revoked or target record no longer available.');
    }
    permissionCode = projectionRow.required_permission;
    companyId = projectionRow.company_id || null;
    branchId = projectionRow.branch_id || null;
  }

  const allowed = await evaluatePermissionCached(
    { pool, tenantContext, tenantCache },
    { permissionCode, companyId, branchId }
  );
  if (!allowed) {
    throw new ForbiddenError('Access to this favorited item has been revoked.');
  }

  await withTenantTransaction(pool, tenantContext, (client) =>
    repo.upsertRecentItem(client, tenantContext.organizationId, tenantContext.userId, {
      itemType: fav.item_type === 'PAGE' ? 'PAGE' : 'RECORD',
      entityType: fav.entity_type || null,
      entityId: fav.entity_id || null,
      title: fav.title,
      subtitle: fav.subtitle || null,
      actionUrl: fav.action_url,
      requiredPermission: permissionCode,
      companyId,
      branchId
    })
  );

  return {
    accessible: true,
    favorite: serializeFavorite(fav, { accessRevoked: false })
  };
}

async function removeFavorite({ pool, tenantContext, favoriteId }) {
  const deleted = await withTenantTransaction(pool, tenantContext, (client) =>
    repo.deleteFavoriteById(client, tenantContext.organizationId, tenantContext.userId, favoriteId)
  );
  if (!deleted) {
    throw new NotFoundError('Favorite bookmark was not found.');
  }
  return { deleted: true, id: favoriteId };
}

async function listRecents({ pool, tenantContext, tenantCache = null }) {
  const { rows, entryByKey } = await withTenantTransaction(pool, tenantContext, async (client) => {
    const recRows = await repo.listUserRecentItems(
      client,
      tenantContext.organizationId,
      tenantContext.userId,
      30
    );
    const map = new Map();
    for (const r of recRows) {
      if (r.item_type === 'RECORD' && r.entity_type && r.entity_id) {
        const entry = await repo.findSearchEntryByEntity(
          client,
          tenantContext.organizationId,
          r.entity_type,
          r.entity_id
        );
        map.set(`${r.entity_type}:${r.entity_id}`, entry);
      }
    }
    return { rows: recRows, entryByKey: map };
  });

  const authCache = new Map();
  const visible = [];
  for (const row of rows) {
    if (row.item_type === 'SEARCH_QUERY') {
      visible.push(serializeRecentItem(row));
      continue;
    }

    let allowed = await evaluatePermissionCached(
      { pool, tenantContext, tenantCache, authCache },
      {
        permissionCode: row.required_permission || null,
        companyId: row.company_id || null,
        branchId: row.branch_id || null
      }
    );

    if (allowed && row.item_type === 'RECORD' && row.entity_type && row.entity_id) {
      const projectionRow = entryByKey.get(`${row.entity_type}:${row.entity_id}`);
      if (!projectionRow || projectionRow.status === 'ARCHIVED') {
        allowed = false;
      } else {
        allowed = await evaluatePermissionCached(
          { pool, tenantContext, tenantCache, authCache },
          {
            permissionCode: projectionRow.required_permission,
            companyId: projectionRow.company_id || null,
            branchId: projectionRow.branch_id || null,
            sensitivityLevel: projectionRow.sensitivity_level || 'NORMAL',
            ownerUserId: projectionRow.owner_user_id || null
          }
        );
      }
    }

    if (allowed) {
      visible.push(serializeRecentItem(row));
    }
  }

  return { items: visible };
}

async function recordRecentItem({ pool, tenantContext, tenantCache = null, payload }) {
  if (payload.itemType === 'RECORD' && payload.entityType && payload.entityId) {
    const entry = await withTenantTransaction(pool, tenantContext, (client) =>
      repo.findSearchEntryByEntity(
        client,
        tenantContext.organizationId,
        payload.entityType,
        payload.entityId
      )
    );
    if (!entry) {
      throw new NotFoundError('Referenced record was not found in active organization.');
    }
    const allowed = await evaluatePermissionCached(
      { pool, tenantContext, tenantCache },
      {
        permissionCode: entry.required_permission,
        companyId: entry.company_id || null,
        branchId: entry.branch_id || null
      }
    );
    if (!allowed) {
      throw new ForbiddenError('Cannot record recent item without view authorization.');
    }
    payload = {
      ...payload,
      requiredPermission: entry.required_permission,
      companyId: entry.company_id || null,
      branchId: entry.branch_id || null,
      actionUrl: payload.actionUrl || entry.action_url
    };
  }

  const saved = await withTenantTransaction(pool, tenantContext, (client) =>
    repo.upsertRecentItem(client, tenantContext.organizationId, tenantContext.userId, payload)
  );
  return { recent: serializeRecentItem(saved) };
}

async function removeRecent({ pool, tenantContext, recentId }) {
  const deleted = await withTenantTransaction(pool, tenantContext, (client) =>
    repo.deleteRecentItemById(client, tenantContext.organizationId, tenantContext.userId, recentId)
  );
  if (!deleted) {
    throw new NotFoundError('Recent item was not found.');
  }
  return { deleted: true, id: recentId };
}

async function clearRecents({ pool, tenantContext }) {
  const removedCount = await withTenantTransaction(pool, tenantContext, (client) =>
    repo.clearUserRecentItems(client, tenantContext.organizationId, tenantContext.userId)
  );
  return { cleared: true, removedCount };
}

/**
 * Returns permission-aware Command Center commands + authorized favorites + authorized recents.
 */
async function getCommandCenter({ pool, tenantContext, tenantCache = null }) {
  const authCache = new Map();
  const catalog = projection.buildCommandCenterCatalog();
  const commands = [];

  for (const cmd of catalog) {
    const allowed = await evaluatePermissionCached(
      { pool, tenantContext, tenantCache, authCache },
      {
        permissionCode: cmd.requiredPermission,
        companyId: tenantContext.companyId || null,
        branchId: tenantContext.branchId || null
      }
    );
    if (allowed) {
      commands.push({
        id: cmd.id,
        kind: cmd.kind,
        label: cmd.label,
        description: cmd.description,
        href: cmd.href,
        sectionLabel: cmd.sectionLabel
      });
    }
  }

  const [favoritesRes, recentsRes] = await Promise.all([
    listFavorites({ pool, tenantContext, tenantCache }),
    listRecents({ pool, tenantContext, tenantCache })
  ]);

  return {
    commands,
    favorites: favoritesRes.items.filter((f) => f.accessible),
    recents: recentsRes.items
  };
}

function resolveOutboxEntityRef(outboxRow) {
  const agg = String(outboxRow.aggregate_type || '').toUpperCase();
  const ev = String(outboxRow.event_type || '').toLowerCase();
  let entityType = null;
  if (agg === 'PRODUCT' || ev.includes('product') || ev === 'pricechanged') entityType = 'PRODUCT';
  else if (agg === 'CUSTOMER' || ev.includes('customer')) entityType = 'CUSTOMER';
  else if (agg === 'SUPPLIER' || ev.includes('supplier')) entityType = 'SUPPLIER';
  else if (agg === 'DOCUMENT' || ev.includes('document')) entityType = 'DOCUMENT';
  else if (agg === 'WORKFLOW_DEFINITION' || ev.includes('workflow.definition'))
    entityType = 'WORKFLOW_DEFINITION';
  else if (agg === 'WORKFLOW_INSTANCE' || ev.includes('workflow')) entityType = 'WORKFLOW_INSTANCE';
  return { entityType, entityId: outboxRow.aggregate_id };
}

async function getIndexStatus({ pool, tenantContext, searchAdapter = null }) {
  const row = await withTenantTransaction(pool, tenantContext, (client) =>
    repo.getCheckpoint(client, tenantContext.organizationId)
  );
  return {
    checkpoint: serializeCheckpoint(row, tenantContext.organizationId),
    transportMode: searchAdapter ? searchAdapter.mode : 'POSTGRES_PGTRGM_FTS'
  };
}

/**
 * Reconciles incremental search outbox updates or executes full atomic tenant reindex/rebuild,
 * tracking failure & recovery metrics cleanly in `search_index_checkpoints`.
 */
async function syncOrRebuildIndex({
  pool,
  tenantContext,
  searchAdapter = null,
  mode = 'INCREMENTAL',
  simulateFailure = false,
  context = {}
}) {
  if (simulateFailure) {
    const failedCheckpoint = await withTenantTransaction(pool, tenantContext, async (client) => {
      const existing = await repo.getCheckpoint(client, tenantContext.organizationId);
      const cp = await repo.upsertCheckpoint(client, tenantContext.organizationId, {
        lastSyncStatus: 'FAILED',
        indexedCount: existing ? existing.indexed_count : null,
        failedCount: (existing?.failed_count || 0) + 1,
        lastErrorMessage: 'Simulated search indexer synchronization failure'
      });

      await recordAuditEvent(client, tenantContext, {
        action: 'SEARCH_INDEX_SYNC_FAILED',
        entityType: 'SEARCH_INDEX',
        outcome: AUDIT_OUTCOMES.FAILURE,
        module: 'search',
        summary: 'Search index synchronization failed and entered recovery state',
        newState: { mode, failedCount: cp.failed_count },
        ipAddress: context.ip || null
      });
      return cp;
    });

    return {
      mode,
      recovered: false,
      checkpoint: serializeCheckpoint(failedCheckpoint, tenantContext.organizationId),
      transportMode: searchAdapter ? searchAdapter.mode : 'POSTGRES_PGTRGM_FTS'
    };
  }

  return withTenantTransaction(pool, tenantContext, async (client) => {
    if (mode === 'REBUILD') {
      const { indexedCount, checkpoint } = await repo.rebuildAllTenantProjections(
        client,
        tenantContext.organizationId
      );

      await recordAuditEvent(client, tenantContext, {
        action: 'SEARCH_INDEX_REBUILT',
        entityType: 'SEARCH_INDEX',
        outcome: AUDIT_OUTCOMES.SUCCESS,
        module: 'search',
        summary: `Rebuilt search index across ${indexedCount} tenant records`,
        newState: { indexedCount },
        ipAddress: context.ip || null
      });

      return {
        mode: 'REBUILD',
        indexedCount,
        checkpoint: serializeCheckpoint(checkpoint, tenantContext.organizationId),
        transportMode: searchAdapter ? searchAdapter.mode : 'POSTGRES_PGTRGM_FTS'
      };
    }

    const outboxRows = await repo.listPendingSearchOutboxEvents(
      client,
      tenantContext.organizationId,
      50
    );
    let syncedCount = 0;
    let removedCount = 0;

    for (const row of outboxRows) {
      const { entityType, entityId } = resolveOutboxEntityRef(row);
      if (entityType && entityId) {
        const res = await repo.syncSingleEntityById(
          client,
          tenantContext.organizationId,
          entityType,
          entityId
        );
        if (res.synced) syncedCount++;
        if (res.removed) removedCount++;
      }
      await client.query(
        `UPDATE domain_outbox_events
         SET status = 'PUBLISHED', attempts = attempts + 1, processed_at = NOW()
         WHERE id = $1`,
        [row.id]
      );
    }

    const totalCountRes = await client.query(
      'SELECT COUNT(*)::int AS cnt FROM search_index_entries WHERE organization_id = $1',
      [tenantContext.organizationId]
    );
    const totalIndexed = Number(totalCountRes.rows[0]?.cnt || 0);

    const checkpoint = await repo.upsertCheckpoint(client, tenantContext.organizationId, {
      lastSyncStatus: 'SUCCEEDED',
      lastSyncedAt: new Date().toISOString(),
      indexedCount: totalIndexed,
      failedCount: 0,
      lastErrorMessage: null
    });

    return {
      mode: 'INCREMENTAL',
      syncedCount,
      removedCount,
      indexedCount: totalIndexed,
      checkpoint: serializeCheckpoint(checkpoint, tenantContext.organizationId),
      transportMode: searchAdapter ? searchAdapter.mode : 'POSTGRES_PGTRGM_FTS'
    };
  });
}

module.exports = {
  syncEntityInTx,
  removeEntityInTx,
  globalSearch,
  suggestSearch,
  listFavorites,
  addFavorite,
  openFavorite,
  removeFavorite,
  listRecents,
  recordRecentItem,
  removeRecent,
  clearRecents,
  getCommandCenter,
  getIndexStatus,
  syncOrRebuildIndex
};
