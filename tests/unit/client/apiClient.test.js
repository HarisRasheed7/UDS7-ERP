'use strict';

describe('Phase 10 Client CSRF-Safe API Client & Single-Flight Session Refresh', () => {
  let client;

  beforeAll(async () => {
    client = await import('../../../client/src/services/apiClient.js');
  });

  afterEach(() => {
    client.clearSessionCsrfToken();
    delete global.window;
  });

  it('reads cookie values cleanly and only injects X-CSRF-Token on mutating HTTP methods', () => {
    const parsed = client.readCookieValue(
      'erp_csrf_token',
      'other=1; erp_csrf_token=csrf_secret_123; theme=blue'
    );
    expect(parsed).toBe('csrf_secret_123');

    client.setSessionCsrfToken('mem_csrf_456');

    const getHeaders = client.buildApiHeaders({
      method: 'GET',
      organizationId: 'org-1',
      companyId: 'comp-1'
    });
    expect(getHeaders.get('x-organization-id')).toBe('org-1');
    expect(getHeaders.get('x-company-id')).toBe('comp-1');
    expect(getHeaders.get('x-request-id')).toMatch(/^req_/);
    expect(getHeaders.get('x-csrf-token')).toBeNull();

    const postHeaders = client.buildApiHeaders({
      method: 'POST',
      ifMatch: '"v2"',
      idempotencyKey: 'idem_12345678'
    });
    expect(postHeaders.get('x-csrf-token')).toBe('mem_csrf_456');
    expect(postHeaders.get('if-match')).toBe('"v2"');
    expect(postHeaders.get('idempotency-key')).toBe('idem_12345678');
  });

  it('aligns loopback hostname between browser window and configured API base URL', () => {
    global.window = { location: { hostname: 'localhost' } };
    expect(client.resolveApiBaseUrl('http://127.0.0.1:4000/api/v1')).toBe(
      'http://localhost:4000/api/v1'
    );
    expect(client.resolveApiBaseUrl('https://api.enterprise.example/api/v1')).toBe(
      'https://api.enterprise.example/api/v1'
    );
  });

  it('retries once after a 401 via /auth/refresh and classifies 403 and network errors accurately', async () => {
    const calls = [];
    const mockFetch = async (url, init) => {
      calls.push({ url, method: init.method });
      if (url.endsWith('/organizations/current') && calls.length === 1) {
        return {
          ok: false,
          status: 401,
          headers: new Headers({ 'content-type': 'application/json' }),
          json: async () => ({
            success: false,
            error: { code: 'UNAUTHORIZED', message: 'Expired' }
          })
        };
      }
      if (url.endsWith('/auth/refresh')) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'application/json' }),
          json: async () => ({ success: true, data: { csrfToken: 'rotated_csrf' } })
        };
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json', etag: '"v1"' }),
        json: async () => ({ success: true, data: { ok: true }, requestId: 'req_test' })
      };
    };

    const res = await client.apiRequest('/organizations/current', {
      baseUrl: 'http://localhost:4000/api/v1',
      fetchImpl: mockFetch
    });

    expect(calls.map((c) => c.url)).toEqual([
      'http://localhost:4000/api/v1/organizations/current',
      'http://localhost:4000/api/v1/auth/refresh',
      'http://localhost:4000/api/v1/organizations/current'
    ]);
    expect(res.data).toEqual({ ok: true });
    expect(res.etag).toBe('"v1"');

    const forbiddenFetch = async () => ({
      ok: false,
      status: 403,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => ({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Access denied' },
        requestId: 'req_forbid'
      })
    });

    await expect(
      client.apiRequest('/roles', {
        baseUrl: 'http://localhost:4000/api/v1',
        fetchImpl: forbiddenFetch
      })
    ).rejects.toMatchObject({
      status: 403,
      isForbidden: true,
      requestId: 'req_forbid'
    });

    const networkFailFetch = async () => {
      throw new TypeError('Failed to fetch');
    };

    await expect(
      client.apiRequest('/health', {
        baseUrl: 'http://localhost:4000/api/v1',
        fetchImpl: networkFailFetch
      })
    ).rejects.toMatchObject({
      isNetworkError: true
    });
  });
});
