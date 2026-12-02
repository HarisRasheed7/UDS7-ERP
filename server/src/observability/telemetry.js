'use strict';

const { HTTP_STATUS, ERROR_CODES } = require('@platform/shared');
const { isSensitiveKey, REDACTED_MARKER } = require('./redaction');

const ERROR_CATEGORIES = Object.freeze({
  VALIDATION: 'VALIDATION',
  AUTHENTICATION: 'AUTHENTICATION',
  AUTHORIZATION: 'AUTHORIZATION',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  BUSINESS_RULE: 'BUSINESS_RULE',
  RATE_LIMIT: 'RATE_LIMIT',
  PAYLOAD: 'PAYLOAD',
  DEPENDENCY_UNAVAILABLE: 'DEPENDENCY_UNAVAILABLE',
  INTERNAL_FAULT: 'INTERNAL_FAULT'
});

/**
 * Categorizes normalized application errors into stable operational telemetry buckets.
 * @param {{ statusCode?: number, code?: string }} normalizedError
 * @returns {string}
 */
function categorizeError(normalizedError = {}) {
  const { statusCode, code } = normalizedError;

  if (code === ERROR_CODES.RATE_LIMIT_EXCEEDED || statusCode === HTTP_STATUS.TOO_MANY_REQUESTS) {
    return ERROR_CATEGORIES.RATE_LIMIT;
  }
  if (code === ERROR_CODES.PAYLOAD_TOO_LARGE || statusCode === HTTP_STATUS.PAYLOAD_TOO_LARGE) {
    return ERROR_CATEGORIES.PAYLOAD;
  }
  if (code === ERROR_CODES.SERVICE_UNAVAILABLE || statusCode === HTTP_STATUS.SERVICE_UNAVAILABLE) {
    return ERROR_CATEGORIES.DEPENDENCY_UNAVAILABLE;
  }
  if (statusCode === HTTP_STATUS.UNAUTHORIZED || code === ERROR_CODES.AUTHENTICATION_REQUIRED) {
    return ERROR_CATEGORIES.AUTHENTICATION;
  }
  if (
    statusCode === HTTP_STATUS.FORBIDDEN ||
    code === ERROR_CODES.FORBIDDEN ||
    code === ERROR_CODES.TENANT_ACCESS_DENIED ||
    code === ERROR_CODES.SOD_VIOLATION ||
    code === ERROR_CODES.PRIVILEGE_ESCALATION_DENIED ||
    code === ERROR_CODES.CSRF_VALIDATION_FAILED
  ) {
    return ERROR_CATEGORIES.AUTHORIZATION;
  }
  if (statusCode === HTTP_STATUS.NOT_FOUND || code === ERROR_CODES.NOT_FOUND) {
    return ERROR_CATEGORIES.NOT_FOUND;
  }
  if (statusCode === HTTP_STATUS.CONFLICT || code === ERROR_CODES.STALE_VERSION) {
    return ERROR_CATEGORIES.CONFLICT;
  }
  if (statusCode === HTTP_STATUS.UNPROCESSABLE_ENTITY) {
    return ERROR_CATEGORIES.BUSINESS_RULE;
  }
  if (statusCode === HTTP_STATUS.BAD_REQUEST || code === ERROR_CODES.VALIDATION_ERROR) {
    return ERROR_CATEGORIES.VALIDATION;
  }
  return ERROR_CATEGORIES.INTERNAL_FAULT;
}

/**
 * Redacts query parameters on URLs logged by HTTP observability (e.g., reset tokens).
 * @param {string} rawUrl
 * @returns {string}
 */
function sanitizeRequestPath(rawUrl) {
  if (typeof rawUrl !== 'string') return '/';
  const qIndex = rawUrl.indexOf('?');
  if (qIndex === -1) return rawUrl;

  const basePath = rawUrl.slice(0, qIndex);
  const queryString = rawUrl.slice(qIndex + 1);
  try {
    const params = new URLSearchParams(queryString);
    for (const key of params.keys()) {
      if (isSensitiveKey(key) || key.toLowerCase() === 'code') {
        params.set(key, REDACTED_MARKER);
      }
    }
    const sanitized = params.toString();
    return sanitized ? `${basePath}?${sanitized}` : basePath;
  } catch {
    return basePath;
  }
}

/**
 * Lightweight bounded in-memory operational telemetry tracker separating diagnostic
 * logs, latencies, error categories, and operational alerts from immutable business audits.
 */
class OperationalTelemetryTracker {
  constructor(options = {}) {
    this.startedAt = new Date().toISOString();
    this.maxEvents = options.maxEvents || 100;
    this.internalFaultAlertThreshold = options.internalFaultAlertThreshold || 5;
    this.securityBurstAlertThreshold = options.securityBurstAlertThreshold || 15;
    this.windowMs = options.windowMs || 60000;

    this.totalRequests = 0;
    this.statusBuckets = { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 };
    this.errorsByCategory = {};
    this.recentEvents = [];
    this.alerts = [];
  }

