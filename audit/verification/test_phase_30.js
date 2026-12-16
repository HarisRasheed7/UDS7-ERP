/**
 * Phase 30 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 30), docs/modules/23-MODULES-SPECIFICATION.md (Sec 16), ADR-028.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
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
console.log('   RUNNING PHASE 30 AR & COLLECTIONS GATE CHECKS    ');
console.log('====================================================\n');

const requiredFiles = [
  'audit/adr/ADR-028-accounts-receivable-and-collections.md',
  'database/migrations/0024_init_accounts_receivable.sql',
  'database/migrations/0024_init_accounts_receivable.down.sql',
  'shared/contracts/arInvoiceSchemas.js',
  'shared/contracts/arReceiptCreditSchemas.js',
  'shared/contracts/arCollectionsSchemas.js',
  'server/src/modules/ar/index.js',
  'server/src/modules/ar/domain/arInvoiceEngine.js',
  'server/src/modules/ar/domain/arReceiptAllocationEngine.js',
  'server/src/modules/ar/domain/arCreditWriteOffEngine.js',
  'server/src/modules/ar/domain/arAgingAndReconciliationEngine.js',
  'server/src/modules/ar/infrastructure/repositories/arCommon.repository.js',
  'server/src/modules/ar/infrastructure/repositories/arInvoice.repository.js',
  'server/src/modules/ar/infrastructure/repositories/arReceipt.repository.js',
  'server/src/modules/ar/infrastructure/repositories/arCollections.repository.js',
  'server/src/modules/ar/application/ar.service.js',
  'server/src/modules/ar/api/ar.routes.js',
  'client/src/services/arService.js',
  'client/src/app/receivables/page.jsx',
  'client/src/app/receivables/InvoicesCreditsTab.jsx',
  'client/src/app/receivables/ReceiptsAllocationsTab.jsx',
  'client/src/app/receivables/CollectionsAgingTab.jsx',
  'client/src/app/receivables/receivables.module.css',
  'tests/unit/server/arCollectionsEngine.test.js',
  'tests/integration/ar/accountsReceivableCollections.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 24,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql24 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0024_init_accounts_receivable.sql'),
  'utf8'
);
assert(
  (sql24.match(/ALTER TABLE\s+[a-z_]+\s+FORCE ROW LEVEL SECURITY;/g) || []).length === 11,
  'Migration 0024 enforces FORCE ROW LEVEL SECURITY across all 11 Accounts Receivable tables'
);
assert(
  sql24.includes('enforce_ar_posted_invoice_immutability') &&
    sql24.includes('enforce_ar_event_immutability'),
  'Migration 0024 enforces PostgreSQL immutability triggers on posted invoices and AR audit events'
);

const shared = require(path.join(repoRoot, 'shared'));
const arPerms = [
  'FINANCE_AR_VIEW',
  'FINANCE_AR_INVOICE_MANAGE',
  'FINANCE_AR_RECEIPT_POST',
  'FINANCE_AR_CREDIT_MANAGE',
  'FINANCE_AR_CREDIT_APPROVE',
  'FINANCE_AR_REVERSE',
  'FINANCE_AR_COLLECTIONS_MANAGE',
  'FINANCE_AR_RECONCILE'
];
assert(
  arPerms.every(
    (k) =>
      typeof shared.PERMISSIONS[k] === 'string' && shared.PERMISSIONS[k].startsWith('finance.ar.')
  ),
  'All Phase 30 finance.ar.* permissions exported cleanly'
);
assert(
  shared.DEFAULT_SOD_POLICIES.some((p) => p.code === 'SOD_AR_CREDIT_WRITEOFF_MAKER_CHECKER'),
  'Maker-Checker AR credit/write-off SoD policy registered cleanly'
);

const { buildOpenApiSpec } = require(
  path.join(repoRoot, 'server/src/api/documentation/openapi')
);
const spec = buildOpenApiSpec();
assert(
  Boolean(spec.paths['/ar/invoices']) &&
    Boolean(spec.paths['/ar/receipts/{id}/allocate']) &&
    Boolean(spec.paths['/ar/reconcile']),
  'OpenAPI documents AR invoicing, partial payment allocation, and GL reconciliation endpoints'
);

const policyCheck = verifyPolicy(repoRoot);
assert(policyCheck.passed, 'Static policy check (JS-only, No-Tailwind, secrets) passes');

try {
  execFileSync(
    process.execPath,
    [
      path.join(repoRoot, 'node_modules/vitest/vitest.mjs'),
      'run',
      'tests/unit/server/arCollectionsEngine.test.js'
    ],
    { cwd: repoRoot, stdio: 'pipe' }
  );
  assert(true, 'Phase 30 Vitest AR unit test suite passes cleanly');
} catch (err) {
  assert(false, 'Phase 30 Vitest AR unit test suite passes cleanly', err.message);
}

console.log('\n====================================================');
console.log(`PHASE 30 SUMMARY: ${passedTests}/${totalTests} checks passed, ${failedTests} failed.`);
console.log('====================================================');

if (failedTests > 0) {
  process.exit(1);
}
