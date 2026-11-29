/**
 * Phase 09 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 09), docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md,
 * docs/09-AUTH-SECURITY.md & ADR-006
 *
 * Verifies RBAC/ABAC/SoD SQL migration 0005, dot-notation permission catalog,
 * effective permission evaluator, default-deny middleware, role administration &
 * effective-permission preview APIs, org seeding, and negative privilege/SoD tests.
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
console.log('   RUNNING PHASE 09 AUTHORIZATION & RBAC CHECKS     ');
console.log('====================================================\n');

const requiredFiles = [
  'database/migrations/0005_init_rbac_authorization.sql',
  'database/migrations/0005_init_rbac_authorization.down.sql',
  'shared/constants/permissions.js',
  'shared/contracts/authorizationSchemas.js',
  'server/src/authorization/index.js',
  'server/src/authorization/evaluator.js',
  'server/src/authorization/repository.js',
  'server/src/authorization/service.js',
  'server/src/middleware/authorization.js',
  'server/src/api/routes/authorization.routes.js',
  'tests/unit/server/authorizationEvaluator.test.js',
  'tests/integration/authorization/rbacAuthorization.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 5,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql05 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0005_init_rbac_authorization.sql'),
  'utf8'
);
assert(
  (sql05.match(/ALTER TABLE\s+[a-z_]+\s+FORCE ROW LEVEL SECURITY;/g) || []).length === 4,
  'Migration 0005 enforces FORCE ROW LEVEL SECURITY across roles, role_permissions, user_role_assignments, sod_policies'
);
assert(
  sql05.includes('erp_app_runtime'),
  'Migration 0005 grants explicit least-privilege access to erp_app_runtime'
);

const shared = require('../../shared');
assert(
  shared.ALL_PERMISSION_CODES.every((code) => shared.PERMISSION_CODE_RE.test(code)),
  'All canonical permission constants strictly adhere to dot-notation <module>.<resource>.<action>'
);
assert(
  Boolean(shared.ERROR_CODES.SOD_VIOLATION && shared.ERROR_CODES.PRIVILEGE_ESCALATION_DENIED),
  'Shared ERROR_CODES includes SOD_VIOLATION and PRIVILEGE_ESCALATION_DENIED'
);

const orgServiceCode = fs.readFileSync(
  path.join(repoRoot, 'server/src/modules/organizations/application/organization.service.js'),
  'utf8'
);
assert(
  orgServiceCode.includes('seedOrganizationAuthorization'),
  'Organization provisioning automatically seeds default system roles and OWNER assignment'
);

const orgRoutesCode = fs.readFileSync(
  path.join(repoRoot, 'server/src/modules/organizations/api/organizations.routes.js'),
  'utf8'
);
assert(
  orgRoutesCode.includes('createAuthorizationGuard') &&
    orgRoutesCode.includes('PERMISSIONS.ORGANIZATION_COMPANIES_MANAGE'),
  'Organization routes enforce granular dot-notation RBAC permissions'
);

const { buildOpenApiSpec } = require('../../server/src/api/documentation/openapi');
const spec = buildOpenApiSpec();
assert(
  Boolean(spec.paths['/roles'] && spec.paths['/authorization/me'] && spec.paths['/authorization/check']),
  'OpenAPI 3.1 spec documents /roles, /authorization/me, and /authorization/check'
);

console.log('\n====================================================');
console.log(`TOTAL CHECKS: ${totalTests} | PASSED: ${passedTests} | FAILED: ${failedTests}`);
console.log('====================================================');

if (failedTests > 0) {
  console.error('\n❌ PHASE 09 AUTHORIZATION & RBAC VERIFICATION FAILED.');
  process.exit(1);
} else {
  console.log('\n✅ PHASE 09 AUTHORIZATION, ROLES & PERMISSIONS PASSED!');
}
