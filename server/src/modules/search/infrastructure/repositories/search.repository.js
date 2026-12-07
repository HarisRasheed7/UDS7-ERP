'use strict';

const projection = require('../../domain/projection');

async function upsertSearchEntry(client, organizationId, entry) {
  const res = await client.query(
    `INSERT INTO search_index_entries (
       organization_id, entity_type, entity_id, company_id, branch_id, owner_user_id,
       title, subtitle, identifier, category, status, searchable_text,
       required_permission, sensitivity_level, action_url, metadata, entity_updated_at, indexed_at
     )
     VALUES (
       $1, $2, $3, $4, $5, $6,
       $7, $8, $9, $10, $11, $12,
       $13, $14, $15, $16::jsonb, $17::timestamptz, NOW()
     )
     ON CONFLICT (organization_id, entity_type, entity_id)
     DO UPDATE SET
       company_id = EXCLUDED.company_id,
       branch_id = EXCLUDED.branch_id,
       owner_user_id = EXCLUDED.owner_user_id,
       title = EXCLUDED.title,
       subtitle = EXCLUDED.subtitle,
       identifier = EXCLUDED.identifier,
       category = EXCLUDED.category,
       status = EXCLUDED.status,
       searchable_text = EXCLUDED.searchable_text,
       required_permission = EXCLUDED.required_permission,
       sensitivity_level = EXCLUDED.sensitivity_level,
       action_url = EXCLUDED.action_url,
       metadata = EXCLUDED.metadata,
       entity_updated_at = EXCLUDED.entity_updated_at,
       indexed_at = NOW()
     RETURNING *`,
    [
      organizationId,
      entry.entityType,
      entry.entityId,
      entry.companyId || null,
      entry.branchId || null,
      entry.ownerUserId || null,
      entry.title,
      entry.subtitle || null,
      entry.identifier || null,
      entry.category || null,
      entry.status || 'ACTIVE',
      entry.searchableText || '',
      entry.requiredPermission,
      entry.sensitivityLevel || 'NORMAL',
      entry.actionUrl,
      JSON.stringify(entry.metadata || {}),
      entry.entityUpdatedAt instanceof Date
        ? entry.entityUpdatedAt.toISOString()
        : entry.entityUpdatedAt || new Date().toISOString()
    ]
  );
  return res.rows[0];
}

async function deleteSearchEntry(client, organizationId, entityType, entityId) {
  const res = await client.query(
    `DELETE FROM search_index_entries
     WHERE organization_id = $1 AND entity_type = $2 AND entity_id = $3
     RETURNING id`,
    [organizationId, entityType, entityId]
  );
  return res.rowCount > 0;
}

async function findSearchEntryByEntity(client, organizationId, entityType, entityId) {
  const res = await client.query(
    `SELECT *
     FROM search_index_entries
     WHERE organization_id = $1 AND entity_type = $2 AND entity_id = $3
     LIMIT 1`,
    [organizationId, entityType, entityId]
  );
  return res.rows[0] || null;
}

/**
 * Queries bounded search candidates using PostgreSQL `tsvector` ranking plus `pg_trgm`
 * fuzzy similarity and identifier prefix/substring matching.
 * NOTE: Caller MUST evaluate strict RBAC/ABAC authorization on every returned candidate
 * BEFORE deriving totals, facets, snippets, or returning items to prevent leaks!
 */
