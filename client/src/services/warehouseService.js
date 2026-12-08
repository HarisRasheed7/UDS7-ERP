import { apiRequest } from './apiClient';

function scopeHeaders(tenantContext) {
  if (!tenantContext) return {};
  return {
    organizationId: tenantContext.organizationId || null,
    companyId: tenantContext.companyId || null,
    branchId: tenantContext.branchId || null
  };
}

export function listWarehouses(tenantContext, query = {}, options = {}) {
  return apiRequest('/warehouses', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createWarehouse(tenantContext, payload, options = {}) {
  return apiRequest('/warehouses', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getWarehouseDetail(tenantContext, id, options = {}) {
  return apiRequest(`/warehouses/${id}`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function updateWarehouse(tenantContext, id, payload, options = {}) {
  return apiRequest(`/warehouses/${id}`, {
    method: 'PATCH',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createBin(tenantContext, warehouseId, payload, options = {}) {
  return apiRequest(`/warehouses/${warehouseId}/bins`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function upsertAccessGrant(tenantContext, warehouseId, payload, options = {}) {
  return apiRequest(`/warehouses/${warehouseId}/access`, {
    method: 'PUT',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function revokeAccessGrant(tenantContext, warehouseId, payload, options = {}) {
  return apiRequest(`/warehouses/${warehouseId}/access/revoke`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function receiveIntoWarehouse(
  tenantContext,
  warehouseId,
  payload,
  idempotencyKey = null,
  options = {}
) {
  return apiRequest(`/warehouses/${warehouseId}/receive`, {
    method: 'POST',
    body: payload,
    idempotencyKey: idempotencyKey || payload?.idempotencyKey || null,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function executeBinOperation(tenantContext, warehouseId, payload, options = {}) {
  return apiRequest(`/warehouses/${warehouseId}/operations`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function pickAndIssue(
  tenantContext,
  warehouseId,
  payload,
  idempotencyKey = null,
  options = {}
) {
  return apiRequest(`/warehouses/${warehouseId}/pick-and-issue`, {
    method: 'POST',
    body: payload,
    idempotencyKey: idempotencyKey || payload?.idempotencyKey || null,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listTasks(tenantContext, warehouseId, options = {}) {
  return apiRequest(`/warehouses/${warehouseId}/tasks`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function reconcileWarehouseBins(tenantContext, warehouseId, options = {}) {
  return apiRequest(`/warehouses/${warehouseId}/reconcile`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listTransfers(tenantContext, query = {}, options = {}) {
  return apiRequest('/warehouses/transfers', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createTransfer(tenantContext, payload, options = {}) {
  return apiRequest('/warehouses/transfers', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function decideTransfer(tenantContext, transferId, payload, options = {}) {
  return apiRequest(`/warehouses/transfers/${transferId}/decision`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function dispatchTransfer(
  tenantContext,
  transferId,
  payload = {},
  idempotencyKey = null,
  options = {}
) {
  return apiRequest(`/warehouses/transfers/${transferId}/dispatch`, {
    method: 'POST',
    body: payload,
    idempotencyKey: idempotencyKey || payload?.idempotencyKey || null,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function receiveTransfer(
  tenantContext,
  transferId,
  payload = {},
  idempotencyKey = null,
  options = {}
) {
  return apiRequest(`/warehouses/transfers/${transferId}/receive`, {
    method: 'POST',
    body: payload,
    idempotencyKey: idempotencyKey || payload?.idempotencyKey || null,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getTraceability(tenantContext, query = {}, options = {}) {
  return apiRequest('/warehouses/traceability', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function updateLotQcStatus(tenantContext, lotId, payload, options = {}) {
  return apiRequest(`/warehouses/lots/${lotId}/qc-status`, {
    method: 'PATCH',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}
