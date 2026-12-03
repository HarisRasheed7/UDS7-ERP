import { apiRequest, apiRequestBlob } from './apiClient';

/**
 * Reads a browser File object into a base64 payload suitable for validated document upload.
 *
 * @param {File} file
 * @returns {Promise<{ filename: string, mimeType: string, byteSize: number, contentBase64: string }>}
 */
export function readBrowserFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    if (!file) {
      reject(new Error('No file selected for upload.'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`Unable to read selected file "${file.name}".`));
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const base64Part = result.includes(',') ? result.split(',')[1] : result;
      resolve({
        filename: file.name,
        mimeType: file.type || 'application/octet-stream',
        byteSize: file.size,
        contentBase64: base64Part
      });
    };
    reader.readAsDataURL(file);
  });
}

export function listFolders(query = {}, options = {}) {
  return apiRequest('/documents/folders', { method: 'GET', query, ...options });
}

export function createFolder(payload, options = {}) {
  return apiRequest('/documents/folders', { method: 'POST', body: payload, ...options });
}

export function updateFolder(folderId, payload, { ifMatch, ...options } = {}) {
  return apiRequest(`/documents/folders/${folderId}`, {
    method: 'PATCH',
    body: payload,
    ifMatch,
    ...options
  });
}

export function listDocuments(query = {}, options = {}) {
  return apiRequest('/documents', { method: 'GET', query, ...options });
}

export function getDocumentDetail(documentId, options = {}) {
  return apiRequest(`/documents/${documentId}`, { method: 'GET', ...options });
}

export function uploadDocument(payload, options = {}) {
  return apiRequest('/documents', { method: 'POST', body: payload, ...options });
}

export function uploadDocumentVersion(documentId, payload, { ifMatch, ...options } = {}) {
  return apiRequest(`/documents/${documentId}/versions`, {
    method: 'POST',
    body: payload,
    ifMatch,
    ...options
  });
}

export function updateDocumentMetadata(documentId, payload, { ifMatch, ...options } = {}) {
  return apiRequest(`/documents/${documentId}`, {
    method: 'PATCH',
    body: payload,
    ifMatch,
    ...options
  });
}

export function archiveDocument(documentId, { ifMatch, ...options } = {}) {
  return apiRequest(`/documents/${documentId}/archive`, {
    method: 'POST',
    body: {},
    ifMatch,
    ...options
  });
}

export function restoreDocument(documentId, { ifMatch, ...options } = {}) {
  return apiRequest(`/documents/${documentId}/restore`, {
    method: 'POST',
    body: {},
    ifMatch,
    ...options
  });
}

export function purgeDocument(documentId, options = {}) {
  return apiRequest(`/documents/${documentId}`, { method: 'DELETE', ...options });
}

export function listRecordAttachments(entityType, entityId, options = {}) {
  return apiRequest(`/documents/links/${entityType}/${entityId}`, {
    method: 'GET',
    ...options
  });
}

export function attachDocumentLink(documentId, payload, options = {}) {
  return apiRequest(`/documents/${documentId}/links`, {
    method: 'POST',
    body: payload,
    ...options
  });
}

export function detachDocumentLink(documentId, linkId, options = {}) {
  return apiRequest(`/documents/${documentId}/links/${linkId}`, {
    method: 'DELETE',
    ...options
  });
}

export function createSignedDownload(documentId, payload = {}, options = {}) {
  return apiRequest(`/documents/${documentId}/signed-url`, {
    method: 'POST',
    body: payload,
    ...options
  });
}

export async function downloadDocumentBlob(
  documentId,
  { versionNumber = null, disposition = 'attachment', token = null, ...options } = {}
) {
  const path =
    versionNumber && !token
      ? `/documents/${documentId}/versions/${versionNumber}/download`
      : `/documents/${documentId}/download`;

  const query = {};
  if (disposition) query.disposition = disposition;
  if (token) query.token = token;

  return apiRequestBlob(path, { query, ...options });
}

export async function triggerBrowserDocumentDownload(documentId, options = {}) {
  const { blob, filename } = await downloadDocumentBlob(documentId, options);
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename || 'document';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(objectUrl), 10000);
}
