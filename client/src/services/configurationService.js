import { apiRequest } from './apiClient';

export function inspectConfiguration(query = {}, options = {}) {
  return apiRequest('/configuration/inspect', { method: 'GET', query, ...options });
}

export function upsertConfigurationEntry(payload, { ifMatch, ...options } = {}) {
  return apiRequest('/configuration/entries', {
    method: 'POST',
    body: payload,
    ifMatch,
    ...options
  });
}

export function listConfigurationRevisions(entryId, options = {}) {
  return apiRequest(`/configuration/entries/${entryId}/revisions`, {
    method: 'GET',
    ...options
  });
}

export function rollbackConfigurationEntry(entryId, payload = {}, { ifMatch, ...options } = {}) {
  return apiRequest(`/configuration/entries/${entryId}/rollback`, {
    method: 'POST',
    body: payload,
    ifMatch,
    ...options
  });
}

export function listModules(options = {}) {
  return apiRequest('/configuration/modules', { method: 'GET', ...options });
}

export function setModuleStatus(moduleKey, payload, options = {}) {
  return apiRequest(`/configuration/modules/${moduleKey}`, {
    method: 'PUT',
    body: payload,
    ...options
  });
}

export function listFeatureFlags(query = {}, options = {}) {
  return apiRequest('/configuration/feature-flags', { method: 'GET', query, ...options });
}

export function upsertFeatureFlag(payload, options = {}) {
  return apiRequest('/configuration/feature-flags', {
    method: 'POST',
    body: payload,
    ...options
  });
}

export function evaluateFeatureFlag(flagKey, query = {}, options = {}) {
  return apiRequest(`/configuration/feature-flags/${flagKey}/evaluate`, {
    method: 'GET',
    query,
    ...options
  });
}

export function listNumberingSeries(options = {}) {
  return apiRequest('/configuration/numbering', { method: 'GET', ...options });
}

export function upsertNumberingSeries(payload, options = {}) {
  return apiRequest('/configuration/numbering', {
    method: 'POST',
    body: payload,
    ...options
  });
}

export function allocateNextNumber(payload, options = {}) {
  return apiRequest('/configuration/numbering/allocate', {
    method: 'POST',
    body: payload,
    ...options
  });
}
