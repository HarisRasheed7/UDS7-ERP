import { apiRequest } from './apiClient';

function scopeHeaders(tenantContext) {
  if (!tenantContext) return {};
  return {
    organizationId: tenantContext.organizationId || null,
    companyId: tenantContext.companyId || null,
    branchId: tenantContext.branchId || null
  };
}

export function getControlSettings(tenantContext, options = {}) {
  return apiRequest('/ar/control-settings', {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function upsertControlSettings(tenantContext, payload, options = {}) {
  return apiRequest('/ar/control-settings', {
    method: 'PUT',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listInvoices(tenantContext, query = {}, options = {}) {
  return apiRequest('/ar/invoices', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getInvoiceDetail(tenantContext, id, options = {}) {
  return apiRequest(`/ar/invoices/${id}`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createInvoice(tenantContext, payload, options = {}) {
  return apiRequest('/ar/invoices', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createInvoiceFromHandoff(tenantContext, payload, options = {}) {
  return apiRequest('/ar/invoices/from-handoff', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function postInvoice(tenantContext, id, payload = {}, options = {}) {
  return apiRequest(`/ar/invoices/${id}/post`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function voidInvoice(tenantContext, id, payload, options = {}) {
  return apiRequest(`/ar/invoices/${id}/void`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listReceipts(tenantContext, query = {}, options = {}) {
  return apiRequest('/ar/receipts', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createReceipt(tenantContext, payload, options = {}) {
  return apiRequest('/ar/receipts', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function postReceipt(tenantContext, id, payload = {}, options = {}) {
  return apiRequest(`/ar/receipts/${id}/post`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function allocateReceipt(tenantContext, id, payload, options = {}) {
  return apiRequest(`/ar/receipts/${id}/allocate`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function reverseReceipt(tenantContext, id, payload, options = {}) {
  return apiRequest(`/ar/receipts/${id}/reverse`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listCreditNotes(tenantContext, query = {}, options = {}) {
  return apiRequest('/ar/credit-notes', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createCreditNote(tenantContext, payload, options = {}) {
  return apiRequest('/ar/credit-notes', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function approveAndPostCreditNote(tenantContext, id, payload = {}, options = {}) {
  return apiRequest(`/ar/credit-notes/${id}/approve-post`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function applyCreditNote(tenantContext, id, payload, options = {}) {
  return apiRequest(`/ar/credit-notes/${id}/apply`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function reverseCreditNote(tenantContext, id, payload, options = {}) {
  return apiRequest(`/ar/credit-notes/${id}/reverse`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listDisputes(tenantContext, query = {}, options = {}) {
  return apiRequest('/ar/disputes', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createDispute(tenantContext, payload, options = {}) {
  return apiRequest('/ar/disputes', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function updateDispute(tenantContext, id, payload, options = {}) {
  return apiRequest(`/ar/disputes/${id}`, {
    method: 'PATCH',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listReminders(tenantContext, query = {}, options = {}) {
  return apiRequest('/ar/reminders', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createReminder(tenantContext, payload, options = {}) {
  return apiRequest('/ar/reminders', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getAgingReport(tenantContext, query = {}, options = {}) {
  return apiRequest('/ar/aging', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getCustomerStatement(tenantContext, customerId, query = {}, options = {}) {
  return apiRequest(`/ar/customers/${customerId}/statement`, {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function reconcileSubledgerToGl(tenantContext, query = {}, options = {}) {
  return apiRequest('/ar/reconcile', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}
