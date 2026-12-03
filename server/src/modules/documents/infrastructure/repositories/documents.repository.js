'use strict';

const { ConflictError, NotFoundError } = require('../../../../utils/errors');

const ENTITY_TABLE_MAP = Object.freeze({
  ORGANIZATION: { table: 'organizations', idColumn: 'id', tenantColumn: 'id' },
  COMPANY: { table: 'companies', idColumn: 'id', tenantColumn: 'organization_id' },
  BRANCH: { table: 'branches', idColumn: 'id', tenantColumn: 'organization_id' },
  PRODUCT: { table: 'products', idColumn: 'id', tenantColumn: 'organization_id' },
  CUSTOMER: { table: 'customers', idColumn: 'id', tenantColumn: 'organization_id' },
  SUPPLIER: { table: 'suppliers', idColumn: 'id', tenantColumn: 'organization_id' }
});

async function listFolders(client, organizationId, filters = {}) {
  const params = [organizationId];
  const conditions = ['f.organization_id = $1'];

  if (filters.status) {
    params.push(filters.status);
    conditions.push(`f.status = $${params.length}`);
  } else {
    conditions.push(`f.status = 'ACTIVE'`);
  }

  if (filters.parentFolderId === null) {
    conditions.push('f.parent_folder_id IS NULL');
  } else if (filters.parentFolderId) {
    params.push(filters.parentFolderId);
    conditions.push(`f.parent_folder_id = $${params.length}`);
  }

  const res = await client.query(
    `SELECT f.*,
            (SELECT COUNT(*)::int FROM documents d
              WHERE d.organization_id = f.organization_id
                AND d.folder_id = f.id
                AND d.status = 'ACTIVE') AS document_count
     FROM document_folders f
     WHERE ${conditions.join(' AND ')}
     ORDER BY LOWER(f.name) ASC`,
    params
  );
  return res.rows;
}

async function findFolderById(client, organizationId, folderId) {
  const res = await client.query(
    `SELECT f.*,
            (SELECT COUNT(*)::int FROM documents d
              WHERE d.organization_id = f.organization_id
                AND d.folder_id = f.id
                AND d.status = 'ACTIVE') AS document_count
     FROM document_folders f
     WHERE f.organization_id = $1 AND f.id = $2`,
    [organizationId, folderId]
  );
  return res.rows[0] || null;
}

async function checkFolderCycle(client, organizationId, folderId, candidateParentId) {
  if (!candidateParentId) return false;
  if (candidateParentId === folderId) return true;

  const res = await client.query(
    `WITH RECURSIVE ancestors AS (
       SELECT id, parent_folder_id
       FROM document_folders
       WHERE organization_id = $1 AND id = $2
       UNION ALL
       SELECT f.id, f.parent_folder_id
       FROM document_folders f
       INNER JOIN ancestors a ON f.id = a.parent_folder_id AND f.organization_id = $1
     )
     SELECT 1 FROM ancestors WHERE id = $3 LIMIT 1`,
    [organizationId, candidateParentId, folderId]
  );
  return res.rowCount > 0;
}

