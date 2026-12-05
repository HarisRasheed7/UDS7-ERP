'use strict';

const { HTTP_STATUS, ERROR_CODES } = require('../../../shared');
const {
  REDACTED_MARKER,
  isSensitiveKey,
  redactSensitiveString,
  redactSensitiveValue,
  ERROR_CATEGORIES,
  categorizeError,
  sanitizeRequestPath,
  OperationalTelemetryTracker
} = require('../../../server/src/observability');
const {
  AppError,
  ValidationError,
  AuthenticationError,
  ForbiddenError,
  ConflictError,
  RateLimitError,
  ServiceUnavailableError
} = require('../../../server/src/utils/errors');

describe('Phase 12 Observability, Redaction, Categorization & Alerting', () => {
  it('recursively scrubs credentials, tokens, PII keys, DSN strings, PEM keys, and circular refs', () => {
    expect(isSensitiveKey('passwordHash')).toBe(true);
    expect(isSensitiveKey('totpSecret')).toBe(true);
    expect(isSensitiveKey('authorization')).toBe(true);
    expect(isSensitiveKey('credit_card')).toBe(true);
    expect(isSensitiveKey('organizationCode')).toBe(false);

    const payload = {
      organizationName: 'Acme Corp',
      password: 'PlainTextPassword#1',
      nested: {
        refreshToken: 'rt_123456',
        creditCard: '4111-1111-1111-1111',
        connection: 'postgres://dbadmin:SuperSecretPass@127.0.0.1:5432/erp',
        authHeader: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig',
        safeNote: 'Approved journal batch'
      },
      items: [{ apiKey: 'ak_live_abc', amount: 100 }]
    };
    payload.self = payload;

    const redacted = redactSensitiveValue(payload);
    expect(redacted.organizationName).toBe('Acme Corp');
    expect(redacted.password).toBe(REDACTED_MARKER);
    expect(redacted.nested.refreshToken).toBe(REDACTED_MARKER);
    expect(redacted.nested.creditCard).toBe(REDACTED_MARKER);
    expect(redacted.nested.connection).toBe('postgres://[REDACTED]:[REDACTED]@127.0.0.1:5432/erp');
    expect(redacted.nested.authHeader).toBe('Bearer [REDACTED]');
    expect(redacted.nested.safeNote).toBe('Approved journal batch');
    expect(redacted.items[0].apiKey).toBe(REDACTED_MARKER);
    expect(redacted.items[0].amount).toBe(100);
    expect(redacted.self).toBe('[CIRCULAR]');

    const pemScrubbed = redactSensitiveString(
      'key=-----BEGIN PRIVATE KEY-----\nABC\n-----END PRIVATE KEY-----'
    );
    expect(pemScrubbed).toBe('key=[REDACTED]');
  });

  it('sanitizes sensitive URL query tokens and categorizes application errors deterministically', () => {
    expect(sanitizeRequestPath('/api/v1/auth/reset?token=secret123&mode=web')).toBe(
      '/api/v1/auth/reset?token=%5BREDACTED%5D&mode=web'
    );
    expect(sanitizeRequestPath('/api/v1/audit-logs?outcome=SUCCESS')).toBe(
      '/api/v1/audit-logs?outcome=SUCCESS'
    );

    expect(categorizeError(new ValidationError())).toBe(ERROR_CATEGORIES.VALIDATION);
    expect(categorizeError(new AuthenticationError())).toBe(ERROR_CATEGORIES.AUTHENTICATION);
    expect(categorizeError(new ForbiddenError())).toBe(ERROR_CATEGORIES.AUTHORIZATION);
    expect(categorizeError(new ConflictError('conflict', ERROR_CODES.STALE_VERSION))).toBe(
      ERROR_CATEGORIES.CONFLICT
    );
    expect(categorizeError(new RateLimitError())).toBe(ERROR_CATEGORIES.RATE_LIMIT);
    expect(categorizeError(new ServiceUnavailableError())).toBe(
      ERROR_CATEGORIES.DEPENDENCY_UNAVAILABLE
    );
    expect(
      categorizeError(
        new AppError({ statusCode: HTTP_STATUS.INTERNAL_SERVER_ERROR, message: 'boom' })
      )
    ).toBe(ERROR_CATEGORIES.INTERNAL_FAULT);
  });

  it('tracks operational status buckets and raises threshold alerts without storing secrets', () => {
    const tracker = new OperationalTelemetryTracker({
      internalFaultAlertThreshold: 2,
      securityBurstAlertThreshold: 3,
      windowMs: 60000
    });

    tracker.recordHttpCompletion({ statusCode: 200 });
    tracker.recordHttpCompletion({ statusCode: 403 });
    tracker.recordHttpCompletion({ statusCode: 500 });

    tracker.recordErrorEvent({
      category: ERROR_CATEGORIES.INTERNAL_FAULT,
      code: ERROR_CODES.INTERNAL_ERROR,
      statusCode: 500,
      route: '/api/v1/failing?secret=SuperSecretTokenXYZ',
      method: 'POST',
      correlationId: 'corr_1',
      requestId: 'req_1'
    });
    tracker.recordErrorEvent({
      category: ERROR_CATEGORIES.INTERNAL_FAULT,
      code: ERROR_CODES.INTERNAL_ERROR,
      statusCode: 500,
      route: '/api/v1/failing',
      method: 'POST',
      correlationId: 'corr_2',
      requestId: 'req_2'
    });

    const summary = tracker.getSummary();
    expect(summary.totalRequests).toBe(3);
    expect(summary.statusBuckets).toEqual({ '2xx': 1, '3xx': 0, '4xx': 1, '5xx': 1 });
    expect(summary.errorsByCategory[ERROR_CATEGORIES.INTERNAL_FAULT]).toBe(2);
    expect(summary.activeAlerts.some((a) => a.code === 'HIGH_INTERNAL_ERROR_RATE')).toBe(true);
    expect(JSON.stringify(tracker.recentEvents)).not.toContain('SuperSecretTokenXYZ');
  });
});
