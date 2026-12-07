'use strict';

const crypto = require('crypto');
const {
  AUDIT_OUTCOMES,
  DEFAULT_MAX_DOCUMENT_BYTES,
  DOCUMENT_SCAN_STATUSES,
  DOCUMENT_STATUSES,
  DOCUMENT_VISIBILITY_SCOPES,
  PERMISSIONS
} = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { assertAuthorized, evaluateAuthorization } = require('../../../authorization');
const { recordAuditEvent } = require('../../../audit');
const { TenantOutboxRunner } = require('../../../tenancy');
const { assertOptimisticLock, formatEtag } = require('../../../utils/concurrency');
const { BusinessRuleError, ForbiddenError, NotFoundError } = require('../../../utils/errors');
const { createDocumentStorageProvider } = require('../adapters/storageProvider');
const { removeEntityInTx, searchProjection, syncEntityInTx } = require('../../search');
const domain = require('../domain/validation');
const repo = require('../infrastructure/repositories/documents.repository');

async function emitDocumentAuditAndOutbox(
  client,
  tenantContext,
  {
    action,
    entityType = 'DOCUMENT',
    entityId,
    summary,
    previousState = null,
    newState = null,
    metadata = {},
    outboxEventType = null,
    outboxPayload = {},
    context = {}
  }
) {
  await recordAuditEvent(client, tenantContext, {
    action,
    entityType,
    entityId,
    outcome: AUDIT_OUTCOMES.SUCCESS,
    module: 'documents',
    summary,
    previousState,
    newState,
    metadata,
    ipAddress: context.ip || null
  });

  if (outboxEventType) {
    await TenantOutboxRunner.enqueue(client, tenantContext, {
      eventType: outboxEventType,
      aggregateType: entityType,
      aggregateId: entityId,
      payload: outboxPayload
    });
  }
}

async function canManageRestrictedDocuments({ pool, tenantContext, tenantCache = null }) {
  const decision = await evaluateAuthorization({
    pool,
    tenantContext,
    permissionCode: PERMISSIONS.DOCUMENTS_ADMIN_MANAGE,
    scope: {
      companyId: tenantContext.companyId || undefined,
      branchId: tenantContext.branchId || undefined
    },
    tenantCache
  });
  return Boolean(decision?.allowed);
}

async function assertDocumentScopedAccess({
  pool,
  tenantContext,
  tenantCache = null,
  documentRow,
  permissionCode
}) {
  await assertAuthorized({
    pool,
    tenantContext,
    permissionCode,
    scope: {
      companyId: documentRow.company_id || tenantContext.companyId || undefined,
      branchId: documentRow.branch_id || tenantContext.branchId || undefined
    },
    tenantCache
  });

  if (documentRow.visibility_scope === DOCUMENT_VISIBILITY_SCOPES.RESTRICTED) {
    const adminDecision = await evaluateAuthorization({
      pool,
      tenantContext,
      permissionCode: PERMISSIONS.DOCUMENTS_ADMIN_MANAGE,
      scope: {
        companyId: documentRow.company_id || tenantContext.companyId || undefined,
        branchId: documentRow.branch_id || tenantContext.branchId || undefined
      },
      tenantCache
    });
    const isUploader = Boolean(
      tenantContext.userId && documentRow.uploaded_by === tenantContext.userId
    );
    if (!adminDecision?.allowed && !isUploader) {
      throw new ForbiddenError(
        'Restricted documents require document administration permission or uploader ownership.'
      );
    }
  }
}

function resolveUploadLimitBytes(config = {}) {
  const bodyLimit = Number(config.API_BODY_LIMIT_BYTES) || 1048576;
  const maxSafeForBase64 = Math.floor(bodyLimit * 0.72);
  return Math.min(DEFAULT_MAX_DOCUMENT_BYTES, Math.max(1024, maxSafeForBase64));
}

async function listFolders({ pool, tenantContext, query = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const rows = await repo.listFolders(client, tenantContext.organizationId, {
      parentFolderId: query.parentFolderId === 'null' ? null : query.parentFolderId || undefined,
      status: query.status || undefined
    });
    return rows.map(domain.serializeFolder);
  });
}

