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

export function listBankAccounts(tenantContext, query = {}, options = {}) {
  return unwrap('/banking/accounts', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createBankAccount(tenantContext, payload, options = {}) {
  return unwrap('/banking/accounts', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function updateBankAccount(tenantContext, id, payload, options = {}) {
  return unwrap(`/banking/accounts/${id}`, {
    method: 'PATCH',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listPaymentInstruments(tenantContext, query = {}, options = {}) {
  return unwrap('/banking/instruments', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createPaymentInstrument(tenantContext, payload, options = {}) {
  return unwrap('/banking/instruments', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function transitionPaymentInstrument(tenantContext, id, payload, options = {}) {
  return unwrap(`/banking/instruments/${id}/transition`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listBankTransactions(tenantContext, query = {}, options = {}) {
  return unwrap('/banking/transactions', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createBankTransaction(tenantContext, payload, options = {}) {
  return unwrap('/banking/transactions', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function approveAndPostBankTransaction(tenantContext, id, payload = {}, options = {}) {
  return unwrap(`/banking/transactions/${id}/approve-post`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function reverseBankTransaction(tenantContext, id, payload, options = {}) {
  return unwrap(`/banking/transactions/${id}/reverse`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listBankTransfers(tenantContext, query = {}, options = {}) {
  return unwrap('/banking/transfers', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createBankTransfer(tenantContext, payload, options = {}) {
  return unwrap('/banking/transfers', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function approveAndPostBankTransfer(tenantContext, id, payload = {}, options = {}) {
  return unwrap(`/banking/transfers/${id}/approve-post`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function reverseBankTransfer(tenantContext, id, payload, options = {}) {
  return unwrap(`/banking/transfers/${id}/reverse`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listProviderEvents(tenantContext, query = {}, options = {}) {
  return unwrap('/banking/provider-events', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function ingestProviderEvent(tenantContext, payload, options = {}) {
  return unwrap('/banking/provider-events', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function recoverProviderEvent(tenantContext, id, payload = {}, options = {}) {
  return unwrap(`/banking/provider-events/${id}/recover`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listBankStatements(tenantContext, query = {}, options = {}) {
  return unwrap('/banking/statements', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function importBankStatement(tenantContext, payload, options = {}) {
  return unwrap('/banking/statements', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getBankStatementDetail(tenantContext, id, options = {}) {
  return unwrap(`/banking/statements/${id}`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function matchStatementLine(tenantContext, statementId, payload, options = {}) {
  return unwrap(`/banking/statements/${statementId}/match`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createFeeAdjustmentFromStatementLine(
  tenantContext,
  statementId,
  payload,
  options = {}
) {
  return unwrap(`/banking/statements/${statementId}/fee-adjustment`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listBankReconciliations(tenantContext, query = {}, options = {}) {
  return unwrap('/banking/reconciliations', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function startBankReconciliation(tenantContext, payload, options = {}) {
  return unwrap('/banking/reconciliations', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function completeBankReconciliation(tenantContext, reconId, payload = {}, options = {}) {
  return unwrap(`/banking/reconciliations/${reconId}/complete`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function reverseBankReconciliation(tenantContext, reconId, payload, options = {}) {
  return unwrap(`/banking/reconciliations/${reconId}/reverse`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getCashPositionAndGlReconciliation(tenantContext, query = {}, options = {}) {
  return unwrap('/banking/cash-position', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}