  recordHttpCompletion({ statusCode = 200 }) {
    this.totalRequests += 1;
    if (statusCode >= 500) this.statusBuckets['5xx'] += 1;
    else if (statusCode >= 400) this.statusBuckets['4xx'] += 1;
    else if (statusCode >= 300) this.statusBuckets['3xx'] += 1;
    else this.statusBuckets['2xx'] += 1;
  }

  recordErrorEvent({ category, code, statusCode, route, method, correlationId, requestId }) {
    const now = Date.now();
    this.errorsByCategory[category] = (this.errorsByCategory[category] || 0) + 1;

    const event = Object.freeze({
      timestamp: new Date(now).toISOString(),
      observedAtMs: now,
      category,
      code,
      statusCode,
      route: sanitizeRequestPath(route || '/'),
      method: method || 'GET',
      correlationId: correlationId || null,
      requestId: requestId || null
    });

    this.recentEvents.push(event);
    if (this.recentEvents.length > this.maxEvents) {
      this.recentEvents.shift();
    }

    this._evaluateAlertThresholds(now, category);
    return event;
  }

  _evaluateAlertThresholds(nowMs, latestCategory) {
    const cutoff = nowMs - this.windowMs;
    const recentWindow = this.recentEvents.filter((e) => e.observedAtMs >= cutoff);

    if (
      latestCategory === ERROR_CATEGORIES.INTERNAL_FAULT ||
      latestCategory === ERROR_CATEGORIES.DEPENDENCY_UNAVAILABLE
    ) {
      const faultCount = recentWindow.filter(
        (e) =>
          e.category === ERROR_CATEGORIES.INTERNAL_FAULT ||
          e.category === ERROR_CATEGORIES.DEPENDENCY_UNAVAILABLE
      ).length;
      if (faultCount >= this.internalFaultAlertThreshold) {
        this._raiseAlert({
          code: 'HIGH_INTERNAL_ERROR_RATE',
          severity: 'CRITICAL',
          message: `Detected ${faultCount} server/dependency faults within ${this.windowMs / 1000}s window.`,
          nowMs
        });
      }
    }

    if (
      latestCategory === ERROR_CATEGORIES.AUTHENTICATION ||
      latestCategory === ERROR_CATEGORIES.AUTHORIZATION
    ) {
      const secCount = recentWindow.filter(
        (e) =>
          e.category === ERROR_CATEGORIES.AUTHENTICATION ||
          e.category === ERROR_CATEGORIES.AUTHORIZATION
      ).length;
      if (secCount >= this.securityBurstAlertThreshold) {
        this._raiseAlert({
          code: 'ELEVATED_SECURITY_DENIALS',
          severity: 'WARNING',
          message: `Detected ${secCount} authentication/authorization failures within ${this.windowMs / 1000}s window.`,
          nowMs
        });
      }
    }
  }

  _raiseAlert({ code, severity, message, nowMs }) {
    const existing = this.alerts.find(
      (a) => a.code === code && nowMs - a.triggeredAtMs < this.windowMs
    );
    if (existing) return;

    this.alerts.push(
      Object.freeze({
        code,
        severity,
        message,
        triggeredAt: new Date(nowMs).toISOString(),
        triggeredAtMs: nowMs
      })
    );
    if (this.alerts.length > 25) {
      this.alerts.shift();
    }
  }

  getSummary() {
    return {
      startedAt: this.startedAt,
      totalRequests: this.totalRequests,
      statusBuckets: { ...this.statusBuckets },
      errorsByCategory: { ...this.errorsByCategory },
      activeAlerts: this.alerts.map(({ code, severity, message, triggeredAt }) => ({
        code,
        severity,
        message,
        triggeredAt
      }))
    };
  }
}

/**
 * Registers Fastify request timing & structured operational HTTP access telemetry.
 * Strictly excludes PII/credentials via `sanitizeRequestPath`.
 */
function registerResponseTelemetry(app, telemetryTracker) {
  app.addHook('onRequest', async (request) => {
    request._startHrTime = process.hrtime.bigint();
    request.telemetryTracker = telemetryTracker;
  });

  app.addHook('onResponse', async (request, reply) => {
    const statusCode = reply.statusCode;
    telemetryTracker.recordHttpCompletion({ statusCode });

    const elapsedNs =
      typeof request._startHrTime === 'bigint'
        ? Number(process.hrtime.bigint() - request._startHrTime)
        : 0;
    const durationMs = Number((elapsedNs / 1e6).toFixed(2));

    const payload = {
      event: 'http_request_completed',
      method: request.method,
      path: sanitizeRequestPath(request.url),
      statusCode,
      durationMs,
      requestId: request.id,
      correlationId: request.correlationId || null
    };

    if (durationMs > 1500) {
      request.log.warn(payload, 'Slow HTTP request observed');
    } else {
      request.log.info(payload, 'HTTP request completed');
    }
  });
}

module.exports = {
  ERROR_CATEGORIES,
  categorizeError,
  sanitizeRequestPath,
  OperationalTelemetryTracker,
  registerResponseTelemetry
};
