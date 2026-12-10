/**
 * Phase 23 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 23), docs/modules/23-MODULES-SPECIFICATION.md (Sec 13),
 * docs/12-WORKFLOW-APPROVAL-ENGINE.md (Sec 88), audit/PHASE-01-REQUIREMENTS-CATALOGUE.md (REQ-PUR-001), ADR-021.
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
console.log('   RUNNING PHASE 23 PURCHASING & PROCUREMENT CHECKS ');
console.log('====================================================\n');

const requiredFiles = [
  'audit/adr/ADR-021-purchasing-and-procurement.md',
  'database/migrations/0017_init_purchasing_and_procurement.sql',
  'database/migrations/0017_init_purchasing_and_procurement.down.sql',
  'shared/contracts/purchasingSchemas.js',
  'server/src/modules/purchasing/index.js',
  'server/src/modules/purchasing/domain/engine.js',
  'server/src/modules/purchasing/infrastructure/repositories/purchasing.repository.js',
  'server/src/modules/purchasing/application/purchasing.service.js',
  'server/src/modules/purchasing/api/purchasing.routes.js',
  'client/src/services/purchasingService.js',
  'client/src/app/purchasing/page.jsx',
  'client/src/app/purchasing/purchasing.module.css',
  'tests/unit/server/purchasingEngine.test.js',
  'tests/integration/purchasing/purchasingLifecycle.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 17,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql17 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0017_init_purchasing_and_procurement.sql'),
  'utf8'
);
assert(
  (sql17.match(/ALTER TABLE\s+[a-z_]+\s+FORCE ROW LEVEL SECURITY;/g) || []).length === 13,
  'Migration 0017 enforces FORCE ROW LEVEL SECURITY across all 13 purchasing tables'
);
assert(
  sql17.includes('enforce_purchase_event_immutability'),
  'Migration 0017 enforces append-only immutability trigger on purchase_document_events'
);

const shared = require(path.join(repoRoot, 'shared'));
const purchasePerms = [
  'PURCHASE_REQUISITION_VIEW',
  'PURCHASE_REQUISITION_CREATE',
  'PURCHASE_REQUISITION_APPROVE',
  'PURCHASE_ORDER_VIEW',
  'PURCHASE_ORDER_CREATE',
  'PURCHASE_ORDER_MANAGE',
  'PURCHASE_ORDER_APPROVE',
  'PURCHASE_RECEIPT_VIEW',
  'PURCHASE_RECEIPT_POST',
  'PURCHASE_RETURN_VIEW',
  'PURCHASE_RETURN_CREATE',
  'PURCHASE_RETURN_APPROVE',
  'PURCHASE_HANDOFF_VIEW'
];
assert(
  purchasePerms.every(
    (k) => typeof shared.PERMISSIONS[k] === 'string' && shared.PERMISSIONS[k].startsWith('purchase.')
  ),
  'All 13 canonical Phase 23 purchase permissions exported cleanly'
);

const openapiSrc = fs.readFileSync(
  path.join(repoRoot, 'server/src/api/documentation/openapi.js'),
  'utf8'
);
assert(
  openapiSrc.includes("'/purchasing/requisitions'") &&
    openapiSrc.includes("'/purchasing/purchase-orders'") &&
    openapiSrc.includes("'/purchasing/purchase-orders/{id}/receipts'") &&
    openapiSrc.includes("'/purchasing/returns'") &&
    openapiSrc.includes("'/purchasing/ap-handoffs'"),
  'OpenAPI documents Phase 23 purchasing & procurement endpoints cleanly'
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
  routesConfigSrc.includes("path: '/purchasing'") && navConfigSrc.includes("href: '/purchasing'"),
  'Frontend route catalog and navigation register /purchasing workspace cleanly'
);

const policyRes = verifyPolicy(repoRoot);
assert(
  policyRes.passed,
  `Static Policy Check passes (${policyRes.filesScanned} files scanned, modular boundaries respected)`,
  policyRes.violations.join('; ')
);

console.log('\n====================================================');
console.log(`PHASE 23 VERIFICATION SUMMARY: ${passedTests}/${totalTests} passed`);
console.log('====================================================');

if (failedTests > 0) {
  process.exit(1);
}