async function querySearchCandidates(client, organizationId, filters = {}) {
  const conditions = ['organization_id = $1'];
  const params = [organizationId];

  if (filters.entityType) {
    params.push(filters.entityType);
    conditions.push(`entity_type = $${params.length}`);
  }
  if (filters.status) {
    params.push(filters.status);
    conditions.push(`status = $${params.length}`);
  }
  if (filters.branchId) {
    params.push(filters.branchId);
    conditions.push(`branch_id = $${params.length}`);
  }
  if (filters.category) {
    params.push(filters.category);
    conditions.push(`LOWER(category) = LOWER($${params.length})`);
  }
  if (filters.ownerUserId) {
    params.push(filters.ownerUserId);
    conditions.push(`owner_user_id = $${params.length}`);
  }
  if (filters.dateFrom) {
    params.push(filters.dateFrom);
    conditions.push(`entity_updated_at >= $${params.length}::timestamptz`);
  }
  if (filters.dateTo) {
    params.push(filters.dateTo);
    conditions.push(`entity_updated_at <= $${params.length}::timestamptz`);
  }

  const trimmedQuery = String(filters.q || '').trim();
  let orderClause = 'entity_updated_at DESC';

  if (trimmedQuery) {
    params.push(trimmedQuery);
    const qParam = `$${params.length}`;
    params.push(`%${trimmedQuery}%`);
    const likeParam = `$${params.length}`;

    conditions.push(`(
      search_vector @@ websearch_to_tsquery('simple', ${qParam})
      OR title ILIKE ${likeParam}
      OR COALESCE(identifier, '') ILIKE ${likeParam}
      OR COALESCE(subtitle, '') ILIKE ${likeParam}
      OR similarity(title, ${qParam}) >= 0.18
      OR similarity(COALESCE(identifier, ''), ${qParam}) >= 0.25
    )`);

    orderClause = `(
      CASE WHEN LOWER(COALESCE(identifier, '')) = LOWER(${qParam}) THEN 5.0
           WHEN LOWER(title) = LOWER(${qParam}) THEN 4.0
           WHEN LOWER(title) LIKE LOWER(${qParam}) || '%' THEN 2.0
           ELSE 0 END
      + ts_rank(search_vector, websearch_to_tsquery('simple', ${qParam}))
      + GREATEST(similarity(title, ${qParam}), similarity(COALESCE(identifier, ''), ${qParam}))
    ) DESC, entity_updated_at DESC`;
  }

  const sql = `
    SELECT *
    FROM search_index_entries
    WHERE ${conditions.join(' AND ')}
    ORDER BY ${orderClause}
    LIMIT 250
  `;
  const res = await client.query(sql, params);
  return res.rows;
}

async function querySuggestCandidates(client, organizationId, q) {
  const trimmed = String(q || '').trim();
  if (!trimmed) return [];
  const res = await client.query(
    `SELECT *
     FROM search_index_entries
     WHERE organization_id = $1
       AND status <> 'ARCHIVED'
       AND (
         title ILIKE $2
         OR COALESCE(identifier, '') ILIKE $2
         OR search_vector @@ plainto_tsquery('simple', $3)
         OR similarity(title, $3) >= 0.2
       )
     ORDER BY
       (CASE WHEN LOWER(title) LIKE LOWER($3) || '%' THEN 3 ELSE 0 END
        + similarity(title, $3)) DESC,
       entity_updated_at DESC
     LIMIT 60`,
    [organizationId, `%${trimmed}%`, trimmed]
  );
  return res.rows;
}

async function getCheckpoint(client, organizationId) {
  const res = await client.query(
    `SELECT * FROM search_index_checkpoints WHERE organization_id = $1 LIMIT 1`,
    [organizationId]
  );
  return res.rows[0] || null;
}

async function upsertCheckpoint(client, organizationId, patch) {
  const countVal =
    patch.indexedCount !== undefined && patch.indexedCount !== null
      ? Number(patch.indexedCount)
      : null;
  const res = await client.query(
    `INSERT INTO search_index_checkpoints (
       organization_id, last_sync_status, last_synced_at, last_rebuilt_at,
       indexed_count, failed_count, last_error_message
     )
     VALUES (
       $1, $2, $3::timestamptz, $4::timestamptz,
       COALESCE($5::integer, 0), $6, $7
     )
     ON CONFLICT (organization_id)
     DO UPDATE SET
       last_sync_status = EXCLUDED.last_sync_status,
       last_synced_at = COALESCE(EXCLUDED.last_synced_at, search_index_checkpoints.last_synced_at),
       last_rebuilt_at = COALESCE(EXCLUDED.last_rebuilt_at, search_index_checkpoints.last_rebuilt_at),
       indexed_count = COALESCE($5::integer, search_index_checkpoints.indexed_count),
       failed_count = EXCLUDED.failed_count,
       last_error_message = EXCLUDED.last_error_message
     RETURNING *`,
    [
      organizationId,
      patch.lastSyncStatus || 'SUCCEEDED',
      patch.lastSyncedAt || null,
      patch.lastRebuiltAt || null,
      countVal,
      Number(patch.failedCount || 0),
      patch.lastErrorMessage || null
    ]
  );
  return res.rows[0];
}