async function createFolder({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await assertAuthorized({
    pool,
    tenantContext,
    permissionCode: PERMISSIONS.DOCUMENTS_FILE_UPLOAD,
    scope: {
      companyId: payload.companyId || tenantContext.companyId || undefined,
      branchId: payload.branchId || tenantContext.branchId || undefined
    },
    tenantCache
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    if (payload.parentFolderId) {
      const parent = await repo.findFolderById(
        client,
        tenantContext.organizationId,
        payload.parentFolderId
      );
      if (!parent || parent.status !== DOCUMENT_STATUSES.ACTIVE) {
        throw new NotFoundError('Specified parent document folder was not found.');
      }
    }

    const row = await repo.insertFolder(client, {
      organizationId: tenantContext.organizationId,
      companyId: payload.companyId || tenantContext.companyId || null,
      branchId: payload.branchId || tenantContext.branchId || null,
      parentFolderId: payload.parentFolderId || null,
      name: payload.name,
      description: payload.description || null,
      createdBy: tenantContext.userId || null
    });

    await emitDocumentAuditAndOutbox(client, tenantContext, {
      action: 'DOCUMENT_FOLDER_CREATED',
      entityType: 'DOCUMENT_FOLDER',
      entityId: row.id,
      summary: `Created document folder "${row.name}"`,
      newState: domain.serializeFolder(row),
      outboxEventType: 'document.folder.created',
      outboxPayload: { folderId: row.id, name: row.name },
      context
    });

    return domain.serializeFolder(row);
  });
}

async function updateFolder({ pool, tenantContext, folderId, payload, ifMatch, context = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const existing = await repo.findFolderById(client, tenantContext.organizationId, folderId);
    if (!existing) {
      throw new NotFoundError('Document folder was not found.');
    }

    const expectedVersion = assertOptimisticLock(ifMatch, existing.version);

    if (payload.parentFolderId !== undefined && payload.parentFolderId !== null) {
      const parent = await repo.findFolderById(
        client,
        tenantContext.organizationId,
        payload.parentFolderId
      );
      if (!parent || parent.status !== DOCUMENT_STATUSES.ACTIVE) {
        throw new NotFoundError('Specified parent document folder was not found.');
      }
      const hasCycle = await repo.checkFolderCycle(
        client,
        tenantContext.organizationId,
        folderId,
        payload.parentFolderId
      );
      if (hasCycle) {
        throw new BusinessRuleError(
          'Folder hierarchy cycle detected: a folder cannot be nested beneath itself or its descendant.'
        );
      }
    }

    const updated = await repo.updateFolder(
      client,
      tenantContext.organizationId,
      folderId,
      payload,
      expectedVersion
    );

    await emitDocumentAuditAndOutbox(client, tenantContext, {
      action: 'DOCUMENT_FOLDER_UPDATED',
      entityType: 'DOCUMENT_FOLDER',
      entityId: updated.id,
      summary: `Updated document folder "${updated.name}"`,
      previousState: domain.serializeFolder(existing),
      newState: domain.serializeFolder(updated),
      context
    });

    return domain.serializeFolder(updated);
  });
}

async function listDocuments({ pool, tenantContext, tenantCache = null, query = {} }) {
  const canManageRestricted = await canManageRestrictedDocuments({
    pool,
    tenantContext,
    tenantCache
  });

  const page = Math.max(Number(query.page) || 1, 1);
  const pageSize = Math.min(Math.max(Number(query.pageSize) || 25, 1), 100);
  const offset = (page - 1) * pageSize;

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const { rows, total } = await repo.listDocuments(client, tenantContext.organizationId, {
      status: query.status || DOCUMENT_STATUSES.ACTIVE,
      category: query.category || undefined,
      folderId: query.folderId === 'null' ? null : query.folderId || undefined,
      scanStatus: query.scanStatus || undefined,
      visibilityScope: query.visibilityScope || undefined,
      entityType: query.entityType || undefined,
      entityId: query.entityId || undefined,
      search: query.search || undefined,
      tag: query.tag || undefined,
      companyId: query.companyId || tenantContext.companyId || undefined,
      branchId: query.branchId || tenantContext.branchId || undefined,
      canManageRestricted,
      viewerUserId: tenantContext.userId || null,
      limit: pageSize,
      offset
    });

    return {
      items: rows.map((row) => domain.serializeDocument(row)),
      meta: {
        page,
        pageSize,
        totalItems: total,
        totalPages: Math.max(1, Math.ceil(total / pageSize))
      }
    };
  });
}

