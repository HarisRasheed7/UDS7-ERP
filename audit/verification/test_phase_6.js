/**
 * Phase 06 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 06), docs/14-API-SPECIFICATION.md & docs/development/06-api-rules.md
 *
 * Verifies API foundation contracts, standardized envelopes, error codes/mapping,
 * Zod request validation & mass-assignment stripping, query/sort/cursor helpers,
 * rate limiting, body limits, OpenAPI documentation, and integration-test harness.
 */

'use strict';

const fs = require('fs');
const path = require('path');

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
console.log('       RUNNING PHASE 06 API FOUNDATION CHECKS       ');
console.log('====================================================\n');

// 1. Required Phase 06 Files
const requiredFiles = [
  'shared/contracts/apiContracts.js',
  'server/src/utils/errors.js',
  'server/src/utils/query.js',
  'server/src/utils/concurrency.js',
  'server/src/api/responses/envelope.js',
  'server/src/api/documentation/openapi.js',
  'server/src/api/documentation/API-CONVENTIONS.md',
  'server/src/api/routes/contracts.routes.js',
  'server/src/api/routes/health.routes.js',
  'server/src/middleware/index.js',
  'server/src/middleware/requestContext.js',
  'server/src/middleware/validation.js',
  'server/src/middleware/errorHandler.js',
  'server/src/middleware/rateLimit.js',
  'server/src/middleware/idempotency.js',
  'tests/helpers/apiTestHarness.js',
  'tests/unit/shared/apiContracts.test.js',
  'tests/api/contracts.test.js',
  'tests/integration/database/apiFoundation.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

// 2. Verify Shared Contract Exports
const shared = require('../../shared');
assert(shared.API_BASE_PATH === '/api/v1', 'Shared API_BASE_PATH equals /api/v1');
assert(
  shared.PAGINATION_DEFAULTS && shared.PAGINATION_DEFAULTS.MAX_PAGE_SIZE === 100,
  'Shared pagination enforces MAX_PAGE_SIZE = 100'
);
assert(
  typeof shared.createListQuerySchema === 'function' &&
    typeof shared.buildSuccessEnvelope === 'function' &&
    typeof shared.buildErrorEnvelope === 'function',
  'Shared package exports API query schema and envelope builders'
);
assert(
  Boolean(shared.ERROR_CODES.STALE_VERSION && shared.ERROR_CODES.IDEMPOTENCY_CONFLICT),
  'Shared ERROR_CODES includes STALE_VERSION and IDEMPOTENCY_CONFLICT'
);

// 3. Verify Server Error Mapping, OpenAPI Spec & App Hardening
const { ValidationError, ConflictError, mapDatabaseError } = require('../../server/src/utils/errors');
assert(
  mapDatabaseError({ code: '23505' }) instanceof ConflictError,
  'PG 23505 maps cleanly to ConflictError'
);
assert(
  mapDatabaseError({ code: '22P02' }) instanceof ValidationError,
  'PG 22P02 maps cleanly to ValidationError'
);

const { buildOpenApiSpec } = require('../../server/src/api/documentation/openapi');
const spec = buildOpenApiSpec();
assert(
  spec.openapi === '3.1.0' &&
    Boolean(spec.paths['/health/ready']) &&
    Boolean(spec.paths['/contracts/openapi.json']) &&
    Boolean(spec.components.schemas.ErrorEnvelope),
  'OpenAPI 3.1 contract specification documents health, contracts, and envelopes'
);

const serverPkg = JSON.parse(
  fs.readFileSync(path.join(repoRoot, 'server/package.json'), 'utf8')
);
assert(
  Boolean(serverPkg.dependencies && serverPkg.dependencies['@fastify/rate-limit']),
  'server/package.json includes @fastify/rate-limit'
);

const appCode = fs.readFileSync(path.join(repoRoot, 'server/src/app.js'), 'utf8');
assert(
  appCode.includes('bodyLimit') &&
    appCode.includes('registerRateLimiting') &&
    appCode.includes('registerErrorHandling') &&
    appCode.includes('registerRequestContext'),
  'server/src/app.js wires bodyLimit, requestContext, rateLimit, and errorHandler'
);

console.log('\n====================================================');
console.log(`TOTAL CHECKS: ${totalTests} | PASSED: ${passedTests} | FAILED: ${failedTests}`);
console.log('====================================================');

if (failedTests > 0) {
  console.error('\n❌ PHASE 06 API FOUNDATION VERIFICATION FAILED.');
  process.exit(1);
} else {
  console.log('\n✅ PHASE 06 API FOUNDATION & CONTRACT VERIFICATION PASSED!');
}
