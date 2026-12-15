import { apiRequest } from './apiClient';

function scopeHeaders(tenantContext) {
  if (!tenantContext) return {};
  return {
    organizationId: tenantContext.organizationId || null,
    companyId: tenantContext.companyId || null,
    branchId: tenantContext.branchId || null
  };
}

export function listAccounts(tenantContext, query = {}, options = {}) {
  return apiRequest('/accounting/accounts', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createAccount(tenantContext, payload, options = {}) {
  return apiRequest('/accounting/accounts', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function updateAccount(tenantContext, id, payload, options = {}) {
  return apiRequest(`/accounting/accounts/${id}`, {
    method: 'PATCH',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listFiscalPeriods(tenantContext, query = {}, options = {}) {
  return apiRequest('/accounting/periods', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createFiscalPeriod(tenantContext, payload, options = {}) {
  return apiRequest('/accounting/periods', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function updateFiscalPeriodStatus(tenantContext, id, payload, options = {}) {
  return apiRequest(`/accounting/periods/${id}/status`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listExchangeRates(tenantContext, query = {}, options = {}) {
  return apiRequest('/accounting/exchange-rates', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function upsertExchangeRate(tenantContext, payload, options = {}) {
  return apiRequest('/accounting/exchange-rates', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listPostingRules(tenantContext, query = {}, options = {}) {
  return apiRequest('/accounting/posting-rules', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createPostingRule(tenantContext, payload, options = {}) {
  return apiRequest('/accounting/posting-rules', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function executePostingRule(tenantContext, payload, options = {}) {
  return apiRequest('/accounting/posting-rules/execute', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listJournals(tenantContext, query = {}, options = {}) {
  return apiRequest('/accounting/journals', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createJournal(tenantContext, payload, options = {}) {
  return apiRequest('/accounting/journals', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getJournalDetail(tenantContext, id, options = {}) {
  return apiRequest(`/accounting/journals/${id}`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function submitJournal(tenantContext, id, payload = {}, options = {}) {
  return apiRequest(`/accounting/journals/${id}/submit`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function approveJournal(tenantContext, id, payload = {}, options = {}) {
  return apiRequest(`/accounting/journals/${id}/approve`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function postJournal(tenantContext, id, payload = {}, options = {}) {
  return apiRequest(`/accounting/journals/${id}/post`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function reverseJournal(tenantContext, id, payload, options = {}) {
  return apiRequest(`/accounting/journals/${id}/reverse`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listLedgerPostings(tenantContext, query = {}, options = {}) {
  return apiRequest('/accounting/ledger-postings', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getTrialBalance(tenantContext, query = {}, options = {}) {
  return apiRequest('/accounting/trial-balance', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}
