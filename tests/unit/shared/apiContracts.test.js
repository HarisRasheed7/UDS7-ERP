'use strict';

const { z } = require('zod');
const {
  ERROR_CODES,
  HTTP_STATUS,
  PAGINATION_DEFAULTS,
  idempotencyKeySchema,
  createListQuerySchema,
  buildSuccessEnvelope,
  buildErrorEnvelope
} = require('../../../shared');
const {
  ValidationError,
  ConflictError,
  BusinessRuleError,
  mapDatabaseError
} = require('../../../server/src/utils/errors');
const {
  parsePaginationQuery,
  parseSortQuery,
  encodeCursor,
  decodeCursor
} = require('../../../server/src/utils/query');
const {
  formatEtag,
  parseIfMatchHeader,
  assertOptimisticLock
} = require('../../../server/src/utils/concurrency');
const {
  sanitizeTraceId,
  getLogRedactionPaths
} = require('../../../server/src/middleware/requestContext');
const { computeRequestHash } = require('../../../server/src/middleware/idempotency');

describe('Phase 06 API Contracts, Query, Concurrency & Error Utilities', () => {
  it('enforces pageSize caps, allowed sort columns, and date range consistency', () => {
    const querySchema = createListQuerySchema({
      allowedSortFields: ['createdAt', 'name'],
      filtersShape: { status: z.enum(['ACTIVE', 'ARCHIVED']).optional() }
    });

    const valid = querySchema.parse({
      page: '2',
      pageSize: '50',
      sort: '-createdAt,name',
      status: 'ACTIVE',
      from: '2026-01-01',
      to: '2026-01-31',
      injectedExtraField: 'drop-me'
    });

    expect(valid.page).toBe(2);
    expect(valid.pageSize).toBe(50);
    expect(valid.status).toBe('ACTIVE');
    expect(valid.injectedExtraField).toBeUndefined();

    expect(() =>
      querySchema.parse({ pageSize: String(PAGINATION_DEFAULTS.MAX_PAGE_SIZE + 1) })
    ).toThrow();
    expect(() => querySchema.parse({ sort: '-passwordHash' })).toThrow();
    expect(() => querySchema.parse({ from: '2026-02-01', to: '2026-01-01' })).toThrow();
  });

  it('validates idempotency keys and produces deterministic key-order-independent hashes', () => {
    expect(idempotencyKeySchema.parse('idem-2026-0001')).toBe('idem-2026-0001');
    expect(() => idempotencyKeySchema.parse('short')).toThrow();
    expect(() => idempotencyKeySchema.parse('invalid space key')).toThrow();

    const hashA = computeRequestHash({
      method: 'POST',
      routeSignature: '/api/v1/orders',
      body: { amount: '100.0000', meta: { z: 1, a: 2 } }
    });
    const hashB = computeRequestHash({
      method: 'post',
      routeSignature: '/api/v1/orders',
      body: { meta: { a: 2, z: 1 }, amount: '100.0000' }
    });

    expect(hashA).toBe(hashB);
    expect(hashA).toHaveLength(64);
  });

  it('parses whitelisted sort fields, pagination offsets, and tampered cursors safely', () => {
    const pag = parsePaginationQuery({ page: 3, pageSize: 20 });
    expect(pag).toEqual({ page: 3, pageSize: 20, limit: 20, offset: 40 });
    expect(() => parsePaginationQuery({ pageSize: 500 })).toThrow(ValidationError);

    const sort = parseSortQuery('-createdAt,code', { createdAt: 'created_at', code: 'code' });
    expect(sort).toEqual([
      { field: 'createdAt', column: 'created_at', direction: 'DESC' },
      { field: 'code', column: 'code', direction: 'ASC' }
    ]);
    expect(() => parseSortQuery('non_whitelisted', { code: 'code' })).toThrow(ValidationError);

    const token = encodeCursor({ id: '123', createdAt: '2026-01-01T00:00:00Z' });
    expect(decodeCursor(token)).toEqual({ id: '123', createdAt: '2026-01-01T00:00:00Z' });
    expect(() => decodeCursor('not-valid-base64-json!')).toThrow(ValidationError);
  });

  it('validates If-Match ETags and rejects stale optimistic lock versions with 409 STALE_VERSION', () => {
    expect(formatEtag(12)).toBe('"v12"');
    expect(parseIfMatchHeader('"v12"')).toBe(12);
    expect(parseIfMatchHeader('"version-12"')).toBe(12);
    expect(parseIfMatchHeader('W/"12"')).toBe(12);
    expect(() => parseIfMatchHeader('')).toThrow(ValidationError);
    expect(() => parseIfMatchHeader('"bad-tag"')).toThrow(ValidationError);

    expect(assertOptimisticLock('"v3"', 3)).toBe(3);
    try {
      assertOptimisticLock('"v2"', 3);
      throw new Error('Expected stale lock rejection');
    } catch (err) {
      expect(err).toBeInstanceOf(ConflictError);
      expect(err.statusCode).toBe(HTTP_STATUS.CONFLICT);
      expect(err.code).toBe(ERROR_CODES.STALE_VERSION);
    }
  });

  it('maps PostgreSQL driver SQLSTATE errors into sanitized operational AppErrors', () => {
    const uniqueErr = mapDatabaseError({ code: '23505', detail: 'Key (code)=(A) already exists.' });
    expect(uniqueErr).toBeInstanceOf(ConflictError);
    expect(uniqueErr.code).toBe(ERROR_CODES.DUPLICATE_RESOURCE);
    expect(uniqueErr.message).not.toContain('Key (code)');

    const fkErr = mapDatabaseError({ code: '23503' });
    expect(fkErr).toBeInstanceOf(BusinessRuleError);

    const immErr = mapDatabaseError({
      code: '23514',
      message: 'IMMUTABLE_RECORD: audit_logs records cannot be updated'
    });
    expect(immErr).toBeInstanceOf(ConflictError);
    expect(immErr.statusCode).toBe(HTTP_STATUS.CONFLICT);

    const uuidErr = mapDatabaseError({ code: '22P02' });
    expect(uuidErr).toBeInstanceOf(ValidationError);

    const deadlockErr = mapDatabaseError({ code: '40P01' });
    expect(deadlockErr).toBeInstanceOf(ConflictError);
  });

  it('sanitizes trace IDs against header injection and builds canonical envelopes', () => {
    expect(sanitizeTraceId('req_valid-123', 'req')).toBe('req_valid-123');
    expect(sanitizeTraceId('bad\r\nid', 'req')).toMatch(/^req_/);
    expect(sanitizeTraceId('corr_valid:99', 'corr')).toBe('corr_valid:99');
    expect(sanitizeTraceId('', 'corr')).toMatch(/^corr_/);

    const redactions = getLogRedactionPaths();
    expect(redactions).toContain('req.headers.authorization');
    expect(redactions).toContain('*.passwordHash');

    const okEnv = buildSuccessEnvelope({ id: '1' }, 'req_1', { page: 1, pageSize: 25 });
    expect(okEnv).toEqual({
      success: true,
      data: { id: '1' },
      meta: { page: 1, pageSize: 25 },
      requestId: 'req_1'
    });

    const errEnv = buildErrorEnvelope({ code: ERROR_CODES.FORBIDDEN, message: 'Denied' }, 'req_2');
    expect(errEnv).toEqual({
      success: false,
      error: { code: 'FORBIDDEN', message: 'Denied', details: [] },
      requestId: 'req_2'
    });
  });
});
