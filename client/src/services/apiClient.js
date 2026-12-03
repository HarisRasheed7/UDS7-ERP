import shared from '@platform/shared';
import { getClientConfig } from '../config/environment';

const { API_HEADERS, ERROR_CODES } = shared;

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1']);
const SKIP_REFRESH_PATHS = new Set([
  '/auth/login',
  '/auth/register',
  '/auth/refresh',
  '/auth/mfa/challenge',
  '/auth/password/forgot',
  '/auth/password/reset',
  '/auth/verify-email'
]);

let memoryCsrfToken = null;
let refreshInFlight = null;

/**
 * Standardized API client error preserving HTTP status, backend error code, field details,
 * requestId, and classification flags for consistent Error/Forbidden/Validation/Offline UI states.
 */
export class ApiClientError extends Error {
  constructor({
    status = 0,
    code = ERROR_CODES.INTERNAL_ERROR,
    message = 'An unexpected error occurred.',
    details = [],
    requestId = null,
    isNetworkError = false
  }) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.details = Array.isArray(details) ? details : [];
    this.requestId = requestId;
    this.isNetworkError = Boolean(isNetworkError);
    this.isUnauthorized = status === 401;
    this.isForbidden = status === 403;
    this.isNotFound = status === 404;
    this.isConflict = status === 409 || status === 412;
    this.isValidation = status === 400 || code === ERROR_CODES.VALIDATION_ERROR;
  }
}

export function setSessionCsrfToken(token) {
  memoryCsrfToken = typeof token === 'string' && token.trim() ? token.trim() : null;
}

export function clearSessionCsrfToken() {
  memoryCsrfToken = null;
}

export function readCookieValue(name, cookieSource) {
  const raw =
    typeof cookieSource === 'string'
      ? cookieSource
      : typeof document !== 'undefined'
        ? document.cookie || ''
        : '';

  if (!raw || !name) return null;
  const pairs = raw.split(';');
  for (const part of pairs) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex === -1) continue;
    const key = decodeURIComponent(trimmed.slice(0, eqIndex).trim());
    if (key === name) {
      return decodeURIComponent(trimmed.slice(eqIndex + 1).trim());
    }
  }
  return null;
}

export function resolveCsrfToken() {
  return readCookieValue('erp_csrf_token') || memoryCsrfToken;
}

/**
 * Aligns loopback hostname (`localhost` vs `127.0.0.1`) in the browser so HttpOnly
 * SameSite=Lax session cookies flow reliably during local development.
 */
export function resolveApiBaseUrl(configuredBaseUrl) {
  const baseUrl = (configuredBaseUrl || getClientConfig().NEXT_PUBLIC_API_BASE_URL).replace(
    /\/+$/,
    ''
  );

  if (typeof window === 'undefined' || !window.location?.hostname) {
    return baseUrl;
  }

  try {
    const parsed = new URL(baseUrl);
    if (
      LOOPBACK_HOSTS.has(parsed.hostname) &&
      LOOPBACK_HOSTS.has(window.location.hostname) &&
      parsed.hostname !== window.location.hostname
    ) {
      parsed.hostname = window.location.hostname;
      return parsed.toString().replace(/\/+$/, '');
    }
  } catch {
    return baseUrl;
  }

  return baseUrl;
}