async function getDocumentDetail({ pool, tenantContext, tenantCache = null, documentId }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const doc = await repo.findDocumentById(client, tenantContext.organizationId, documentId);
    if (!doc) {
      throw new NotFoundError('Document was not found.');
    }

    await assertDocumentScopedAccess({
      pool,
      tenantContext,
      tenantCache,
      documentRow: doc,
      permissionCode: PERMISSIONS.DOCUMENTS_FILE_VIEW
    });

    const versions = await repo.findDocumentVersions(
      client,
      tenantContext.organizationId,
      documentId
    );
    const links = await repo.findDocumentLinks(client, tenantContext.organizationId, documentId);

    return {
      document: domain.serializeDocument(doc, { versions, links }),
      etag: formatEtag(doc.version)
    };
  });
}

async function uploadDocument({
  pool,
  tenantContext,
  tenantCache = null,
  config = {},
  payload,
  context = {},
  storageProvider = null,
  malwareScanner = null
}) {
  await assertAuthorized({
    pool,
    tenantContext,
    permissionCode: PERMISSIONS.DOCUMENTS_FILE_UPLOAD,
    scope: {
      companyId: payload.companyId || tenantContext.companyId || undefined,
      branchId: payload.branchId || tenantContext.branchId || undefined
    },
    tenantCache
  });

  const maxBytes = resolveUploadLimitBytes(config);
  const decoded = domain.validateAndDecodeUpload({
    filename: payload.filename,
    mimeType: payload.mimeType,
    contentBase64: payload.contentBase64,
    maxBytes
  });

  const scanResult = await domain.runMalwareScanHook(
    decoded.buffer,
    {
      organizationId: tenantContext.organizationId,
      filename: decoded.sanitizedFilename,
      mimeType: decoded.normalizedMimeType,
      checksumSha256: decoded.checksumSha256
    },
    { malwareScanner }
  );

  const documentId = crypto.randomUUID();
  const provider = storageProvider || createDocumentStorageProvider({ config });
  const stored = await provider.putObject(tenantContext, {
    documentId,
    versionNumber: 1,
    safeExtension: decoded.safeExtension,
    content: decoded.buffer
  });

  try {
    return await withTenantTransaction(pool, tenantContext, async (client) => {
      if (payload.folderId) {
        const folder = await repo.findFolderById(
          client,
          tenantContext.organizationId,
          payload.folderId
        );
        if (!folder || folder.status !== DOCUMENT_STATUSES.ACTIVE) {
          throw new NotFoundError('Target document folder was not found.');
        }
      }

      if (payload.entityType && payload.entityId) {
        await repo.verifyEntityTargetExists(
          client,
          tenantContext.organizationId,
          payload.entityType,
          payload.entityId
        );
      }

      const retentionUntil = domain.computeRetentionUntil(payload.retentionDays);

      const docRow = await repo.insertDocumentHeader(client, {
        id: documentId,
        organizationId: tenantContext.organizationId,
        companyId: payload.companyId || tenantContext.companyId || null,
        branchId: payload.branchId || tenantContext.branchId || null,
        folderId: payload.folderId || null,
        title: payload.title || decoded.sanitizedFilename,
        originalFilename: decoded.sanitizedFilename,
        safeExtension: decoded.safeExtension,
        mimeType: decoded.normalizedMimeType,
        byteSize: decoded.byteSize,
        checksumSha256: decoded.checksumSha256,
        category: payload.category || 'GENERAL',
        description: payload.description || null,
        tags: payload.tags || [],
        visibilityScope: payload.visibilityScope || DOCUMENT_VISIBILITY_SCOPES.ORGANIZATION,
        scanStatus: scanResult.scanStatus,
        scanDetails: scanResult.scanDetails,
        currentVersion: 1,
        retentionDays: payload.retentionDays ?? null,
        retentionUntil,
        uploadedBy: tenantContext.userId || null
      });

      const versionRow = await repo.insertDocumentVersion(client, {
        organizationId: tenantContext.organizationId,
        documentId: docRow.id,
        versionNumber: 1,
        storageProvider: stored.provider,
        storageKey: stored.storageKey,
        originalFilename: decoded.sanitizedFilename,
        safeExtension: decoded.safeExtension,
        mimeType: decoded.normalizedMimeType,
        byteSize: decoded.byteSize,
        checksumSha256: decoded.checksumSha256,
        scanStatus: scanResult.scanStatus,
        scanDetails: scanResult.scanDetails,
        changeNote: 'Initial document upload',
        uploadedBy: tenantContext.userId || null
      });

      const links = [];
      if (payload.entityType && payload.entityId) {
        const linkRow = await repo.insertDocumentLink(client, {
          organizationId: tenantContext.organizationId,
          documentId: docRow.id,
          entityType: payload.entityType,
          entityId: payload.entityId,
          linkRole: payload.linkRole || 'ATTACHMENT',
          linkedBy: tenantContext.userId || null
        });
        links.push(linkRow);
      }

      await emitDocumentAuditAndOutbox(client, tenantContext, {
        action:
          scanResult.scanStatus === DOCUMENT_SCAN_STATUSES.QUARANTINED
            ? 'DOCUMENT_UPLOAD_QUARANTINED'
            : 'DOCUMENT_UPLOADED',
        entityType: 'DOCUMENT',
        entityId: docRow.id,
        summary: `Uploaded "${docRow.title}" (${decoded.byteSize} bytes, scan: ${scanResult.scanStatus})`,
        newState: {
          ...domain.serializeDocument(docRow),
          linkedEntity: payload.entityType ? `${payload.entityType}:${payload.entityId}` : null
        },
        outboxEventType:
          scanResult.scanStatus === DOCUMENT_SCAN_STATUSES.QUARANTINED
            ? 'document.quarantined'
            : 'document.uploaded',
        outboxPayload: {
          documentId: docRow.id,
          versionNumber: 1,
          scanStatus: scanResult.scanStatus,
          checksumSha256: decoded.checksumSha256
        },
        context
      });
      await syncEntityInTx(
        client,
        tenantContext.organizationId,
        searchProjection.buildDocumentProjection(docRow)
      );

      return {
        document: domain.serializeDocument(docRow, { versions: [versionRow], links }),
        etag: formatEtag(docRow.version)
      };
    });
  } catch (err) {
    await provider.deleteObject(tenantContext, stored.storageKey).catch(() => {});
    throw err;
  }
}

