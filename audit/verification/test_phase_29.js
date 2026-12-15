/**
 * Phase 29 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 29), docs/modules/23-MODULES-SPECIFICATION.md (Sec 15), ADR-027.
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
console.log('   RUNNING PHASE 29 ACCOUNTING CORE & GL CHECKS     ');
console.log('====================================================\n');

const requiredFiles = [
  'audit/adr/ADR-027-accounting-core-and-general-ledger.md',
  'database/migrations/0023_init_accounting_gl.sql',
  'database/migrations/0023_init_accounting_gl.down.sql',
  'shared/contracts/accountingCoaPeriodSchemas.js',
  'shared/contracts/accountingJournalSchemas.js',
  'server/src/modules/accounting/index.js',
  'server/src/modules/accounting/domain/coaAndPeriodEngine.js',
  'server/src/modules/accounting/domain/currencyAndPostingRuleEngine.js',
  'server/src/modules/accounting/domain/doubleEntryJournalEngine.js',
  'server/src/modules/accounting/domain/ledgerTrialBalanceEngine.js',
  'server/src/modules/accounting/infrastructure/repositories/coaPeriodRate.repository.js',
  'server/src/modules/accounting/infrastructure/repositories/journalLedger.repository.js',
  'server/src/modules/accounting/application/accounting.service.js',
  'server/src/modules/accounting/api/accounting.routes.js',
  'client/src/services/accountingService.js',
  'client/src/app/accounting/page.jsx',
  'client/src/app/accounting/CoaPeriodsTab.jsx',
  'client/src/app/accounting/JournalsLedgerTab.jsx',
  'client/src/app/accounting/accounting.module.css',
  'tests/unit/server/accountingGlEngine.test.js',
  'tests/integration/accounting/accountingGlCore.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 23,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql23 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0023_init_accounting_gl.sql'),
  'utf8'
);
assert(
  (sql23.match(/ALTER TABLE\s+[a-z_]+\s+FORCE ROW LEVEL SECURITY;/g) || []).length === 9,
  'Migration 0023 enforces FORCE ROW LEVEL SECURITY across all 9 Accounting GL tables'
);
assert(
  sql23.includes('enforce_gl_posted_journal_immutability') &&
    sql23.includes('enforce_gl_ledger_immutability'),
  'Migration 0023 enforces PostgreSQL immutability triggers on posted journals and ledger postings'
);

const shared = require(path.join(repoRoot, 'shared'));
const acctPerms = [
  'FINANCE_COA_VIEW',
  'FINANCE_COA_MANAGE',
  'FINANCE_PERIOD_MANAGE',
  'FINANCE_LEDGER_VIEW',
  'FINANCE_JOURNAL_CREATE',
  'FINANCE_JOURNAL_APPROVE',
  'FINANCE_JOURNAL_POST',
  'FINANCE_JOURNAL_REVERSE'
];
assert(
  acctPerms.every(
    (k) => typeof shared.PERMISSIONS[k] === 'string' && shared.PERMISSIONS[k].startsWith('finance.')
  ),
  'All Phase 29 finance.* permissions exported cleanly'
);
assert(
  shared.DEFAULT_SOD_POLICIES.some((p) => p.code === 'SOD_JOURNAL_MAKER_CHECKER'),
  'Maker-Checker journal SoD policy registered cleanly'
);

const { buildOpenApiSpec } = require(
  path.join(repoRoot, 'server/src/api/documentation/openapi')
);
const spec = buildOpenApiSpec();
assert(
  Boolean(spec.paths['/accounting/accounts']) &&
    Boolean(spec.paths['/accounting/journals/{id}/post']) &&
    Boolean(spec.paths['/accounting/trial-balance']),
  'OpenAPI documents COA, double-entry posting, and Trial Balance endpoints'
);

const policyCheck = verifyPolicy(repoRoot);
assert(policyCheck.passed, 'Static policy check (JS-only, No-Tailwind, secrets) passes');

try {
  execFileSync(
    process.execPath,
    [
      path.join(repoRoot, 'node_modules/vitest/vitest.mjs'),
      'run',
      'tests/unit/server/accountingGlEngine.test.js'
    ],
    { cwd: repoRoot, stdio: 'pipe' }
  );
  assert(true, 'Phase 29 Vitest GL unit test suite passes cleanly');
} catch (err) {
  assert(false, 'Phase 29 Vitest GL unit test suite passes cleanly', err.message);
}

console.log('\n====================================================');
console.log(`PHASE 29 SUMMARY: ${passedTests}/${totalTests} checks passed, ${failedTests} failed.`);
console.log('====================================================');

if (failedTests > 0) {
  process.exit(1);
}
