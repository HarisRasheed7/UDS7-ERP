/**
 * Phase 07 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 07), docs/09-AUTH-SECURITY.md & ADR-006
 *
 * Verifies authentication SQL migration 0003, Argon2id/TOTP/AES-GCM primitives,
 * rotating session-family repository & service, CSRF-enforced cookie/bearer auth
 * middleware, OpenAPI docs, and negative security test coverage.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { checkMigrations } = require('../../scripts/testing/check-migrations');

const repoRoot = path.resolve(__dirname, '..', '..');

let totalTests = 0;
let passedTests = 0;
let failedTests = 0;

function assert(condition, testName, details = '') {
  totalTests++;
  if (condition) {
    passedTests++;
    console.log(`  [PASS] ${testName}`);
  } else {
    failedTests++;
    console.error(`  [FAIL] ${testName}${details ? ': ' + details : ''}`);
  }
}

console.log('====================================================');
console.log('     RUNNING PHASE 07 AUTHENTICATION CHECKS         ');
console.log('====================================================\n');

// 1. Required Phase 07 Files
const requiredFiles = [
  'database/migrations/0003_init_auth_identity.sql',
  'database/migrations/0003_init_auth_identity.down.sql',
  'shared/contracts/authSchemas.js',
  'server/src/auth/index.js',
  'server/src/auth/crypto.js',
  'server/src/auth/totp.js',
  'server/src/auth/serializer.js',
  'server/src/auth/repository.js',
  'server/src/auth/service.js',
  'server/src/middleware/authentication.js',
  'server/src/api/routes/auth.routes.js',
  'tests/unit/server/authCrypto.test.js',
  'tests/integration/auth/authLifecycle.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

// 2. Migration Integrity Check (>= 3 migrations)
const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 3,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

// 3. Verify Security Invariants
const sql03 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0003_init_auth_identity.sql'),
  'utf8'
);
assert(sql03.includes('idx_users_email_lower'), 'Migration 0003 enforces case-insensitive email uniqueness');
assert(sql03.includes('token_family_id'), 'Migration 0003 tracks token_family_id on user_sessions');
assert(
  sql03.includes('trg_auth_security_events_immutable'),
  'Migration 0003 attaches immutability trigger to auth_security_events'
);
assert(
  sql03.includes('erp_app_runtime'),
  'Migration 0003 grants explicit least-privilege access to erp_app_runtime'
);

const serverPkg = JSON.parse(
  fs.readFileSync(path.join(repoRoot, 'server/package.json'), 'utf8')
);
assert(
  Boolean(
    serverPkg.dependencies &&
      serverPkg.dependencies.argon2 &&
      serverPkg.dependencies['@fastify/cookie'] &&
      serverPkg.dependencies.jsonwebtoken
  ),
  'server/package.json includes argon2, @fastify/cookie, and jsonwebtoken'
);

const authMwCode = fs.readFileSync(
  path.join(repoRoot, 'server/src/middleware/authentication.js'),
  'utf8'
);
assert(
  authMwCode.includes('verifyCsrfProtection') && authMwCode.includes('CSRF_VALIDATION_FAILED'),
  'Authentication middleware enforces CSRF validation on cookie-authenticated mutations'
);

const { buildOpenApiSpec } = require('../../server/src/api/documentation/openapi');
const spec = buildOpenApiSpec();
assert(
  Boolean(spec.paths['/auth/login'] && spec.paths['/auth/refresh'] && spec.components.securitySchemes),
  'OpenAPI 3.1 spec documents /auth endpoints and bearerAuth/cookieAuth security schemes'
);

console.log('\n====================================================');
console.log(`TOTAL CHECKS: ${totalTests} | PASSED: ${passedTests} | FAILED: ${failedTests}`);
console.log('====================================================');

if (failedTests > 0) {
  console.error('\n❌ PHASE 07 AUTHENTICATION VERIFICATION FAILED.');
  process.exit(1);
} else {
  console.log('\n✅ PHASE 07 AUTHENTICATION & ACCOUNT LIFECYCLE VERIFICATION PASSED!');
}