async function uploadNewVersion({
  pool,
  tenantContext,
  tenantCache = null,
  config = {},
  documentId,
  payload,
  ifMatch,
  context = {},
  storageProvider = null,
  malwareScanner = null
}) {
  const maxBytes = resolveUploadLimitBytes(config);
  const decoded = domain.validateAndDecodeUpload({
    filename: payload.filename,
    mimeType: payload.mimeType,
    contentBase64: payload.contentBase64,
    maxBytes
  });

  // Pre-verify document access & expected version before touching object storage
  const existingSnapshot = await withTenantTransaction(pool, tenantContext, async (client) => {
    const doc = await repo.findDocumentById(client, tenantContext.organizationId, documentId);
    if (!doc) {
      throw new NotFoundError('Document was not found.');
    }
    await assertDocumentScopedAccess({
      pool,
      tenantContext,
      tenantCache,
      documentRow: doc,
      permissionCode: PERMISSIONS.DOCUMENTS_FILE_UPLOAD
    });
    if (doc.status === DOCUMENT_STATUSES.ARCHIVED) {
      throw new BusinessRuleError('Restore archived document before uploading a new version.');
    }
    assertOptimisticLock(ifMatch, doc.version);
    return doc;
  });

  const nextVersionNumber = Number(existingSnapshot.current_version) + 1;
  const scanResult = await domain.runMalwareScanHook(
    decoded.buffer,
    {
      organizationId: tenantContext.organizationId,
      documentId,
      versionNumber: nextVersionNumber,
      filename: decoded.sanitizedFilename,
      mimeType: decoded.normalizedMimeType
    },
    { malwareScanner }
  );

  const provider = storageProvider || createDocumentStorageProvider({ config });
  const stored = await provider.putObject(tenantContext, {
    documentId,
    versionNumber: nextVersionNumber,
    safeExtension: decoded.safeExtension,
    content: decoded.buffer
  });

  try {
    return await withTenantTransaction(pool, tenantContext, async (client) => {
      const currentDoc = await repo.findDocumentById(
        client,
        tenantContext.organizationId,
        documentId
      );
      if (!currentDoc) {
        throw new NotFoundError('Document was not found.');
      }
      const expectedVersion = assertOptimisticLock(ifMatch, currentDoc.version);

      const versionRow = await repo.insertDocumentVersion(client, {
        organizationId: tenantContext.organizationId,
        documentId,
        versionNumber: Number(currentDoc.current_version) + 1,
        storageProvider: stored.provider,
        storageKey: stored.storageKey,
        originalFilename: decoded.sanitizedFilename,
        safeExtension: decoded.safeExtension,
        mimeType: decoded.normalizedMimeType,
        byteSize: decoded.byteSize,
        checksumSha256: decoded.checksumSha256,
        scanStatus: scanResult.scanStatus,
        scanDetails: scanResult.scanDetails,
        changeNote: payload.changeNote || null,
        uploadedBy: tenantContext.userId || null
      });

      const updatedDoc = await repo.advanceDocumentCurrentVersion(
        client,
        tenantContext.organizationId,
        documentId,
        {
          originalFilename: decoded.sanitizedFilename,
          safeExtension: decoded.safeExtension,
          mimeType: decoded.normalizedMimeType,
          byteSize: decoded.byteSize,
          checksumSha256: decoded.checksumSha256,
          scanStatus: scanResult.scanStatus,
          scanDetails: scanResult.scanDetails,
          currentVersion: versionRow.version_number,
          updatedBy: tenantContext.userId || null
        },
        expectedVersion
      );

      const versions = await repo.findDocumentVersions(
        client,
        tenantContext.organizationId,
        documentId
      );

      await emitDocumentAuditAndOutbox(client, tenantContext, {
        action: 'DOCUMENT_VERSION_UPLOADED',
        entityType: 'DOCUMENT',
        entityId: documentId,
        summary: `Uploaded version ${versionRow.version_number} for "${updatedDoc.title}"`,
        previousState: { currentVersion: existingSnapshot.current_version },
        newState: {
          currentVersion: updatedDoc.current_version,
          scanStatus: scanResult.scanStatus,
          checksumSha256: decoded.checksumSha256
        },
        outboxEventType: 'document.version.uploaded',
        outboxPayload: {
          documentId,
          versionNumber: versionRow.version_number,
          scanStatus: scanResult.scanStatus
        },
        context
      });

      return {
        document: domain.serializeDocument(updatedDoc, { versions }),
        etag: formatEtag(updatedDoc.version)
      };
    });
  } catch (err) {
    await provider.deleteObject(tenantContext, stored.storageKey).catch(() => {});
    throw err;
  }
}

