import { apiRequest } from './apiClient';

function scopeHeaders(tenantContext) {
  if (!tenantContext) return {};
  return {
    organizationId: tenantContext.organizationId || null,
    companyId: tenantContext.companyId || null,
    branchId: tenantContext.branchId || null
  };
}

export async function listBalances(tenantContext, query = {}, options = {}) {
  return apiRequest('/inventory/balances', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export async function listMovements(tenantContext, query = {}, options = {}) {
  return apiRequest('/inventory/movements', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export async function listTransactions(tenantContext, query = {}, options = {}) {
  return apiRequest('/inventory/transactions', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export async function getTransaction(tenantContext, id, options = {}) {
  return apiRequest(`/inventory/transactions/${id}`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export async function postReceipt(tenantContext, payload, idempotencyKey = null, options = {}) {
  return apiRequest('/inventory/transactions/receipt', {
    method: 'POST',
    body: payload,
    idempotencyKey: idempotencyKey || payload?.idempotencyKey || null,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export async function postIssue(tenantContext, payload, idempotencyKey = null, options = {}) {
  return apiRequest('/inventory/transactions/issue', {
    method: 'POST',
    body: payload,
    idempotencyKey: idempotencyKey || payload?.idempotencyKey || null,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export async function postTransfer(tenantContext, payload, idempotencyKey = null, options = {}) {
  return apiRequest('/inventory/transactions/transfer', {
    method: 'POST',
    body: payload,
    idempotencyKey: idempotencyKey || payload?.idempotencyKey || null,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export async function createAdjustment(
  tenantContext,
  payload,
  idempotencyKey = null,
  options = {}
) {
  return apiRequest('/inventory/transactions/adjustment', {
    method: 'POST',
    body: payload,
    idempotencyKey: idempotencyKey || payload?.idempotencyKey || null,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export async function decideAdjustment(tenantContext, id, payload, options = {}) {
  return apiRequest(`/inventory/transactions/${id}/decision`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export async function reverseTransaction(
  tenantContext,
  id,
  payload,
  idempotencyKey = null,
  options = {}
) {
  return apiRequest(`/inventory/transactions/${id}/reverse`, {
    method: 'POST',
    body: payload,
    idempotencyKey: idempotencyKey || payload?.idempotencyKey || null,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export async function listReservations(tenantContext, query = {}, options = {}) {
  return apiRequest('/inventory/reservations', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export async function createReservation(
  tenantContext,
  payload,
  idempotencyKey = null,
  options = {}
) {
  return apiRequest('/inventory/reservations', {
    method: 'POST',
    body: payload,
    idempotencyKey: idempotencyKey || payload?.idempotencyKey || null,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export async function fulfillReservation(
  tenantContext,
  id,
  payload = {},
  idempotencyKey = null,
  options = {}
) {
  return apiRequest(`/inventory/reservations/${id}/fulfill`, {
    method: 'POST',
    body: payload,
    idempotencyKey: idempotencyKey || payload?.idempotencyKey || null,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export async function releaseReservation(tenantContext, id, payload = {}, options = {}) {
  return apiRequest(`/inventory/reservations/${id}/release`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export async function inspectPolicies(tenantContext, query = {}, options = {}) {
  return apiRequest('/inventory/policies', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export async function upsertPolicy(tenantContext, payload, options = {}) {
  return apiRequest('/inventory/policies', {
    method: 'PUT',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export async function createPeriodLock(tenantContext, payload, options = {}) {
  return apiRequest('/inventory/period-locks', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export async function updatePeriodLockStatus(tenantContext, id, payload, options = {}) {
  return apiRequest(`/inventory/period-locks/${id}`, {
    method: 'PATCH',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export async function reconcileInventory(tenantContext, payload = {}, options = {}) {
  return apiRequest('/inventory/reconcile', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export async function listReconciliationRuns(tenantContext, options = {}) {
  return apiRequest('/inventory/reconcile/runs', {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}
