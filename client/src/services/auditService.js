import { apiRequest, buildQueryString, resolveApiBaseUrl } from './apiClient';

function scopeHeaders(tenantContext) {
  if (!tenantContext) return {};
  return {
    organizationId: tenantContext.organizationId || null,
    companyId: tenantContext.companyId || null,
    branchId: tenantContext.branchId || null
  };
}

export async function listAuditLogs(tenantContext, query = {}) {
  const res = await apiRequest('/audit-logs', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext)
  });
  return {
    auditLogs: res.data?.auditLogs || [],
    pagination: res.data?.pagination || { page: 1, pageSize: 25, totalItems: 0, totalPages: 1 }
  };
}

export async function getAuditRetentionPolicy(tenantContext) {
  const res = await apiRequest('/audit-logs/retention', {
    method: 'GET',
    ...scopeHeaders(tenantContext)
  });
  return res.data?.policy || null;
}

export async function updateAuditRetentionPolicy(tenantContext, payload) {
  const res = await apiRequest('/audit-logs/retention', {
    method: 'PUT',
    body: payload,
    ...scopeHeaders(tenantContext)
  });
  return res.data?.policy || null;
}

export function getAuditExportUrl(query = {}) {
  const base = resolveApiBaseUrl();
  const qs = buildQueryString({ format: query.format || 'csv', ...query });
  return `${base}/audit-logs/export${qs}`;
}
