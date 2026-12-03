'use client';

import { useCallback, useEffect, useState } from 'react';
import shared from '@platform/shared';
import {
  Button,
  ConfirmationDialog,
  DataTable,
  Drawer,
  EmptyState,
  FilterBar,
  FormField,
  Modal,
  PermissionGate,
  RouteAccessGuard,
  SelectInput,
  StatusBadge,
  TextArea,
  TextInput,
  ValidationSummary
} from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { useOrganization } from '../../hooks/useOrganization';
import { ListWorkspaceTemplate } from '../../layouts';
import { documentService } from '../../services';
import docStyles from './documents.module.css';
import styles from '../workspace.module.css';

const {
  DOCUMENT_CATEGORIES,
  DOCUMENT_ENTITY_TYPES,
  DOCUMENT_LINK_ROLES,
  DOCUMENT_STATUSES,
  PERMISSIONS
} = shared;

function formatBytes(byteSize) {
  const bytes = Number(byteSize) || 0;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function scanBadgeVariant(scanStatus) {
  if (scanStatus === 'CLEAN') return 'success';
  if (scanStatus === 'QUARANTINED') return 'danger';
  return 'warning';
}

function DocumentsWorkspaceBody() {
  const { activeOrganizationId } = useOrganization();
  const notify = useNotifications();

  const [documents, setDocuments] = useState([]);
  const [folders, setFolders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('ACTIVE');
  const [folderFilter, setFolderFilter] = useState('');

  // Upload Document modal
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadFile, setUploadFile] = useState(null);
  const [uploadForm, setUploadForm] = useState({
    title: '',
    category: 'GENERAL',
    folderId: '',
    visibilityScope: 'ORGANIZATION',
    retentionDays: '',
    tagsCsv: '',
    description: ''
  });
  const [uploadSubmitting, setUploadSubmitting] = useState(false);
  const [uploadError, setUploadError] = useState(null);

  // Create Folder modal
  const [folderOpen, setFolderOpen] = useState(false);
  const [folderForm, setFolderForm] = useState({
    name: '',
    parentFolderId: '',
    description: ''
  });
  const [folderSubmitting, setFolderSubmitting] = useState(false);
  const [folderError, setFolderError] = useState(null);

  // Detail Drawer + Versioning + Record Linking + Signed URL
  const [detailDoc, setDetailDoc] = useState(null);
  const [detailEtag, setDetailEtag] = useState(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [versionFile, setVersionFile] = useState(null);
  const [changeNote, setChangeNote] = useState('');
  const [versionSubmitting, setVersionSubmitting] = useState(false);
  const [linkEntityType, setLinkEntityType] = useState('PRODUCT');
  const [linkEntityId, setLinkEntityId] = useState('');
  const [linkRole, setLinkRole] = useState('ATTACHMENT');
  const [signedResult, setSignedResult] = useState(null);

  // Safe Preview Modal
  const [previewState, setPreviewState] = useState(null);

  // Archive / Restore / Purge confirmations
  const [confirmArchiveTarget, setConfirmArchiveTarget] = useState(null);
  const [confirmPurgeTarget, setConfirmPurgeTarget] = useState(null);
  const [actionBusy, setActionBusy] = useState(false);

  const loadWorkspace = useCallback(async () => {
    if (!activeOrganizationId) return;
    setLoading(true);
    setError(null);
    try {
      const [docsRes, foldersRes] = await Promise.all([
        documentService.listDocuments({
          status: statusFilter || 'ACTIVE',
          category: categoryFilter || undefined,
          folderId: folderFilter || undefined,
          search: searchQuery || undefined,
          pageSize: 50
        }),
        documentService.listFolders()
      ]);
      setDocuments(docsRes.data?.items || []);
      setFolders(foldersRes.data?.folders || []);
    } catch (err) {
      setError(err.message || 'Unable to load organization document library.');
    } finally {
      setLoading(false);
    }
  }, [activeOrganizationId, categoryFilter, folderFilter, searchQuery, statusFilter]);

  useEffect(() => {
    loadWorkspace();
  }, [loadWorkspace]);

  useEffect(() => {
    return () => {
      if (previewState?.objectUrl) {
        URL.revokeObjectURL(previewState.objectUrl);
      }
    };
  }, [previewState]);

  async function openDetail(doc) {
    try {
      const res = await documentService.getDocumentDetail(doc.id);
      setDetailDoc(res.data?.document || doc);
      setDetailEtag(res.etag || `"${doc.version}"`);
      setSignedResult(null);
      setDetailOpen(true);
    } catch (err) {
      notify.error('Unable to inspect document', err.message || 'Detail lookup failed.');
    }
  }

  async function handleUploadSubmit(event) {
    event.preventDefault();
    if (!uploadFile) {
      setUploadError({ message: 'Select a file to upload.', details: [] });
      return;
    }

    setUploadSubmitting(true);
    setUploadError(null);
    try {
      const encoded = await documentService.readBrowserFileAsBase64(uploadFile);
      const tags = uploadForm.tagsCsv
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);

      const res = await documentService.uploadDocument({
        title: uploadForm.title.trim() || encoded.filename,
        filename: encoded.filename,
        mimeType: encoded.mimeType,
        contentBase64: encoded.contentBase64,
        category: uploadForm.category,
        folderId: uploadForm.folderId || null,
        visibilityScope: uploadForm.visibilityScope,
        retentionDays: uploadForm.retentionDays ? Number(uploadForm.retentionDays) : null,
        tags,
        description: uploadForm.description.trim() || null
      });

      const uploaded = res.data?.document;
      if (uploaded?.scanStatus === 'QUARANTINED') {
        notify.warning(
          'File Quarantined',
          `"${uploaded.title}" triggered malware policy and is blocked.`
        );
      } else {
        notify.success('Document uploaded', `"${uploaded?.title}" stored in private tenant vault.`);
      }
      setUploadOpen(false);
      setUploadFile(null);
      setUploadForm({
        title: '',
        category: 'GENERAL',
        folderId: '',
        visibilityScope: 'ORGANIZATION',
        retentionDays: '',
        tagsCsv: '',
        description: ''
      });
      await loadWorkspace();
    } catch (err) {
      setUploadError({
        message: err.message || 'Document upload failed security validation.',
        details: err.details || []
      });
    } finally {
      setUploadSubmitting(false);
    }
  }

  async function handleCreateFolder(event) {
    event.preventDefault();
    setFolderSubmitting(true);
    setFolderError(null);
    try {
      await documentService.createFolder({
        name: folderForm.name.trim(),
        parentFolderId: folderForm.parentFolderId || null,
        description: folderForm.description.trim() || null
      });
      notify.success('Folder created', `Folder "${folderForm.name.trim()}" is ready.`);
      setFolderOpen(false);
      setFolderForm({ name: '', parentFolderId: '', description: '' });
      await loadWorkspace();
    } catch (err) {
      setFolderError({
        message: err.message || 'Could not create folder.',
        details: err.details || []
      });
    } finally {
      setFolderSubmitting(false);
    }
  }

  async function handleUploadVersion(event) {
    event.preventDefault();
    if (!detailDoc || !versionFile) return;

    setVersionSubmitting(true);
    try {
      const encoded = await documentService.readBrowserFileAsBase64(versionFile);
      const res = await documentService.uploadDocumentVersion(
        detailDoc.id,
        {
          filename: encoded.filename,
          mimeType: encoded.mimeType,
          contentBase64: encoded.contentBase64,
          changeNote: changeNote.trim() || null
        },
        { ifMatch: detailEtag || `"${detailDoc.version}"` }
      );
      setDetailDoc(res.data?.document);
      setDetailEtag(res.etag || null);
      setVersionFile(null);
      setChangeNote('');
      notify.success(
        'Version published',
        `Document bumped to v${res.data?.document?.currentVersion}.`
      );
      await loadWorkspace();
    } catch (err) {
      notify.error('Version upload failed', err.message || 'Unable to upload new file version.');
    } finally {
      setVersionSubmitting(false);
    }
  }

  async function handleAttachRecord(event) {
    event.preventDefault();
    if (!detailDoc || !linkEntityId.trim()) return;
    try {
      await documentService.attachDocumentLink(detailDoc.id, {
        entityType: linkEntityType,
        entityId: linkEntityId.trim(),
        linkRole
      });
      notify.success('Record linked', `Document attached to ${linkEntityType} record.`);
      setLinkEntityId('');
      await openDetail(detailDoc);
    } catch (err) {
      notify.error('Link failed', err.message || 'Could not link document to record.');
    }
  }

  async function handleDetachLink(linkId) {
    if (!detailDoc) return;
    try {
      await documentService.detachDocumentLink(detailDoc.id, linkId);
      notify.success('Record unlinked', 'Removed entity association.');
      await openDetail(detailDoc);
    } catch (err) {
      notify.error('Unlink failed', err.message || 'Could not remove entity link.');
    }
  }

  async function handleGenerateSignedUrl() {
    if (!detailDoc) return;
    try {
      const res = await documentService.createSignedDownload(detailDoc.id, {
        ttlSeconds: 60
      });
      setSignedResult(res.data?.signedDownload || null);
      notify.success(
        'Signed access generated',
        'Short-lived download token expires in 60 seconds.'
      );
    } catch (err) {
      notify.error('Signed URL denied', err.message || 'Could not generate download link.');
    }
  }

  async function handlePreview(doc) {
    try {
      const { blob, mimeType, filename } = await documentService.downloadDocumentBlob(doc.id, {
        disposition: 'inline'
      });
      if (previewState?.objectUrl) {
        URL.revokeObjectURL(previewState.objectUrl);
      }
      const objectUrl = URL.createObjectURL(blob);
      setPreviewState({ objectUrl, mimeType, filename, title: doc.title });
    } catch (err) {
      notify.error('Preview blocked', err.message || 'Unable to preview file.');
    }
  }

  async function handleDownload(doc, versionNumber = null) {
    try {
      await documentService.triggerBrowserDocumentDownload(doc.id, { versionNumber });
    } catch (err) {
      notify.error('Download blocked', err.message || 'File download rejected.');
    }
  }

  async function handleArchiveOrRestore() {
    if (!confirmArchiveTarget) return;
    setActionBusy(true);
    try {
      const isArchived = confirmArchiveTarget.status === DOCUMENT_STATUSES.ARCHIVED;
      if (isArchived) {
        await documentService.restoreDocument(confirmArchiveTarget.id, {
          ifMatch: `"${confirmArchiveTarget.version}"`
        });
        notify.success('Document restored', `"${confirmArchiveTarget.title}" is active again.`);
      } else {
        await documentService.archiveDocument(confirmArchiveTarget.id, {
          ifMatch: `"${confirmArchiveTarget.version}"`
        });
        notify.success('Document archived', `"${confirmArchiveTarget.title}" archived cleanly.`);
      }
      setConfirmArchiveTarget(null);
      setDetailOpen(false);
      await loadWorkspace();
    } catch (err) {
      notify.error('Action failed', err.message || 'Could not update document archive status.');
    } finally {
      setActionBusy(false);
    }
  }

  async function handlePurgeConfirmed() {
    if (!confirmPurgeTarget) return;
    setActionBusy(true);
    try {
      await documentService.purgeDocument(confirmPurgeTarget.id);
      notify.success('Document purged', `Permanently deleted "${confirmPurgeTarget.title}".`);
      setConfirmPurgeTarget(null);
      setDetailOpen(false);
      await loadWorkspace();
    } catch (err) {
      notify.error('Purge failed', err.message || 'Unable to purge document.');
    } finally {
      setActionBusy(false);
    }
  }

  const columns = [
    {
      key: 'title',
      header: 'Document',
      render: (row) => (
        <div className={styles.fieldStack}>
          <strong>{row.title}</strong>
          <span className={styles.mutedCopy}>
            {row.originalFilename} · {formatBytes(row.byteSize)}
          </span>
        </div>
      )
    },
    {
      key: 'category',
      header: 'Classification',
      render: (row) => (
        <div className={styles.fieldStack}>
          <StatusBadge label={row.category} variant="neutral" />
          <span className={styles.mutedCopy}>
            {row.folderName ? `Folder: ${row.folderName}` : 'Unfiled Root'}
          </span>
        </div>
      )
    },
    {
      key: 'version',
      header: 'Version & Integrity',
      render: (row) => (
        <div className={styles.fieldStack}>
          <strong>v{row.currentVersion}</strong>
          <span className={styles.mono}>{String(row.checksumSha256 || '').slice(0, 12)}…</span>
        </div>
      )
    },
    {
      key: 'security',
      header: 'Security & Status',
      render: (row) => (
        <div className={styles.inlineRow}>
          <StatusBadge label={row.scanStatus} variant={scanBadgeVariant(row.scanStatus)} showDot />
          <StatusBadge
            label={row.visibilityScope}
            variant={row.visibilityScope === 'RESTRICTED' ? 'warning' : 'info'}
          />
          <StatusBadge
            label={row.status}
            variant={row.status === 'ACTIVE' ? 'success' : 'neutral'}
          />
        </div>
      )
    },
    {
      key: 'actions',
      header: 'Actions',
      render: (row) => (
        <div className={styles.inlineRow}>
          <Button size="sm" variant="secondary" onClick={() => openDetail(row)}>
            Inspect
          </Button>
          <PermissionGate permission={PERMISSIONS.DOCUMENTS_FILE_DOWNLOAD}>
            <Button
              size="sm"
              variant="ghost"
              disabled={row.scanStatus !== 'CLEAN' || row.status !== 'ACTIVE'}
              onClick={() => handleDownload(row)}
            >
              Download
            </Button>
          </PermissionGate>
          <PermissionGate permission={PERMISSIONS.DOCUMENTS_FILE_ARCHIVE}>
            <Button size="sm" variant="ghost" onClick={() => setConfirmArchiveTarget(row)}>
              {row.status === 'ARCHIVED' ? 'Restore' : 'Archive'}
            </Button>
          </PermissionGate>
        </div>
      )
    }
  ];

  return (
    <ListWorkspaceTemplate
      eyebrow="Phase 14 · Enterprise File Vault"
      title="Documents & Record Attachments"
      description="Tenant-isolated binary storage with magic-byte validation, malware quarantine hooks, immutable versions, retention tracking, and record links."
      actions={
        <div className={styles.inlineRow}>
          <PermissionGate permission={PERMISSIONS.DOCUMENTS_FILE_UPLOAD}>
            <Button variant="secondary" onClick={() => setFolderOpen(true)}>
              New Folder
            </Button>
            <Button variant="primary" onClick={() => setUploadOpen(true)}>
              Upload Document
            </Button>
          </PermissionGate>
        </div>
      }
      toolbar={
        <div className={styles.fieldStack}>
          <div className={docStyles.folderBar} role="group" aria-label="Folder filter">
            <button
              type="button"
              className={`${docStyles.folderPill} ${folderFilter === '' ? docStyles.folderPillActive : ''}`}
              onClick={() => setFolderFilter('')}
            >
              All Folders
            </button>
            <button
              type="button"
              className={`${docStyles.folderPill} ${folderFilter === 'null' ? docStyles.folderPillActive : ''}`}
              onClick={() => setFolderFilter('null')}
            >
              Root / Unfiled
            </button>
            {folders.map((folder) => (
              <button
                key={folder.id}
                type="button"
                className={`${docStyles.folderPill} ${folderFilter === folder.id ? docStyles.folderPillActive : ''}`}
                onClick={() => setFolderFilter(folder.id)}
              >
                {folder.name} ({folder.documentCount ?? 0})
              </button>
            ))}
          </div>

          <FilterBar
            searchId="documents-search-input"
            searchValue={searchQuery}
            onSearchChange={setSearchQuery}
            searchPlaceholder="Search by document title, filename, or description..."
            hasActiveFilters={Boolean(
              searchQuery || categoryFilter || folderFilter || statusFilter !== 'ACTIVE'
            )}
            onResetFilters={() => {
              setSearchQuery('');
              setCategoryFilter('');
              setFolderFilter('');
              setStatusFilter('ACTIVE');
            }}
            filters={
              <div className={styles.inlineRow}>
                <SelectInput
                  aria-label="Category Filter"
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value)}
                >
                  <option value="">All Categories</option>
                  {DOCUMENT_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </SelectInput>
                <SelectInput
                  aria-label="Status Filter"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                >
                  <option value="ACTIVE">Active Documents</option>
                  <option value="ARCHIVED">Archived Documents</option>
                </SelectInput>
              </div>
            }
          />
        </div>
      }
      loading={loading}
      error={error}
      onRetry={loadWorkspace}
      isEmpty={documents.length === 0}
      emptyState={
        <EmptyState
          eyebrow="Private Document Vault"
          title="No documents match current filters"
          description="Upload verified PDFs, images, spreadsheets, or link documents directly from Product, Customer, and Supplier records."
        />
      }
    >
      <DataTable caption="Organization document vault index" rows={documents} columns={columns} />

      {/* Upload Document Modal */}
      <Modal
        isOpen={uploadOpen}
        onClose={() => setUploadOpen(false)}
        title="Upload Document"
        subtitle="Files are validated by extension, MIME, magic bytes, and AV scan before private tenant storage."
        size="lg"
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => setUploadOpen(false)}
              disabled={uploadSubmitting}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              form="document-upload-form"
              variant="primary"
              loading={uploadSubmitting}
            >
              Validate &amp; Upload
            </Button>
          </>
        }
      >
        <form id="document-upload-form" className={styles.fieldStack} onSubmit={handleUploadSubmit}>
          {uploadError ? (
            <ValidationSummary message={uploadError.message} details={uploadError.details} />
          ) : null}
          <FormField
            id="doc-upload-file"
            label="Select File (.pdf, .png, .jpg, .webp, .txt, .csv, .json, .xlsx, .docx)"
            required
          >
            <input
              id="doc-upload-file"
              type="file"
              onChange={(e) => {
                const picked = e.target.files?.[0] || null;
                setUploadFile(picked);
                if (picked && !uploadForm.title) {
                  setUploadForm((prev) => ({ ...prev, title: picked.name }));
                }
              }}
              required
            />
          </FormField>
          <div className={styles.formGrid}>
            <FormField id="doc-upload-title" label="Document Title" required>
              <TextInput
                value={uploadForm.title}
                onChange={(e) => setUploadForm({ ...uploadForm, title: e.target.value })}
                required
              />
            </FormField>
            <FormField id="doc-upload-category" label="Category">
              <SelectInput
                value={uploadForm.category}
                onChange={(e) => setUploadForm({ ...uploadForm, category: e.target.value })}
              >
                {DOCUMENT_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField id="doc-upload-folder" label="Folder">
              <SelectInput
                value={uploadForm.folderId}
                onChange={(e) => setUploadForm({ ...uploadForm, folderId: e.target.value })}
              >
                <option value="">Root / Unfiled</option>
                {folders.map((folder) => (
                  <option key={folder.id} value={folder.id}>
                    {folder.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField id="doc-upload-visibility" label="Visibility Scope">
              <SelectInput
                value={uploadForm.visibilityScope}
                onChange={(e) => setUploadForm({ ...uploadForm, visibilityScope: e.target.value })}
              >
                <option value="ORGANIZATION">Organization Members</option>
                <option value="RESTRICTED">Restricted (Admins &amp; Uploader)</option>
              </SelectInput>
            </FormField>
            <FormField id="doc-upload-retention" label="Retention Period (Days)">
              <TextInput
                type="number"
                min="1"
                max="36500"
                placeholder="e.g. 2555 (7 years)"
                value={uploadForm.retentionDays}
                onChange={(e) => setUploadForm({ ...uploadForm, retentionDays: e.target.value })}
              />
            </FormField>
            <FormField id="doc-upload-tags" label="Tags (comma-separated)">
              <TextInput
                placeholder="compliance, signed, q4"
                value={uploadForm.tagsCsv}
                onChange={(e) => setUploadForm({ ...uploadForm, tagsCsv: e.target.value })}
              />
            </FormField>
          </div>
          <FormField id="doc-upload-desc" label="Description / Notes">
            <TextArea
              value={uploadForm.description}
              onChange={(e) => setUploadForm({ ...uploadForm, description: e.target.value })}
            />
          </FormField>
        </form>
      </Modal>

      {/* New Folder Modal */}
      <Modal
        isOpen={folderOpen}
        onClose={() => setFolderOpen(false)}
        title="Create Document Folder"
        subtitle="Organize company contracts, vendor certificates, and invoices into folders."
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => setFolderOpen(false)}
              disabled={folderSubmitting}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              form="document-folder-form"
              variant="primary"
              loading={folderSubmitting}
            >
              Create Folder
            </Button>
          </>
        }
      >
        <form id="document-folder-form" className={styles.fieldStack} onSubmit={handleCreateFolder}>
          {folderError ? (
            <ValidationSummary message={folderError.message} details={folderError.details} />
          ) : null}
          <FormField id="folder-name" label="Folder Name" required>
            <TextInput
              value={folderForm.name}
              onChange={(e) => setFolderForm({ ...folderForm, name: e.target.value })}
              required
            />
          </FormField>
          <FormField id="folder-parent" label="Parent Folder">
            <SelectInput
              value={folderForm.parentFolderId}
              onChange={(e) => setFolderForm({ ...folderForm, parentFolderId: e.target.value })}
            >
              <option value="">Root Level</option>
              {folders.map((folder) => (
                <option key={folder.id} value={folder.id}>
                  {folder.name}
                </option>
              ))}
            </SelectInput>
          </FormField>
          <FormField id="folder-desc" label="Description">
            <TextArea
              value={folderForm.description}
              onChange={(e) => setFolderForm({ ...folderForm, description: e.target.value })}
            />
          </FormField>
        </form>
      </Modal>

      {/* Document Detail Drawer */}
      <Drawer
        isOpen={detailOpen}
        onClose={() => setDetailOpen(false)}
        title={detailDoc ? detailDoc.title : 'Document Detail'}
        subtitle={
          detailDoc ? `${detailDoc.originalFilename} · Version ${detailDoc.currentVersion}` : ''
        }
      >
        {detailDoc ? (
          <div className={styles.fieldStack}>
            <div className={styles.inlineRow}>
              <StatusBadge
                label={detailDoc.scanStatus}
                variant={scanBadgeVariant(detailDoc.scanStatus)}
                showDot
              />
              <StatusBadge label={detailDoc.visibilityScope} variant="info" />
              <StatusBadge label={detailDoc.status} variant="neutral" />
            </div>

            <div className={docStyles.detailBlock}>
              <p className={styles.mutedCopy}>
                MIME: <strong>{detailDoc.mimeType}</strong> · Size:{' '}
                <strong>{formatBytes(detailDoc.byteSize)}</strong>
              </p>
              <p className={styles.mutedCopy}>
                SHA-256: <span className={styles.mono}>{detailDoc.checksumSha256}</span>
              </p>
              <p className={styles.mutedCopy}>
                Retention:{' '}
                {detailDoc.retentionUntil
                  ? `Retain ${detailDoc.retentionDays}d (until ${new Date(detailDoc.retentionUntil).toLocaleDateString()})`
                  : 'Standard Tenant Policy'}
              </p>
              {detailDoc.description ? (
                <p className={styles.mutedCopy}>{detailDoc.description}</p>
              ) : null}
            </div>

            <PermissionGate permission={PERMISSIONS.DOCUMENTS_FILE_DOWNLOAD}>
              <div className={styles.inlineRow}>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={detailDoc.scanStatus !== 'CLEAN' || detailDoc.status !== 'ACTIVE'}
                  onClick={() => handleDownload(detailDoc)}
                >
                  Download Latest
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={detailDoc.scanStatus !== 'CLEAN' || detailDoc.status !== 'ACTIVE'}
                  onClick={() => handlePreview(detailDoc)}
                >
                  Safe Preview
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={detailDoc.scanStatus !== 'CLEAN' || detailDoc.status !== 'ACTIVE'}
                  onClick={handleGenerateSignedUrl}
                >
                  Generate 60s Signed URL
                </Button>
              </div>
            </PermissionGate>

            {signedResult ? (
              <div className={docStyles.detailBlock}>
                <strong className={styles.mutedCopy}>
                  Short-Lived Signed URL (Expires{' '}
                  {new Date(signedResult.expiresAt).toLocaleTimeString()}):
                </strong>
                <span className={styles.mono}>{signedResult.downloadPath}</span>
              </div>
            ) : null}

            {detailDoc.status === 'ACTIVE' ? (
              <PermissionGate permission={PERMISSIONS.DOCUMENTS_FILE_UPLOAD}>
                <form className={docStyles.detailBlock} onSubmit={handleUploadVersion}>
                  <h3 className={docStyles.sectionTitle}>Upload New Version</h3>
                  <input
                    type="file"
                    aria-label="New file version"
                    onChange={(e) => setVersionFile(e.target.files?.[0] || null)}
                    required
                  />
                  <TextInput
                    placeholder="Version change note (optional)"
                    value={changeNote}
                    onChange={(e) => setChangeNote(e.target.value)}
                  />
                  <Button type="submit" size="sm" variant="primary" loading={versionSubmitting}>
                    Publish v{Number(detailDoc.currentVersion) + 1}
                  </Button>
                </form>
              </PermissionGate>
            ) : null}

            <h3 className={docStyles.sectionTitle}>
              Immutable Version History ({detailDoc.versions?.length || 0})
            </h3>
            <ul className={styles.fieldStack}>
              {(detailDoc.versions || []).map((ver) => (
                <li key={ver.id} className={styles.actionTile}>
                  <div>
                    <strong>
                      v{ver.versionNumber} · {ver.originalFilename}
                    </strong>
                    <div className={styles.mutedCopy}>
                      {formatBytes(ver.byteSize)} · {ver.scanStatus}
                      {ver.changeNote ? ` · ${ver.changeNote}` : ''}
                    </div>
                  </div>
                  <PermissionGate permission={PERMISSIONS.DOCUMENTS_FILE_DOWNLOAD}>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={ver.scanStatus !== 'CLEAN' || detailDoc.status !== 'ACTIVE'}
                      onClick={() => handleDownload(detailDoc, ver.versionNumber)}
                    >
                      Get v{ver.versionNumber}
                    </Button>
                  </PermissionGate>
                </li>
              ))}
            </ul>

            <h3 className={docStyles.sectionTitle}>
              Linked ERP Records ({detailDoc.links?.length || 0})
            </h3>
            <ul className={styles.fieldStack}>
              {(detailDoc.links || []).map((lnk) => (
                <li key={lnk.id} className={styles.actionTile}>
                  <div>
                    <strong>
                      {lnk.entityType} ({lnk.linkRole})
                    </strong>
                    <div className={styles.mono}>{lnk.entityId}</div>
                  </div>
                  <PermissionGate permission={PERMISSIONS.DOCUMENTS_FILE_EDIT}>
                    <Button size="sm" variant="ghost" onClick={() => handleDetachLink(lnk.id)}>
                      Unlink
                    </Button>
                  </PermissionGate>
                </li>
              ))}
            </ul>

            {detailDoc.status === 'ACTIVE' ? (
              <PermissionGate permission={PERMISSIONS.DOCUMENTS_FILE_EDIT}>
                <form className={docStyles.detailBlock} onSubmit={handleAttachRecord}>
                  <h3 className={docStyles.sectionTitle}>Link to Business Record</h3>
                  <div className={styles.inlineRow}>
                    <SelectInput
                      aria-label="Entity Type"
                      value={linkEntityType}
                      onChange={(e) => setLinkEntityType(e.target.value)}
                    >
                      {DOCUMENT_ENTITY_TYPES.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </SelectInput>
                    <SelectInput
                      aria-label="Link Role"
                      value={linkRole}
                      onChange={(e) => setLinkRole(e.target.value)}
                    >
                      {DOCUMENT_LINK_ROLES.map((r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                    </SelectInput>
                  </div>
                  <TextInput
                    placeholder="Record UUID (e.g., Product, Customer, Supplier ID)"
                    value={linkEntityId}
                    onChange={(e) => setLinkEntityId(e.target.value)}
                    required
                  />
                  <Button type="submit" size="sm" variant="secondary">
                    Attach Record Link
                  </Button>
                </form>
              </PermissionGate>
            ) : null}

            {detailDoc.status === 'ARCHIVED' ? (
              <PermissionGate permission={PERMISSIONS.DOCUMENTS_FILE_DELETE}>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setConfirmPurgeTarget(detailDoc)}
                >
                  Permanently Purge Archived Document
                </Button>
              </PermissionGate>
            ) : null}
          </div>
        ) : null}
      </Drawer>

      {/* Safe Blob Preview Modal */}
      <Modal
        isOpen={Boolean(previewState)}
        onClose={() => {
          if (previewState?.objectUrl) URL.revokeObjectURL(previewState.objectUrl);
          setPreviewState(null);
        }}
        title={previewState ? `Preview: ${previewState.title}` : 'Document Preview'}
        subtitle="Authenticated sandboxed preview fetched directly via tenant API session."
        size="lg"
      >
        {previewState ? (
          previewState.mimeType?.startsWith('image/') ? (
            <img
              src={previewState.objectUrl}
              alt={previewState.title}
              className={docStyles.previewImage}
            />
          ) : (
            <iframe
              title={previewState.title}
              src={previewState.objectUrl}
              className={docStyles.previewFrame}
              sandbox=""
            />
          )
        ) : null}
      </Modal>

      {/* Archive / Restore Confirmation */}
      <ConfirmationDialog
        isOpen={Boolean(confirmArchiveTarget)}
        onClose={() => setConfirmArchiveTarget(null)}
        onConfirm={handleArchiveOrRestore}
        title={
          confirmArchiveTarget?.status === 'ARCHIVED' ? 'Restore Document' : 'Archive Document'
        }
        message={
          confirmArchiveTarget?.status === 'ARCHIVED'
            ? `Restore "${confirmArchiveTarget?.title}" back to active tenant document access?`
            : `Archive "${confirmArchiveTarget?.title}"? Downloads remain blocked while archived.`
        }
        confirmLabel={
          confirmArchiveTarget?.status === 'ARCHIVED' ? 'Restore Document' : 'Archive Document'
        }
        destructive={confirmArchiveTarget?.status !== 'ARCHIVED'}
        confirming={actionBusy}
      />

      {/* Permanent Purge Confirmation */}
      <ConfirmationDialog
        isOpen={Boolean(confirmPurgeTarget)}
        onClose={() => setConfirmPurgeTarget(null)}
        onConfirm={handlePurgeConfirmed}
        title="Permanently Purge Document"
        message={`Permanently delete "${confirmPurgeTarget?.title}" and all immutable version binaries from storage? This cannot be undone.`}
        confirmLabel="Purge Permanently"
        destructive
        confirming={actionBusy}
      />
    </ListWorkspaceTemplate>
  );
}

export default function DocumentsPage() {
  return (
    <RouteAccessGuard
      requiresAuth
      requiresOrg
      title="Document Library"
      anyPermissions={[PERMISSIONS.DOCUMENTS_FILE_VIEW]}
    >
      <DocumentsWorkspaceBody />
    </RouteAccessGuard>
  );
}