async function updateDocumentMetadata({
  pool,
  tenantContext,
  tenantCache = null,
  documentId,
  payload,
  ifMatch,
  context = {}
}) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const existing = await repo.findDocumentById(client, tenantContext.organizationId, documentId);
    if (!existing) {
      throw new NotFoundError('Document was not found.');
    }

    await assertDocumentScopedAccess({
      pool,
      tenantContext,
      tenantCache,
      documentRow: existing,
      permissionCode: PERMISSIONS.DOCUMENTS_FILE_EDIT
    });

    const expectedVersion = assertOptimisticLock(ifMatch, existing.version);

    if (payload.folderId) {
      const folder = await repo.findFolderById(
        client,
        tenantContext.organizationId,
        payload.folderId
      );
      if (!folder || folder.status !== DOCUMENT_STATUSES.ACTIVE) {
        throw new NotFoundError('Target document folder was not found.');
      }
    }

    const updatePayload = {
      ...payload,
      updatedBy: tenantContext.userId || null
    };
    if (payload.retentionDays !== undefined) {
      updatePayload.retentionUntil = domain.computeRetentionUntil(payload.retentionDays);
    }

    const updated = await repo.updateDocumentMetadata(
      client,
      tenantContext.organizationId,
      documentId,
      updatePayload,
      expectedVersion
    );

    await emitDocumentAuditAndOutbox(client, tenantContext, {
      action: 'DOCUMENT_METADATA_UPDATED',
      entityType: 'DOCUMENT',
      entityId: updated.id,
      summary: `Updated metadata for document "${updated.title}"`,
      previousState: domain.serializeDocument(existing),
      newState: domain.serializeDocument(updated),
      context
    });
    await syncEntityInTx(
      client,
      tenantContext.organizationId,
      searchProjection.buildDocumentProjection(updated)
    );

    return {
      document: domain.serializeDocument(updated),
      etag: formatEtag(updated.version)
    };
  });
}

