/**
 * Phase 28 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 28), docs/modules/23-MODULES-SPECIFICATION.md (Sec 12),
 * docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md (Sec 109), ADR-026.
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
console.log('   RUNNING PHASE 28 CRM LIFECYCLE VERIFICATION      ');
console.log('====================================================\n');

const requiredFiles = [
  'audit/adr/ADR-026-customer-relationship-management.md',
  'database/migrations/0022_init_crm.sql',
  'database/migrations/0022_init_crm.down.sql',
  'shared/contracts/crmLeadContactSchemas.js',
  'shared/contracts/crmOpportunityActivitySchemas.js',
  'server/src/modules/crm/index.js',
  'server/src/modules/crm/domain/duplicateMatcher.js',
  'server/src/modules/crm/domain/pipelineEngine.js',
  'server/src/modules/crm/domain/consentEngine.js',
  'server/src/modules/crm/domain/activityEngine.js',
  'server/src/modules/crm/infrastructure/repositories/leadContact.repository.js',
  'server/src/modules/crm/infrastructure/repositories/opportunity.repository.js',
  'server/src/modules/crm/infrastructure/repositories/activitySegment.repository.js',
  'server/src/modules/crm/application/crm.service.js',
  'server/src/modules/crm/api/crm.routes.js',
  'client/src/services/crmService.js',
  'client/src/app/crm/page.jsx',
  'client/src/app/crm/LeadsContactsTab.jsx',
  'client/src/app/crm/OpportunitiesActivitiesTab.jsx',
  'client/src/app/crm/crm.module.css',
  'tests/unit/server/crmEngine.test.js',
  'tests/integration/crm/crmLifecycle.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 22,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql22 = fs.readFileSync(path.join(repoRoot, 'database/migrations/0022_init_crm.sql'), 'utf8');
assert(
  (sql22.match(/ALTER TABLE\s+[a-z_]+\s+FORCE ROW LEVEL SECURITY;/g) || []).length === 8,
  'Migration 0022 enforces FORCE ROW LEVEL SECURITY across all 8 CRM tables'
);
assert(
  sql22.includes('enforce_crm_event_immutability'),
  'Migration 0022 enforces append-only immutability trigger on crm_audit_events'
);

const shared = require(path.join(repoRoot, 'shared'));
const crmPerms = [
  'CRM_LEAD_VIEW',
  'CRM_LEAD_MANAGE',
  'CRM_LEAD_CONVERT',
  'CRM_CONTACT_VIEW',
  'CRM_CONTACT_MANAGE',
  'CRM_OPPORTUNITY_VIEW',
  'CRM_OPPORTUNITY_MANAGE',
  'CRM_OPPORTUNITY_ASSIGN',
  'CRM_OPPORTUNITY_HANDOFF',
  'CRM_ACTIVITY_MANAGE',
  'CRM_SEGMENT_MANAGE',
  'CRM_PRIVACY_OVERRIDE'
];
assert(
  crmPerms.every(
    (k) => typeof shared.PERMISSIONS[k] === 'string' && shared.PERMISSIONS[k].startsWith('crm.')
  ),
  'All 12 canonical Phase 28 crm.* permissions exported cleanly'
);

const { buildOpenApiSpec } = require(
  path.join(repoRoot, 'server/src/api/documentation/openapi')
);
const spec = buildOpenApiSpec();
assert(
  Boolean(spec.paths['/crm/leads']) &&
    Boolean(spec.paths['/crm/opportunities/{id}/assign']) &&
    Boolean(spec.paths['/crm/opportunities/{id}/convert-to-quote']),
  'OpenAPI documents CRM leads, ownership transfer, and quotation handoff endpoints'
);

const policyCheck = verifyPolicy(repoRoot);
assert(policyCheck.passed, 'Static policy check (JS-only, No-Tailwind, secrets) passes');

try {
  execFileSync(
    process.execPath,
    [path.join(repoRoot, 'node_modules/vitest/vitest.mjs'), 'run', 'tests/unit/server/crmEngine.test.js'],
    { cwd: repoRoot, stdio: 'pipe' }
  );
  assert(true, 'Phase 28 Vitest CRM unit test suite passes cleanly');
} catch (err) {
  assert(false, 'Phase 28 Vitest CRM unit test suite passes cleanly', err.message);
}

console.log('\n====================================================');
console.log(`PHASE 28 SUMMARY: ${passedTests}/${totalTests} checks passed, ${failedTests} failed.`);
console.log('====================================================');

if (failedTests > 0) {
  process.exit(1);
}