async function insertFolder(client, payload) {
  const res = await client.query(
    `INSERT INTO document_folders
       (organization_id, company_id, branch_id, parent_folder_id, name, description, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [
      payload.organizationId,
      payload.companyId || null,
      payload.branchId || null,
      payload.parentFolderId || null,
      payload.name,
      payload.description || null,
      payload.createdBy || null
    ]
  );
  return res.rows[0];
}

async function updateFolder(client, organizationId, folderId, fields, expectedVersion) {
  const sets = [];
  const params = [organizationId, folderId];

  if (fields.name !== undefined) {
    params.push(fields.name);
    sets.push(`name = $${params.length}`);
  }
  if (fields.description !== undefined) {
    params.push(fields.description);
    sets.push(`description = $${params.length}`);
  }
  if (fields.parentFolderId !== undefined) {
    params.push(fields.parentFolderId);
    sets.push(`parent_folder_id = $${params.length}`);
  }
  if (fields.status !== undefined) {
    params.push(fields.status);
    sets.push(`status = $${params.length}`);
  }

  sets.push('version = version + 1');

  let versionGuard = '';
  if (expectedVersion !== undefined && expectedVersion !== null) {
    params.push(expectedVersion);
    versionGuard = ` AND version = $${params.length}`;
  }

  const res = await client.query(
    `UPDATE document_folders
     SET ${sets.join(', ')}
     WHERE organization_id = $1 AND id = $2${versionGuard}
     RETURNING *`,
    params
  );

  if (res.rowCount === 0) {
    const exists = await findFolderById(client, organizationId, folderId);
    if (!exists) {
      throw new NotFoundError('Document folder was not found.');
    }
    throw new ConflictError('Document folder was modified concurrently.', 'STALE_VERSION');
  }
  return res.rows[0];
}

async function verifyEntityTargetExists(client, organizationId, entityType, entityId) {
  const mapping = ENTITY_TABLE_MAP[entityType];
  if (!mapping) {
    // Future vertical entities (INVOICE, CONTRACT, PROJECT, ASSET, EMPLOYEE, TICKET)
    // remain forward-compatible before their vertical schema tables are migrated.
    return true;
  }

  const res = await client.query(
    `SELECT ${mapping.idColumn} FROM ${mapping.table} WHERE ${mapping.tenantColumn} = $1 AND ${mapping.idColumn} = $2`,
    [organizationId, entityId]
  );
  if (res.rowCount === 0) {
    throw new NotFoundError(
      `Target ${entityType} record (${entityId}) was not found inside active organization.`
    );
  }
  return true;
}

async function listDocuments(client, organizationId, filters = {}) {
  const params = [organizationId];
  const conditions = ['d.organization_id = $1'];

  if (filters.status) {
    params.push(filters.status);
    conditions.push(`d.status = $${params.length}`);
  } else {
    conditions.push(`d.status = 'ACTIVE'`);
  }

  if (filters.folderId === null) {
    conditions.push('d.folder_id IS NULL');
  } else if (filters.folderId) {
    params.push(filters.folderId);
    conditions.push(`d.folder_id = $${params.length}`);
  }

  if (filters.category) {
    params.push(filters.category);
    conditions.push(`d.category = $${params.length}`);
  }

  if (filters.scanStatus) {
    params.push(filters.scanStatus);
    conditions.push(`d.scan_status = $${params.length}`);
  }

  if (filters.visibilityScope) {
    params.push(filters.visibilityScope);
    conditions.push(`d.visibility_scope = $${params.length}`);
  }

  if (!filters.canManageRestricted && filters.viewerUserId) {
    params.push(filters.viewerUserId);
    conditions.push(
      `(d.visibility_scope = 'ORGANIZATION' OR d.uploaded_by = $${params.length})`
    );
  } else if (!filters.canManageRestricted) {
    conditions.push(`d.visibility_scope = 'ORGANIZATION'`);
  }

  if (filters.companyId) {
    params.push(filters.companyId);
    conditions.push(`(d.company_id IS NULL OR d.company_id = $${params.length})`);
  }

  if (filters.branchId) {
    params.push(filters.branchId);
    conditions.push(`(d.branch_id IS NULL OR d.branch_id = $${params.length})`);
  }

  if (filters.tag) {
    params.push(JSON.stringify([String(filters.tag).toLowerCase()]));
    conditions.push(`d.tags @> $${params.length}::jsonb`);
  }

  if (filters.search) {
    params.push(`%${filters.search}%`);
    conditions.push(
      `(d.title ILIKE $${params.length} OR d.original_filename ILIKE $${params.length} OR COALESCE(d.description, '') ILIKE $${params.length})`
    );
  }

  if (filters.entityType && filters.entityId) {
    params.push(filters.entityType);
    const typeIdx = params.length;
    params.push(filters.entityId);
    const idIdx = params.length;
    conditions.push(
      `EXISTS (
         SELECT 1 FROM document_links dl
         WHERE dl.organization_id = d.organization_id
           AND dl.document_id = d.id
           AND dl.entity_type = $${typeIdx}
           AND dl.entity_id = $${idIdx}
       )`
    );
  }

  const whereSql = conditions.join(' AND ');
  const countRes = await client.query(
    `SELECT COUNT(*)::int AS total FROM documents d WHERE ${whereSql}`,
    params
  );

  const limit = Math.min(Math.max(Number(filters.limit) || 25, 1), 100);
  const offset = Math.max(Number(filters.offset) || 0, 0);
  params.push(limit, offset);

  const res = await client.query(
    `SELECT d.*, f.name AS folder_name
     FROM documents d
     LEFT JOIN document_folders f
       ON f.organization_id = d.organization_id AND f.id = d.folder_id
     WHERE ${whereSql}
     ORDER BY d.updated_at DESC, d.created_at DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );

  return {
    rows: res.rows,
    total: Number(countRes.rows[0]?.total || 0)
  };
}

