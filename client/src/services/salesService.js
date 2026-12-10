import { apiRequest } from './apiClient';

function scopeHeaders(tenantContext) {
  if (!tenantContext) return {};
  return {
    organizationId: tenantContext.organizationId || null,
    companyId: tenantContext.companyId || null,
    branchId: tenantContext.branchId || null
  };
}

export function listQuotations(tenantContext, query = {}, options = {}) {
  return apiRequest('/sales/quotations', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getQuotationDetail(tenantContext, id, options = {}) {
  return apiRequest(`/sales/quotations/${id}`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createQuotation(tenantContext, payload, options = {}) {
  return apiRequest('/sales/quotations', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function updateQuotationStatus(tenantContext, id, payload, options = {}) {
  return apiRequest(`/sales/quotations/${id}/status`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function convertQuotationToOrder(tenantContext, id, payload = {}, options = {}) {
  return apiRequest(`/sales/quotations/${id}/convert`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listSalesOrders(tenantContext, query = {}, options = {}) {
  return apiRequest('/sales/orders', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getSalesOrderDetail(tenantContext, id, options = {}) {
  return apiRequest(`/sales/orders/${id}`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createSalesOrder(tenantContext, payload, options = {}) {
  return apiRequest('/sales/orders', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function updateSalesOrder(tenantContext, id, payload, options = {}) {
  return apiRequest(`/sales/orders/${id}`, {
    method: 'PATCH',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function decideSalesOrderDiscount(tenantContext, id, payload, options = {}) {
  return apiRequest(`/sales/orders/${id}/decision`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function confirmSalesOrder(tenantContext, id, payload = {}, options = {}) {
  return apiRequest(`/sales/orders/${id}/confirm`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function cancelSalesOrder(tenantContext, id, payload, options = {}) {
  return apiRequest(`/sales/orders/${id}/cancel`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listDeliveries(tenantContext, query = {}, options = {}) {
  return apiRequest('/sales/deliveries', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getDeliveryDetail(tenantContext, id, options = {}) {
  return apiRequest(`/sales/deliveries/${id}`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createDelivery(tenantContext, orderId, payload, options = {}) {
  return apiRequest(`/sales/orders/${orderId}/deliveries`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listSalesReturns(tenantContext, query = {}, options = {}) {
  return apiRequest('/sales/returns', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getSalesReturnDetail(tenantContext, id, options = {}) {
  return apiRequest(`/sales/returns/${id}`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createSalesReturn(tenantContext, payload, options = {}) {
  return apiRequest('/sales/returns', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function decideSalesReturn(tenantContext, id, payload, options = {}) {
  return apiRequest(`/sales/returns/${id}/decision`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listInvoicingHandoffs(tenantContext, query = {}, options = {}) {
  return apiRequest('/sales/invoicing-handoffs', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function updateInvoicingHandoffStatus(tenantContext, id, payload, options = {}) {
  return apiRequest(`/sales/invoicing-handoffs/${id}/status`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getCustomerSalesHistory(tenantContext, customerId, options = {}) {
  return apiRequest(`/sales/customers/${customerId}/history`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}
