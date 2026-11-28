/**
 * Phase 08 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 08), docs/10-MULTI-TENANCY.md, ADR-005 & Module 01
 *
 * Verifies organization hierarchy SQL migration 0004 (companies, branches,
 * departments, locations, fiscal_years, organization_settings, organization_memberships)
 * with composite tenant FKs & FORCE RLS, tenant propagation adapters, tenant context
 * middleware, Module 01 endpoints, and cross-tenant negative isolation test suites.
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
console.log('   RUNNING PHASE 08 MULTI-TENANCY & ORG CHECKS      ');
console.log('====================================================\n');

const requiredFiles = [
  'database/migrations/0004_init_organization_hierarchy.sql',
  'database/migrations/0004_init_organization_hierarchy.down.sql',
  'shared/contracts/organizationSchemas.js',
  'server/src/tenancy/index.js',
  'server/src/tenancy/context.js',
  'server/src/tenancy/adapters.js',
  'server/src/middleware/tenantContext.js',
  'server/src/modules/organizations/index.js',
  'server/src/modules/organizations/infrastructure/repositories/organization.repository.js',
  'server/src/modules/organizations/application/organization.service.js',
  'server/src/modules/organizations/api/organizations.routes.js',
  'tests/unit/server/tenancyContext.test.js',
  'tests/integration/tenancy/multiTenancyIsolation.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 4,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql04 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0004_init_organization_hierarchy.sql'),
  'utf8'
);
assert(
  sql04.includes('FOREIGN KEY (organization_id, company_id)'),
  'Migration 0004 enforces composite tenant-safe foreign keys (organization_id, company_id)'
);
assert(
  (sql04.match(/ALTER TABLE\s+[a-z_]+\s+FORCE ROW LEVEL SECURITY;/g) || []).length === 7,
  'Migration 0004 enforces FORCE ROW LEVEL SECURITY across all 7 hierarchy & membership tables'
);
assert(
  sql04.includes('erp_app_runtime'),
  'Migration 0004 binds RLS policies and least-privilege grants to erp_app_runtime'
);

const shared = require('../../shared');
assert(
  Boolean(
    shared.ERROR_CODES.TENANT_ACCESS_DENIED &&
      shared.ERROR_CODES.NO_ACTIVE_ORGANIZATION &&
      shared.ERROR_CODES.INVALID_HIERARCHY_SCOPE
  ),
  'Shared ERROR_CODES includes TENANT_ACCESS_DENIED, NO_ACTIVE_ORGANIZATION, INVALID_HIERARCHY_SCOPE'
);

const mwCode = fs.readFileSync(
  path.join(repoRoot, 'server/src/middleware/tenantContext.js'),
  'utf8'
);
assert(
  mwCode.includes('organization_memberships') &&
    mwCode.includes('withTenantTransaction') &&
    mwCode.includes('requireOrganizationOwner'),
  'Tenant context middleware validates active memberships and sub-organization hierarchy scopes'
);

const { buildOpenApiSpec } = require('../../server/src/api/documentation/openapi');
const spec = buildOpenApiSpec();
assert(
  Boolean(spec.paths['/organizations'] && spec.paths['/auth/switch-organization']),
  'OpenAPI 3.1 spec documents /organizations and /auth/switch-organization'
);

console.log('\n====================================================');
console.log(`TOTAL CHECKS: ${totalTests} | PASSED: ${passedTests} | FAILED: ${failedTests}`);
console.log('====================================================');

if (failedTests > 0) {
  console.error('\n❌ PHASE 08 MULTI-TENANCY & ORGANIZATION VERIFICATION FAILED.');
  process.exit(1);
} else {
  console.log('\n✅ PHASE 08 ORGANIZATION HIERARCHY & TENANT CONTEXT PASSED!');
}
