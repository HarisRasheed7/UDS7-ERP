'use strict';

const crypto = require('crypto');
const { API_HEADERS, ERROR_CODES, HTTP_STATUS, idempotencyKeySchema } = require('@platform/shared');
const { withTenantTransaction } = require('../database');
const { ConflictError, ValidationError } = require('../utils/errors');

/**
 * Recursively sorts plain object keys for deterministic SHA-256 request hashing.
 * @param {unknown} value
 * @returns {unknown}
 */
function sortCanonicalValue(value) {
  if (Array.isArray(value)) {
    return value.map(sortCanonicalValue);
  }
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const sorted = {};
    for (const key of Object.keys(value).sort()) {
      const entry = value[key];
      if (entry !== undefined) {
        sorted[key] = sortCanonicalValue(entry);
      }
    }
    return sorted;
  }
  return value;
}

/**
 * Computes a deterministic SHA-256 hex digest representing a canonical API mutation.
 * @param {{ method: string, routeSignature: string, body?: unknown }} input
 * @returns {string}
 */
function computeRequestHash({ method, routeSignature, body }) {
  const normalized = JSON.stringify(
    sortCanonicalValue({
      method: String(method || 'POST').toUpperCase(),
      routeSignature,
      body: body ?? null
    })
  );
  return crypto.createHash('sha256').update(normalized).digest('hex');
}

/**
 * Extracts and validates the Idempotency-Key HTTP header against shared format rules.
 * @param {import('fastify').FastifyRequest} request
 * @returns {string}
 */
function requireIdempotencyKey(request) {
  const rawKey = request.headers[API_HEADERS.IDEMPOTENCY_KEY];
  const parsed = idempotencyKeySchema.safeParse(rawKey);
  if (!parsed.success) {
    throw new ValidationError('A valid Idempotency-Key header is required for this operation.', [
      {
        field: `headers.${API_HEADERS.IDEMPOTENCY_KEY}`,
        code: 'INVALID_IDEMPOTENCY_KEY',
        message: parsed.error.issues[0]?.message || 'Missing or invalid Idempotency-Key header.'
      }
    ]);
  }
  return parsed.data;
}

/**
 * Executes an idempotent operation inside a tenant-isolated PostgreSQL transaction
 * backed by the `idempotency_keys` table (with FORCE RLS).
 *
 * - First execution records IN_PROGRESS, runs `run(client)`, stores COMPLETED response, and commits.
 * - Identical retries replay the persisted status/body without re-executing `run`.
 * - Reusing the same key with a materially different payload throws 409 IDEMPOTENCY_CONFLICT.
 * - Failed/thrown executions roll back atomically so the failed key does not poison future retries.
 *
 * @param {{
 *   pool: import('pg').Pool,
 *   organizationId: string,
 *   routeSignature: string,
 *   idempotencyKey: string,
 *   requestHash: string,
 *   ttlSeconds?: number,
 *   run: (client: import('pg').PoolClient) => Promise<{ statusCode?: number, body: unknown }>
 * }} options
 * @returns {Promise<{ replayed: boolean, statusCode: number, body: unknown }>}
 */
async function executeIdempotent({
  pool,
  organizationId,
  routeSignature,
  idempotencyKey,
  requestHash,
  ttlSeconds = 86400,
  run
}) {
  return withTenantTransaction(pool, { organizationId }, async (client) => {
    await client.query(
      `DELETE FROM idempotency_keys
       WHERE organization_id = $1
         AND route_signature = $2
         AND idempotency_key = $3
         AND expires_at <= NOW()`,
      [organizationId, routeSignature, idempotencyKey]
    );

    const insertRes = await client.query(
      `INSERT INTO idempotency_keys
         (organization_id, route_signature, idempotency_key, request_hash, status, expires_at)
       VALUES
         ($1, $2, $3, $4, 'IN_PROGRESS', NOW() + ($5 * INTERVAL '1 second'))
       ON CONFLICT (organization_id, route_signature, idempotency_key) DO NOTHING
       RETURNING id`,
      [organizationId, routeSignature, idempotencyKey, requestHash, ttlSeconds]
    );

    if (insertRes.rowCount === 0) {
      const existingRes = await client.query(
        `SELECT status, request_hash, response_status, response_body
         FROM idempotency_keys
         WHERE organization_id = $1
           AND route_signature = $2
           AND idempotency_key = $3`,
        [organizationId, routeSignature, idempotencyKey]
      );

      if (existingRes.rowCount === 0) {
        throw new ConflictError(
          'Concurrent idempotency state changed; please retry.',
          ERROR_CODES.CONFLICT
        );
      }

      const existing = existingRes.rows[0];
      if (existing.request_hash !== requestHash) {
        throw new ConflictError(
          'Idempotency-Key was already used with a materially different request payload.',
          ERROR_CODES.IDEMPOTENCY_CONFLICT
        );
      }

      if (existing.status === 'IN_PROGRESS') {
        throw new ConflictError(
          'A request with this Idempotency-Key is currently in progress.',
          ERROR_CODES.CONFLICT
        );
      }

      if (existing.status === 'FAILED') {
        throw new ConflictError(
          'Previous request with this Idempotency-Key failed; retry with a new key.',
          ERROR_CODES.CONFLICT
        );
      }

      return {
        replayed: true,
        statusCode: existing.response_status || HTTP_STATUS.OK,
        body: existing.response_body
      };
    }

    const rowId = insertRes.rows[0].id;
    const outcome = await run(client);
    const responseStatus = outcome.statusCode || HTTP_STATUS.OK;
    const responseBody = outcome.body ?? null;

    await client.query(
      `UPDATE idempotency_keys
       SET status = 'COMPLETED',
           response_status = $2,
           response_body = $3::jsonb
       WHERE id = $1`,
      [rowId, responseStatus, JSON.stringify(responseBody)]
    );

    return {
      replayed: false,
      statusCode: responseStatus,
      body: responseBody
    };
  });
}

/**
 * Convenience HTTP controller helper wiring Idempotency-Key execution into a Fastify reply.
 */
async function sendIdempotentResponse(
  request,
  reply,
  { pool, organizationId, routeSignature, ttlSeconds, run }
) {
  const idempotencyKey = requireIdempotencyKey(request);
  const requestHash = computeRequestHash({
    method: request.method,
    routeSignature,
    body: request.body
  });

  const result = await executeIdempotent({
    pool,
    organizationId,
    routeSignature,
    idempotencyKey,
    requestHash,
    ttlSeconds,
    run
  });

  reply.header('X-Idempotency-Replayed', result.replayed ? 'true' : 'false');
  return reply.code(result.statusCode).send(result.body);
}

module.exports = {
  sortCanonicalValue,
  computeRequestHash,
  requireIdempotencyKey,
  executeIdempotent,
  sendIdempotentResponse
};
