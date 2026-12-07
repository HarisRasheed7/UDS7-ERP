import { apiRequest } from './apiClient';

export function getJobMetrics(options = {}) {
  return apiRequest('/jobs/metrics', { method: 'GET', ...options });
}

export function listJobRegistry(options = {}) {
  return apiRequest('/jobs/registry', { method: 'GET', ...options });
}

export function listJobs(query = {}, options = {}) {
  return apiRequest('/jobs', { method: 'GET', query, ...options });
}

export function getJobDetail(id, options = {}) {
  return apiRequest(`/jobs/${id}`, { method: 'GET', ...options });
}

export function enqueueJob(payload, options = {}) {
  return apiRequest('/jobs', { method: 'POST', body: payload, ...options });
}

export function cancelJob(id, payload = {}, options = {}) {
  return apiRequest(`/jobs/${id}/cancel`, { method: 'POST', body: payload, ...options });
}

export function retryJob(id, payload = {}, options = {}) {
  return apiRequest(`/jobs/${id}/retry`, { method: 'POST', body: payload, ...options });
}

export function listDeadLetters(query = {}, options = {}) {
  return apiRequest('/jobs/dead-letters', { method: 'GET', query, ...options });
}

export function resolveDeadLetter(id, payload = {}, options = {}) {
  return apiRequest(`/jobs/dead-letters/${id}/resolve`, {
    method: 'POST',
    body: payload,
    ...options
  });
}

export function processWorkerBatch(payload = {}, options = {}) {
  return apiRequest('/jobs/worker/process', { method: 'POST', body: payload, ...options });
}

export function listJobSchedules(options = {}) {
  return apiRequest('/job-schedules', { method: 'GET', ...options });
}

export function createJobSchedule(payload, options = {}) {
  return apiRequest('/job-schedules', { method: 'POST', body: payload, ...options });
}

export function updateJobScheduleStatus(id, payload, options = {}) {
  return apiRequest(`/job-schedules/${id}/status`, { method: 'PATCH', body: payload, ...options });
}
