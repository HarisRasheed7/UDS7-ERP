'use strict';

const { z } = require('zod');
const {
  createApiTestApp,
  assertTraceHeaders,
  assertErrorContract
} = require('../helpers/apiTestHarness');
const {
  HTTP_STATUS,
  ERROR_CODES,
  createListQuerySchema,
  uuidParamSchema
} = require('../../shared');
const {
  AuthenticationError,
  ForbiddenError,
  NotFoundError,
  BusinessRuleError
} = require('../../server/src/utils/errors');
const { validateRequest } = require('../../server/src/middleware');
const { parsePaginationQuery, parseSortQuery } = require('../../server/src/utils/query');
const { assertOptimisticLock, formatEtag } = require('../../server/src/utils/concurrency');
const {
  sendSuccess,
  sendCreated,
  sendAccepted,
  sendNoContent,
  sendPaginated
} = require('../../server/src/api/responses/envelope');

describe('Phase 06 API Foundation & Contract Discipline (/api/v1)', () => {
  it('exposes /health, /health/ready (503 on outage), and OpenAPI 3.1 contract endpoints', async () => {
    const unhealthyApp = createApiTestApp({
      checkDatabase: async () => ({ connected: false, status: 'connection_refused' })
    });

    const downRes = await unhealthyApp.inject({ method: 'GET', url: '/api/v1/health/ready' });
    const downBody = assertErrorContract(downRes, 503, ERROR_CODES.SERVICE_UNAVAILABLE);
    expect(downBody.error.details[0].connected).toBe(false);

    const healthyRes = await unhealthyApp.inject({ method: 'GET', url: '/api/v1/health' });
    assertErrorContract(healthyRes, 503, ERROR_CODES.SERVICE_UNAVAILABLE);
    await unhealthyApp.close();

    const okApp = createApiTestApp({
      checkDatabase: async () => ({ connected: true, status: 'connected' })
    });

    const healthSummary = await okApp.inject({ method: 'GET', url: '/api/v1/health' });
    expect(healthSummary.statusCode).toBe(200);
    expect(healthSummary.json().data.status).toBe('healthy');

    const openApiRes = await okApp.inject({
      method: 'GET',
      url: '/api/v1/contracts/openapi.json'
    });
    expect(openApiRes.statusCode).toBe(200);
    const spec = openApiRes.json();
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.paths['/health/ready']).toBeDefined();
    expect(spec.components.schemas.ErrorEnvelope).toBeDefined();

    const conventionsRes = await okApp.inject({
      method: 'GET',
      url: '/api/v1/contracts/conventions'
    });
    expect(conventionsRes.statusCode).toBe(200);
    expect(conventionsRes.json().data.basePath).toBe('/api/v1');
    await okApp.close();
  });

  it('standardizes success (200/201/202/204), paginated collections, Zod validation & mass-assignment stripping', async () => {
    const bodySchema = z.object({
      code: z.string().trim().min(2),
      amount: z.string().regex(/^\d+\.\d{4}$/)
    });
    const listSchema = createListQuerySchema({
      allowedSortFields: ['createdAt', 'code']
    });

    const app = createApiTestApp({
      registerV1Routes(v1) {
        v1.post('/items', { preHandler: validateRequest({ body: bodySchema }) }, (req, reply) => {
          return sendCreated(reply, req, req.body);
        });

        v1.get('/items', { preHandler: validateRequest({ query: listSchema }) }, (req, reply) => {
          const { page, pageSize } = parsePaginationQuery(req.query);
          const sort = parseSortQuery(req.query.sort, {
            createdAt: 'created_at',
            code: 'code'
          });
          return sendPaginated(reply, req, {
            items: [{ code: 'ITM-01', sort }],
            page,
            pageSize,
            total: 42
          });
        });

        v1.get(
          '/items/:id',
          { preHandler: validateRequest({ params: uuidParamSchema }) },
          (req, reply) => sendSuccess(reply, req, { id: req.params.id })
        );

        v1.post('/contract-probe/jobs', (req, reply) => sendAccepted(reply, req, { queued: true }));
        v1.delete('/items/:id', (_req, reply) => sendNoContent(reply));
      }
    });

    // 201 Created + Mass-assignment stripping
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/items',
      payload: {
        code: ' SKU-100 ',
        amount: '150.2500',
        isAdmin: true,
        organizationId: '00000000-0000-0000-0000-000000000999'
      }
    });
    expect(createRes.statusCode).toBe(HTTP_STATUS.CREATED);
    assertTraceHeaders(createRes);
    const createdBody = createRes.json();
    expect(createdBody.success).toBe(true);
    expect(createdBody.data).toEqual({ code: 'SKU-100', amount: '150.2500' });
    expect(createdBody.data.isAdmin).toBeUndefined();
    expect(createdBody.data.organizationId).toBeUndefined();

    // 200 Paginated collection + sort whitelist
    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/items?page=2&pageSize=10&sort=-createdAt'
    });
    expect(listRes.statusCode).toBe(200);
    const listBody = listRes.json();
    expect(listBody.meta).toEqual({
      page: 2,
      pageSize: 10,
      total: 42,
      totalPages: 5,
      hasNext: true
    });

    // 202 Accepted & 204 No Content
    const jobRes = await app.inject({ method: 'POST', url: '/api/v1/contract-probe/jobs' });
    expect(jobRes.statusCode).toBe(202);
    const delRes = await app.inject({
      method: 'DELETE',
      url: '/api/v1/items/11111111-1111-4111-8111-111111111111'
    });
    expect(delRes.statusCode).toBe(204);

    // 400 Validation Error: pageSize > 100, disallowed sort, invalid body, malformed JSON, bad UUID
    const oversizedPage = await app.inject({
      method: 'GET',
      url: '/api/v1/items?pageSize=10000'
    });
    assertErrorContract(oversizedPage, 400, ERROR_CODES.VALIDATION_ERROR);

    const badSort = await app.inject({
      method: 'GET',
      url: '/api/v1/items?sort=internalSecret'
    });
    assertErrorContract(badSort, 400, ERROR_CODES.VALIDATION_ERROR);

    const invalidBody = await app.inject({
      method: 'POST',
      url: '/api/v1/items',
      payload: { code: 'A', amount: 'not-decimal' }
    });
    const invalidBodyJson = assertErrorContract(invalidBody, 400, ERROR_CODES.VALIDATION_ERROR);
    expect(invalidBodyJson.error.details.length).toBeGreaterThanOrEqual(2);
    expect(invalidBodyJson.error.details.map((d) => d.field)).toContain('amount');

    const malformedJson = await app.inject({
      method: 'POST',
      url: '/api/v1/items',
      headers: { 'content-type': 'application/json' },
      payload: '{"broken": '
    });
    assertErrorContract(malformedJson, 400, ERROR_CODES.VALIDATION_ERROR);

    const badUuid = await app.inject({ method: 'GET', url: '/api/v1/items/not-a-uuid' });
    const badUuidBody = assertErrorContract(badUuid, 400, ERROR_CODES.VALIDATION_ERROR);
    expect(badUuidBody.error.details[0].field).toBe('params.id');

    await app.close();
  });

  it('standardizes 401, 403, 404, 409 If-Match conflict, 413 body limit, 422 business rule, and redacted 500 errors', async () => {
    const app = createApiTestApp({
      configOverrides: {
        API_BODY_LIMIT_BYTES: '1024'
      },
      registerV1Routes(v1) {
        v1.get('/auth-required', () => {
          throw new AuthenticationError();
        });
        v1.get('/forbidden', () => {
          throw new ForbiddenError();
        });
        v1.get('/missing', () => {
          throw new NotFoundError('Invoice not found.');
        });
        v1.patch('/orders/:id', (req, reply) => {
          assertOptimisticLock(req.headers['if-match'], 3);
          reply.header('ETag', formatEtag(4));
          return sendSuccess(reply, req, { version: 4 });
        });
        v1.post('/journals', () => {
          throw new BusinessRuleError('Debits must equal credits.', [
            { field: 'lines', code: 'UNBALANCED_JOURNAL', message: 'Diff is 1.0000' }
          ]);
        });
        v1.post('/oversize', (req, reply) => sendSuccess(reply, req, { ok: true }));
        v1.get('/crash', () => {
          throw new Error(
            'FATAL SQL: postgresql://postgres:supersecret@127.0.0.1 SELECT * FROM users C:\\secret\\path'
          );
        });
      }
    });

    assertErrorContract(
      await app.inject({ method: 'GET', url: '/api/v1/auth-required' }),
      401,
      ERROR_CODES.AUTHENTICATION_REQUIRED
    );
    assertErrorContract(
      await app.inject({ method: 'GET', url: '/api/v1/forbidden' }),
      403,
      ERROR_CODES.FORBIDDEN
    );
    assertErrorContract(
      await app.inject({ method: 'GET', url: '/api/v1/missing' }),
      404,
      ERROR_CODES.NOT_FOUND
    );

    // 409 Stale version vs 200 ETag upgrade
    const stalePatch = await app.inject({
      method: 'PATCH',
      url: '/api/v1/orders/1',
      headers: { 'if-match': '"v2"' }
    });
    assertErrorContract(stalePatch, 409, ERROR_CODES.STALE_VERSION);

    const freshPatch = await app.inject({
      method: 'PATCH',
      url: '/api/v1/orders/1',
      headers: { 'if-match': '"v3"' }
    });
    expect(freshPatch.statusCode).toBe(200);
    expect(freshPatch.headers.etag).toBe('"v4"');

    // 422 Business Rule Violation
    const bizRes = await app.inject({ method: 'POST', url: '/api/v1/journals' });
    const bizBody = assertErrorContract(bizRes, 422, ERROR_CODES.BUSINESS_RULE_VIOLATION);
    expect(bizBody.error.details[0].code).toBe('UNBALANCED_JOURNAL');

    // 413 Request Body Too Large
    const tooLarge = await app.inject({
      method: 'POST',
      url: '/api/v1/oversize',
      payload: { blob: 'x'.repeat(2048) }
    });
    assertErrorContract(tooLarge, 413, ERROR_CODES.PAYLOAD_TOO_LARGE);

    // 500 Internal Error strictly masks SQL/secrets/paths
    const crashRes = await app.inject({ method: 'GET', url: '/api/v1/crash' });
    const crashBody = assertErrorContract(crashRes, 500, ERROR_CODES.INTERNAL_ERROR);
    expect(crashBody.error.message).toBe('An internal server error occurred.');
    expect(crashBody.error.details).toEqual([]);
    expect(JSON.stringify(crashBody)).not.toContain('supersecret');
    expect(JSON.stringify(crashBody)).not.toContain('SELECT * FROM');
    expect(JSON.stringify(crashBody)).not.toContain('C:\\');

    await app.close();
  });

  it('enforces API rate limiting with Retry-After and canonical 429 envelope while exempting health checks', async () => {
    const app = createApiTestApp({
      rateLimit: { max: 2, timeWindow: 60000 },
      registerV1Routes(v1) {
        v1.get('/ping', (req, reply) => sendSuccess(reply, req, { pong: true }));
      }
    });

    expect((await app.inject({ method: 'GET', url: '/api/v1/ping' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/v1/ping' })).statusCode).toBe(200);

    const limited = await app.inject({ method: 'GET', url: '/api/v1/ping' });
    assertErrorContract(limited, 429, ERROR_CODES.RATE_LIMIT_EXCEEDED);
    expect(limited.headers['retry-after']).toBeTruthy();
    expect(limited.headers['x-ratelimit-limit']).toBe('2');
    expect(limited.headers['x-ratelimit-remaining']).toBe('0');

    // Health endpoints stay allowlisted even after client hits rate threshold
    const liveRes = await app.inject({ method: 'GET', url: '/api/v1/health/live' });
    expect(liveRes.statusCode).toBe(200);

    await app.close();
  });

  it('propagates valid X-Request-ID/X-Correlation-ID and replaces unsafe CRLF headers', async () => {
    const app = createApiTestApp();

    const validTrace = await app.inject({
      method: 'GET',
      url: '/api/v1/health/live',
      headers: {
        'x-request-id': 'req_custom-trace-01',
        'x-correlation-id': 'corr_custom-trace-02'
      }
    });
    expect(validTrace.headers['x-request-id']).toBe('req_custom-trace-01');
    expect(validTrace.headers['x-correlation-id']).toBe('corr_custom-trace-02');
    expect(validTrace.json().requestId).toBe('req_custom-trace-01');

    const unsafeTrace = await app.inject({
      method: 'GET',
      url: '/api/v1/health/live',
      headers: {
        'x-request-id': 'invalid value with spaces',
        'x-correlation-id': 'bad/slash/correlation'
      }
    });
    expect(unsafeTrace.headers['x-request-id']).toMatch(/^req_/);
    expect(unsafeTrace.headers['x-correlation-id']).toMatch(/^corr_/);

    await app.close();
  });
});