function generateRequestId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `req_${globalThis.crypto.randomUUID()}`;
  }
  return `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function buildApiHeaders({
  method = 'GET',
  headers = {},
  organizationId = null,
  companyId = null,
  branchId = null,
  ifMatch = null,
  idempotencyKey = null,
  csrfToken = null
} = {}) {
  const merged = new Headers(headers);
  if (!merged.has('accept')) {
    merged.set('accept', 'application/json');
  }
  if (!merged.has(API_HEADERS.REQUEST_ID)) {
    merged.set(API_HEADERS.REQUEST_ID, generateRequestId());
  }
  if (organizationId && !merged.has(API_HEADERS.ORGANIZATION_ID)) {
    merged.set(API_HEADERS.ORGANIZATION_ID, organizationId);
  }
  if (companyId && !merged.has('x-company-id')) {
    merged.set('x-company-id', companyId);
  }
  if (branchId && !merged.has('x-branch-id')) {
    merged.set('x-branch-id', branchId);
  }
  if (ifMatch && !merged.has(API_HEADERS.IF_MATCH)) {
    merged.set(API_HEADERS.IF_MATCH, ifMatch);
  }
  if (idempotencyKey && !merged.has(API_HEADERS.IDEMPOTENCY_KEY)) {
    merged.set(API_HEADERS.IDEMPOTENCY_KEY, idempotencyKey);
  }
  if (STATE_CHANGING_METHODS.has(method.toUpperCase())) {
    const token = csrfToken || resolveCsrfToken();
    if (token && !merged.has('x-csrf-token')) {
      merged.set('x-csrf-token', token);
    }
  }
  return merged;
}

export function buildQueryString(query) {
  if (!query || typeof query !== 'object') return '';
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && String(value) !== '') {
      params.set(key, String(value));
    }
  }
  const encoded = params.toString();
  return encoded ? `?${encoded}` : '';
}

async function performRefreshRequest(baseUrl, fetchImpl) {
  if (refreshInFlight) {
    return refreshInFlight;
  }

  refreshInFlight = (async () => {
    try {
      const response = await fetchImpl(`${baseUrl}/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
        headers: buildApiHeaders({
          method: 'POST',
          headers: { 'content-type': 'application/json' }
        }),
        body: JSON.stringify({})
      });
      if (!response.ok) {
        return false;
      }
      const payload = await response.json().catch(() => null);
      if (payload?.data?.csrfToken) {
        setSessionCsrfToken(payload.data.csrfToken);
      }
      return true;
    } catch {
      return false;
    } finally {
      refreshInFlight = null;
    }
  })();

  return refreshInFlight;
}

/**
 * Executes an HTTP request against the versioned REST API (`/api/v1/*`) using cookie sessions,
 * CSRF double-submit tokens, tenant/hierarchy context headers, and automatic single-flight 401 refresh.
 */
export async function apiRequest(
  path,
  {
    method = 'GET',
    body = undefined,
    query = undefined,
    headers = {},
    organizationId = null,
    companyId = null,
    branchId = null,
    ifMatch = null,
    idempotencyKey = null,
    signal = undefined,
    retryOnUnauthorized = true,
    baseUrl = undefined,
    fetchImpl = globalThis.fetch
  } = {}
) {
  if (typeof fetchImpl !== 'function') {
    throw new ApiClientError({
      status: 0,
      code: ERROR_CODES.SERVICE_UNAVAILABLE,
      message: 'Browser fetch API is unavailable.',
      isNetworkError: true
    });
  }

  const resolvedBaseUrl = resolveApiBaseUrl(baseUrl);
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const url = `${resolvedBaseUrl}${normalizedPath}${buildQueryString(query)}`;
  const upperMethod = method.toUpperCase();

  const requestHeaders = buildApiHeaders({
    method: upperMethod,
    headers,
    organizationId,
    companyId,
    branchId,
    ifMatch,
    idempotencyKey
  });

  let serializedBody;
  if (body !== undefined) {
    if (!requestHeaders.has('content-type')) {
      requestHeaders.set('content-type', 'application/json');
    }
    serializedBody = typeof body === 'string' ? body : JSON.stringify(body);
  }

  let response;
  try {
    response = await fetchImpl(url, {
      method: upperMethod,
      credentials: 'include',
      headers: requestHeaders,
      body: serializedBody,
      signal
    });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw err;
    }
    throw new ApiClientError({
      status: 0,
      code: ERROR_CODES.SERVICE_UNAVAILABLE,
      message:
        typeof navigator !== 'undefined' && navigator.onLine === false
          ? 'You appear to be offline. Reconnect and retry your request.'
          : 'Unable to reach the ERP API server. Verify backend availability and retry.',
      isNetworkError: true
    });
  }

  if (response.status === 401 && retryOnUnauthorized && !SKIP_REFRESH_PATHS.has(normalizedPath)) {
    const refreshed = await performRefreshRequest(resolvedBaseUrl, fetchImpl);
    if (refreshed) {
      return apiRequest(normalizedPath, {
        method: upperMethod,
        body,
        query,
        headers,
        organizationId,
        companyId,
        branchId,
        ifMatch,
        idempotencyKey,
        signal,
        retryOnUnauthorized: false,
        baseUrl: resolvedBaseUrl,
        fetchImpl
      });
    }
  }

  const contentType = response.headers.get('content-type') || '';
  const payload = contentType.includes('application/json')
    ? await response.json().catch(() => null)
    : null;

  if (!response.ok) {
    const errObj = payload?.error || {};
    throw new ApiClientError({
      status: response.status,
      code: errObj.code || ERROR_CODES.INTERNAL_ERROR,
      message: errObj.message || response.statusText || 'Request failed.',
      details: errObj.details || [],
      requestId: payload?.requestId || response.headers.get(API_HEADERS.REQUEST_ID)
    });
  }

  return {
    data: payload && 'data' in payload ? payload.data : payload,
    meta: payload?.meta || null,
    requestId: payload?.requestId || response.headers.get(API_HEADERS.REQUEST_ID) || null,
    etag: response.headers.get(API_HEADERS.ETAG) || null,
    status: response.status
  };
}

