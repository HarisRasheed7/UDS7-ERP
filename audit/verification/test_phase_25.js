/**
 * Phase 25 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 25), docs/modules/23-MODULES-SPECIFICATION.md (Sec 10),
 * docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md, ADR-023.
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
console.log('   RUNNING PHASE 25 SALES & FULFILLMENT CHECKS     ');
console.log('====================================================\n');

const requiredFiles = [
  'audit/adr/ADR-023-sales-order-and-fulfillment.md',
  'database/migrations/0019_init_sales_order_and_fulfillment.sql',
  'database/migrations/0019_init_sales_order_and_fulfillment.down.sql',
  'shared/contracts/salesSchemas.js',
  'server/src/modules/sales/index.js',
  'server/src/modules/sales/domain/engine.js',
  'server/src/modules/sales/infrastructure/repositories/sales.repository.js',
  'server/src/modules/sales/application/sales.service.js',
  'server/src/modules/sales/api/sales.routes.js',
  'client/src/services/salesService.js',
  'client/src/app/sales/page.jsx',
  'client/src/app/sales/sales.module.css',
  'tests/unit/server/salesEngine.test.js',
  'tests/integration/sales/salesLifecycle.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 19,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql19 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0019_init_sales_order_and_fulfillment.sql'),
  'utf8'
);
assert(
  (sql19.match(/ALTER TABLE\s+[a-z_]+\s+FORCE ROW LEVEL SECURITY;/g) || []).length === 12,
  'Migration 0019 enforces FORCE ROW LEVEL SECURITY across all 12 sales lifecycle tables'
);
assert(
  sql19.includes('enforce_sales_event_immutability'),
  'Migration 0019 enforces append-only immutability trigger on sales_document_events'
);

const shared = require(path.join(repoRoot, 'shared'));
const salesPerms = [
  'SALES_QUOTATION_VIEW',
  'SALES_QUOTATION_MANAGE',
  'SALES_QUOTATION_CONVERT',
  'SALES_ORDER_VIEW',
  'SALES_ORDER_CREATE',
  'SALES_ORDER_MANAGE',
  'SALES_ORDER_CONFIRM',
  'SALES_ORDER_CANCEL',
  'SALES_PRICE_OVERRIDE',
  'SALES_DISCOUNT_APPLY',
  'SALES_DISCOUNT_APPROVE',
  'SALES_FULFILLMENT_VIEW',
  'SALES_FULFILLMENT_EXECUTE',
  'SALES_RETURN_VIEW',
  'SALES_RETURN_CREATE',
  'SALES_RETURN_APPROVE',
  'SALES_HANDOFF_VIEW',
  'SALES_HANDOFF_MANAGE'
];
assert(
  salesPerms.every(
    (k) => typeof shared.PERMISSIONS[k] === 'string' && shared.PERMISSIONS[k].startsWith('sales.')
  ),
  'All 18 canonical Phase 25 sales permissions exported cleanly'
);

const openapiSrc = fs.readFileSync(
  path.join(repoRoot, 'server/src/api/documentation/openapi.js'),
  'utf8'
);
assert(
  openapiSrc.includes("'/sales/quotations'") &&
    openapiSrc.includes("'/sales/orders'") &&
    openapiSrc.includes("'/sales/orders/{id}/deliveries'") &&
    openapiSrc.includes("'/sales/returns'") &&
    openapiSrc.includes("'/sales/invoicing-handoffs'"),
  'OpenAPI documents Phase 25 sales quotations, orders, deliveries, returns, and AR handoffs cleanly'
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
  routesConfigSrc.includes("path: '/sales'") && navConfigSrc.includes("href: '/sales'"),
  'Frontend route catalog and navigation register /sales workspace cleanly'
);

const policyRes = verifyPolicy(repoRoot);
assert(
  policyRes.passed,
  `Static Policy Check passes (${policyRes.filesScanned} files scanned, modular boundaries respected)`,
  policyRes.violations.join('; ')
);

console.log('\n====================================================');
console.log(`PHASE 25 VERIFICATION SUMMARY: ${passedTests}/${totalTests} passed`);
console.log('====================================================');

if (failedTests > 0) {
  process.exit(1);
}
