'use strict';

const crypto = require('crypto');

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/**
 * Encodes raw bytes as RFC 4648 unpadded Base32 secret string.
 * @param {Buffer} buffer
 * @returns {string}
 */
function encodeBase32(buffer) {
  let bits = 0;
  let value = 0;
  let output = '';

  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }

  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

/**
 * Decodes an RFC 4648 Base32 string into raw bytes.
 * @param {string} base32Str
 * @returns {Buffer}
 */
function decodeBase32(base32Str) {
  const clean = String(base32Str || '')
    .toUpperCase()
    .replace(/=+$/g, '')
    .replace(/\s+/g, '');

  let bits = 0;
  let value = 0;
  const bytes = [];

  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) {
      throw new Error('Invalid Base32 TOTP secret character.');
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }

  return Buffer.from(bytes);
}

/**
 * Generates a cryptographically random 160-bit Base32 TOTP secret.
 * @param {number} [byteLength]
 * @returns {string}
 */
function generateTotpSecret(byteLength = 20) {
  return encodeBase32(crypto.randomBytes(byteLength));
}

/**
 * Builds an authenticator-app compatible `otpauth://totp/` provisioning URI.
 * @param {{ secret: string, email: string, issuer?: string }} options
 * @returns {string}
 */
function buildOtpAuthUri({ secret, email, issuer = 'ERP Platform' }) {
  const label = encodeURIComponent(`${issuer}:${email}`);
  const encodedIssuer = encodeURIComponent(issuer);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodedIssuer}&algorithm=SHA1&digits=6&period=30`;
}

/**
 * Computes RFC 6238 TOTP code for a given Base32 secret and timestamp.
 * @param {string} secret
 * @param {number} [timeMs]
 * @param {number} [stepSeconds]
 * @param {number} [digits]
 * @returns {string}
 */
function generateTotpCode(secret, timeMs = Date.now(), stepSeconds = 30, digits = 6) {
  const key = decodeBase32(secret);
  const counter = Math.floor(timeMs / 1000 / stepSeconds);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter));

  const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  const otp = binary % 10 ** digits;
  return String(otp).padStart(digits, '0');
}

/**
 * Verifies a 6-digit TOTP code across +/- `window` 30-second steps using constant-time comparison.
 * @param {string} secret
 * @param {string} candidateCode
 * @param {{ window?: number, nowMs?: number, stepSeconds?: number, digits?: number }} [options]
 * @returns {boolean}
 */
function verifyTotpCode(secret, candidateCode, options = {}) {
  const { window = 1, nowMs = Date.now(), stepSeconds = 30, digits = 6 } = options;
  const normalized = String(candidateCode || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(normalized)) {
    return false;
  }

  for (let delta = -window; delta <= window; delta++) {
    const targetTime = nowMs + delta * stepSeconds * 1000;
    const expected = generateTotpCode(secret, targetTime, stepSeconds, digits);
    if (
      expected.length === normalized.length &&
      crypto.timingSafeEqual(Buffer.from(expected, 'utf8'), Buffer.from(normalized, 'utf8'))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Normalizes a backup recovery code for canonical comparison/hashing.
 * @param {string} code
 * @returns {string}
 */
function normalizeRecoveryCode(code) {
  return String(code || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

/**
 * Generates single-use MFA recovery codes (`XXXX-XXXX`) and their SHA-256 digests.
 * Plaintext codes are returned once on MFA activation and never stored unhashed.
 * @param {number} [count]
 * @returns {{ plainCodes: string[], hashedCodes: string[] }}
 */
function generateRecoveryCodes(count = 8) {
  const plainCodes = [];
  const hashedCodes = [];

  for (let i = 0; i < count; i++) {
    const raw = crypto.randomBytes(5).toString('hex').toUpperCase().slice(0, 8);
    const formatted = `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
    plainCodes.push(formatted);
    hashedCodes.push(
      crypto.createHash('sha256').update(normalizeRecoveryCode(formatted), 'utf8').digest('hex')
    );
  }

  return { plainCodes, hashedCodes };
}

module.exports = {
  encodeBase32,
  decodeBase32,
  generateTotpSecret,
  buildOtpAuthUri,
  generateTotpCode,
  verifyTotpCode,
  normalizeRecoveryCode,
  generateRecoveryCodes
};
