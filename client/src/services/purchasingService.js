import { apiRequest } from './apiClient';

function scopeHeaders(tenantContext) {
  if (!tenantContext) return {};
  return {
    organizationId: tenantContext.organizationId || null,
    companyId: tenantContext.companyId || null,
    branchId: tenantContext.branchId || null
  };
}

export function listRequisitions(tenantContext, query = {}, options = {}) {
  return apiRequest('/purchasing/requisitions', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getRequisitionDetail(tenantContext, id, options = {}) {
  return apiRequest(`/purchasing/requisitions/${id}`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createRequisition(tenantContext, payload, options = {}) {
  return apiRequest('/purchasing/requisitions', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function submitRequisition(tenantContext, id, options = {}) {
  return apiRequest(`/purchasing/requisitions/${id}/submit`, {
    method: 'POST',
    body: {},
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function decideRequisition(tenantContext, id, payload, options = {}) {
  return apiRequest(`/purchasing/requisitions/${id}/decision`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function cancelRequisition(tenantContext, id, payload, options = {}) {
  return apiRequest(`/purchasing/requisitions/${id}/cancel`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function convertRequisitionToPo(tenantContext, id, payload, options = {}) {
  return apiRequest(`/purchasing/requisitions/${id}/convert-to-po`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listPurchaseOrders(tenantContext, query = {}, options = {}) {
  return apiRequest('/purchasing/purchase-orders', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getPurchaseOrderDetail(tenantContext, id, options = {}) {
  return apiRequest(`/purchasing/purchase-orders/${id}`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createPurchaseOrder(tenantContext, payload, options = {}) {
  return apiRequest('/purchasing/purchase-orders', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function updatePurchaseOrder(
  tenantContext,
  id,
  payload,
  expectedVersion = null,
  options = {}
) {
  const headers = expectedVersion
    ? { 'If-Match': `"v${expectedVersion}"`, ...(options.headers || {}) }
    : options.headers;
  return apiRequest(`/purchasing/purchase-orders/${id}`, {
    method: 'PATCH',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options,
    headers
  });
}

export function submitPurchaseOrder(tenantContext, id, options = {}) {
  return apiRequest(`/purchasing/purchase-orders/${id}/submit`, {
    method: 'POST',
    body: {},
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function decidePurchaseOrder(tenantContext, id, payload, options = {}) {
  return apiRequest(`/purchasing/purchase-orders/${id}/decision`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function cancelPurchaseOrder(tenantContext, id, payload, options = {}) {
  return apiRequest(`/purchasing/purchase-orders/${id}/cancel`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function closePurchaseOrder(tenantContext, id, payload, options = {}) {
  return apiRequest(`/purchasing/purchase-orders/${id}/close`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listGoodsReceipts(tenantContext, query = {}, options = {}) {
  return apiRequest('/purchasing/receipts', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getGoodsReceiptDetail(tenantContext, id, options = {}) {
  return apiRequest(`/purchasing/receipts/${id}`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function postGoodsReceipt(
  tenantContext,
  purchaseOrderId,
  payload,
  idempotencyKey = null,
  options = {}
) {
  const headers = idempotencyKey
    ? { 'Idempotency-Key': idempotencyKey, ...(options.headers || {}) }
    : options.headers;
  return apiRequest(`/purchasing/purchase-orders/${purchaseOrderId}/receipts`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options,
    headers
  });
}

export function listPurchaseReturns(tenantContext, query = {}, options = {}) {
  return apiRequest('/purchasing/returns', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createPurchaseReturn(tenantContext, payload, options = {}) {
  return apiRequest('/purchasing/returns', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function submitPurchaseReturn(tenantContext, id, options = {}) {
  return apiRequest(`/purchasing/returns/${id}/submit`, {
    method: 'POST',
    body: {},
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function decidePurchaseReturn(tenantContext, id, payload, options = {}) {
  return apiRequest(`/purchasing/returns/${id}/decision`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function postPurchaseReturn(
  tenantContext,
  id,
  payload = {},
  idempotencyKey = null,
  options = {}
) {
  const headers = idempotencyKey
    ? { 'Idempotency-Key': idempotencyKey, ...(options.headers || {}) }
    : options.headers;
  return apiRequest(`/purchasing/returns/${id}/post`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options,
    headers
  });
}

export function listCommitments(tenantContext, query = {}, options = {}) {
  return apiRequest('/purchasing/commitments', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listApHandoffs(tenantContext, query = {}, options = {}) {
  return apiRequest('/purchasing/ap-handoffs', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function updateApHandoffStatus(tenantContext, id, payload, options = {}) {
  return apiRequest(`/purchasing/ap-handoffs/${id}`, {
    method: 'PATCH',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}
