/**
 * Phase 31 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 31), docs/modules/23-MODULES-SPECIFICATION.md (Sec 17 / AP), ADR-029.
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
console.log('   RUNNING PHASE 31 AP & SUPPLIER PAYMENTS CHECKS   ');
console.log('====================================================\n');

const requiredFiles = [
  'audit/adr/ADR-029-accounts-payable-and-supplier-payments.md',
  'database/migrations/0025_init_accounts_payable.sql',
  'database/migrations/0025_init_accounts_payable.down.sql',
  'shared/contracts/apBillSchemas.js',
  'shared/contracts/apPaymentDebitSchemas.js',
  'shared/contracts/apReportingSchemas.js',
  'server/src/modules/ap/index.js',
  'server/src/modules/ap/domain/apBillMatchEngine.js',
  'server/src/modules/ap/domain/apPaymentAllocationEngine.js',
  'server/src/modules/ap/domain/apDebitNoteEngine.js',
  'server/src/modules/ap/domain/apAgingAndReconciliationEngine.js',
  'server/src/modules/ap/infrastructure/repositories/apCommon.repository.js',
  'server/src/modules/ap/infrastructure/repositories/apBillSchedule.repository.js',
  'server/src/modules/ap/infrastructure/repositories/apPayment.repository.js',
  'server/src/modules/ap/infrastructure/repositories/apReportingDebit.repository.js',
  'server/src/modules/ap/application/apBill.service.js',
  'server/src/modules/ap/application/apPayment.service.js',
  'server/src/modules/ap/application/apReportingDebit.service.js',
  'server/src/modules/ap/application/ap.service.js',
  'server/src/modules/ap/api/ap.routes.js',
  'client/src/services/apService.js',
  'client/src/app/payables/page.jsx',
  'client/src/app/payables/BillsMatchTab.jsx',
  'client/src/app/payables/PaymentsSchedulesTab.jsx',
  'client/src/app/payables/AgingReconciliationTab.jsx',
  'client/src/app/payables/payables.module.css',
  'tests/unit/server/apPaymentsEngine.test.js',
  'tests/integration/ap/accountsPayablePayments.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 25,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql25 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0025_init_accounts_payable.sql'),
  'utf8'
);
assert(
  (sql25.match(/ALTER TABLE\s+[a-z_]+\s+FORCE ROW LEVEL SECURITY;/g) || []).length === 11,
  'Migration 0025 enforces FORCE ROW LEVEL SECURITY across all 11 Accounts Payable tables'
);
assert(
  sql25.includes('enforce_ap_posted_bill_immutability') &&
    sql25.includes('enforce_ap_event_immutability'),
  'Migration 0025 enforces PostgreSQL immutability triggers on posted bills and AP audit events'
);

const shared = require(path.join(repoRoot, 'shared'));
const apPerms = [
  'FINANCE_AP_VIEW',
  'FINANCE_AP_BILL_MANAGE',
  'FINANCE_AP_BILL_APPROVE',
  'FINANCE_AP_HOLD_MANAGE',
  'FINANCE_AP_PAYMENT_CREATE',
  'FINANCE_AP_PAYMENT_APPROVE',
  'FINANCE_AP_DEBIT_MANAGE',
  'FINANCE_AP_DEBIT_APPROVE',
  'FINANCE_AP_REVERSE',
  'FINANCE_AP_RECONCILE'
];
assert(
  apPerms.every(
    (k) =>
      typeof shared.PERMISSIONS[k] === 'string' && shared.PERMISSIONS[k].startsWith('finance.ap.')
  ),
  'All 10 Phase 31 finance.ap.* permissions exported cleanly'
);
assert(
  shared.DEFAULT_SOD_POLICIES.some((p) => p.code === 'SOD_AP_BILL_MAKER_CHECKER') &&
    shared.DEFAULT_SOD_POLICIES.some((p) => p.code === 'SOD_AP_PAYMENT_MAKER_CHECKER') &&
    shared.DEFAULT_SOD_POLICIES.some((p) => p.code === 'SOD_AP_DEBIT_MAKER_CHECKER'),
  'All 3 Maker-Checker AP SoD policies registered cleanly'
);

const { buildOpenApiSpec } = require(
  path.join(repoRoot, 'server/src/api/documentation/openapi')
);
const spec = buildOpenApiSpec();
assert(
  Boolean(spec.paths['/ap/bills']) &&
    Boolean(spec.paths['/ap/bills/from-handoff']) &&
    Boolean(spec.paths['/ap/payments/{id}/allocate']) &&
    Boolean(spec.paths['/ap/reconcile']),
  'OpenAPI documents AP bills, handoff 3-way match, payment allocation, and GL reconciliation endpoints'
);

const policyCheck = verifyPolicy(repoRoot);
assert(policyCheck.passed, 'Static policy check (JS-only, No-Tailwind, secrets) passes');

try {
  execFileSync(
    process.execPath,
    [
      path.join(repoRoot, 'node_modules/vitest/vitest.mjs'),
      'run',
      'tests/unit/server/apPaymentsEngine.test.js'
    ],
    { cwd: repoRoot, stdio: 'pipe' }
  );
  assert(true, 'Phase 31 Vitest AP unit test suite passes cleanly');
} catch (err) {
  assert(false, 'Phase 31 Vitest AP unit test suite passes cleanly', err.message);
}

console.log('\n====================================================');
console.log(`PHASE 31 SUMMARY: ${passedTests}/${totalTests} checks passed, ${failedTests} failed.`);
console.log('====================================================');

if (failedTests > 0) {
  process.exit(1);
}
