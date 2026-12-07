/**
 * Phase 19 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 19), docs/03-ARCHITECTURE.md (Sec 19), docs/04-TECH-STACK.md (Sec 22),
 * docs/10-MULTI-TENANCY.md (Sec 39, 71-73, 117, 138, 140), docs/14-API-SPECIFICATION.md (Sec 76-77),
 * docs/21-DEPLOYMENT-DEVOPS.md (Sec 73 & 129-130), docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md (Sec 144-148),
 * ADR-017.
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
console.log('   RUNNING PHASE 19 BACKGROUND JOBS CHECKS          ');
console.log('====================================================\n');

const requiredFiles = [
  'audit/adr/ADR-017-background-jobs-and-reliable-async-work.md',
  'database/migrations/0013_init_background_jobs.sql',
  'database/migrations/0013_init_background_jobs.down.sql',
  'shared/contracts/jobSchemas.js',
  'server/src/modules/jobs/index.js',
  'server/src/modules/jobs/domain/engine.js',
  'server/src/modules/jobs/domain/registry.js',
  'server/src/modules/jobs/infrastructure/queue/queueAdapter.js',
  'server/src/modules/jobs/infrastructure/repositories/job.repository.js',
  'server/src/modules/jobs/application/job.service.js',
  'server/src/modules/jobs/api/job.routes.js',
  'client/src/services/jobService.js',
  'client/src/app/jobs/page.jsx',
  'client/src/app/jobs/jobs.module.css',
  'tests/unit/server/backgroundJobsEngine.test.js',
  'tests/integration/jobs/backgroundJobsEngine.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 13,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql13 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0013_init_background_jobs.sql'),
  'utf8'
);
assert(
  (sql13.match(/ALTER TABLE\s+[a-z_]+\s+FORCE ROW LEVEL SECURITY;/g) || []).length === 5,
  'Migration 0013 enforces FORCE ROW LEVEL SECURITY across all 5 background jobs tables'
);
assert(
  sql13.includes('CREATE UNIQUE INDEX idx_bg_jobs_idempotency') &&
    sql13.includes('CREATE TRIGGER trg_background_job_effects_immutable'),
  'Migration 0013 enforces job idempotency uniqueness and append-only business effect immutability'
);

const shared = require(path.join(repoRoot, 'shared'));
const jobPerms = [
  'JOBS_QUEUE_VIEW',
  'JOBS_QUEUE_ENQUEUE',
  'JOBS_SCHEDULES_MANAGE',
  'JOBS_WORKER_EXECUTE',
  'JOBS_DEADLETTER_MANAGE'
];
assert(
  jobPerms.every(
    (k) => typeof shared.PERMISSIONS[k] === 'string' && shared.PERMISSIONS[k].startsWith('jobs.')
  ),
  'Canonical Phase 19 background job dot-notation permissions exported cleanly'
);

const engineSrc = fs
  .readFileSync(path.join(repoRoot, 'server/src/modules/jobs/domain/engine.js'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
assert(
  !/\beval\s*\(|\bnew\s+Function\b/.test(engineSrc),
  'Scheduler and cron evaluator executes safely without eval() or Function() calls'
);

const openapiSrc = fs.readFileSync(
  path.join(repoRoot, 'server/src/api/documentation/openapi.js'),
  'utf8'
);
assert(
  openapiSrc.includes("'/jobs'") &&
    openapiSrc.includes("'/jobs/{id}'") &&
    openapiSrc.includes("'/jobs/dead-letters'") &&
    openapiSrc.includes("'/job-schedules'"),
  'OpenAPI specification documents Phase 19 job enqueue, status, schedule, and dead-letter endpoints'
);

const routesSrc = fs.readFileSync(path.join(repoRoot, 'client/src/config/routes.config.js'), 'utf8');
const navSrc = fs.readFileSync(path.join(repoRoot, 'client/src/config/navigation.config.js'), 'utf8');
assert(
  routesSrc.includes("'/jobs'") && navSrc.includes("'/jobs'"),
  'Background Jobs Console (/jobs) registered cleanly in routes and sidebar navigation'
);

const policy = verifyPolicy(repoRoot);
assert(
  policy.passed,
  `Codebase policy check passes (${policy.filesScanned} files clean, 0 TypeScript/Tailwind/boundary leaks)`,
  policy.violations.join('; ')
);

console.log('\n====================================================');
console.log(`Phase 19 Verification Summary: ${passedTests}/${totalTests} passed, ${failedTests} failed`);
console.log('====================================================');

if (failedTests > 0) {
  process.exit(1);
}
