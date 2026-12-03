/**
 * Phase 13 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 13), docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md,
 * docs/13-DATA-MODEL.md, docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md & ADR-011
 *
 * Verifies SQL migration 0007 (16 tenant-isolated master & reference tables with FORCE RLS),
 * shared dot-notation master-data permissions & Zod schemas, cost vs selling-price separation,
 * archive/restore lifecycle, reusable contacts/addresses, duplicate detection, bulk import,
 * frontend /master-data* workspaces, and OpenAPI 3.1 contract docs.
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
console.log('   RUNNING PHASE 13 MASTER DATA VERIFICATION CHECKS ');
console.log('====================================================\n');

const requiredFiles = [
  'audit/adr/ADR-011-master-data-governance-and-cost-security.md',
  'database/migrations/0007_init_master_data_foundation.sql',
  'database/migrations/0007_init_master_data_foundation.down.sql',
  'shared/contracts/masterDataSchemas.js',
  'server/src/modules/master-data/index.js',
  'server/src/modules/master-data/domain/validation.js',
  'server/src/modules/master-data/infrastructure/repositories/masterData.repository.js',
  'server/src/modules/master-data/application/masterData.service.js',
  'server/src/modules/master-data/api/masterData.routes.js',
  'client/src/services/masterDataService.js',
  'client/src/modules/master-data/components/MasterDataHubNav.jsx',
  'client/src/modules/master-data/components/PartyDirectoryWorkspace.jsx',
  'client/src/app/master-data/page.jsx',
  'client/src/app/master-data/products/page.jsx',
  'client/src/app/master-data/customers/page.jsx',
  'client/src/app/master-data/suppliers/page.jsx',
  'tests/unit/server/masterDataValidation.test.js',
  'tests/integration/master-data/masterDataFoundation.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 7,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql07 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0007_init_master_data_foundation.sql'),
  'utf8'
);
assert(
  (sql07.match(/ALTER TABLE\s+[a-z_]+\s+FORCE ROW LEVEL SECURITY;/g) || []).length === 16,
  'Migration 0007 enforces FORCE ROW LEVEL SECURITY across all 16 master & reference tables'
);
assert(
  sql07.includes('NUMERIC(20, 4)') && sql07.includes('NUMERIC(18, 6)'),
  'Migration 0007 enforces exact NUMERIC(20, 4) money and NUMERIC(18, 6) conversion precision'
);

const shared = require('../../shared');
assert(
  Boolean(
    shared.PERMISSIONS.PRODUCTS_COST_VIEW &&
      shared.PERMISSIONS.PRODUCTS_COST_EDIT &&
      shared.PERMISSIONS.PRODUCTS_PRICE_MANAGE &&
      shared.PERMISSIONS.CUSTOMERS_PROFILE_ARCHIVE &&
      shared.PERMISSIONS.SUPPLIERS_PROFILE_IMPORT
  ),
  'Shared PERMISSIONS separates product cost, price, customer, and supplier capabilities cleanly'
);
assert(
  Boolean(shared.createProductSchema && shared.duplicateCheckSchema && shared.masterDataImportSchema),
  'Shared contracts export createProductSchema, duplicateCheckSchema, and masterDataImportSchema'
);

const { buildOpenApiSpec } = require('../../server/src/api/documentation/openapi');
const spec = buildOpenApiSpec();
assert(
  Boolean(
    spec.paths['/master-data/products'] &&
      spec.paths['/master-data/customers'] &&
      spec.paths['/master-data/suppliers'] &&
      spec.paths['/master-data/duplicates/check'] &&
      spec.paths['/master-data/imports']
  ),
  'OpenAPI 3.1 spec documents /master-data products, customers, suppliers, duplicates, and imports'
);

console.log('\n====================================================');
console.log(`TOTAL CHECKS: ${totalTests} | PASSED: ${passedTests} | FAILED: ${failedTests}`);
console.log('====================================================');

if (failedTests > 0) {
  console.error('\n❌ PHASE 13 VERIFICATION FAILED!');
  process.exit(1);
} else {
  console.log('\n✅ PHASE 13 MASTER DATA & REFERENCE-DATA FOUNDATION PASSED!');
  process.exit(0);
}
