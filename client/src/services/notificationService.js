import { apiRequest } from './apiClient';

export function listNotifications(query = {}, options = {}) {
  return apiRequest('/notifications', { method: 'GET', query, ...options });
}

export function getUnreadCount(options = {}) {
  return apiRequest('/notifications/unread-count', { method: 'GET', ...options });
}

export function getNotificationDetail(id, options = {}) {
  return apiRequest(`/notifications/${id}`, { method: 'GET', ...options });
}

export function markNotificationRead(id, options = {}) {
  return apiRequest(`/notifications/${id}/read`, { method: 'POST', body: {}, ...options });
}

export function markAllNotificationsRead(payload = {}, options = {}) {
  return apiRequest('/notifications/read-all', { method: 'POST', body: payload, ...options });
}

export function dismissNotification(id, options = {}) {
  return apiRequest(`/notifications/${id}/dismiss`, { method: 'POST', body: {}, ...options });
}

export function getPreferences(options = {}) {
  return apiRequest('/notification-preferences', { method: 'GET', ...options });
}

export function upsertPreference(payload, options = {}) {
  return apiRequest('/notification-preferences', { method: 'PUT', body: payload, ...options });
}

export function listTemplates(query = {}, options = {}) {
  return apiRequest('/notification-templates', { method: 'GET', query, ...options });
}

export function createTemplate(payload, options = {}) {
  return apiRequest('/notification-templates', { method: 'POST', body: payload, ...options });
}

export function listRules(query = {}, options = {}) {
  return apiRequest('/notification-rules', { method: 'GET', query, ...options });
}

export function createRule(payload, options = {}) {
  return apiRequest('/notification-rules', { method: 'POST', body: payload, ...options });
}

export function dispatchNotification(payload, options = {}) {
  return apiRequest('/notifications/dispatch', { method: 'POST', body: payload, ...options });
}

export function processOutboxNotifications(options = {}) {
  return apiRequest('/notifications/outbox/process', { method: 'POST', body: {}, ...options });
}

export function processPendingDeliveries(payload = {}, options = {}) {
  return apiRequest('/notifications/deliveries/process', {
    method: 'POST',
    body: payload,
    ...options
  });
}

export function listDeliveryFailures(query = {}, options = {}) {
  return apiRequest('/notifications/deliveries/failures', { method: 'GET', query, ...options });
}

export function retryDelivery(deliveryId, options = {}) {
  return apiRequest(`/notifications/deliveries/${deliveryId}/retry`, {
    method: 'POST',
    body: {},
    ...options
  });
}
