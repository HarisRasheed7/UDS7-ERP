'use strict';

const crypto = require('crypto');
const { createApiTestApp, assertErrorContract } = require('../../helpers/apiTestHarness');
const { loadServerConfig } = require('../../../server/src/config/environment');
const { createDbPool, closeDbPool, withTransaction } = require('../../../server/src/database');
const { migrateUp } = require('../../../database/migrator');
const { ERROR_CODES, USER_STATUSES } = require('../../../shared');
const auth = require('../../../server/src/auth');

describe('Phase 07 Live PostgreSQL Authentication & Account Lifecycle', () => {
  let pool;
  const createdUserIds = [];

  beforeAll(async () => {
    const envConfig = loadServerConfig();
    const testConfig = loadServerConfig({
      ...process.env,
      NODE_ENV: 'test',
      DB_POOL_MAX: '8',
      TEST_DATABASE_URL: envConfig.TEST_DATABASE_URL || process.env.TEST_DATABASE_URL
    });
    pool = createDbPool(testConfig);
    await migrateUp(pool);
  });

  afterAll(async () => {
    if (pool && createdUserIds.length > 0) {
      await withTransaction(pool, async (client) => {
        // Delete dependent auth_tokens / user_mfa_methods / user_sessions; auth_security_events is immutable so unlink/skip delete of referenced rows cleanly or leave test trace cleanly:
        await client.query('DELETE FROM auth_tokens WHERE user_id = ANY($1::uuid[])', [
          createdUserIds
        ]);
        await client.query('DELETE FROM user_mfa_methods WHERE user_id = ANY($1::uuid[])', [
          createdUserIds
        ]);
        await client.query('DELETE FROM user_sessions WHERE user_id = ANY($1::uuid[])', [
          createdUserIds
        ]);
      }).catch(() => {});
    }
    await closeDbPool(pool);
  });

  function buildAuthTestApp(overrides = {}) {
    const dispatchedTokens = [];
    const app = createApiTestApp({
      dbPool: pool,
      rateLimit: false,
      configOverrides: {
        AUTH_LOCKOUT_THRESHOLD: '3',
        AUTH_LOCKOUT_DURATION_SECONDS: '120',
        ...overrides
      },
      onAuthTokenIssued(event) {
        dispatchedTokens.push(event);
      }
    });
    return { app, dispatchedTokens };
  }

  it('enforces registration toggle, email verification activation, and single-use token invalidation', async () => {
    const disabledApp = createApiTestApp({
      dbPool: pool,
      rateLimit: false,
      configOverrides: { AUTH_ALLOW_SELF_REGISTRATION: 'false' }
    });
    const blockedReg = await disabledApp.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: {
        email: `blocked_${crypto.randomUUID().slice(0, 8)}@erp.test`,
        password: 'StrongPassword#2026',
        fullName: 'Blocked User'
      }
    });
    assertErrorContract(blockedReg, 403, ERROR_CODES.FORBIDDEN);
    await disabledApp.close();

    const { app, dispatchedTokens } = buildAuthTestApp();
    const email = `verify_${crypto.randomUUID().slice(0, 8)}@erp.test`;
    const password = 'StrongPassword#2026';

    const regRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email, password, fullName: 'Verification User' }
    });
    expect(regRes.statusCode).toBe(201);
    const userId = regRes.json().data.user.id;
    createdUserIds.push(userId);
    expect(regRes.json().data.user.status).toBe(USER_STATUSES.PENDING_VERIFICATION);
    expect(JSON.stringify(regRes.json())).not.toContain('password_hash');

    // Unverified account must not authenticate
    const unverifiedLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email, password }
    });
    assertErrorContract(unverifiedLogin, 403, ERROR_CODES.EMAIL_NOT_VERIFIED);

    const verifyEvent = dispatchedTokens.find((t) => t.type === 'EMAIL_VERIFICATION');
    expect(verifyEvent).toBeTruthy();

    // Verify account succeeds once, fails if replayed
    const verifyRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/verify-email',
      payload: { token: verifyEvent.token }
    });
    expect(verifyRes.statusCode).toBe(200);
    expect(verifyRes.json().data.user.status).toBe(USER_STATUSES.ACTIVE);

    const replayVerify = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/verify-email',
      payload: { token: verifyEvent.token }
    });
    assertErrorContract(replayVerify, 400, ERROR_CODES.INVALID_TOKEN);

    await app.close();
  });

  it('supports invitation onboarding, account states (LOCKED/DISABLED), temporary brute-force lockout, and immutable security telemetry', async () => {
    const { app, dispatchedTokens } = buildAuthTestApp();
    const email = `invite_${crypto.randomUUID().slice(0, 8)}@erp.test`;
    const password = 'InvitedPassword#2026';

    const invite = await auth.createInvitation({
      pool,
      email,
      fullName: 'Invited Controller',
      onAuthTokenIssued: (ev) => dispatchedTokens.push(ev)
    });
    createdUserIds.push(invite.user.id);

    const acceptRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/accept-invite',
      payload: { token: dispatchedTokens[0].token, password }
    });
    expect(acceptRes.statusCode).toBe(200);
    expect(acceptRes.json().data.user.status).toBe(USER_STATUSES.ACTIVE);

    // Log in validly first to acquire active session
    const okLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email, password }
    });
    expect(okLogin.statusCode).toBe(200);
    const activeToken = okLogin.json().data.accessToken;

    // 3 consecutive wrong passwords trigger temporary brute-force lockout
    for (let i = 0; i < 3; i++) {
      const failAttempt = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { email, password: 'WrongPassword#999' }
      });
      assertErrorContract(failAttempt, 401, ERROR_CODES.AUTHENTICATION_REQUIRED);
    }

    const lockedOutRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email, password }
    });
    assertErrorContract(lockedOutRes, 429, ERROR_CODES.ACCOUNT_LOCKED);
    expect(lockedOutRes.headers['retry-after']).toBeTruthy();

    // Disabled/Suspended transition immediately revokes active sessions and blocks auth
    await auth.setAccountStatus({
      pool,
      userId: invite.user.id,
      status: USER_STATUSES.DISABLED,
      reason: 'SECURITY_DISABLE'
    });
    const staleAccessAfterDisable = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${activeToken}` }
    });
    assertErrorContract(staleAccessAfterDisable, 401, ERROR_CODES.AUTHENTICATION_REQUIRED);

    // auth_security_events immutability check (UPDATE blocked by DB trigger)
    await expect(
      pool.query("UPDATE auth_security_events SET outcome = 'SUCCESS' WHERE user_id = $1", [
        invite.user.id
      ])
    ).rejects.toThrow(/IMMUTABLE_RECORD/);

    await app.close();
  });

  it('enforces refresh token rotation, token-family replay revocation, cookie CSRF guard, and session revocation', async () => {
    const { app, dispatchedTokens } = buildAuthTestApp();
    const email = `sess_${crypto.randomUUID().slice(0, 8)}@erp.test`;
    const password = 'SessionPass#2026';

    const reg = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email, password, fullName: 'Session Tester' }
    });
    createdUserIds.push(reg.json().data.user.id);
    await app.inject({
      method: 'POST',
      url: '/api/v1/auth/verify-email',
      payload: { token: dispatchedTokens[0].token }
    });

    // Establish concurrent sessions S1 and S2
    const login1 = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email, password }
    });
    const s1 = login1.json().data;
    expect(login1.cookies.find((c) => c.name === 'erp_access_token').httpOnly).toBe(true);

    const login2 = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email, password }
    });
    const s2 = login2.json().data;

    // Cookie-authenticated mutation WITHOUT X-CSRF-Token must fail with 403 CSRF_VALIDATION_FAILED
    const csrfBlocked = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      cookies: { erp_access_token: s2.accessToken }
    });
    assertErrorContract(csrfBlocked, 403, ERROR_CODES.CSRF_VALIDATION_FAILED);

    // Listing sessions shows 2 active sessions; revoke S2 specifically via cookie + CSRF
    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/sessions',
      headers: { authorization: `Bearer ${s1.accessToken}` }
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().data.sessions).toHaveLength(2);

    const cookieLogoutS2 = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      cookies: { erp_access_token: s2.accessToken },
      headers: { 'x-csrf-token': s2.csrfToken }
    });
    expect(cookieLogoutS2.statusCode).toBe(200);

    // Revoked session access token immediately rejected
    assertErrorContract(
      await app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: { authorization: `Bearer ${s2.accessToken}` }
      }),
      401,
      ERROR_CODES.AUTHENTICATION_REQUIRED
    );

    // Refresh S1: R1 -> R2 succeeds cleanly
    const refresh1 = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: s1.refreshToken }
    });
    expect(refresh1.statusCode).toBe(200);
    const rotated = refresh1.json().data;

    // Replaying OLD refresh token R1 triggers compromise family revocation!
    const replayAttempt = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: s1.refreshToken }
    });
    assertErrorContract(replayAttempt, 401, ERROR_CODES.AUTHENTICATION_REQUIRED);

    // Descendant token R2 is ALSO revoked by family kill!
    const poisonedDescendant = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: rotated.refreshToken }
    });
    assertErrorContract(poisonedDescendant, 401, ERROR_CODES.AUTHENTICATION_REQUIRED);

    await app.close();
  });

  it('prevents account enumeration on password reset, invalidates all sessions on reset/change, and enforces TOTP/recovery MFA', async () => {
    const { app, dispatchedTokens } = buildAuthTestApp();
    const email = `mfa_${crypto.randomUUID().slice(0, 8)}@erp.test`;
    const initialPass = 'InitialPass#2026';
    const resetPass = 'ResetStrong#2026';

    const reg = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email, password: initialPass, fullName: 'MFA Enterprise User' }
    });
    createdUserIds.push(reg.json().data.user.id);
    await app.inject({
      method: 'POST',
      url: '/api/v1/auth/verify-email',
      payload: { token: dispatchedTokens[0].token }
    });

    // Zero account enumeration: unknown email and existing email yield identical response structure/message
    const forgotUnknown = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/password/forgot',
      payload: { email: 'nonexistent@erp.test' }
    });
    const forgotKnown = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/password/forgot',
      payload: { email }
    });
    expect(forgotUnknown.statusCode).toBe(200);
    expect(forgotKnown.statusCode).toBe(200);
    expect(forgotUnknown.json().data.message).toBe(forgotKnown.json().data.message);
    expect(JSON.stringify(forgotKnown.json())).not.toContain('token');

    // Login prior to password reset to verify old sessions get killed on reset
    const preResetLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email, password: initialPass }
    });
    const oldJwt = preResetLogin.json().data.accessToken;

    const resetTokenEvent = dispatchedTokens.find((t) => t.type === 'PASSWORD_RESET');
    const resetRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/password/reset',
      payload: { token: resetTokenEvent.token, newPassword: resetPass }
    });
    expect(resetRes.statusCode).toBe(200);

    // Prior JWT immediately rejected after password reset
    assertErrorContract(
      await app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: { authorization: `Bearer ${oldJwt}` }
      }),
      401,
      ERROR_CODES.AUTHENTICATION_REQUIRED
    );

    // Sign in with new password and enroll MFA
    const postResetLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email, password: resetPass }
    });
    expect(postResetLogin.statusCode).toBe(200);
    const jwtAfterReset = postResetLogin.json().data.accessToken;

    const setupMfa = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/setup',
      headers: { authorization: `Bearer ${jwtAfterReset}` }
    });
    expect(setupMfa.statusCode).toBe(200);
    const totpSecret = setupMfa.json().data.secret;

    const enableMfa = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/enable',
      headers: { authorization: `Bearer ${jwtAfterReset}` },
      payload: { code: auth.generateTotpCode(totpSecret) }
    });
    expect(enableMfa.statusCode).toBe(200);
    expect(enableMfa.json().data.user.mfaEnabled).toBe(true);
    const recoveryCodes = enableMfa.json().data.recoveryCodes;
    expect(recoveryCodes).toHaveLength(8);

    // Login without TOTP returns 202 MFA challenge without session tokens
    const mfaPrompt = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email, password: resetPass }
    });
    expect(mfaPrompt.statusCode).toBe(202);
    expect(mfaPrompt.json().data.mfaRequired).toBe(true);
    expect(mfaPrompt.cookies).toHaveLength(0);

    // Complete MFA challenge using single-use recovery code
    const challengeOk = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/challenge',
      payload: { mfaToken: mfaPrompt.json().data.mfaToken, code: recoveryCodes[0] }
    });
    expect(challengeOk.statusCode).toBe(200);
    const mfaAccessJwt = challengeOk.json().data.accessToken;

    // Reusing consumed recovery code inline fails
    const reusedRecovery = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email, password: resetPass, totpCode: recoveryCodes[0] }
    });
    assertErrorContract(reusedRecovery, 401, ERROR_CODES.AUTHENTICATION_REQUIRED);

    // Step-up MFA disable succeeds only with valid password + valid TOTP/recovery code
    const badDisable = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/disable',
      headers: { authorization: `Bearer ${mfaAccessJwt}` },
      payload: { currentPassword: resetPass, code: '000000' }
    });
    assertErrorContract(badDisable, 401, ERROR_CODES.AUTHENTICATION_REQUIRED);

    const okDisable = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/disable',
      headers: { authorization: `Bearer ${mfaAccessJwt}` },
      payload: { currentPassword: resetPass, code: auth.generateTotpCode(totpSecret) }
    });
    expect(okDisable.statusCode).toBe(200);
    expect(okDisable.json().data.user.mfaEnabled).toBe(false);

    // Authenticated step-up password change rotates sessions & invalidates prior JWT
    const badChange = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/password/change',
      headers: { authorization: `Bearer ${mfaAccessJwt}` },
      payload: { currentPassword: 'WrongCurrent#2026', newPassword: 'FinalStrong#2026' }
    });
    assertErrorContract(badChange, 401, ERROR_CODES.AUTHENTICATION_REQUIRED);

    const samePassChange = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/password/change',
      headers: { authorization: `Bearer ${mfaAccessJwt}` },
      payload: { currentPassword: resetPass, newPassword: resetPass }
    });
    assertErrorContract(samePassChange, 422, ERROR_CODES.BUSINESS_RULE_VIOLATION);

    const okChange = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/password/change',
      headers: { authorization: `Bearer ${mfaAccessJwt}` },
      payload: { currentPassword: resetPass, newPassword: 'FinalStrong#2026' }
    });
    expect(okChange.statusCode).toBe(200);
    expect(okChange.json().data.passwordChanged).toBe(true);

    assertErrorContract(
      await app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: { authorization: `Bearer ${mfaAccessJwt}` }
      }),
      401,
      ERROR_CODES.AUTHENTICATION_REQUIRED
    );

    const meNew = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${okChange.json().data.accessToken}` }
    });
    expect(meNew.statusCode).toBe(200);

    await app.close();
  });
});
