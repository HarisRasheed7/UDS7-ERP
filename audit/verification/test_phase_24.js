/**
 * Phase 24 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 24), docs/modules/23-MODULES-SPECIFICATION.md (Sec 14),
 * docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md, ADR-022.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { checkMigrations } = require('../../scripts/testing/check-migrations');
const { verifyPolicy } = require('../../scripts/testing/verify-policy');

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
console.log('   RUNNING PHASE 24 SUPPLIER MANAGEMENT CHECKS      ');
console.log('====================================================\n');

const requiredFiles = [
  'audit/adr/ADR-022-supplier-management.md',
  'database/migrations/0018_init_supplier_management.sql',
  'database/migrations/0018_init_supplier_management.down.sql',
  'shared/contracts/supplierSchemas.js',
  'server/src/modules/suppliers/index.js',
  'server/src/modules/suppliers/domain/engine.js',
  'server/src/modules/suppliers/infrastructure/repositories/suppliers.repository.js',
  'server/src/modules/suppliers/application/suppliers.service.js',
  'server/src/modules/suppliers/api/suppliers.routes.js',
  'client/src/services/supplierService.js',
  'client/src/app/suppliers/page.jsx',
  'client/src/app/suppliers/suppliers.module.css',
  'tests/unit/server/supplierManagementEngine.test.js',
  'tests/integration/suppliers/supplierGovernance.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 18,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql18 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0018_init_supplier_management.sql'),
  'utf8'
);
assert(
  (sql18.match(/ALTER TABLE\s+[a-z_]+\s+FORCE ROW LEVEL SECURITY;/g) || []).length === 5,
  'Migration 0018 enforces FORCE ROW LEVEL SECURITY across all 5 supplier extension tables'
);
assert(
  sql18.includes('enforce_supplier_event_immutability'),
  'Migration 0018 enforces append-only immutability trigger on supplier_change_events'
);

const shared = require(path.join(repoRoot, 'shared'));
const supplierPerms = [
  'SUPPLIERS_PROFILE_VIEW',
  'SUPPLIERS_PROFILE_CREATE',
  'SUPPLIERS_PROFILE_EDIT',
  'SUPPLIERS_PROFILE_ARCHIVE',
  'SUPPLIERS_PROFILE_IMPORT',
  'SUPPLIERS_PROFILE_APPROVE',
  'SUPPLIERS_FINANCIAL_VIEW',
  'SUPPLIERS_FINANCIAL_MANAGE',
  'SUPPLIERS_PERFORMANCE_VIEW',
  'SUPPLIERS_PERFORMANCE_MANAGE',
  'SUPPLIERS_CATALOG_MANAGE',
  'SUPPLIERS_DOCUMENTS_MANAGE'
];
assert(
  supplierPerms.every(
    (k) => typeof shared.PERMISSIONS[k] === 'string' && shared.PERMISSIONS[k].startsWith('suppliers.')
  ),
  'All 12 canonical Phase 13/24 supplier permissions exported cleanly'
);

const openapiSrc = fs.readFileSync(
  path.join(repoRoot, 'server/src/api/documentation/openapi.js'),
  'utf8'
);
assert(
  openapiSrc.includes("'/suppliers'") &&
    openapiSrc.includes("'/suppliers/{id}/governance'") &&
    openapiSrc.includes("'/suppliers/{id}/performance'"),
  'OpenAPI documents Phase 24 supplier management endpoints cleanly'
);

const routesConfigSrc = fs.readFileSync(
  path.join(repoRoot, 'client/src/config/routes.config.js'),
  'utf8'
);
const navConfigSrc = fs.readFileSync(
  path.join(repoRoot, 'client/src/config/navigation.config.js'),
  'utf8'
);
assert(
  routesConfigSrc.includes("path: '/suppliers'") && navConfigSrc.includes("href: '/suppliers'"),
  'Frontend route catalog and navigation register /suppliers workspace cleanly'
);

const policyRes = verifyPolicy(repoRoot);
assert(
  policyRes.passed,
  `Static Policy Check passes (${policyRes.filesScanned} files scanned, modular boundaries respected)`,
  policyRes.violations.join('; ')
);

console.log('\n====================================================');
console.log(`PHASE 24 VERIFICATION SUMMARY: ${passedTests}/${totalTests} passed`);
console.log('====================================================');

if (failedTests > 0) {
  process.exit(1);
}
