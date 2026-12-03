import { apiRequest } from './apiClient';

function scopeHeaders(tenantContext) {
  if (!tenantContext) return {};
  return {
    organizationId: tenantContext.organizationId || null,
    companyId: tenantContext.companyId || null,
    branchId: tenantContext.branchId || null
  };
}

export async function listCurrencies(tenantContext, query = {}) {
  const res = await apiRequest('/master-data/currencies', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext)
  });
  return res.data?.currencies || [];
}

export async function createCurrency(tenantContext, payload) {
  const res = await apiRequest('/master-data/currencies', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext)
  });
  return { currency: res.data?.currency, etag: res.etag };
}

export async function listTaxProfiles(tenantContext, query = {}) {
  const res = await apiRequest('/master-data/tax-profiles', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext)
  });
  return res.data?.taxProfiles || [];
}

export async function createTaxProfile(tenantContext, payload) {
  const res = await apiRequest('/master-data/tax-profiles', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext)
  });
  return { taxProfile: res.data?.taxProfile, etag: res.etag };
}

export async function listPaymentTerms(tenantContext, query = {}) {
  const res = await apiRequest('/master-data/payment-terms', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext)
  });
  return res.data?.paymentTerms || [];
}

export async function createPaymentTerm(tenantContext, payload) {
  const res = await apiRequest('/master-data/payment-terms', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext)
  });
  return { paymentTerm: res.data?.paymentTerm, etag: res.etag };
}

export async function listUoms(tenantContext, query = {}) {
  const res = await apiRequest('/master-data/uoms', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext)
  });
  return {
    uoms: res.data?.uoms || [],
    conversions: res.data?.conversions || []
  };
}

export async function createUom(tenantContext, payload) {
  const res = await apiRequest('/master-data/uoms', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext)
  });
  return { uom: res.data?.uom, etag: res.etag };
}

export async function createUomConversion(tenantContext, payload) {
  const res = await apiRequest('/master-data/uoms/conversions', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext)
  });
  return res.data?.conversion || null;
}

export async function listBrands(tenantContext, query = {}) {
  const res = await apiRequest('/master-data/brands', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext)
  });
  return res.data?.brands || [];
}

export async function createBrand(tenantContext, payload) {
  const res = await apiRequest('/master-data/brands', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext)
  });
  return { brand: res.data?.brand, etag: res.etag };
}

export async function listCategories(tenantContext, query = {}) {
  const res = await apiRequest('/master-data/categories', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext)
  });
  return res.data?.categories || [];
}

export async function createCategory(tenantContext, payload) {
  const res = await apiRequest('/master-data/categories', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext)
  });
  return { category: res.data?.category, etag: res.etag };
}

export async function listProducts(tenantContext, query = {}) {
  const res = await apiRequest('/master-data/products', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext)
  });
  return {
    products: res.data?.products || [],
    pagination: res.data?.pagination || null
  };
}

export async function getProduct(tenantContext, id) {
  const res = await apiRequest(`/master-data/products/${id}`, {
    method: 'GET',
    ...scopeHeaders(tenantContext)
  });
  return { product: res.data?.product || null, etag: res.etag };
}

export async function createProduct(tenantContext, payload) {
  const res = await apiRequest('/master-data/products', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext)
  });
  return { product: res.data?.product || null, etag: res.etag };
}

export async function updateProduct(tenantContext, id, payload, ifMatch) {
  const res = await apiRequest(`/master-data/products/${id}`, {
    method: 'PATCH',
    body: payload,
    ifMatch,
    ...scopeHeaders(tenantContext)
  });
  return { product: res.data?.product || null, etag: res.etag };
}

export async function archiveProduct(tenantContext, id, ifMatch) {
  const res = await apiRequest(`/master-data/products/${id}/archive`, {
    method: 'POST',
    body: {},
    ifMatch,
    ...scopeHeaders(tenantContext)
  });
  return { product: res.data?.product || null, etag: res.etag };
}