async function setDocumentArchiveState({
  pool,
  tenantContext,
  tenantCache = null,
  documentId,
  archive = true,
  ifMatch,
  context = {}
}) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const existing = await repo.findDocumentById(client, tenantContext.organizationId, documentId);
    if (!existing) {
      throw new NotFoundError('Document was not found.');
    }

    await assertDocumentScopedAccess({
      pool,
      tenantContext,
      tenantCache,
      documentRow: existing,
      permissionCode: PERMISSIONS.DOCUMENTS_FILE_ARCHIVE
    });

    const expectedVersion = assertOptimisticLock(ifMatch, existing.version);
    const nextStatus = archive ? DOCUMENT_STATUSES.ARCHIVED : DOCUMENT_STATUSES.ACTIVE;
    const archivedAt = archive ? new Date() : null;

    const updated = await repo.updateDocumentStatus(
      client,
      tenantContext.organizationId,
      documentId,
      {
        status: nextStatus,
        archivedAt,
        updatedBy: tenantContext.userId || null
      },
      expectedVersion
    );

    await emitDocumentAuditAndOutbox(client, tenantContext, {
      action: archive ? 'DOCUMENT_ARCHIVED' : 'DOCUMENT_RESTORED',
      entityType: 'DOCUMENT',
      entityId: updated.id,
      summary: `${archive ? 'Archived' : 'Restored'} document "${updated.title}"`,
      previousState: { status: existing.status },
      newState: { status: updated.status },
      outboxEventType: archive ? 'document.archived' : 'document.restored',
      outboxPayload: { documentId: updated.id, status: updated.status },
      context
    });
    await syncEntityInTx(
      client,
      tenantContext.organizationId,
      searchProjection.buildDocumentProjection(updated)
    );

    return {
      document: domain.serializeDocument(updated),
      etag: formatEtag(updated.version)
    };
  });
}

async function purgeArchivedDocument({
  pool,
  tenantContext,
  tenantCache = null,
  config = {},
  documentId,
  context = {},
  storageProvider = null
}) {
  const provider = storageProvider || createDocumentStorageProvider({ config });

  const storageKeys = await withTenantTransaction(pool, tenantContext, async (client) => {
    const existing = await repo.findDocumentById(client, tenantContext.organizationId, documentId);
    if (!existing) {
      throw new NotFoundError('Document was not found.');
    }

    await assertDocumentScopedAccess({
      pool,
      tenantContext,
      tenantCache,
      documentRow: existing,
      permissionCode: PERMISSIONS.DOCUMENTS_FILE_DELETE
    });

    if (existing.status !== DOCUMENT_STATUSES.ARCHIVED) {
      throw new BusinessRuleError(
        'Active documents cannot be permanently purged. Archive the document first.'
      );
    }

    const versions = await repo.findDocumentVersions(
      client,
      tenantContext.organizationId,
      documentId
    );
    const keys = versions.map((v) => v.storage_key);

    await repo.purgeDocumentRecord(client, tenantContext.organizationId, documentId);
    await removeEntityInTx(client, tenantContext.organizationId, 'DOCUMENT', documentId);

    await emitDocumentAuditAndOutbox(client, tenantContext, {
      action: 'DOCUMENT_PURGED',
      entityType: 'DOCUMENT',
      entityId: documentId,
      summary: `Permanently purged archived document "${existing.title}" (${versions.length} version binary file(s))`,
      previousState: domain.serializeDocument(existing),
      outboxEventType: 'document.purged',
      outboxPayload: { documentId, versionCount: versions.length },
      context
    });

    return keys;
  });

  for (const key of storageKeys) {
    await provider.deleteObject(tenantContext, key).catch(() => {});
  }

  return { purged: true, documentId, removedVersions: storageKeys.length };
}

async function attachDocumentToRecord({
  pool,
  tenantContext,
  tenantCache = null,
  documentId,
  payload,
  context = {}
}) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const doc = await repo.findDocumentById(client, tenantContext.organizationId, documentId);
    if (!doc) {
      throw new NotFoundError('Document was not found.');
    }

    await assertDocumentScopedAccess({
      pool,
      tenantContext,
      tenantCache,
      documentRow: doc,
      permissionCode: PERMISSIONS.DOCUMENTS_FILE_EDIT
    });

    if (doc.status === DOCUMENT_STATUSES.ARCHIVED) {
      throw new BusinessRuleError('Cannot link an archived document to a business record.');
    }

    await repo.verifyEntityTargetExists(
      client,
      tenantContext.organizationId,
      payload.entityType,
      payload.entityId
    );

    const link = await repo.insertDocumentLink(client, {
      organizationId: tenantContext.organizationId,
      documentId,
      entityType: payload.entityType,
      entityId: payload.entityId,
      linkRole: payload.linkRole || 'ATTACHMENT',
      linkedBy: tenantContext.userId || null
    });

    await emitDocumentAuditAndOutbox(client, tenantContext, {
      action: 'DOCUMENT_LINKED',
      entityType: 'DOCUMENT',
      entityId: documentId,
      summary: `Linked "${doc.title}" to ${payload.entityType}:${payload.entityId}`,
      newState: domain.serializeDocumentLink(link),
      outboxEventType: 'document.linked',
      outboxPayload: {
        documentId,
        entityType: payload.entityType,
        entityId: payload.entityId,
        linkRole: link.link_role
      },
      context
    });

    return domain.serializeDocumentLink(link);
  });
}

