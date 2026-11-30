import { apiRequest } from './apiClient';

function scopeHeaders(tenantContext) {
  if (!tenantContext) return {};
  return {
    organizationId: tenantContext.organizationId || null,
    companyId: tenantContext.companyId || null,
    branchId: tenantContext.branchId || null
  };
}

export async function listUserOrganizations() {
  const res = await apiRequest('/organizations', { method: 'GET' });
  return res.data?.organizations || [];
}

export async function provisionOrganization(payload) {
  const res = await apiRequest('/organizations', {
    method: 'POST',
    body: payload
  });
  return res.data;
}

export async function switchActiveOrganization({ organizationId, companyId, branchId }) {
  const res = await apiRequest('/auth/switch-organization', {
    method: 'POST',
    body: {
      organizationId,
      ...(companyId ? { companyId } : {}),
      ...(branchId ? { branchId } : {})
    }
  });
  return res.data;
}

export async function getCurrentOrganizationOverview(tenantContext) {
  const res = await apiRequest('/organizations/current', {
    method: 'GET',
    ...scopeHeaders(tenantContext)
  });
  return {
    ...res.data,
    etag: res.etag
  };
}

export async function updateOrganizationSettings(tenantContext, patch, ifMatch) {
  const res = await apiRequest('/organizations/current/settings', {
    method: 'PATCH',
    body: patch,
    ifMatch,
    ...scopeHeaders(tenantContext)
  });
  return {
    settings: res.data,
    etag: res.etag
  };
}

export async function listCompanies(tenantContext) {
  const res = await apiRequest('/organizations/current/companies', {
    method: 'GET',
    ...scopeHeaders(tenantContext)
  });
  return res.data?.companies || [];
}

export async function getCompanyById(tenantContext, companyId) {
  const res = await apiRequest(`/organizations/current/companies/${companyId}`, {
    method: 'GET',
    ...scopeHeaders(tenantContext)
  });
  return res.data?.company || null;
}

export async function createCompany(tenantContext, payload) {
  const res = await apiRequest('/organizations/current/companies', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext)
  });
  return res.data?.company || null;
}

export async function createBranch(tenantContext, payload) {
  const res = await apiRequest('/organizations/current/branches', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext)
  });
  return res.data?.branch || null;
}

export async function createDepartment(tenantContext, payload) {
  const res = await apiRequest('/organizations/current/departments', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext)
  });
  return res.data?.department || null;
}

export async function createLocation(tenantContext, payload) {
  const res = await apiRequest('/organizations/current/locations', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext)
  });
  return res.data?.location || null;
}

export async function createFiscalYear(tenantContext, payload) {
  const res = await apiRequest('/organizations/current/fiscal-years', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext)
  });
  return res.data?.fiscalYear || null;
}

export async function searchOrganizationHierarchy(tenantContext, queryTerm) {
  const res = await apiRequest('/organizations/current/search', {
    method: 'GET',
    query: { q: queryTerm },
    ...scopeHeaders(tenantContext)
  });
  return res.data?.results || [];
}
