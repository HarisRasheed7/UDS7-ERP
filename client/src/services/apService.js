import { apiRequest } from './apiClient';

function scopeHeaders(tenantContext) {
  if (!tenantContext) return {};
  return {
    organizationId: tenantContext.organizationId || null,
    companyId: tenantContext.companyId || null,
    branchId: tenantContext.branchId || null
  };
}

async function unwrap(path, options) {
  const res = await apiRequest(path, options);
  return res?.data ?? null;
}

export function getControlSettings(tenantContext, options = {}) {
  return unwrap('/ap/control-settings', {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function upsertControlSettings(tenantContext, payload, options = {}) {
  return unwrap('/ap/control-settings', {
    method: 'PUT',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listBills(tenantContext, query = {}, options = {}) {
  return unwrap('/ap/bills', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getBillDetail(tenantContext, id, options = {}) {
  return unwrap(`/ap/bills/${id}`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createBill(tenantContext, payload, options = {}) {
  return unwrap('/ap/bills', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createBillFromHandoff(tenantContext, payload, options = {}) {
  return unwrap('/ap/bills/from-handoff', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function approveAndPostBill(tenantContext, id, payload = {}, options = {}) {
  return unwrap(`/ap/bills/${id}/approve-post`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function setBillPaymentHold(tenantContext, id, payload, options = {}) {
  return unwrap(`/ap/bills/${id}/hold`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function voidBill(tenantContext, id, payload, options = {}) {
  return unwrap(`/ap/bills/${id}/void`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listPaymentSchedules(tenantContext, query = {}, options = {}) {
  return unwrap('/ap/schedules', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createPaymentSchedule(tenantContext, payload, options = {}) {
  return unwrap('/ap/schedules', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listPayments(tenantContext, query = {}, options = {}) {
  return unwrap('/ap/payments', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getPaymentDetail(tenantContext, id, options = {}) {
  return unwrap(`/ap/payments/${id}`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createPayment(tenantContext, payload, options = {}) {
  return unwrap('/ap/payments', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function approveAndPostPayment(tenantContext, id, payload = {}, options = {}) {
  return unwrap(`/ap/payments/${id}/approve-post`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function allocatePayment(tenantContext, id, payload, options = {}) {
  return unwrap(`/ap/payments/${id}/allocate`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function reversePayment(tenantContext, id, payload, options = {}) {
  return unwrap(`/ap/payments/${id}/reverse`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listDebitNotes(tenantContext, query = {}, options = {}) {
  return unwrap('/ap/debit-notes', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createDebitNote(tenantContext, payload, options = {}) {
  return unwrap('/ap/debit-notes', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function approveAndPostDebitNote(tenantContext, id, payload = {}, options = {}) {
  return unwrap(`/ap/debit-notes/${id}/approve-post`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function applyDebitNote(tenantContext, id, payload, options = {}) {
  return unwrap(`/ap/debit-notes/${id}/apply`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function reverseDebitNote(tenantContext, id, payload, options = {}) {
  return unwrap(`/ap/debit-notes/${id}/reverse`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getAgingReport(tenantContext, query = {}, options = {}) {
  return unwrap('/ap/aging', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getSupplierStatement(tenantContext, supplierId, query = {}, options = {}) {
  return unwrap(`/ap/suppliers/${supplierId}/statement`, {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function reconcileSubledgerToGl(tenantContext, query = {}, options = {}) {
  return unwrap('/ap/reconcile', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}