/**
 * Rebuilds all authoritative entity projections across modules and removes orphans.
 */
async function rebuildAllTenantProjections(client, organizationId) {
  const builders = [
    {
      sql: 'SELECT * FROM products WHERE organization_id = $1',
      build: projection.buildProductProjection
    },
    {
      sql: 'SELECT * FROM customers WHERE organization_id = $1',
      build: projection.buildCustomerProjection
    },
    {
      sql: 'SELECT * FROM suppliers WHERE organization_id = $1',
      build: projection.buildSupplierProjection
    },
    {
      sql: 'SELECT * FROM documents WHERE organization_id = $1',
      build: projection.buildDocumentProjection
    },
    {
      sql: 'SELECT * FROM workflow_definitions WHERE organization_id = $1',
      build: projection.buildWorkflowDefinitionProjection
    },
    {
      sql: 'SELECT * FROM workflow_instances WHERE organization_id = $1',
      build: projection.buildWorkflowInstanceProjection
    },
    {
      sql: 'SELECT * FROM companies WHERE organization_id = $1',
      build: projection.buildCompanyProjection
    },
    {
      sql: 'SELECT * FROM branches WHERE organization_id = $1',
      build: projection.buildBranchProjection
    },
    {
      sql: 'SELECT * FROM background_jobs WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 100',
      build: projection.buildJobProjection
    }
  ];

  // Clear and rebuild atomically inside caller transaction to eliminate stale/purged orphans
  await client.query('DELETE FROM search_index_entries WHERE organization_id = $1', [
    organizationId
  ]);

  let indexedCount = 0;
  for (const source of builders) {
    const res = await client.query(source.sql, [organizationId]);
    for (const row of res.rows) {
      await upsertSearchEntry(client, organizationId, source.build(row));
      indexedCount++;
    }
  }

  const nowIso = new Date().toISOString();
  const checkpoint = await upsertCheckpoint(client, organizationId, {
    lastSyncStatus: 'SUCCEEDED',
    lastSyncedAt: nowIso,
    lastRebuiltAt: nowIso,
    indexedCount,
    failedCount: 0,
    lastErrorMessage: null
  });

  return { indexedCount, checkpoint };
}

async function listPendingSearchOutboxEvents(client, organizationId, limit = 50) {
  const res = await client.query(
    `SELECT *
     FROM domain_outbox_events
     WHERE organization_id = $1
       AND status IN ('PENDING', 'FAILED')
       AND available_at <= NOW()
       AND (
         event_type ILIKE 'Product%'
         OR event_type ILIKE 'PriceChanged'
         OR event_type ILIKE 'Customer%'
         OR event_type ILIKE 'Supplier%'
         OR event_type ILIKE 'document.%'
         OR event_type ILIKE 'workflow.%'
       )
     ORDER BY created_at ASC
     FOR UPDATE SKIP LOCKED
     LIMIT $2`,
    [organizationId, limit]
  );
  return res.rows;
}

async function syncSingleEntityById(client, organizationId, entityType, entityId) {
  const type = String(entityType || '').toUpperCase();
  const lookup = {
    PRODUCT: { table: 'products', build: projection.buildProductProjection },
    CUSTOMER: { table: 'customers', build: projection.buildCustomerProjection },
    SUPPLIER: { table: 'suppliers', build: projection.buildSupplierProjection },
    DOCUMENT: { table: 'documents', build: projection.buildDocumentProjection },
    WORKFLOW_DEFINITION: {
      table: 'workflow_definitions',
      build: projection.buildWorkflowDefinitionProjection
    },
    WORKFLOW_INSTANCE: {
      table: 'workflow_instances',
      build: projection.buildWorkflowInstanceProjection
    },
    COMPANY: { table: 'companies', build: projection.buildCompanyProjection },
    BRANCH: { table: 'branches', build: projection.buildBranchProjection },
    BACKGROUND_JOB: { table: 'background_jobs', build: projection.buildJobProjection }
  }[type];

  if (!lookup) return { synced: false, removed: false };

  const res = await client.query(
    `SELECT * FROM ${lookup.table} WHERE organization_id = $1 AND id = $2 LIMIT 1`,
    [organizationId, entityId]
  );
  if (res.rowCount === 0) {
    const removed = await deleteSearchEntry(client, organizationId, type, entityId);
    return { synced: false, removed };
  }

  const saved = await upsertSearchEntry(client, organizationId, lookup.build(res.rows[0]));
  return { synced: true, removed: false, entry: saved };
}

