/**
 * Phase 21 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 21), docs/13-DATA-MODEL.md (Sec 34-41),
 * docs/14-API-SPECIFICATION.md (Sec 85 & 2500-2730), ADR-019.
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
console.log('   RUNNING PHASE 21 INVENTORY ENGINE CHECKS         ');
console.log('====================================================\n');

const requiredFiles = [
  'audit/adr/ADR-019-inventory-transaction-engine.md',
  'database/migrations/0015_init_inventory_transaction_engine.sql',
  'database/migrations/0015_init_inventory_transaction_engine.down.sql',
  'shared/contracts/inventorySchemas.js',
  'server/src/modules/inventory/index.js',
  'server/src/modules/inventory/domain/engine.js',
  'server/src/modules/inventory/infrastructure/repositories/inventory.repository.js',
  'server/src/modules/inventory/application/inventory.service.js',
  'server/src/modules/inventory/api/inventory.routes.js',
  'client/src/services/inventoryService.js',
  'client/src/app/inventory/page.jsx',
  'client/src/app/inventory/inventory.module.css',
  'tests/unit/server/inventoryTransactionEngine.test.js',
  'tests/integration/inventory/inventoryTransactionEngine.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 15,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql15 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0015_init_inventory_transaction_engine.sql'),
  'utf8'
);
assert(
  (sql15.match(/ALTER TABLE\s+[a-z_]+\s+FORCE ROW LEVEL SECURITY;/g) || []).length === 10,
  'Migration 0015 enforces FORCE ROW LEVEL SECURITY across all 10 inventory tables'
);
assert(
  sql15.includes('enforce_inventory_movement_immutability') &&
    sql15.includes('enforce_inventory_balance_guard'),
  'Migration 0015 enforces immutable movement triggers and balance tamper protection triggers'
);

const shared = require(path.join(repoRoot, 'shared'));
const invPerms = [
  'INVENTORY_STOCK_VIEW',
  'INVENTORY_STOCK_ADJUST',
  'INVENTORY_ADJUSTMENT_APPROVE',
  'INVENTORY_TRANSACTIONS_RECEIVE',
  'INVENTORY_TRANSACTIONS_ISSUE',
  'INVENTORY_TRANSACTIONS_TRANSFER',
  'INVENTORY_TRANSACTIONS_REVERSE',
  'INVENTORY_RESERVATIONS_MANAGE',
  'INVENTORY_POLICIES_MANAGE',
  'INVENTORY_RECONCILE_EXECUTE'
];
assert(
  invPerms.every(
    (k) => typeof shared.PERMISSIONS[k] === 'string' && shared.PERMISSIONS[k].startsWith('inventory.')
  ),
  'All 10 canonical Phase 21 inventory permissions exported cleanly'
);

const openapiSrc = fs.readFileSync(
  path.join(repoRoot, 'server/src/api/documentation/openapi.js'),
  'utf8'
);
assert(
  openapiSrc.includes("'/inventory/balances'") &&
    openapiSrc.includes("'/inventory/transactions/receipt'") &&
    openapiSrc.includes("'/inventory/transactions/transfer'") &&
    openapiSrc.includes("'/inventory/reservations'") &&
    openapiSrc.includes("'/inventory/reconcile'"),
  'OpenAPI documents Phase 21 inventory endpoints cleanly'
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
  routesConfigSrc.includes("path: '/inventory'") && navConfigSrc.includes("href: '/inventory'"),
  'Frontend route catalog and navigation register /inventory workspace cleanly'
);

const policyCheck = verifyPolicy(repoRoot);
assert(
  policyCheck.passed,
  `Static Policy Check passes (${policyCheck.filesScanned} files scanned)`,
  policyCheck.violations.join('; ')
);

console.log('\n====================================================');
console.log(`PHASE 21 CHECK SUMMARY: ${passedTests}/${totalTests} passed (${failedTests} failed)`);
console.log('====================================================');

if (failedTests > 0) {
  process.exit(1);
}
