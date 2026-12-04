/**
 * Phase 15 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 15), docs/11-CUSTOMIZATION-ENGINE.md,
 * docs/13-DATA-MODEL.md (Sec 23 & 109-112), docs/modules/23-MODULES-SPECIFICATION.md (Sec 48-49 & 64-68),
 * docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md, docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md & ADR-013.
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
console.log('   RUNNING PHASE 15 CONFIGURATION REGISTRY CHECKS   ');
console.log('====================================================\n');

const requiredFiles = [
  'audit/adr/ADR-013-configuration-registry-and-module-dependencies.md',
  'database/migrations/0009_init_configuration_and_modules.sql',
  'database/migrations/0009_init_configuration_and_modules.down.sql',
  'shared/contracts/configurationSchemas.js',
  'server/src/modules/configuration/index.js',
  'server/src/modules/configuration/domain/engine.js',
  'server/src/modules/configuration/infrastructure/repositories/configuration.repository.js',
  'server/src/modules/configuration/application/configuration.service.js',
  'server/src/modules/configuration/api/configuration.routes.js',
  'client/src/services/configurationService.js',
  'client/src/app/configuration/page.jsx',
  'client/src/app/configuration/configuration.module.css',
  'tests/unit/server/configurationEngine.test.js',
  'tests/integration/configuration/configurationRegistry.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 9,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql09 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0009_init_configuration_and_modules.sql'),
  'utf8'
);
assert(
  (sql09.match(/ALTER TABLE\s+[a-z_]+\s+FORCE ROW LEVEL SECURITY;/g) || []).length === 7,
  'Migration 0009 enforces FORCE ROW LEVEL SECURITY across all 7 tenant configuration tables'
);
assert(
  sql09.includes("'security.rbac.fail_closed'") &&
    sql09.includes("'security.audit.immutable_logs'"),
  'Migration 0009 seeds security-critical non-bypassable configuration invariants'
);

const shared = require('../../shared');
assert(
  shared.PERMISSIONS.SYSTEM_SETTINGS_VIEW === 'system.settings.view' &&
    shared.PERMISSIONS.SYSTEM_SETTINGS_EDIT === 'system.settings.edit' &&
    shared.PERMISSIONS.SYSTEM_SETTINGS_ROLLBACK === 'system.settings.rollback' &&
    shared.PERMISSIONS.SYSTEM_MODULES_MANAGE === 'system.modules.manage' &&
    shared.PERMISSIONS.SYSTEM_FEATURES_MANAGE === 'system.features.manage' &&
    shared.PERMISSIONS.SYSTEM_NUMBERING_MANAGE === 'system.numbering.manage',
  'Canonical Phase 15 configuration dot-notation permissions exported cleanly'
);

const openapiText = fs.readFileSync(
  path.join(repoRoot, 'server/src/api/documentation/openapi.js'),
  'utf8'
);
assert(
  openapiText.includes('/configuration/inspect') &&
    openapiText.includes('/configuration/entries/{id}/rollback') &&
    openapiText.includes('/configuration/modules/{moduleKey}') &&
    openapiText.includes('/configuration/numbering/allocate'),
  'OpenAPI specification documents Phase 15 inspector, rollback, module DAG, flags, and numbering APIs'
);

const policyCheck = verifyPolicy(repoRoot);
assert(
  policyCheck.passed,
  `Codebase policy check passes (${policyCheck.filesScanned} files clean, 0 TypeScript/Tailwind/console leaks)`,
  policyCheck.violations.join('; ')
);

console.log('\n====================================================');
console.log(`Phase 15 Verification Summary: ${passedTests}/${totalTests} passed, ${failedTests} failed`);
console.log('====================================================');

if (failedTests > 0) {
  process.exit(1);
}