async function upsertFavorite(client, organizationId, userId, data) {
  if (data.entityId) {
    const res = await client.query(
      `INSERT INTO user_favorites (
         organization_id, user_id, item_type, entity_type, entity_id,
         title, subtitle, action_url, required_permission, company_id, branch_id, pinned_order
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (organization_id, user_id, item_type, entity_type, entity_id)
       WHERE entity_id IS NOT NULL
       DO UPDATE SET
         title = EXCLUDED.title,
         subtitle = EXCLUDED.subtitle,
         action_url = EXCLUDED.action_url,
         required_permission = EXCLUDED.required_permission,
         pinned_order = EXCLUDED.pinned_order
       RETURNING *`,
      [
        organizationId,
        userId,
        data.itemType,
        data.entityType || null,
        data.entityId,
        data.title,
        data.subtitle || null,
        data.actionUrl,
        data.requiredPermission || null,
        data.companyId || null,
        data.branchId || null,
        Number(data.pinnedOrder || 0)
      ]
    );
    return res.rows[0];
  }

  const res = await client.query(
    `INSERT INTO user_favorites (
       organization_id, user_id, item_type, entity_type, entity_id,
       title, subtitle, action_url, required_permission, company_id, branch_id, pinned_order
     )
     VALUES ($1, $2, $3, NULL, NULL, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (organization_id, user_id, item_type, action_url)
     WHERE entity_id IS NULL
     DO UPDATE SET
       title = EXCLUDED.title,
       subtitle = EXCLUDED.subtitle,
       required_permission = EXCLUDED.required_permission,
       pinned_order = EXCLUDED.pinned_order
     RETURNING *`,
    [
      organizationId,
      userId,
      data.itemType,
      data.title,
      data.subtitle || null,
      data.actionUrl,
      data.requiredPermission || null,
      data.companyId || null,
      data.branchId || null,
      Number(data.pinnedOrder || 0)
    ]
  );
  return res.rows[0];
}

async function listUserFavorites(client, organizationId, userId) {
  const res = await client.query(
    `SELECT *
     FROM user_favorites
     WHERE organization_id = $1 AND user_id = $2
     ORDER BY pinned_order ASC, created_at DESC
     LIMIT 100`,
    [organizationId, userId]
  );
  return res.rows;
}

async function findFavoriteById(client, organizationId, userId, favoriteId) {
  const res = await client.query(
    `SELECT * FROM user_favorites WHERE organization_id = $1 AND user_id = $2 AND id = $3 LIMIT 1`,
    [organizationId, userId, favoriteId]
  );
  return res.rows[0] || null;
}

async function deleteFavoriteById(client, organizationId, userId, favoriteId) {
  const res = await client.query(
    `DELETE FROM user_favorites
     WHERE organization_id = $1 AND user_id = $2 AND id = $3
     RETURNING id`,
    [organizationId, userId, favoriteId]
  );
  return res.rowCount > 0;
}

