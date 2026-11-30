import { apiRequest } from './apiClient';

function scopeHeaders(tenantContext) {
  if (!tenantContext) return {};
  return {
    organizationId: tenantContext.organizationId || null,
    companyId: tenantContext.companyId || null,
    branchId: tenantContext.branchId || null
  };
}

export async function getMyEffectivePermissions(tenantContext) {
  const res = await apiRequest('/authorization/me', {
    method: 'GET',
    ...scopeHeaders(tenantContext)
  });
  return res.data;
}

export async function evaluatePermissionCheck(tenantContext, payload) {
  const res = await apiRequest('/authorization/check', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext)
  });
  return res.data;
}

export async function listPermissionsCatalog() {
  const res = await apiRequest('/authorization/permissions', {
    method: 'GET'
  });
  return res.data?.permissions || [];
}

export async function listSodPolicies(tenantContext) {
  const res = await apiRequest('/authorization/sod-policies', {
    method: 'GET',
    ...scopeHeaders(tenantContext)
  });
  return res.data?.policies || [];
}

export async function listOrganizationRoles(tenantContext) {
  const res = await apiRequest('/roles', {
    method: 'GET',
    ...scopeHeaders(tenantContext)
  });
  return res.data?.roles || [];
}

export async function createOrganizationRole(tenantContext, payload) {
  const res = await apiRequest('/roles', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext)
  });
  return res.data?.role || null;
}