async function findDocumentById(client, organizationId, documentId) {
  const res = await client.query(
    `SELECT d.*, f.name AS folder_name
     FROM documents d
     LEFT JOIN document_folders f
       ON f.organization_id = d.organization_id AND f.id = d.folder_id
     WHERE d.organization_id = $1 AND d.id = $2`,
    [organizationId, documentId]
  );
  return res.rows[0] || null;
}

async function findDocumentVersions(client, organizationId, documentId) {
  const res = await client.query(
    `SELECT * FROM document_versions
     WHERE organization_id = $1 AND document_id = $2
     ORDER BY version_number DESC`,
    [organizationId, documentId]
  );
  return res.rows;
}

async function findDocumentVersion(client, organizationId, documentId, versionNumber) {
  const res = await client.query(
    `SELECT * FROM document_versions
     WHERE organization_id = $1 AND document_id = $2 AND version_number = $3`,
    [organizationId, documentId, Number(versionNumber)]
  );
  return res.rows[0] || null;
}

async function findDocumentLinks(client, organizationId, documentId) {
  const res = await client.query(
    `SELECT * FROM document_links
     WHERE organization_id = $1 AND document_id = $2
     ORDER BY created_at DESC`,
    [organizationId, documentId]
  );
  return res.rows;
}

async function listEntityAttachments(client, organizationId, entityType, entityId, filters = {}) {
  const params = [organizationId, entityType, entityId];
  const visibilityClause =
    filters.canManageRestricted || !filters.viewerUserId
      ? filters.canManageRestricted
        ? ''
        : ` AND d.visibility_scope = 'ORGANIZATION'`
      : ` AND (d.visibility_scope = 'ORGANIZATION' OR d.uploaded_by = $4)`;
  if (!filters.canManageRestricted && filters.viewerUserId) {
    params.push(filters.viewerUserId);
  }

  const res = await client.query(
    `SELECT d.*, f.name AS folder_name,
            dl.id AS link_id, dl.entity_type, dl.entity_id, dl.link_role, dl.linked_by, dl.created_at AS linked_at
     FROM document_links dl
     INNER JOIN documents d
       ON d.organization_id = dl.organization_id AND d.id = dl.document_id
     LEFT JOIN document_folders f
       ON f.organization_id = d.organization_id AND f.id = d.folder_id
     WHERE dl.organization_id = $1
       AND dl.entity_type = $2
       AND dl.entity_id = $3
       AND d.status = 'ACTIVE'${visibilityClause}
     ORDER BY dl.created_at DESC`,
    params
  );
  return res.rows;
}

