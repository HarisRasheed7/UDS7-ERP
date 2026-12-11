/**
 * Phase 26 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 26), docs/modules/23-MODULES-SPECIFICATION.md (Sec 11),
 * docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md, ADR-024.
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
console.log('   RUNNING PHASE 26 POINT OF SALE (POS) CHECKS     ');
console.log('====================================================\n');

const requiredFiles = [
  'audit/adr/ADR-024-point-of-sale-core.md',
  'database/migrations/0020_init_pos_core.sql',
  'database/migrations/0020_init_pos_core.down.sql',
  'shared/contracts/posSchemas.js',
  'server/src/modules/pos/index.js',
  'server/src/modules/pos/domain/engine.js',
  'server/src/modules/pos/infrastructure/repositories/pos.repository.js',
  'server/src/modules/pos/application/pos.service.js',
  'server/src/modules/pos/api/pos.routes.js',
  'client/src/services/posService.js',
  'client/src/lib/posOfflineQueue.js',
  'client/src/app/pos/page.jsx',
  'client/src/app/pos/pos.module.css',
  'tests/unit/server/posEngine.test.js',
  'tests/integration/pos/posCore.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 20,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql20 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0020_init_pos_core.sql'),
  'utf8'
);
assert(
  (sql20.match(/ALTER TABLE\s+[a-z_]+\s+FORCE ROW LEVEL SECURITY;/g) || []).length === 12,
  'Migration 0020 enforces FORCE ROW LEVEL SECURITY across all 12 POS tables'
);
assert(
  sql20.includes('enforce_pos_event_immutability'),
  'Migration 0020 enforces append-only immutability trigger on pos_audit_events'
);

const shared = require(path.join(repoRoot, 'shared'));
const posPerms = [
  'POS_REGISTER_VIEW',
  'POS_REGISTER_MANAGE',
  'POS_SESSION_VIEW',
  'POS_SESSION_OPEN',
  'POS_SESSION_CLOSE',
  'POS_SESSION_RECONCILE',
  'POS_SALE_VIEW',
  'POS_SALE_CREATE',
  'POS_SALE_DISCOUNT',
  'POS_SALE_PRICE_OVERRIDE',
  'POS_SALE_TAX_EXEMPT',
  'POS_SALE_VOID',
  'POS_SALE_REFUND',
  'POS_CASH_MOVEMENT_MANAGE'
];
assert(
  posPerms.every(
    (k) => typeof shared.PERMISSIONS[k] === 'string' && shared.PERMISSIONS[k].startsWith('pos.')
  ),
  'All 14 canonical Phase 26 pos.* permissions exported cleanly'
);

const openapiSrc = fs.readFileSync(
  path.join(repoRoot, 'server/src/api/documentation/openapi.js'),
  'utf8'
);
assert(
  openapiSrc.includes("'/pos/registers'") &&
    openapiSrc.includes("'/pos/sessions'") &&
    openapiSrc.includes("'/pos/transactions/checkout'") &&
    openapiSrc.includes("'/pos/transactions/offline-sync'") &&
    openapiSrc.includes("'/pos/transactions/{id}/void'") &&
    openapiSrc.includes("'/pos/transactions/{id}/refund'"),
  'OpenAPI documents Phase 26 POS registers, sessions, checkout, offline sync, voids, and refunds cleanly'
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
  routesConfigSrc.includes("path: '/pos'") && navConfigSrc.includes("href: '/pos'"),
  'Frontend route catalog and navigation register /pos workspace cleanly'
);

const policyRes = verifyPolicy(repoRoot);
assert(
  policyRes.passed,
  `Static Policy Check passes (${policyRes.filesScanned} files scanned, modular boundaries respected)`,
  policyRes.violations.join('; ')
);

console.log('\n====================================================');
console.log(`PHASE 26 VERIFICATION SUMMARY: ${passedTests}/${totalTests} passed`);
console.log('====================================================');

if (failedTests > 0) {
  process.exit(1);
}