async function detachDocumentLink({
  pool,
  tenantContext,
  tenantCache = null,
  documentId,
  linkId,
  context = {}
}) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const doc = await repo.findDocumentById(client, tenantContext.organizationId, documentId);
    if (!doc) {
      throw new NotFoundError('Document was not found.');
    }

    await assertDocumentScopedAccess({
      pool,
      tenantContext,
      tenantCache,
      documentRow: doc,
      permissionCode: PERMISSIONS.DOCUMENTS_FILE_EDIT
    });

    const removed = await repo.deleteDocumentLink(
      client,
      tenantContext.organizationId,
      documentId,
      linkId
    );
    if (!removed) {
      throw new NotFoundError('Document attachment link was not found.');
    }

    await emitDocumentAuditAndOutbox(client, tenantContext, {
      action: 'DOCUMENT_UNLINKED',
      entityType: 'DOCUMENT',
      entityId: documentId,
      summary: `Unlinked "${doc.title}" from ${removed.entity_type}:${removed.entity_id}`,
      previousState: domain.serializeDocumentLink(removed),
      context
    });

    return { unlinked: true, linkId };
  });
}

async function listAttachmentsForRecord({
  pool,
  tenantContext,
  tenantCache = null,
  entityType,
  entityId
}) {
  const canManageRestricted = await canManageRestrictedDocuments({
    pool,
    tenantContext,
    tenantCache
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    await repo.verifyEntityTargetExists(client, tenantContext.organizationId, entityType, entityId);
    const rows = await repo.listEntityAttachments(
      client,
      tenantContext.organizationId,
      entityType,
      entityId,
      {
        canManageRestricted,
        viewerUserId: tenantContext.userId || null
      }
    );

    return rows.map((row) => ({
      ...domain.serializeDocument(row),
      linkId: row.link_id,
      linkRole: row.link_role,
      linkedBy: row.linked_by || null,
      linkedAt: row.linked_at
    }));
  });
}

async function createSignedDownloadUrl({
  pool,
  tenantContext,
  tenantCache = null,
  config = {},
  documentId,
  versionNumber = null,
  ttlSeconds = 60,
  disposition = 'attachment',
  context = {}
}) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const doc = await repo.findDocumentById(client, tenantContext.organizationId, documentId);
    if (!doc) {
      throw new NotFoundError('Document was not found.');
    }

    await assertDocumentScopedAccess({
      pool,
      tenantContext,
      tenantCache,
      documentRow: doc,
      permissionCode: PERMISSIONS.DOCUMENTS_FILE_DOWNLOAD
    });

    if (doc.status === DOCUMENT_STATUSES.ARCHIVED) {
      throw new BusinessRuleError('Archived documents cannot be downloaded.');
    }

    const targetVersion = versionNumber ? Number(versionNumber) : Number(doc.current_version);
    const versionRow = await repo.findDocumentVersion(
      client,
      tenantContext.organizationId,
      documentId,
      targetVersion
    );
    if (!versionRow) {
      throw new NotFoundError('Requested document version was not found.');
    }

    if (versionRow.scan_status !== DOCUMENT_SCAN_STATUSES.CLEAN) {
      throw new BusinessRuleError(
        `File download blocked: security scan status is ${versionRow.scan_status}.`
      );
    }

    const signed = domain.signDownloadToken({
      secret: config.SESSION_SECRET,
      organizationId: tenantContext.organizationId,
      documentId,
      versionNumber: targetVersion,
      userId: tenantContext.userId,
      ttlSeconds
    });

    await emitDocumentAuditAndOutbox(client, tenantContext, {
      action: 'DOCUMENT_SIGNED_URL_ISSUED',
      entityType: 'DOCUMENT',
      entityId: documentId,
      summary: `Issued ${signed.ttlSeconds}s signed download token for "${doc.title}" v${targetVersion}`,
      metadata: { versionNumber: targetVersion, expiresAt: signed.expiresAt },
      context
    });

    const queryDisposition = disposition === 'inline' ? '&disposition=inline' : '';
    return {
      documentId,
      versionNumber: targetVersion,
      token: signed.token,
      expiresAt: signed.expiresAt,
      ttlSeconds: signed.ttlSeconds,
      downloadPath: `/api/v1/documents/${documentId}/download?token=${encodeURIComponent(signed.token)}${queryDisposition}`
    };
  });
}