async function insertDocumentHeader(client, payload) {
  const res = await client.query(
    `INSERT INTO documents
       (id, organization_id, company_id, branch_id, folder_id, title, original_filename,
        safe_extension, mime_type, byte_size, checksum_sha256, category, description, tags,
        visibility_scope, scan_status, scan_details, current_version, retention_days,
        retention_until, uploaded_by, updated_by)
     VALUES
       ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb,
        $15, $16, $17::jsonb, $18, $19, $20, $21, $22)
     RETURNING *`,
    [
      payload.id,
      payload.organizationId,
      payload.companyId || null,
      payload.branchId || null,
      payload.folderId || null,
      payload.title,
      payload.originalFilename,
      payload.safeExtension,
      payload.mimeType,
      payload.byteSize,
      payload.checksumSha256,
      payload.category,
      payload.description || null,
      JSON.stringify(payload.tags || []),
      payload.visibilityScope || 'ORGANIZATION',
      payload.scanStatus,
      JSON.stringify(payload.scanDetails || {}),
      payload.currentVersion || 1,
      payload.retentionDays ?? null,
      payload.retentionUntil || null,
      payload.uploadedBy || null,
      payload.uploadedBy || null
    ]
  );
  return res.rows[0];
}

async function insertDocumentVersion(client, payload) {
  const res = await client.query(
    `INSERT INTO document_versions
       (organization_id, document_id, version_number, storage_provider, storage_key,
        original_filename, safe_extension, mime_type, byte_size, checksum_sha256,
        scan_status, scan_details, change_note, uploaded_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14)
     RETURNING *`,
    [
      payload.organizationId,
      payload.documentId,
      payload.versionNumber,
      payload.storageProvider,
      payload.storageKey,
      payload.originalFilename,
      payload.safeExtension,
      payload.mimeType,
      payload.byteSize,
      payload.checksumSha256,
      payload.scanStatus,
      JSON.stringify(payload.scanDetails || {}),
      payload.changeNote || null,
      payload.uploadedBy || null
    ]
  );
  return res.rows[0];
}

async function advanceDocumentCurrentVersion(client, organizationId, documentId, fields, expectedVersion) {
  const params = [
    organizationId,
    documentId,
    fields.originalFilename,
    fields.safeExtension,
    fields.mimeType,
    fields.byteSize,
    fields.checksumSha256,
    fields.scanStatus,
    JSON.stringify(fields.scanDetails || {}),
    fields.currentVersion,
    fields.updatedBy || null
  ];

  let versionGuard = '';
  if (expectedVersion !== undefined && expectedVersion !== null) {
    params.push(expectedVersion);
    versionGuard = ` AND version = $${params.length}`;
  }

  const res = await client.query(
    `UPDATE documents
     SET original_filename = $3,
         safe_extension = $4,
         mime_type = $5,
         byte_size = $6,
         checksum_sha256 = $7,
         scan_status = $8,
         scan_details = $9::jsonb,
         current_version = $10,
         updated_by = $11,
         version = version + 1
     WHERE organization_id = $1 AND id = $2${versionGuard}
     RETURNING *`,
    params
  );

  if (res.rowCount === 0) {
    const exists = await findDocumentById(client, organizationId, documentId);
    if (!exists) {
      throw new NotFoundError('Document was not found.');
    }
    throw new ConflictError('Document was modified concurrently.', 'STALE_VERSION');
  }
  return res.rows[0];
}

