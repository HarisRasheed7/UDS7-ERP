import { apiRequest } from './apiClient';

function scopeHeaders(tenantContext) {
  if (!tenantContext) return {};
  return {
    organizationId: tenantContext.organizationId || null,
    companyId: tenantContext.companyId || null,
    branchId: tenantContext.branchId || null
  };
}

export function listLeads(tenantContext, query = {}, options = {}) {
  return apiRequest('/crm/leads', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createLead(tenantContext, payload, options = {}) {
  return apiRequest('/crm/leads', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function updateLead(tenantContext, id, payload, options = {}) {
  return apiRequest(`/crm/leads/${id}`, {
    method: 'PATCH',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function assignLeadOwner(tenantContext, id, payload, options = {}) {
  return apiRequest(`/crm/leads/${id}/assign`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function convertLead(tenantContext, id, payload, options = {}) {
  return apiRequest(`/crm/leads/${id}/convert`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listContacts(tenantContext, query = {}, options = {}) {
  return apiRequest('/crm/contacts', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createContact(tenantContext, payload, options = {}) {
  return apiRequest('/crm/contacts', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function updateContact(tenantContext, id, payload, options = {}) {
  return apiRequest(`/crm/contacts/${id}`, {
    method: 'PATCH',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listOpportunities(tenantContext, query = {}, options = {}) {
  return apiRequest('/crm/opportunities', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createOpportunity(tenantContext, payload, options = {}) {
  return apiRequest('/crm/opportunities', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function updateOpportunity(tenantContext, id, payload, options = {}) {
  return apiRequest(`/crm/opportunities/${id}`, {
    method: 'PATCH',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function assignOpportunityOwner(tenantContext, id, payload, options = {}) {
  return apiRequest(`/crm/opportunities/${id}/assign`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function convertOpportunityToQuotation(tenantContext, id, payload, options = {}) {
  return apiRequest(`/crm/opportunities/${id}/convert-to-quote`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listActivities(tenantContext, query = {}, options = {}) {
  return apiRequest('/crm/activities', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createActivity(tenantContext, payload, options = {}) {
  return apiRequest('/crm/activities', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function completeActivity(tenantContext, id, payload = {}, options = {}) {
  return apiRequest(`/crm/activities/${id}/complete`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listSegments(tenantContext, query = {}, options = {}) {
  return apiRequest('/crm/segments', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createSegment(tenantContext, payload, options = {}) {
  return apiRequest('/crm/segments', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function addSegmentMember(tenantContext, id, payload, options = {}) {
  return apiRequest(`/crm/segments/${id}/members`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getCustomerHistory360(tenantContext, customerId, options = {}) {
  return apiRequest(`/crm/customers/${customerId}/history`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}