/**
 * Downloads a binary file from the authenticated REST API carrying tenant headers,
 * credentials, and automatic single-flight 401 refresh.
 */
export async function apiRequestBlob(
  path,
  {
    query = undefined,
    headers = {},
    organizationId = null,
    companyId = null,
    branchId = null,
    signal = undefined,
    retryOnUnauthorized = true,
    baseUrl = undefined,
    fetchImpl = globalThis.fetch
  } = {}
) {
  if (typeof fetchImpl !== 'function') {
    throw new ApiClientError({
      status: 0,
      code: ERROR_CODES.SERVICE_UNAVAILABLE,
      message: 'Browser fetch API is unavailable.',
      isNetworkError: true
    });
  }

  const resolvedBaseUrl = resolveApiBaseUrl(baseUrl);
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const url = `${resolvedBaseUrl}${normalizedPath}${buildQueryString(query)}`;

  const requestHeaders = buildApiHeaders({
    method: 'GET',
    headers,
    organizationId,
    companyId,
    branchId
  });

  const response = await fetchImpl(url, {
    method: 'GET',
    credentials: 'include',
    headers: requestHeaders,
    signal
  });

  if (response.status === 401 && retryOnUnauthorized) {
    const refreshed = await performRefreshRequest(resolvedBaseUrl, fetchImpl);
    if (refreshed) {
      return apiRequestBlob(normalizedPath, {
        query,
        headers,
        organizationId,
        companyId,
        branchId,
        signal,
        retryOnUnauthorized: false,
        baseUrl: resolvedBaseUrl,
        fetchImpl
      });
    }
  }

  if (!response.ok) {
    const contentType = response.headers.get('content-type') || '';
    const errPayload = contentType.includes('application/json')
      ? await response.json().catch(() => null)
      : null;
    const errObj = errPayload?.error || {};
    throw new ApiClientError({
      status: response.status,
      code: errObj.code || ERROR_CODES.INTERNAL_ERROR,
      message: errObj.message || response.statusText || 'File download failed.',
      details: errObj.details || [],
      requestId: errPayload?.requestId || response.headers.get(API_HEADERS.REQUEST_ID)
    });
  }

  const blob = await response.blob();
  const contentDisposition = response.headers.get('content-disposition') || '';
  const match = contentDisposition.match(/filename="?([^";\r\n]+)"?/i);

  return {
    blob,
    filename: match ? match[1] : 'document',
    mimeType: response.headers.get('content-type') || blob.type || 'application/octet-stream',
    etag: response.headers.get(API_HEADERS.ETAG) || null
  };
}
