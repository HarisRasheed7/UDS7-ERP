import { apiRequest } from './apiClient';

function scopeHeaders(tenantContext) {
  if (!tenantContext) return {};
  return {
    organizationId: tenantContext.organizationId || null,
    companyId: tenantContext.companyId || null,
    branchId: tenantContext.branchId || null
  };
}

export function listHardwareProfiles(tenantContext, query = {}, options = {}) {
  return apiRequest('/pos/hardware/profiles', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createHardwareProfile(tenantContext, payload, options = {}) {
  return apiRequest('/pos/hardware/profiles', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function updateHardwareProfile(tenantContext, id, payload, options = {}) {
  return apiRequest(`/pos/hardware/profiles/${id}`, {
    method: 'PATCH',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listHardwareDevices(tenantContext, query = {}, options = {}) {
  return apiRequest('/pos/hardware/devices', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createHardwareDevice(tenantContext, payload, options = {}) {
  return apiRequest('/pos/hardware/devices', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function updateHardwareDevice(tenantContext, id, payload, options = {}) {
  return apiRequest(`/pos/hardware/devices/${id}`, {
    method: 'PATCH',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function runDeviceDiagnostic(tenantContext, deviceId, payload = {}, options = {}) {
  return apiRequest(`/pos/hardware/devices/${deviceId}/diagnostics`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listDiagnosticLogs(tenantContext, query = {}, options = {}) {
  return apiRequest('/pos/hardware/diagnostics', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function parseBarcodeScan(tenantContext, payload, options = {}) {
  return apiRequest('/pos/hardware/barcode/parse', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listPrintJobs(tenantContext, query = {}, options = {}) {
  return apiRequest('/pos/hardware/print-jobs', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function dispatchPrintJob(tenantContext, payload, options = {}) {
  return apiRequest('/pos/hardware/print-jobs', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function resolvePrintJob(tenantContext, jobId, payload, options = {}) {
  return apiRequest(`/pos/hardware/print-jobs/${jobId}/resolve`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listDrawerKicks(tenantContext, query = {}, options = {}) {
  return apiRequest('/pos/hardware/drawer-kicks', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function kickCashDrawer(tenantContext, payload, options = {}) {
  return apiRequest('/pos/hardware/drawer-kicks', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listTerminalIntents(tenantContext, query = {}, options = {}) {
  return apiRequest('/pos/hardware/terminal-intents', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createTerminalIntent(tenantContext, payload, options = {}) {
  return apiRequest('/pos/hardware/terminal-intents', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function cancelTerminalIntent(tenantContext, intentId, payload = {}, options = {}) {
  return apiRequest(`/pos/hardware/terminal-intents/${intentId}/cancel`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listStoreDayCloses(tenantContext, query = {}, options = {}) {
  return apiRequest('/pos/store-closes', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function submitStoreDayClose(tenantContext, payload, options = {}) {
  return apiRequest('/pos/store-closes', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function reconcileStoreDayClose(tenantContext, closeId, payload = {}, options = {}) {
  return apiRequest(`/pos/store-closes/${closeId}/reconcile`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}
