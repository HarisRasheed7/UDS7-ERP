/**
 * Phase 17 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 17), docs/12-WORKFLOW-APPROVAL-ENGINE.md,
 * docs/13-DATA-MODEL.md (Sec 81), docs/modules/23-MODULES-SPECIFICATION.md (Sec 41 & 58),
 * docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md, docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md (Sec 35) & ADR-015.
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
console.log('   RUNNING PHASE 17 WORKFLOW ENGINE CHECKS          ');
console.log('====================================================\n');

const requiredFiles = [
  'audit/adr/ADR-015-workflow-and-approval-engine-foundation.md',
  'database/migrations/0011_init_workflow_and_approvals.sql',
  'database/migrations/0011_init_workflow_and_approvals.down.sql',
  'shared/contracts/workflowSchemas.js',
  'server/src/modules/workflow/index.js',
  'server/src/modules/workflow/domain/conditionEngine.js',
  'server/src/modules/workflow/domain/engine.js',
  'server/src/modules/workflow/infrastructure/repositories/workflow.repository.js',
  'server/src/modules/workflow/application/workflow.service.js',
  'server/src/modules/workflow/api/workflow.routes.js',
  'client/src/services/workflowService.js',
  'client/src/app/workflows/page.jsx',
  'client/src/app/workflows/workflows.module.css',
  'tests/unit/server/workflowEngine.test.js',
  'tests/integration/workflow/workflowEngine.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 11,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql11 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0011_init_workflow_and_approvals.sql'),
  'utf8'
);
assert(
  (sql11.match(/ALTER TABLE\s+[a-z_]+\s+FORCE ROW LEVEL SECURITY;/g) || []).length === 8,
  'Migration 0011 enforces FORCE ROW LEVEL SECURITY across all 8 workflow and approval tables'
);
assert(
  sql11.includes('GRANT SELECT, INSERT ON workflow_history_events TO erp_app_runtime;') &&
    !sql11.includes('GRANT SELECT, INSERT, UPDATE ON workflow_history_events'),
  'Migration 0011 enforces append-only immutability on workflow_history_events'
);

const shared = require('../../shared');
assert(
  shared.PERMISSIONS.WORKFLOW_DEFINITIONS_VIEW === 'workflow.definitions.view' &&
    shared.PERMISSIONS.WORKFLOW_DEFINITIONS_MANAGE === 'workflow.definitions.manage' &&
    shared.PERMISSIONS.WORKFLOW_DEFINITIONS_PUBLISH === 'workflow.definitions.publish' &&
    shared.PERMISSIONS.WORKFLOW_INSTANCES_START === 'workflow.instances.start' &&
    shared.PERMISSIONS.WORKFLOW_APPROVALS_DECIDE === 'workflow.approvals.decide' &&
    shared.PERMISSIONS.WORKFLOW_APPROVALS_DELEGATE === 'workflow.approvals.delegate' &&
    shared.PERMISSIONS.WORKFLOW_APPROVALS_OVERRIDE === 'workflow.approvals.override',
  'Canonical Phase 17 workflow & approval dot-notation permissions exported cleanly'
);

const condSrc = fs.readFileSync(
  path.join(repoRoot, 'server/src/modules/workflow/domain/conditionEngine.js'),
  'utf8'
);
assert(
  !/\beval\s*\(/.test(condSrc) && !/\bnew\s+Function\s*\(/.test(condSrc),
  'Workflow condition engine executes declaratively with zero eval() or Function() calls'
);

const openapiSrc = fs.readFileSync(
  path.join(repoRoot, 'server/src/api/documentation/openapi.js'),
  'utf8'
);
assert(
  openapiSrc.includes("'/workflows/definitions'") &&
    openapiSrc.includes("'/workflows/instances'") &&
    openapiSrc.includes("'/workflows/approvals/{id}/decide'") &&
    openapiSrc.includes("'/workflows/gate/verify'"),
  'OpenAPI specification documents Phase 17 workflow definitions, instances, approvals, and action gate endpoints'
);

const wfPageSrc = fs.readFileSync(
  path.join(repoRoot, 'client/src/app/workflows/page.jsx'),
  'utf8'
);
assert(
  wfPageSrc.includes('decideApproval') &&
    wfPageSrc.includes('getInstanceDetail') &&
    wfPageSrc.includes('processEscalations'),
  'Workflow & Approvals UI exposes approval inbox decisions, timeline drawer, and escalation triggers'
);

const policy = verifyPolicy(repoRoot);
assert(
  policy.passed,
  `Codebase policy check passes (${policy.filesScanned} files clean, 0 TypeScript/Tailwind/boundary leaks)`,
  policy.violations.join('; ')
);

console.log('\n====================================================');
console.log(`Phase 17 Verification Summary: ${passedTests}/${totalTests} passed, ${failedTests} failed`);
console.log('====================================================');

if (failedTests > 0) {
  process.exit(1);
}
