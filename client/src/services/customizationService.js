import { apiRequest, apiRequestBlob } from './apiClient';

export function listCustomFields(query = {}, options = {}) {
  return apiRequest('/customization/fields', { method: 'GET', query, ...options });
}

export function createCustomField(payload, options = {}) {
  return apiRequest('/customization/fields', { method: 'POST', body: payload, ...options });
}

export function updateCustomField(fieldId, payload, { ifMatch, ...options } = {}) {
  return apiRequest(`/customization/fields/${fieldId}`, {
    method: 'PATCH',
    body: payload,
    ifMatch,
    ...options
  });
}

export function archiveCustomField(fieldId, { ifMatch, ...options } = {}) {
  return apiRequest(`/customization/fields/${fieldId}/archive`, {
    method: 'POST',
    body: {},
    ifMatch,
    ...options
  });
}

export function restoreCustomField(fieldId, { ifMatch, ...options } = {}) {
  return apiRequest(`/customization/fields/${fieldId}/restore`, {
    method: 'POST',
    body: {},
    ifMatch,
    ...options
  });
}

export function previewSafeFormula(payload, options = {}) {
  return apiRequest('/customization/formulas/preview', {
    method: 'POST',
    body: payload,
    ...options
  });
}

export function listFormLayouts(query = {}, options = {}) {
  return apiRequest('/customization/forms', { method: 'GET', query, ...options });
}

export function upsertFormLayout(payload, options = {}) {
  return apiRequest('/customization/forms', { method: 'POST', body: payload, ...options });
}

export function getEntityCustomFields(entityType, entityId, query = {}, options = {}) {
  return apiRequest(`/customization/values/${entityType}/${entityId}`, {
    method: 'GET',
    query,
    ...options
  });
}

export function upsertEntityCustomFields(entityType, entityId, payload, options = {}) {
  return apiRequest(`/customization/values/${entityType}/${entityId}`, {
    method: 'PUT',
    body: payload,
    ...options
  });
}

export function searchCustomFields(query = {}, options = {}) {
  return apiRequest('/customization/search', { method: 'GET', query, ...options });
}

export function exportCustomFieldsJson(entityType, options = {}) {
  return apiRequest('/customization/export', {
    method: 'GET',
    query: { entityType, format: 'json' },
    ...options
  });
}

export async function downloadCustomFieldsCsv(entityType, options = {}) {
  const { blob, filename } = await apiRequestBlob('/customization/export', {
    query: { entityType, format: 'csv' },
    ...options
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename || `${entityType.toLowerCase()}-custom-fields.csv`;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
