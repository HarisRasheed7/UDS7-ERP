import { apiRequest } from './apiClient';

function scopeHeaders(tenantContext) {
  if (!tenantContext) return {};
  return {
    organizationId: tenantContext.organizationId || null,
    companyId: tenantContext.companyId || null,
    branchId: tenantContext.branchId || null
  };
}

export function listRegisters(tenantContext, query = {}, options = {}) {
  return apiRequest('/pos/registers', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createRegister(tenantContext, payload, options = {}) {
  return apiRequest('/pos/registers', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function lookupCatalog(tenantContext, query = {}, options = {}) {
  return apiRequest('/pos/catalog/lookup', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listSessions(tenantContext, query = {}, options = {}) {
  return apiRequest('/pos/sessions', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getSessionDetail(tenantContext, id, options = {}) {
  return apiRequest(`/pos/sessions/${id}`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function openSession(tenantContext, payload, options = {}) {
  return apiRequest('/pos/sessions', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function addCashMovement(tenantContext, sessionId, payload, options = {}) {
  return apiRequest(`/pos/sessions/${sessionId}/cash-movements`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function closeSession(tenantContext, sessionId, payload, options = {}) {
  return apiRequest(`/pos/sessions/${sessionId}/close`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function reconcileSession(tenantContext, sessionId, payload = {}, options = {}) {
  return apiRequest(`/pos/sessions/${sessionId}/reconcile`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listCarts(tenantContext, query = {}, options = {}) {
  return apiRequest('/pos/carts', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function suspendCart(tenantContext, payload, options = {}) {
  return apiRequest('/pos/carts', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getCartDetail(tenantContext, cartId, options = {}) {
  return apiRequest(`/pos/carts/${cartId}`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function abandonCart(tenantContext, cartId, options = {}) {
  return apiRequest(`/pos/carts/${cartId}/abandon`, {
    method: 'POST',
    body: {},
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listTransactions(tenantContext, query = {}, options = {}) {
  return apiRequest('/pos/transactions', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getTransactionDetail(tenantContext, id, options = {}) {
  return apiRequest(`/pos/transactions/${id}`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function checkoutTransaction(tenantContext, payload, options = {}) {
  return apiRequest('/pos/transactions/checkout', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function syncOfflineBatch(tenantContext, payload, options = {}) {
  return apiRequest('/pos/transactions/offline-sync', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function voidTransaction(tenantContext, id, payload, options = {}) {
  return apiRequest(`/pos/transactions/${id}/void`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function refundTransaction(tenantContext, id, payload, options = {}) {
  return apiRequest(`/pos/transactions/${id}/refund`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listFinancialHandoffs(tenantContext, query = {}, options = {}) {
  return apiRequest('/pos/financial-handoffs', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}
