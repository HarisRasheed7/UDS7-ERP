'use strict';

const REDACTED_MARKER = '[REDACTED]';

const SENSITIVE_KEY_TOKENS = [
  'password',
  'passwd',
  'secret',
  'token',
  'apikey',
  'api_key',
  'authorization',
  'cookie',
  'csrf',
  'totp',
  'mfa_secret',
  'recoverycode',
  'recovery_code',
  'privatekey',
  'private_key',
  'creditcard',
  'credit_card',
  'cardnumber',
  'card_number',
  'cvv',
  'cvc',
  'ssn',
  'nationalid',
  'national_id',
  'bankaccount',
  'bank_account',
  'iban',
  'database_url',
  'session_secret'
];

const BEARER_RE = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi;
const URL_CREDENTIAL_RE = /(\b[a-z][a-z0-9+.-]*:\/\/)([^:\s/@]+):([^@\s]+)@/gi;
const PEM_KEY_RE = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g;

function normalizeKeyForCheck(key) {
  return String(key || '')
    .toLowerCase()
    .replace(/[\s-]/g, '');
}

/**
 * Determines whether a property key represents a sensitive credential or PII field.
 * @param {string} key
 * @returns {boolean}
 */
function isSensitiveKey(key) {
  const normalized = normalizeKeyForCheck(key);
  if (!normalized) return false;
  return SENSITIVE_KEY_TOKENS.some(
    (token) => normalized.includes(token.replace(/_/g, '')) || normalized === token
  );
}

/**
 * Scrubs inline credentials, bearer tokens, connection-string passwords, and PEM keys from strings.
 * @param {string} raw
 * @returns {string}
 */
function redactSensitiveString(raw) {
  if (typeof raw !== 'string') return raw;
  return raw
    .replace(PEM_KEY_RE, REDACTED_MARKER)
    .replace(BEARER_RE, `$1${REDACTED_MARKER}`)
    .replace(URL_CREDENTIAL_RE, `$1${REDACTED_MARKER}:${REDACTED_MARKER}@`);
}

/**
 * Recursively clones and redacts sensitive fields, connection credentials, and tokens
 * from arbitrary objects, arrays, and errors safely against circular structures.
 *
 * @param {unknown} value
 * @param {{ maxDepth?: number }} [options]
 * @returns {unknown}
 */
function redactSensitiveValue(value, options = {}) {
  const maxDepth = options.maxDepth ?? 6;
  const seen = new WeakSet();

  function walk(node, depth) {
    if (node === null || node === undefined) {
      return node;
    }

    if (typeof node === 'string') {
      return redactSensitiveString(node);
    }

    if (typeof node === 'number' || typeof node === 'boolean') {
      return node;
    }

    if (node instanceof Date) {
      return Number.isNaN(node.getTime()) ? null : node.toISOString();
    }

    if (Buffer.isBuffer(node)) {
      return `[Buffer ${node.length} bytes]`;
    }

    if (typeof node === 'function' || typeof node === 'symbol' || typeof node === 'bigint') {
      return String(node);
    }

    if (depth >= maxDepth) {
      return '[MAX_DEPTH_TRUNCATED]';
    }

    if (typeof node === 'object') {
      if (seen.has(node)) {
        return '[CIRCULAR]';
      }
      seen.add(node);

      if (Array.isArray(node)) {
        return node.map((item) => walk(item, depth + 1));
      }

      if (node instanceof Error) {
        return {
          name: node.name,
          message: redactSensitiveString(node.message),
          code: node.code || undefined,
          statusCode: node.statusCode || undefined
        };
      }

      const clean = {};
      for (const [key, propValue] of Object.entries(node)) {
        if (isSensitiveKey(key)) {
          clean[key] = REDACTED_MARKER;
        } else {
          clean[key] = walk(propValue, depth + 1);
        }
      }
      return clean;
    }

    return REDACTED_MARKER;
  }

  return walk(value, 0);
}

module.exports = {
  REDACTED_MARKER,
  isSensitiveKey,
  redactSensitiveString,
  redactSensitiveValue
};