async function downloadDocumentBinary({
  pool,
  tenantContext,
  tenantCache = null,
  config = {},
  documentId,
  versionNumber = null,
  signedToken = null,
  disposition = 'attachment',
  context = {},
  storageProvider = null
}) {
  let effectiveVersionNumber = versionNumber ? Number(versionNumber) : null;

  if (signedToken) {
    const claims = domain.verifyDownloadToken({
      secret: config.SESSION_SECRET,
      token: signedToken
    });
    if (claims.doc !== documentId || claims.org !== tenantContext.organizationId) {
      throw new ForbiddenError(
        'Signed download token does not match active organization or document.'
      );
    }
    if (claims.usr && tenantContext.userId && claims.usr !== tenantContext.userId) {
      throw new ForbiddenError('Signed download token belongs to a different user principal.');
    }
    effectiveVersionNumber = Number(claims.ver);
  }

  const provider = storageProvider || createDocumentStorageProvider({ config });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const doc = await repo.findDocumentById(client, tenantContext.organizationId, documentId);
    if (!doc) {
      throw new NotFoundError('Document was not found.');
    }

    await assertDocumentScopedAccess({
      pool,
      tenantContext,
      tenantCache,
      documentRow: doc,
      permissionCode: PERMISSIONS.DOCUMENTS_FILE_DOWNLOAD
    });

    if (doc.status === DOCUMENT_STATUSES.ARCHIVED) {
      throw new BusinessRuleError('Archived documents must be restored before downloading.');
    }

    const targetVersion = effectiveVersionNumber || Number(doc.current_version);
    const versionRow = await repo.findDocumentVersion(
      client,
      tenantContext.organizationId,
      documentId,
      targetVersion
    );
    if (!versionRow) {
      throw new NotFoundError('Requested document version was not found.');
    }

    if (versionRow.scan_status === DOCUMENT_SCAN_STATUSES.QUARANTINED) {
      throw new BusinessRuleError(
        'Download blocked: file has been quarantined by document security scan.'
      );
    }
    if (versionRow.scan_status !== DOCUMENT_SCAN_STATUSES.CLEAN) {
      throw new BusinessRuleError(
        `Download unavailable while scan status is ${versionRow.scan_status}.`
      );
    }

    const buffer = await provider.getObject(tenantContext, versionRow.storage_key);
    const actualHash = crypto.createHash('sha256').update(buffer).digest('hex');
    if (actualHash !== versionRow.checksum_sha256) {
      throw new BusinessRuleError('Stored file integrity verification failed (checksum mismatch).');
    }

    const headers = domain.buildSafeDownloadHeaders({
      filename: versionRow.original_filename,
      mimeType: versionRow.mime_type,
      byteSize: buffer.length,
      checksumSha256: versionRow.checksum_sha256,
      disposition
    });

    await emitDocumentAuditAndOutbox(client, tenantContext, {
      action: 'DOCUMENT_DOWNLOADED',
      entityType: 'DOCUMENT',
      entityId: documentId,
      summary: `Downloaded "${doc.title}" v${targetVersion} (${buffer.length} bytes)`,
      metadata: {
        versionNumber: targetVersion,
        viaSignedToken: Boolean(signedToken),
        disposition: disposition === 'inline' ? 'inline' : 'attachment'
      },
      context
    });

    return {
      buffer,
      headers,
      document: domain.serializeDocument(doc),
      version: domain.serializeDocumentVersion(versionRow)
    };
  });
}

module.exports = {
  listFolders,
  createFolder,
  updateFolder,
  listDocuments,
  getDocumentDetail,
  uploadDocument,
  uploadNewVersion,
  updateDocumentMetadata,
  setDocumentArchiveState,
  purgeArchivedDocument,
  attachDocumentToRecord,
  detachDocumentLink,
  listAttachmentsForRecord,
  createSignedDownloadUrl,
  downloadDocumentBinary
};
