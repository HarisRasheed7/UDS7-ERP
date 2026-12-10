import { apiRequest } from './apiClient';

function scopeHeaders(tenantContext) {
  if (!tenantContext) return {};
  return {
    organizationId: tenantContext.organizationId || null,
    companyId: tenantContext.companyId || null,
    branchId: tenantContext.branchId || null
  };
}

export function listSuppliers(tenantContext, query = {}, options = {}) {
  return apiRequest('/suppliers', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getSupplierDetail(tenantContext, supplierId, options = {}) {
  return apiRequest(`/suppliers/${supplierId}`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function checkDuplicates(tenantContext, payload, options = {}) {
  return apiRequest('/suppliers/duplicate-check', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function upsertGovernance(tenantContext, supplierId, payload, options = {}) {
  return apiRequest(`/suppliers/${supplierId}/governance`, {
    method: 'PUT',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function submitForApproval(tenantContext, supplierId, options = {}) {
  return apiRequest(`/suppliers/${supplierId}/submit`, {
    method: 'POST',
    body: {},
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function decideApproval(tenantContext, supplierId, payload, options = {}) {
  return apiRequest(`/suppliers/${supplierId}/decision`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function attachContact(tenantContext, supplierId, payload, options = {}) {
  return apiRequest(`/suppliers/${supplierId}/contacts`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function attachAddress(tenantContext, supplierId, payload, options = {}) {
  return apiRequest(`/suppliers/${supplierId}/addresses`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function upsertCatalogItem(tenantContext, supplierId, payload, options = {}) {
  return apiRequest(`/suppliers/${supplierId}/catalog-items`, {
    method: 'PUT',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function addComplianceDoc(tenantContext, supplierId, payload, options = {}) {
  return apiRequest(`/suppliers/${supplierId}/compliance-documents`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function verifyComplianceDoc(tenantContext, supplierId, docId, payload, options = {}) {
  return apiRequest(`/suppliers/${supplierId}/compliance-documents/${docId}`, {
    method: 'PATCH',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getPerformanceReport(tenantContext, supplierId, options = {}) {
  return apiRequest(`/suppliers/${supplierId}/performance`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createPerformanceReview(tenantContext, supplierId, payload, options = {}) {
  return apiRequest(`/suppliers/${supplierId}/performance-reviews`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}
