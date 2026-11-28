# API Foundation & Contract Conventions (`/api/v1`)

**Authority:** `docs/14-API-SPECIFICATION.md`, `docs/development/06-api-rules.md`, `audit/PHASE-02-API-DATA-CONTRACTS.md`

---

## 1. Base Path & Transport Headers

- **Base Path:** `/api/v1` (`API_BASE_PATH`)
- **Discovery Endpoints:**
  - `GET /api/v1/health`, `GET /api/v1/health/live`, `GET /api/v1/health/ready`
  - `GET /api/v1/contracts/openapi.json` (OpenAPI 3.1.0 machine-readable contract)
  - `GET /api/v1/contracts/conventions`
- **Standard Headers:**
  - `X-Request-ID`: Per-request trace identifier (`req_<uuid>` fallback, validated ASCII, max 128 chars).
  - `X-Correlation-ID`: Cross-layer/async trace identifier (`corr_<uuid>` fallback).
  - `Idempotency-Key`: Required (8–128 chars) on retriable mutations; backed by PostgreSQL `idempotency_keys`.
  - `If-Match`: Quoted optimistic lock version tag (`"v1"`, `"version-1"`, `"1"`) validated via `assertOptimisticLock`.

## 2. Standard JSON Envelopes

### Single Resource (`200`, `201`, `202`)

```json
{
  "success": true,
  "data": { "id": "..." },
  "requestId": "req_..."
}
```

### Collection (`200`)

```json
{
  "success": true,
  "data": [],
  "meta": { "page": 1, "pageSize": 25, "total": 140, "totalPages": 6, "hasNext": true },
  "requestId": "req_..."
}
```

### Error (`4xx`, `5xx`)

```json
{
  "success": false,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "The request contains invalid data.",
    "details": [{ "field": "email", "code": "INVALID_FORMAT", "message": "..." }]
  },
  "requestId": "req_..."
}
```

## 3. Server Hardening Controls

- **Mass-Assignment Stripping:** `validateRequest({ body, query, params, headers })` replaces request inputs with Zod-parsed output (`request.validated`).
- **Page Size Ceiling:** `pageSize` is strictly capped at `100` (`PAGINATION_DEFAULTS.MAX_PAGE_SIZE`); larger values return `400 VALIDATION_ERROR`.
- **Sort Whitelisting:** `parseSortQuery` validates every sort token against a column allowlist map before SQL ordering.
- **Request Body Limit & Rate Limiting:** `API_BODY_LIMIT_BYTES` (`1 MiB` default -> `413 PAYLOAD_TOO_LARGE`) and `@fastify/rate-limit` (`429 RATE_LIMIT_EXCEEDED` + `Retry-After`).
- **Safe Diagnostics:** `normalizeError` translates PG SQLSTATE codes (`23505`, `23503`, `23514` immutable trigger, `22P02`, `40001`/`40P01`) and masks `5xx` errors without leaking SQL, stack traces, or secrets.
