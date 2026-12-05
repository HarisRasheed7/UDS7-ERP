import { apiRequest } from './apiClient';

export function listDefinitions(query = {}, options = {}) {
  return apiRequest('/workflows/definitions', { method: 'GET', query, ...options });
}

export function getDefinitionDetail(definitionId, options = {}) {
  return apiRequest(`/workflows/definitions/${definitionId}`, { method: 'GET', ...options });
}

export function createDefinition(payload, options = {}) {
  return apiRequest('/workflows/definitions', { method: 'POST', body: payload, ...options });
}

export function createVersion(definitionId, payload, options = {}) {
  return apiRequest(`/workflows/definitions/${definitionId}/versions`, {
    method: 'POST',
    body: payload,
    ...options
  });
}

export function publishVersion(definitionId, versionId, options = {}) {
  return apiRequest(`/workflows/definitions/${definitionId}/versions/${versionId}/publish`, {
    method: 'POST',
    body: {},
    ...options
  });
}

export function listLimits(query = {}, options = {}) {
  return apiRequest('/workflows/limits', { method: 'GET', query, ...options });
}

export function upsertLimit(payload, options = {}) {
  return apiRequest('/workflows/limits', { method: 'POST', body: payload, ...options });
}

export function listDelegations(query = {}, options = {}) {
  return apiRequest('/workflows/delegations', { method: 'GET', query, ...options });
}

export function createDelegation(payload, options = {}) {
  return apiRequest('/workflows/delegations', { method: 'POST', body: payload, ...options });
}

export function revokeDelegation(delegationId, options = {}) {
  return apiRequest(`/workflows/delegations/${delegationId}/revoke`, {
    method: 'POST',
    body: {},
    ...options
  });
}

export function listInstances(query = {}, options = {}) {
  return apiRequest('/workflows/instances', { method: 'GET', query, ...options });
}

export function getInstanceDetail(instanceId, options = {}) {
  return apiRequest(`/workflows/instances/${instanceId}`, { method: 'GET', ...options });
}

export function startInstance(payload, options = {}) {
  return apiRequest('/workflows/instances', { method: 'POST', body: payload, ...options });
}

export function transitionInstance(
  instanceId,
  payload,
  { ifMatch, idempotencyKey, ...options } = {}
) {
  return apiRequest(`/workflows/instances/${instanceId}/transition`, {
    method: 'POST',
    body: payload,
    ifMatch,
    idempotencyKey,
    ...options
  });
}

export function cancelInstance(instanceId, payload, options = {}) {
  return apiRequest(`/workflows/instances/${instanceId}/cancel`, {
    method: 'POST',
    body: payload,
    ...options
  });
}

export function migrateInstance(instanceId, payload, options = {}) {
  return apiRequest(`/workflows/instances/${instanceId}/migrate`, {
    method: 'POST',
    body: payload,
    ...options
  });
}

export function overrideInstance(instanceId, payload, options = {}) {
  return apiRequest(`/workflows/instances/${instanceId}/override`, {
    method: 'POST',
    body: payload,
    ...options
  });
}

export function listApprovals(query = {}, options = {}) {
  return apiRequest('/workflows/approvals', { method: 'GET', query, ...options });
}

export function decideApproval(requestId, payload, { ifMatch, idempotencyKey, ...options } = {}) {
  return apiRequest(`/workflows/approvals/${requestId}/decide`, {
    method: 'POST',
    body: payload,
    ifMatch,
    idempotencyKey,
    ...options
  });
}

export function delegateApproval(requestId, payload, options = {}) {
  return apiRequest(`/workflows/approvals/${requestId}/delegate`, {
    method: 'POST',
    body: payload,
    ...options
  });
}

export function processEscalations(payload = {}, options = {}) {
  return apiRequest('/workflows/escalations/process', {
    method: 'POST',
    body: payload,
    ...options
  });
}

export function verifyActionGate(payload, options = {}) {
  return apiRequest('/workflows/gate/verify', {
    method: 'POST',
    body: payload,
    ...options
  });
}