async function upsertRecentItem(client, organizationId, userId, data) {
  if (data.itemType === 'SEARCH_QUERY' && data.searchQuery) {
    const res = await client.query(
      `INSERT INTO user_recent_items (
         organization_id, user_id, item_type, entity_type, entity_id,
         title, subtitle, action_url, search_query, required_permission, company_id, branch_id
       )
       VALUES ($1, $2, 'SEARCH_QUERY', NULL, NULL, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (organization_id, user_id, LOWER(TRIM(search_query)))
       WHERE item_type = 'SEARCH_QUERY' AND search_query IS NOT NULL
       DO UPDATE SET
         access_count = user_recent_items.access_count + 1,
         last_accessed_at = NOW(),
         title = EXCLUDED.title
       RETURNING *`,
      [
        organizationId,
        userId,
        data.title || data.searchQuery,
        data.subtitle || null,
        data.actionUrl || null,
        data.searchQuery.trim(),
        data.requiredPermission || null,
        data.companyId || null,
        data.branchId || null
      ]
    );
    return res.rows[0];
  }

  if (data.entityId) {
    const res = await client.query(
      `INSERT INTO user_recent_items (
         organization_id, user_id, item_type, entity_type, entity_id,
         title, subtitle, action_url, search_query, required_permission, company_id, branch_id
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NULL, $9, $10, $11)
       ON CONFLICT (organization_id, user_id, item_type, entity_type, entity_id)
       WHERE entity_id IS NOT NULL
       DO UPDATE SET
         access_count = user_recent_items.access_count + 1,
         last_accessed_at = NOW(),
         title = EXCLUDED.title,
         subtitle = EXCLUDED.subtitle,
         action_url = EXCLUDED.action_url,
         required_permission = EXCLUDED.required_permission
       RETURNING *`,
      [
        organizationId,
        userId,
        data.itemType,
        data.entityType || null,
        data.entityId,
        data.title,
        data.subtitle || null,
        data.actionUrl || null,
        data.requiredPermission || null,
        data.companyId || null,
        data.branchId || null
      ]
    );
    return res.rows[0];
  }

  const res = await client.query(
    `INSERT INTO user_recent_items (
       organization_id, user_id, item_type, entity_type, entity_id,
       title, subtitle, action_url, search_query, required_permission, company_id, branch_id
     )
     VALUES ($1, $2, $3, NULL, NULL, $4, $5, $6, NULL, $7, $8, $9)
     ON CONFLICT (organization_id, user_id, item_type, action_url)
     WHERE entity_id IS NULL AND action_url IS NOT NULL
     DO UPDATE SET
       access_count = user_recent_items.access_count + 1,
       last_accessed_at = NOW(),
       title = EXCLUDED.title,
       subtitle = EXCLUDED.subtitle,
       required_permission = EXCLUDED.required_permission
     RETURNING *`,
    [
      organizationId,
      userId,
      data.itemType,
      data.title,
      data.subtitle || null,
      data.actionUrl || '/',
      data.requiredPermission || null,
      data.companyId || null,
      data.branchId || null
    ]
  );
  return res.rows[0];
}

async function listUserRecentItems(client, organizationId, userId, limit = 30) {
  const res = await client.query(
    `SELECT *
     FROM user_recent_items
     WHERE organization_id = $1 AND user_id = $2
     ORDER BY last_accessed_at DESC
     LIMIT $3`,
    [organizationId, userId, limit]
  );
  return res.rows;
}

async function deleteRecentItemById(client, organizationId, userId, recentId) {
  const res = await client.query(
    `DELETE FROM user_recent_items
     WHERE organization_id = $1 AND user_id = $2 AND id = $3
     RETURNING id`,
    [organizationId, userId, recentId]
  );
  return res.rowCount > 0;
}

async function clearUserRecentItems(client, organizationId, userId) {
  const res = await client.query(
    `DELETE FROM user_recent_items
     WHERE organization_id = $1 AND user_id = $2
     RETURNING id`,
    [organizationId, userId]
  );
  return res.rowCount;
}

module.exports = {
  upsertSearchEntry,
  deleteSearchEntry,
  findSearchEntryByEntity,
  querySearchCandidates,
  querySuggestCandidates,
  getCheckpoint,
  upsertCheckpoint,
  rebuildAllTenantProjections,
  listPendingSearchOutboxEvents,
  syncSingleEntityById,
  upsertFavorite,
  listUserFavorites,
  findFavoriteById,
  deleteFavoriteById,
  upsertRecentItem,
  listUserRecentItems,
  deleteRecentItemById,
  clearUserRecentItems
};
