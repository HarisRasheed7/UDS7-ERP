'use strict';

const { ERROR_CODES } = require('@platform/shared');
const { ValidationError, ConflictError } = require('./errors');

/**
 * Formats an integer entity version into a canonical HTTP ETag string.
 * @param {number} version
 * @returns {string}
 */
function formatEtag(version) {
  return `"v${version}"`;
}

/**
 * Parses an HTTP If-Match header (`"v12"`, `"version-12"`, `"12"`, or `W/"12"`)
 * into a positive integer version. Throws ValidationError on malformed syntax.
 *
 * @param {unknown} headerValue
 * @returns {number}
 */
function parseIfMatchHeader(headerValue) {
  if (typeof headerValue !== 'string' || headerValue.trim().length === 0) {
    throw new ValidationError('If-Match header is required for concurrent updates.', [
      { field: 'headers.if-match', code: 'REQUIRED', message: 'Missing If-Match version tag.' }
    ]);
  }

  let raw = headerValue.trim();
  if (raw.startsWith('W/')) {
    raw = raw.slice(2).trim();
  }
  if (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) {
    raw = raw.slice(1, -1).trim();
  }

  const match = raw.match(/^(?:v|version-)?([1-9]\d*)$/i);
  if (!match) {
    throw new ValidationError('Invalid If-Match ETag version format.', [
      {
        field: 'headers.if-match',
        code: 'INVALID_ETAG',
        message: 'Expected quoted integer version tag (e.g. "v1" or "1").'
      }
    ]);
  }

  return Number.parseInt(match[1], 10);
}

/**
 * Enforces optimistic concurrency by comparing the client-supplied If-Match version
 * against the authoritative database record version. Throws 409 STALE_VERSION on mismatch.
 *
 * @param {unknown} ifMatchHeader
 * @param {number} currentVersion
 * @returns {number} Verified expected version
 */
function assertOptimisticLock(ifMatchHeader, currentVersion) {
  const expectedVersion = parseIfMatchHeader(ifMatchHeader);
  if (expectedVersion !== currentVersion) {
    throw new ConflictError(
      'The resource was modified by another request. Refresh and retry.',
      ERROR_CODES.STALE_VERSION,
      [{ expectedVersion, currentVersion }]
    );
  }
  return expectedVersion;
}

module.exports = {
  formatEtag,
  parseIfMatchHeader,
  assertOptimisticLock
};
