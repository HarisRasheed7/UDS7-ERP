'use strict';

const {
  parseServerEnv,
  ERROR_CODES,
  registerAccountSchema,
  loginSchema
} = require('../../../shared');
const {
  hashPassword,
  verifyPassword,
  generateOpaqueToken,
  hashOpaqueToken,
  timingSafeEqualHex,
  encryptSecret,
  decryptSecret,
  signAccessToken,
  verifyAccessToken,
  maskEmail,
  generateTotpSecret,
  buildOtpAuthUri,
  generateTotpCode,
  verifyTotpCode,
  generateRecoveryCodes,
  serializeUser,
  serializeSession
} = require('../../../server/src/auth');

describe('Phase 07 Auth Cryptography, TOTP MFA & Serializers', () => {
  const testConfig = parseServerEnv({
    NODE_ENV: 'test',
    SESSION_SECRET: 'unit-test-super-secret-signing-key-32chars'
  });

  it('hashes and verifies passwords via Argon2id with unique salts and constant-cost missing checks', async () => {
    const hashA = await hashPassword('Enterprise#Pass2026');
    const hashB = await hashPassword('Enterprise#Pass2026');

    expect(hashA).toMatch(/^\$argon2id\$/);
    expect(hashA).not.toBe(hashB);
    expect(await verifyPassword(hashA, 'Enterprise#Pass2026')).toBe(true);
    expect(await verifyPassword(hashA, 'WrongPass2026!')).toBe(false);
    expect(await verifyPassword(null, 'AnyPassword!')).toBe(false);
  });

  it('encrypts secrets with AES-256-GCM and hashes opaque tokens deterministically', () => {
    const secret = 'JBSWY3DPEHPK3PXP';
    const cipher = encryptSecret(secret, testConfig.SESSION_SECRET);
    expect(cipher).not.toContain(secret);
    expect(decryptSecret(cipher, testConfig.SESSION_SECRET)).toBe(secret);
    expect(() => decryptSecret(`${cipher}tamper`, testConfig.SESSION_SECRET)).toThrow();

    const { rawToken, tokenHash } = generateOpaqueToken(32);
    expect(rawToken).not.toBe(tokenHash);
    expect(hashOpaqueToken(rawToken)).toBe(tokenHash);
    expect(timingSafeEqualHex(tokenHash, hashOpaqueToken(rawToken))).toBe(true);
    expect(timingSafeEqualHex(tokenHash, 'deadbeef')).toBe(false);
    expect(maskEmail('alice.admin@enterprise.io')).toBe('al***@enterprise.io');
  });

  it('signs and verifies JWT access tokens and distinguishes expiry vs tamper', () => {
    const validJwt = signAccessToken(
      { userId: 'u-1', sessionId: 's-1', tokenVersion: 2 },
      testConfig
    );
    const decoded = verifyAccessToken(validJwt, testConfig);
    expect(decoded.sub).toBe('u-1');
    expect(decoded.sid).toBe('s-1');
    expect(decoded.ver).toBe(2);

    const expiredConfig = { ...testConfig, AUTH_ACCESS_TOKEN_TTL_SECONDS: -10 };
    const expiredJwt = signAccessToken(
      { userId: 'u-1', sessionId: 's-1', tokenVersion: 2 },
      expiredConfig
    );
    expect(() => verifyAccessToken(expiredJwt, testConfig)).toThrow(
      expect.objectContaining({ code: ERROR_CODES.TOKEN_EXPIRED, statusCode: 401 })
    );

    expect(() => verifyAccessToken(`${validJwt}broken`, testConfig)).toThrow(
      expect.objectContaining({ code: ERROR_CODES.AUTHENTICATION_REQUIRED, statusCode: 401 })
    );
  });

  it('generates and verifies RFC 6238 TOTP codes and single-use recovery codes', () => {
    const secret = generateTotpSecret(20);
    const uri = buildOtpAuthUri({ secret, email: 'user@erp.local' });
    expect(uri).toContain('otpauth://totp/');
    expect(uri).toContain(`secret=${secret}`);

    const nowMs = Date.UTC(2026, 10, 28, 12, 0, 0);
    const code = generateTotpCode(secret, nowMs);
    expect(code).toMatch(/^\d{6}$/);
    expect(verifyTotpCode(secret, code, { nowMs })).toBe(true);
    expect(verifyTotpCode(secret, code, { nowMs: nowMs + 30000, window: 1 })).toBe(true);
    expect(verifyTotpCode(secret, '000000', { nowMs: nowMs + 600000, window: 0 })).toBe(false);

    const recovery = generateRecoveryCodes(8);
    expect(recovery.plainCodes).toHaveLength(8);
    expect(recovery.hashedCodes).toHaveLength(8);
    expect(recovery.plainCodes[0]).toMatch(/^[A-F0-9]{4}-[A-F0-9]{4}$/);
  });

  it('strips secret database columns via serializers and enforces strong password validation', () => {
    const safeUser = serializeUser({
      id: 'u-1',
      email: 'a@b.com',
      full_name: 'Alice Admin',
      status: 'ACTIVE',
      email_verified_at: new Date(),
      mfa_enabled: false,
      password_hash: '$argon2id$secret',
      token_version: 3,
      failed_login_attempts: 2
    });
    expect(safeUser.password_hash).toBeUndefined();
    expect(safeUser.token_version).toBeUndefined();
    expect(safeUser.failed_login_attempts).toBeUndefined();
    expect(safeUser.emailVerified).toBe(true);

    const safeSession = serializeSession(
      {
        id: 's-1',
        refresh_token_hash: 'secret-hash',
        csrf_token_hash: 'csrf-hash',
        token_family_id: 'fam-1',
        expires_at: new Date(),
        last_activity_at: new Date(),
        created_at: new Date()
      },
      's-1'
    );
    expect(safeSession.refresh_token_hash).toBeUndefined();
    expect(safeSession.csrf_token_hash).toBeUndefined();
    expect(safeSession.isCurrent).toBe(true);

    expect(() =>
      registerAccountSchema.parse({ email: 'a@b.com', password: 'short', fullName: 'Al' })
    ).toThrow();
    expect(() => loginSchema.parse({ email: 'not-email', password: 'x' })).toThrow();
  });
});
