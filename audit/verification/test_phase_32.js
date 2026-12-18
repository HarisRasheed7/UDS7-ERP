/**
 * Phase 32 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 32), docs/modules/23-MODULES-SPECIFICATION.md (Sec 18 / Cash & Banking), ADR-030.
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
console.log('  RUNNING PHASE 32 CASH, BANKING & INSTRUMENTS CHECK');
console.log('====================================================\n');

const requiredFiles = [
  'audit/adr/ADR-030-cash-banking-and-payment-instruments.md',
  'database/migrations/0026_init_cash_and_banking.sql',
  'database/migrations/0026_init_cash_and_banking.down.sql',
  'shared/contracts/bankingAccountSchemas.js',
  'shared/contracts/bankingTransactionSchemas.js',
  'shared/contracts/bankingReconciliationSchemas.js',
  'server/src/modules/banking/index.js',
  'server/src/modules/banking/domain/bankAccountAndInstrumentEngine.js',
  'server/src/modules/banking/domain/bankTransactionAndTransferEngine.js',
  'server/src/modules/banking/domain/bankReconciliationEngine.js',
  'server/src/modules/banking/infrastructure/repositories/bankingCommon.repository.js',
  'server/src/modules/banking/infrastructure/repositories/bankAccountInstrument.repository.js',
  'server/src/modules/banking/infrastructure/repositories/bankTransactionTransfer.repository.js',
  'server/src/modules/banking/infrastructure/repositories/bankStatementReconciliation.repository.js',
  'server/src/modules/banking/application/bankingSupport.js',
  'server/src/modules/banking/application/bankAccountInstrument.service.js',
  'server/src/modules/banking/application/bankTransactionTransfer.service.js',
  'server/src/modules/banking/application/bankReconciliation.service.js',
  'server/src/modules/banking/application/banking.service.js',
  'server/src/modules/banking/api/banking.routes.js',
  'client/src/services/bankingService.js',
  'client/src/app/banking/page.jsx',
  'client/src/app/banking/AccountsInstrumentsTab.jsx',
  'client/src/app/banking/TransactionsTransfersTab.jsx',
  'client/src/app/banking/ReconciliationProviderTab.jsx',
  'client/src/app/banking/banking.module.css',
  'tests/unit/server/bankingTreasuryEngine.test.js',
  'tests/integration/banking/cashAndBanking.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 26,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql26 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0026_init_cash_and_banking.sql'),
  'utf8'
);
assert(
  (sql26.match(/ALTER TABLE\s+[a-z_]+\s+FORCE ROW LEVEL SECURITY;/g) || []).length === 11,
  'Migration 0026 enforces FORCE ROW LEVEL SECURITY across all 11 Cash & Banking tables'
);
assert(
  sql26.includes('enforce_bank_tx_immutability') &&
    sql26.includes('enforce_bank_recon_immutability') &&
    sql26.includes('enforce_bank_event_immutability'),
  'Migration 0026 enforces PostgreSQL immutability triggers on posted transactions, reconciliations, and audit events'
);

const shared = require(path.join(repoRoot, 'shared'));
const bankPerms = [
  'FINANCE_BANKING_VIEW',
  'FINANCE_BANKING_ACCOUNT_MANAGE',
  'FINANCE_BANKING_TX_CREATE',
  'FINANCE_BANKING_TX_POST',
  'FINANCE_BANKING_TRANSFER_APPROVE',
  'FINANCE_BANKING_INSTRUMENT_MANAGE',
  'FINANCE_BANKING_PROVIDER_INGEST',
  'FINANCE_BANKING_RECONCILE',
  'FINANCE_BANKING_REVERSE'
];
assert(
  bankPerms.every(
    (k) =>
      typeof shared.PERMISSIONS[k] === 'string' &&
      shared.PERMISSIONS[k].startsWith('finance.banking.')
  ),
  'All 9 Phase 32 finance.banking.* permissions exported cleanly'
);
assert(
  shared.DEFAULT_SOD_POLICIES.some((p) => p.code === 'SOD_BANKING_TX_MAKER_CHECKER') &&
    shared.DEFAULT_SOD_POLICIES.some((p) => p.code === 'SOD_BANKING_TRANSFER_MAKER_CHECKER'),
  'Both Maker-Checker Banking SoD policies registered cleanly'
);

const { buildOpenApiSpec } = require(
  path.join(repoRoot, 'server/src/api/documentation/openapi')
);
const spec = buildOpenApiSpec();
assert(
  Boolean(spec.paths['/banking/accounts']) &&
    Boolean(spec.paths['/banking/transactions']) &&
    Boolean(spec.paths['/banking/provider-events']) &&
    Boolean(spec.paths['/banking/reconciliations']) &&
    Boolean(spec.paths['/banking/cash-position']),
  'OpenAPI documents Cash/Bank accounts, transactions, provider events, reconciliations, and cash-position endpoints'
);

const policyCheck = verifyPolicy(repoRoot);
assert(policyCheck.passed, 'Static policy check (JS-only, No-Tailwind, secrets) passes');

try {
  execFileSync(
    process.execPath,
    [
      path.join(repoRoot, 'node_modules/vitest/vitest.mjs'),
      'run',
      'tests/unit/server/bankingTreasuryEngine.test.js'
    ],
    { cwd: repoRoot, stdio: 'pipe' }
  );
  assert(true, 'Phase 32 Vitest Cash & Banking unit test suite passes cleanly');
} catch (err) {
  assert(false, 'Phase 32 Vitest Cash & Banking unit test suite passes cleanly', err.message);
}

console.log('\n====================================================');
console.log(`PHASE 32 SUMMARY: ${passedTests}/${totalTests} checks passed, ${failedTests} failed.`);
console.log('====================================================');

if (failedTests > 0) {
  process.exit(1);
}
