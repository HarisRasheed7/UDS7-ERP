import { apiRequest } from './apiClient';

export function globalSearch(query = {}, options = {}) {
  return apiRequest('/search', { method: 'GET', query, ...options });
}

export function suggestSearch(query = {}, options = {}) {
  return apiRequest('/search/suggest', { method: 'GET', query, ...options });
}

export function getSearchIndexStatus(options = {}) {
  return apiRequest('/search/index/status', { method: 'GET', ...options });
}

export function syncSearchIndex(payload = {}, options = {}) {
  return apiRequest('/search/index/sync', { method: 'POST', body: payload, ...options });
}

export function listFavorites(options = {}) {
  return apiRequest('/favorites', { method: 'GET', ...options });
}

export function addFavorite(payload, options = {}) {
  return apiRequest('/favorites', { method: 'POST', body: payload, ...options });
}

export function openFavorite(id, options = {}) {
  return apiRequest(`/favorites/${id}/open`, { method: 'GET', ...options });
}

export function removeFavorite(id, options = {}) {
  return apiRequest(`/favorites/${id}`, { method: 'DELETE', ...options });
}

export function listRecents(options = {}) {
  return apiRequest('/recents', { method: 'GET', ...options });
}

export function recordRecentItem(payload, options = {}) {
  return apiRequest('/recents', { method: 'POST', body: payload, ...options });
}

export function removeRecentItem(id, options = {}) {
  return apiRequest(`/recents/${id}`, { method: 'DELETE', ...options });
}

export function clearRecents(options = {}) {
  return apiRequest('/recents', { method: 'DELETE', ...options });
}

export function getCommandCenter(options = {}) {
  return apiRequest('/command-center', { method: 'GET', ...options });
}
