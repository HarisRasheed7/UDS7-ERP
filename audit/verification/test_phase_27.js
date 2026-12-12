/**
 * Phase 27 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 27), docs/modules/23-MODULES-SPECIFICATION.md (Sec 11),
 * docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md, ADR-025.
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
console.log('   RUNNING PHASE 27 POS HARDWARE & OPS CHECKS       ');
console.log('====================================================\n');

const requiredFiles = [
  'audit/adr/ADR-025-pos-hardware-and-operational-extensions.md',
  'database/migrations/0021_init_pos_hardware_extensions.sql',
  'database/migrations/0021_init_pos_hardware_extensions.down.sql',
  'shared/contracts/posHardwareSchemas.js',
  'server/src/modules/pos/domain/hardwareEngine.js',
  'server/src/modules/pos/infrastructure/repositories/posHardware.repository.js',
  'server/src/modules/pos/application/posHardware.service.js',
  'server/src/modules/pos/api/posHardware.routes.js',
  'client/src/services/posHardwareService.js',
  'client/src/app/pos/PosHardwarePanel.jsx',
  'client/src/app/pos/page.jsx',
  'client/src/app/pos/pos.module.css',
  'tests/unit/server/posHardwareEngine.test.js',
  'tests/integration/pos/posHardware.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 21,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql21 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0021_init_pos_hardware_extensions.sql'),
  'utf8'
);
assert(
  (sql21.match(/ALTER TABLE\s+[a-z_]+\s+FORCE ROW LEVEL SECURITY;/g) || []).length === 7,
  'Migration 0021 enforces FORCE ROW LEVEL SECURITY across all 7 hardware & store EOD tables'
);
assert(
  sql21.includes('enforce_pos_hw_diag_immutability'),
  'Migration 0021 enforces append-only immutability trigger on pos_hardware_diagnostic_logs'
);

const shared = require(path.join(repoRoot, 'shared'));
const hwPerms = [
  'POS_HARDWARE_VIEW',
  'POS_HARDWARE_MANAGE',
  'POS_HARDWARE_TEST',
  'POS_PRINT_EXECUTE',
  'POS_TERMINAL_PAYMENT_EXECUTE',
  'POS_STORE_OPS_RECONCILE'
];
assert(
  hwPerms.every(
    (k) => typeof shared.PERMISSIONS[k] === 'string' && shared.PERMISSIONS[k].startsWith('pos.')
  ),
  'All 6 canonical Phase 27 pos.* permissions exported cleanly'
);
assert(
  shared.DEFAULT_SOD_POLICIES.some((p) => p.code === 'SOD_POS_STORE_EOD_RECONCILE'),
  'Store EOD Maker-Checker SoD policy registered cleanly'
);

const hwDomain = require(path.join(repoRoot, 'server/src/modules/pos/domain/hardwareEngine'));
const parsedScan = hwDomain.parseScannedBarcode('#2200123015009', { barcodePrefixStrip: '#' });
assert(
  parsedScan.symbology === 'EAN13_VARIABLE_WEIGHT' && parsedScan.embeddedWeight === '1.5000',
  'Barcode wedge parser strips configured prefix and extracts variable weight cleanly'
);

const printerFallback = hwDomain.evaluatePrinterDriverDispatch({
  device: { device_code: 'PRT-1', status: 'ONLINE', simulator_mode: 'PAPER_OUT' },
  profile: { printer_fallback_mode: 'BROWSER_PRINT', max_print_retries: 3 }
});
assert(
  !printerFallback.ok && printerFallback.status === 'FALLBACK_BROWSER',
  'Printer PAPER_OUT failure routes cleanly to BROWSER_PRINT fallback without losing sale'
);

const { buildOpenApiSpec } = require(
  path.join(repoRoot, 'server/src/api/documentation/openapi')
);
const spec = buildOpenApiSpec();
assert(
  Boolean(spec.paths['/pos/hardware/devices']) &&
    Boolean(spec.paths['/pos/hardware/print-jobs']) &&
    Boolean(spec.paths['/pos/store-closes']),
  'OpenAPI specification documents Phase 27 hardware, print spooler, and store EOD endpoints cleanly'
);

const policyCheck = verifyPolicy(repoRoot);
assert(policyCheck.passed, 'Static policy check (JS-only, No-Tailwind, secrets) passes');

try {
  execFileSync(
    process.execPath,
    [path.join(repoRoot, 'node_modules/vitest/vitest.mjs'), 'run', 'tests/unit/server/posHardwareEngine.test.js'],
    { cwd: repoRoot, stdio: 'pipe' }
  );
  assert(true, 'Phase 27 Vitest unit test suite passes cleanly');
} catch (err) {
  assert(false, 'Phase 27 Vitest unit test suite passes cleanly', err.message);
}

console.log('\n====================================================');
console.log(`PHASE 27 SUMMARY: ${passedTests}/${totalTests} checks passed, ${failedTests} failed.`);
console.log('====================================================');

if (failedTests > 0) {
  process.exit(1);
}
