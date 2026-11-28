'use strict';

const crypto = require('crypto');
const argon2 = require('argon2');
const jwt = require('jsonwebtoken');
const { ERROR_CODES } = require('@platform/shared');
const { AuthenticationError, AppError } = require('../utils/errors');

const ARGON2_OPTIONS = Object.freeze({
  type: argon2.argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1
});

// Lazily generated dummy hash equalizing login verification latency when email is unknown
let dummyHashPromise = null;

function getDummyPasswordHash() {
  if (!dummyHashPromise) {
    dummyHashPromise = argon2.hash('dummy_constant_time_placeholder_secret!', ARGON2_OPTIONS);
  }
  return dummyHashPromise;
}

/**
 * Hashes a user password with Argon2id and a unique random salt.
 * @param {string} plaintext
 * @returns {Promise<string>}
 */
async function hashPassword(plaintext) {
  return argon2.hash(plaintext, ARGON2_OPTIONS);
}

/**
 * Verifies a plaintext password against a stored Argon2id hash.
 * When storedHash is missing (unknown user), verifies against a dummy hash
 * so attackers cannot enumerate accounts via response timing.
 *
 * @param {string | null | undefined} storedHash
 * @param {string} plaintext
 * @returns {Promise<boolean>}
 */
async function verifyPassword(storedHash, plaintext) {
  if (!storedHash || typeof storedHash !== 'string') {
    const dummy = await getDummyPasswordHash();
    await argon2.verify(dummy, plaintext).catch(() => false);
    return false;
  }

  try {
    return await argon2.verify(storedHash, plaintext);
  } catch {
    return false;
  }
}

/**
 * Generates a high-entropy opaque secret token paired with its SHA-256 hex digest.
 * Plaintext rawToken is returned ONLY to the caller/dispatcher; only tokenHash hits PostgreSQL.
 *
 * @param {number} [byteLength]
 * @returns {{ rawToken: string, tokenHash: string }}
 */
function generateOpaqueToken(byteLength = 32) {
  const rawToken = crypto.randomBytes(byteLength).toString('base64url');
  return {
    rawToken,
    tokenHash: hashOpaqueToken(rawToken)
  };
}

/**
 * Computes deterministic SHA-256 hex digest of an opaque token.
 * @param {string} rawToken
 * @returns {string}
 */
function hashOpaqueToken(rawToken) {
  return crypto
    .createHash('sha256')
    .update(String(rawToken || ''), 'utf8')
    .digest('hex');
}

/**
 * Constant-time equality comparison for equal-length hex digests.
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function timingSafeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || a.length === 0) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

function deriveEncryptionKey(appSecret) {
  return crypto.createHash('sha256').update(String(appSecret), 'utf8').digest();
}

/**
 * Encrypts sensitive secret strings (e.g. TOTP seed) with AES-256-GCM at rest.
 * @param {string} plaintext
 * @param {string} appSecret
 * @returns {string}
 */
function encryptSecret(plaintext, appSecret) {
  const key = deriveEncryptionKey(appSecret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('base64url')}:${authTag.toString('base64url')}:${encrypted.toString('base64url')}`;
}

/**
 * Decrypts AES-256-GCM ciphertext produced by encryptSecret.
 * @param {string} encodedPayload
 * @param {string} appSecret
 * @returns {string}
 */
function decryptSecret(encodedPayload, appSecret) {
  const parts = String(encodedPayload || '').split(':');
  if (parts.length !== 3) {
    throw new Error('Malformed encrypted secret payload.');
  }
  const [ivB64, tagB64, dataB64] = parts;
  const key = deriveEncryptionKey(appSecret);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64url')),
    decipher.final()
  ]);
  return decrypted.toString('utf8');
}

/**
 * Signs a short-lived JWT access token bound to a server session & token_version.
 * @param {{ userId: string, sessionId: string, tokenVersion: number, organizationId?: string | null }} claims
 * @param {object} config
 * @returns {string}
 */
function signAccessToken({ userId, sessionId, tokenVersion, organizationId = null }, config) {
  return jwt.sign(
    {
      sid: sessionId,
      ver: tokenVersion,
      org: organizationId || undefined
    },
    config.SESSION_SECRET,
    {
      algorithm: 'HS256',
      subject: userId,
      issuer: 'erp-platform',
      audience: 'erp-api',
      expiresIn: config.AUTH_ACCESS_TOKEN_TTL_SECONDS
    }
  );
}

/**
 * Verifies a JWT access token signature, issuer, audience, and expiry.
 * Throws typed AuthenticationError (401) on invalid or expired tokens.
 *
 * @param {string} token
 * @param {object} config
 * @returns {{ sub: string, sid: string, ver: number, org?: string }}
 */
function verifyAccessToken(token, config) {
  try {
    const decoded = jwt.verify(token, config.SESSION_SECRET, {
      algorithms: ['HS256'],
      issuer: 'erp-platform',
      audience: 'erp-api'
    });
    if (!decoded || typeof decoded !== 'object' || !decoded.sub || !decoded.sid) {
      throw new AuthenticationError('Invalid authentication token.');
    }
    return decoded;
  } catch (err) {
    if (err && err.name === 'TokenExpiredError') {
      throw new AppError({
        statusCode: 401,
        code: ERROR_CODES.TOKEN_EXPIRED,
        message: 'Authentication token has expired.'
      });
    }
    throw new AuthenticationError('Invalid or malformed authentication token.');
  }
}

/**
 * Masks email addresses in security event telemetry (`al***@domain.com`).
 * @param {string} email
 * @returns {string}
 */
function maskEmail(email) {
  const parts = String(email || '').split('@');
  if (parts.length !== 2) return '***';
  const [local, domain] = parts;
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}***@${domain}`;
}

module.exports = {
  hashPassword,
  verifyPassword,
  generateOpaqueToken,
  hashOpaqueToken,
  timingSafeEqualHex,
  encryptSecret,
  decryptSecret,
  signAccessToken,
  verifyAccessToken,
  maskEmail
};
