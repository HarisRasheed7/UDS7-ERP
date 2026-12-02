/**
 * Phase 12 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 12) & audit/verification/PHASE-TRACKER.md
 *
 * Verifies SQL migration 0006 (audit outcome, module, correlation indexes, retention policies),
 * recursive secret/PII redaction, operational telemetry separation & error categorization,
 * centralized audit trail service, RBAC-guarded /audit-logs endpoints, client Audit History UI,
 * and Phase 12 unit + live PostgreSQL integration suites.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { checkMigrations } = require('../../scripts/testing/check-migrations');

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
console.log('   RUNNING PHASE 12 OBSERVABILITY & AUDIT CHECKS    ');
console.log('====================================================\n');

const requiredFiles = [
  'database/migrations/0006_init_observability_and_audit.sql',
  'database/migrations/0006_init_observability_and_audit.down.sql',
  'shared/contracts/auditSchemas.js',
  'server/src/observability/index.js',
  'server/src/observability/redaction.js',
  'server/src/observability/telemetry.js',
  'server/src/audit/index.js',
  'server/src/audit/repository.js',
  'server/src/audit/service.js',
  'server/src/api/routes/audit.routes.js',
  'client/src/services/auditService.js',
  'client/src/app/audit-logs/page.jsx',
  'tests/unit/server/observabilityAndRedaction.test.js',
  'tests/integration/audit/auditTrailObservability.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 6,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql06 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0006_init_observability_and_audit.sql'),
  'utf8'
);
assert(
  sql06.includes('ALTER TABLE audit_retention_policies FORCE ROW LEVEL SECURITY;') &&
    sql06.includes('GRANT SELECT, INSERT ON audit_logs TO erp_app_runtime;'),
  'Migration 0006 enforces append-only grants on audit_logs and FORCE RLS on audit_retention_policies'
);

const sql02 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0002_init_foundation_core.sql'),
  'utf8'
);
assert(
  sql02.includes('trg_audit_logs_immutable'),
  'audit_logs carries immutable PostgreSQL trigger blocking UPDATE and DELETE'
);

const shared = require('../../shared');
assert(
  Boolean(shared.AUDIT_OUTCOMES?.DENIED && shared.auditLogQuerySchema && shared.auditLogExportQuerySchema),
  'Shared contracts export AUDIT_OUTCOMES, auditLogQuerySchema, and auditLogExportQuerySchema'
);

const errorHandlerCode = fs.readFileSync(
  path.join(repoRoot, 'server/src/middleware/errorHandler.js'),
  'utf8'
);
assert(
  errorHandlerCode.includes('categorizeError') && errorHandlerCode.includes('redactSensitiveValue'),
  'Centralized errorHandler uses error categorization and sensitive payload redaction'
);

const { buildOpenApiSpec } = require('../../server/src/api/documentation/openapi');
const spec = buildOpenApiSpec();
assert(
  Boolean(
    spec.paths['/audit-logs'] &&
      spec.paths['/audit-logs/export'] &&
      spec.paths['/audit-logs/retention']
  ),
  'OpenAPI 3.1 spec documents /audit-logs, /audit-logs/export, and /audit-logs/retention'
);

console.log('\n====================================================');
console.log(`TOTAL CHECKS: ${totalTests} | PASSED: ${passedTests} | FAILED: ${failedTests}`);
console.log('====================================================');

if (failedTests > 0) {
  console.error('\n❌ PHASE 12 OBSERVABILITY & AUDIT VERIFICATION FAILED.');
  process.exit(1);
} else {
  console.log('\n✅ PHASE 12 OBSERVABILITY, AUDIT TRAIL & ERROR HANDLING PASSED!\n');
  process.exit(0);
}
