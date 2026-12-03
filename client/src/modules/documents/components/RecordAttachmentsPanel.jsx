'use client';

import { useCallback, useEffect, useState } from 'react';
import shared from '@platform/shared';
import {
  Button,
  PermissionGate,
  SelectInput,
  StatusBadge,
  ValidationSummary
} from '../../../components';
import { useNotifications } from '../../../hooks/useNotifications';
import { usePermissions } from '../../../hooks/usePermissions';
import { documentService } from '../../../services';
import panelStyles from './RecordAttachmentsPanel.module.css';

const { DOCUMENT_LINK_ROLES, PERMISSIONS } = shared;

function formatBytes(byteSize) {
  const bytes = Number(byteSize) || 0;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function RecordAttachmentsPanel({ entityType, entityId, entityLabel = 'record' }) {
  const notify = useNotifications();
  const { hasPermission } = usePermissions();
  const canViewDocs = hasPermission(PERMISSIONS.DOCUMENTS_FILE_VIEW);

  const [attachments, setAttachments] = useState([]);
  const [loading, setLoading] = useState(false);
  const [selectedFile, setSelectedFile] = useState(null);
  const [linkRole, setLinkRole] = useState('ATTACHMENT');
  const [uploading, setUploading] = useState(false);
  const [formError, setFormError] = useState(null);
  const [inputKey, setInputKey] = useState(0);

  const loadAttachments = useCallback(async () => {
    if (!entityType || !entityId || !canViewDocs) {
      setAttachments([]);
      return;
    }
    setLoading(true);
    try {
      const res = await documentService.listRecordAttachments(entityType, entityId);
      setAttachments(res.data?.attachments || []);
    } catch (err) {
      notify.error('Attachments unavailable', err.message || 'Could not load linked documents.');
    } finally {
      setLoading(false);
    }
  }, [canViewDocs, entityId, entityType, notify]);

  useEffect(() => {
    loadAttachments();
  }, [loadAttachments]);

  async function handleAttachUpload(event) {
    event.preventDefault();
    if (!selectedFile) {
      setFormError({ message: 'Select a validated file before uploading.', details: [] });
      return;
    }

    setUploading(true);
    setFormError(null);
    try {
      const encoded = await documentService.readBrowserFileAsBase64(selectedFile);
      await documentService.uploadDocument({
        title: selectedFile.name,
        filename: encoded.filename,
        mimeType: encoded.mimeType,
        contentBase64: encoded.contentBase64,
        category: linkRole === 'CONTRACT' ? 'CONTRACT' : 'GENERAL',
        entityType,
        entityId,
        linkRole
      });
      notify.success('Attachment saved', `"${selectedFile.name}" linked to ${entityLabel}.`);
      setSelectedFile(null);
      setInputKey((k) => k + 1);
      await loadAttachments();
    } catch (err) {
      setFormError({
        message: err.message || 'Attachment upload rejected.',
        details: err.details || []
      });
    } finally {
      setUploading(false);
    }
  }

  async function handleDownload(doc) {
    try {
      await documentService.triggerBrowserDocumentDownload(doc.id);
    } catch (err) {
      notify.error('Download blocked', err.message || 'Unable to download attachment.');
    }
  }

  async function handleUnlink(doc) {
    try {
      await documentService.detachDocumentLink(doc.id, doc.linkId);
      notify.success('Attachment unlinked', `Removed link for "${doc.title}".`);
      await loadAttachments();
    } catch (err) {
      notify.error('Unlink failed', err.message || 'Could not detach link.');
    }
  }

  if (!entityId) return null;

  return (
    <section className={panelStyles.panel} aria-label="Attached Documents">
      <div className={panelStyles.header}>
        <div>
          <h3 className={panelStyles.heading}>Attached Documents ({attachments.length})</h3>
          <p className={panelStyles.subcopy}>
            Tenant-isolated files linked directly to this {entityType.toLowerCase()}.
          </p>
        </div>
        {canViewDocs ? (
          <Button size="sm" variant="ghost" onClick={loadAttachments} disabled={loading}>
            {loading ? 'Refreshing...' : 'Refresh'}
          </Button>
        ) : null}
      </div>

      {!canViewDocs ? (
        <p className={panelStyles.subcopy}>
          Viewing attachments requires <code>documents.file.view</code>.
        </p>
      ) : attachments.length === 0 ? (
        <p className={panelStyles.subcopy}>
          {loading ? 'Loading linked attachments...' : 'No documents linked to this record yet.'}
        </p>
      ) : (
        <ul className={panelStyles.list}>
          {attachments.map((doc) => (
            <li key={doc.linkId || doc.id} className={panelStyles.item}>
              <div className={panelStyles.itemTop}>
                <strong>{doc.title}</strong>
                <div className={panelStyles.itemMeta}>
                  <StatusBadge label={doc.linkRole || 'ATTACHMENT'} variant="neutral" />
                  <StatusBadge
                    label={doc.scanStatus}
                    variant={
                      doc.scanStatus === 'CLEAN'
                        ? 'success'
                        : doc.scanStatus === 'QUARANTINED'
                          ? 'danger'
                          : 'warning'
                    }
                  />
                </div>
              </div>
              <div className={panelStyles.itemMeta}>
                <span>{doc.originalFilename}</span>
                <span>·</span>
                <span>v{doc.currentVersion}</span>
                <span>·</span>
                <span>{formatBytes(doc.byteSize)}</span>
              </div>
              <div className={panelStyles.itemActions}>
                <PermissionGate permission={PERMISSIONS.DOCUMENTS_FILE_DOWNLOAD}>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={doc.scanStatus !== 'CLEAN'}
                    onClick={() => handleDownload(doc)}
                  >
                    Download
                  </Button>
                </PermissionGate>
                <PermissionGate permission={PERMISSIONS.DOCUMENTS_FILE_EDIT}>
                  <Button size="sm" variant="ghost" onClick={() => handleUnlink(doc)}>
                    Unlink
                  </Button>
                </PermissionGate>
              </div>
            </li>
          ))}
        </ul>
      )}

      <PermissionGate permission={PERMISSIONS.DOCUMENTS_FILE_UPLOAD}>
        <form className={panelStyles.uploadBox} onSubmit={handleAttachUpload}>
          {formError ? (
            <ValidationSummary message={formError.message} details={formError.details} />
          ) : null}
          <div className={panelStyles.uploadRow}>
            <input
              key={inputKey}
              type="file"
              aria-label={`Attach file to ${entityLabel}`}
              className={panelStyles.fileInput}
              onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
            />
            <SelectInput
              aria-label="Attachment Role"
              value={linkRole}
              onChange={(e) => setLinkRole(e.target.value)}
            >
              {DOCUMENT_LINK_ROLES.map((role) => (
                <option key={role} value={role}>
                  {role}
                </option>
              ))}
            </SelectInput>
            <Button type="submit" size="sm" variant="primary" loading={uploading}>
              Attach File
            </Button>
          </div>
        </form>
      </PermissionGate>
    </section>
  );
}
