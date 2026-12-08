/**
 * Phase 22 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 22), docs/13-DATA-MODEL.md (Sec 12-13 & 38-42),
 * docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md (Sec 22 & 26-27), ADR-020.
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
console.log('   RUNNING PHASE 22 WAREHOUSE MANAGEMENT CHECKS     ');
console.log('====================================================\n');

const requiredFiles = [
  'audit/adr/ADR-020-warehouse-and-location-management.md',
  'database/migrations/0016_init_warehouse_and_location_management.sql',
  'database/migrations/0016_init_warehouse_and_location_management.down.sql',
  'shared/contracts/warehouseSchemas.js',
  'server/src/modules/warehouse/index.js',
  'server/src/modules/warehouse/domain/engine.js',
  'server/src/modules/warehouse/infrastructure/repositories/warehouse.repository.js',
  'server/src/modules/warehouse/application/warehouse.service.js',
  'server/src/modules/warehouse/api/warehouse.routes.js',
  'client/src/services/warehouseService.js',
  'client/src/app/warehouses/page.jsx',
  'client/src/app/warehouses/warehouses.module.css',
  'tests/unit/server/warehouseEngine.test.js',
  'tests/integration/warehouse/warehouseManagement.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 16,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql16 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0016_init_warehouse_and_location_management.sql'),
  'utf8'
);
assert(
  (sql16.match(/ALTER TABLE\s+[a-z_]+\s+FORCE ROW LEVEL SECURITY;/g) || []).length === 11,
  'Migration 0016 enforces FORCE ROW LEVEL SECURITY across all 11 warehouse tables'
);
assert(
  sql16.includes('enforce_warehouse_trace_immutability'),
  'Migration 0016 enforces append-only immutability trigger on warehouse_trace_events'
);

const shared = require(path.join(repoRoot, 'shared'));
const whPerms = [
  'WAREHOUSE_CATALOG_VIEW',
  'WAREHOUSE_CATALOG_MANAGE',
  'WAREHOUSE_BINS_VIEW',
  'WAREHOUSE_BINS_MANAGE',
  'WAREHOUSE_ACCESS_MANAGE',
  'WAREHOUSE_OPERATIONS_EXECUTE',
  'WAREHOUSE_TRANSFERS_MANAGE',
  'WAREHOUSE_TRANSFERS_APPROVE',
  'WAREHOUSE_TRACEABILITY_VIEW',
  'WAREHOUSE_TRACEABILITY_MANAGE'
];
assert(
  whPerms.every(
    (k) => typeof shared.PERMISSIONS[k] === 'string' && shared.PERMISSIONS[k].startsWith('warehouse.')
  ),
  'All 10 canonical Phase 22 warehouse permissions exported cleanly'
);

const openapiSrc = fs.readFileSync(
  path.join(repoRoot, 'server/src/api/documentation/openapi.js'),
  'utf8'
);
assert(
  openapiSrc.includes("'/warehouses'") &&
    openapiSrc.includes("'/warehouses/{id}/bins'") &&
    openapiSrc.includes("'/warehouses/transfers'") &&
    openapiSrc.includes("'/warehouses/traceability'"),
  'OpenAPI documents Phase 22 warehouse endpoints cleanly'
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
  routesConfigSrc.includes("path: '/warehouses'") && navConfigSrc.includes("href: '/warehouses'"),
  'Frontend route catalog and navigation register /warehouses workspace cleanly'
);

const policyCheck = verifyPolicy(repoRoot);
assert(
  policyCheck.passed,
  `Static Policy Check passes (${policyCheck.filesScanned} files scanned)`,
  policyCheck.violations.join('; ')
);

console.log('\n====================================================');
console.log(`PHASE 22 CHECK SUMMARY: ${passedTests}/${totalTests} passed (${failedTests} failed)`);
console.log('====================================================');

if (failedTests > 0) {
  process.exit(1);
}