export async function restoreProduct(tenantContext, id, ifMatch) {
  const res = await apiRequest(`/master-data/products/${id}/restore`, {
    method: 'POST',
    body: {},
    ifMatch,
    ...scopeHeaders(tenantContext)
  });
  return { product: res.data?.product || null, etag: res.etag };
}

export async function listCustomers(tenantContext, query = {}) {
  const res = await apiRequest('/master-data/customers', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext)
  });
  return {
    customers: res.data?.customers || [],
    pagination: res.data?.pagination || null
  };
}

export async function getCustomer(tenantContext, id) {
  const res = await apiRequest(`/master-data/customers/${id}`, {
    method: 'GET',
    ...scopeHeaders(tenantContext)
  });
  return { customer: res.data?.customer || null, etag: res.etag };
}

export async function createCustomer(tenantContext, payload) {
  const res = await apiRequest('/master-data/customers', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext)
  });
  return { customer: res.data?.customer || null, etag: res.etag };
}

export async function updateCustomer(tenantContext, id, payload, ifMatch) {
  const res = await apiRequest(`/master-data/customers/${id}`, {
    method: 'PATCH',
    body: payload,
    ifMatch,
    ...scopeHeaders(tenantContext)
  });
  return { customer: res.data?.customer || null, etag: res.etag };
}

export async function archiveCustomer(tenantContext, id, ifMatch) {
  const res = await apiRequest(`/master-data/customers/${id}/archive`, {
    method: 'POST',
    body: {},
    ifMatch,
    ...scopeHeaders(tenantContext)
  });
  return { customer: res.data?.customer || null, etag: res.etag };
}

export async function restoreCustomer(tenantContext, id, ifMatch) {
  const res = await apiRequest(`/master-data/customers/${id}/restore`, {
    method: 'POST',
    body: {},
    ifMatch,
    ...scopeHeaders(tenantContext)
  });
  return { customer: res.data?.customer || null, etag: res.etag };
}

export async function listSuppliers(tenantContext, query = {}) {
  const res = await apiRequest('/master-data/suppliers', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext)
  });
  return {
    suppliers: res.data?.suppliers || [],
    pagination: res.data?.pagination || null
  };
}

export async function getSupplier(tenantContext, id) {
  const res = await apiRequest(`/master-data/suppliers/${id}`, {
    method: 'GET',
    ...scopeHeaders(tenantContext)
  });
  return { supplier: res.data?.supplier || null, etag: res.etag };
}

export async function createSupplier(tenantContext, payload) {
  const res = await apiRequest('/master-data/suppliers', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext)
  });
  return { supplier: res.data?.supplier || null, etag: res.etag };
}

export async function updateSupplier(tenantContext, id, payload, ifMatch) {
  const res = await apiRequest(`/master-data/suppliers/${id}`, {
    method: 'PATCH',
    body: payload,
    ifMatch,
    ...scopeHeaders(tenantContext)
  });
  return { supplier: res.data?.supplier || null, etag: res.etag };
}

export async function archiveSupplier(tenantContext, id, ifMatch) {
  const res = await apiRequest(`/master-data/suppliers/${id}/archive`, {
    method: 'POST',
    body: {},
    ifMatch,
    ...scopeHeaders(tenantContext)
  });
  return { supplier: res.data?.supplier || null, etag: res.etag };
}

export async function restoreSupplier(tenantContext, id, ifMatch) {
  const res = await apiRequest(`/master-data/suppliers/${id}/restore`, {
    method: 'POST',
    body: {},
    ifMatch,
    ...scopeHeaders(tenantContext)
  });
  return { supplier: res.data?.supplier || null, etag: res.etag };
}

export async function checkDuplicates(tenantContext, payload) {
  const res = await apiRequest('/master-data/duplicates/check', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext)
  });
  return res.data;
}

export async function processImportBatch(tenantContext, payload) {
  const res = await apiRequest('/master-data/imports', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext)
  });
  return res.data;
}