async function updateDocumentMetadata(client, organizationId, documentId, fields, expectedVersion) {
  const sets = [];
  const params = [organizationId, documentId];

  if (fields.title !== undefined) {
    params.push(fields.title);
    sets.push(`title = $${params.length}`);
  }
  if (fields.category !== undefined) {
    params.push(fields.category);
    sets.push(`category = $${params.length}`);
  }
  if (fields.description !== undefined) {
    params.push(fields.description);
    sets.push(`description = $${params.length}`);
  }
  if (fields.tags !== undefined) {
    params.push(JSON.stringify(fields.tags));
    sets.push(`tags = $${params.length}::jsonb`);
  }
  if (fields.folderId !== undefined) {
    params.push(fields.folderId);
    sets.push(`folder_id = $${params.length}`);
  }
  if (fields.visibilityScope !== undefined) {
    params.push(fields.visibilityScope);
    sets.push(`visibility_scope = $${params.length}`);
  }
  if (fields.retentionDays !== undefined) {
    params.push(fields.retentionDays);
    sets.push(`retention_days = $${params.length}`);
    params.push(fields.retentionUntil);
    sets.push(`retention_until = $${params.length}`);
  }
  if (fields.updatedBy !== undefined) {
    params.push(fields.updatedBy);
    sets.push(`updated_by = $${params.length}`);
  }

  sets.push('version = version + 1');

  let versionGuard = '';
  if (expectedVersion !== undefined && expectedVersion !== null) {
    params.push(expectedVersion);
    versionGuard = ` AND version = $${params.length}`;
  }

  const res = await client.query(
    `UPDATE documents
     SET ${sets.join(', ')}
     WHERE organization_id = $1 AND id = $2${versionGuard}
     RETURNING *`,
    params
  );

  if (res.rowCount === 0) {
    const exists = await findDocumentById(client, organizationId, documentId);
    if (!exists) {
      throw new NotFoundError('Document was not found.');
    }
    throw new ConflictError('Document was modified concurrently.', 'STALE_VERSION');
  }
  return res.rows[0];
}

async function updateDocumentStatus(client, organizationId, documentId, fields, expectedVersion) {
  const params = [
    organizationId,
    documentId,
    fields.status,
    fields.archivedAt || null,
    fields.updatedBy || null
  ];

  let versionGuard = '';
  if (expectedVersion !== undefined && expectedVersion !== null) {
    params.push(expectedVersion);
    versionGuard = ` AND version = $${params.length}`;
  }

  const res = await client.query(
    `UPDATE documents
     SET status = $3,
         archived_at = $4,
         updated_by = $5,
         version = version + 1
     WHERE organization_id = $1 AND id = $2${versionGuard}
     RETURNING *`,
    params
  );

  if (res.rowCount === 0) {
    const exists = await findDocumentById(client, organizationId, documentId);
    if (!exists) {
      throw new NotFoundError('Document was not found.');
    }
    throw new ConflictError('Document was modified concurrently.', 'STALE_VERSION');
  }
  return res.rows[0];
}

async function insertDocumentLink(client, payload) {
  const res = await client.query(
    `INSERT INTO document_links
       (organization_id, document_id, entity_type, entity_id, link_role, linked_by)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (organization_id, document_id, entity_type, entity_id)
     DO UPDATE SET link_role = EXCLUDED.link_role
     RETURNING *`,
    [
      payload.organizationId,
      payload.documentId,
      payload.entityType,
      payload.entityId,
      payload.linkRole || 'ATTACHMENT',
      payload.linkedBy || null
    ]
  );
  return res.rows[0];
}

async function deleteDocumentLink(client, organizationId, documentId, linkId) {
  const res = await client.query(
    `DELETE FROM document_links
     WHERE organization_id = $1 AND document_id = $2 AND id = $3
     RETURNING *`,
    [organizationId, documentId, linkId]
  );
  return res.rows[0] || null;
}

async function purgeDocumentRecord(client, organizationId, documentId) {
  const res = await client.query(
    `DELETE FROM documents WHERE organization_id = $1 AND id = $2 RETURNING id`,
    [organizationId, documentId]
  );
  return res.rowCount > 0;
}

module.exports = {
  listFolders,
  findFolderById,
  checkFolderCycle,
  insertFolder,
  updateFolder,
  verifyEntityTargetExists,
  listDocuments,
  findDocumentById,
  findDocumentVersions,
  findDocumentVersion,
  findDocumentLinks,
  listEntityAttachments,
  insertDocumentHeader,
  insertDocumentVersion,
  advanceDocumentCurrentVersion,
  updateDocumentMetadata,
  updateDocumentStatus,
  insertDocumentLink,
  deleteDocumentLink,
  purgeDocumentRecord
};
