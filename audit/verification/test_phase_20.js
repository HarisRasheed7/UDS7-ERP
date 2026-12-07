/**
 * Phase 20 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 20), docs/03-ARCHITECTURE.md (Sec 21),
 * docs/06-UI-UX-SPECIFICATION.md (Sec 16-18 & 62-63), docs/10-MULTI-TENANCY.md (Sec 35, 68-69 & 96),
 * docs/13-DATA-MODEL.md (Sec 99 & 153), docs/14-API-SPECIFICATION.md (Sec 55, 84-85 & 141),
 * docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md (Sec 77-78, 154-157 & 253), ADR-018.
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
console.log('   RUNNING PHASE 20 UNIVERSAL SEARCH CHECKS         ');
console.log('====================================================\n');

const requiredFiles = [
  'audit/adr/ADR-018-universal-search-favorites-recents-command-center.md',
  'database/migrations/0014_init_search_favorites_recents.sql',
  'database/migrations/0014_init_search_favorites_recents.down.sql',
  'shared/contracts/searchSchemas.js',
  'server/src/modules/search/index.js',
  'server/src/modules/search/domain/projection.js',
  'server/src/modules/search/infrastructure/adapters/searchAdapter.js',
  'server/src/modules/search/infrastructure/repositories/search.repository.js',
  'server/src/modules/search/application/search.service.js',
  'server/src/modules/search/api/search.routes.js',
  'client/src/services/searchService.js',
  'client/src/app/search/page.jsx',
  'client/src/app/search/search.module.css',
  'client/src/components/navigation/CommandPalette.jsx',
  'tests/unit/server/universalSearchEngine.test.js',
  'tests/integration/search/universalSearchEngine.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 14,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql14 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0014_init_search_favorites_recents.sql'),
  'utf8'
);
assert(
  (sql14.match(/ALTER TABLE\s+[a-z_]+\s+FORCE ROW LEVEL SECURITY;/g) || []).length === 4,
  'Migration 0014 enforces FORCE ROW LEVEL SECURITY across all 4 search/favorites/recents tables'
);
assert(
  sql14.includes('CREATE EXTENSION IF NOT EXISTS pg_trgm;') &&
    sql14.includes('search_vector TSVECTOR') &&
    sql14.includes('gin_trgm_ops'),
  'Migration 0014 configures pg_trgm trigram indexes and generated tsvector full-text search'
);

const shared = require(path.join(repoRoot, 'shared'));
const searchPerms = ['SEARCH_GLOBAL_QUERY', 'SEARCH_PREFERENCES_MANAGE', 'SEARCH_INDEX_MANAGE'];
assert(
  searchPerms.every(
    (k) => typeof shared.PERMISSIONS[k] === 'string' && shared.PERMISSIONS[k].startsWith('search.')
  ),
  'Canonical Phase 20 search dot-notation permissions exported cleanly'
);

const openapiSrc = fs.readFileSync(
  path.join(repoRoot, 'server/src/api/documentation/openapi.js'),
  'utf8'
);
assert(
  openapiSrc.includes("'/search'") &&
    openapiSrc.includes("'/search/suggest'") &&
    openapiSrc.includes("'/favorites'") &&
    openapiSrc.includes("'/recents'") &&
    openapiSrc.includes("'/command-center'"),
  'OpenAPI specification documents Phase 20 search, suggest, favorites, recents, and command-center endpoints'
);

const routesSrc = fs.readFileSync(path.join(repoRoot, 'client/src/config/routes.config.js'), 'utf8');
const navSrc = fs.readFileSync(path.join(repoRoot, 'client/src/config/navigation.config.js'), 'utf8');
assert(
  routesSrc.includes("'/search'") && navSrc.includes("'/search'"),
  'Universal Search Hub (/search) registered cleanly in routes and sidebar navigation'
);

const cmdPaletteSrc = fs.readFileSync(
  path.join(repoRoot, 'client/src/components/navigation/CommandPalette.jsx'),
  'utf8'
);
assert(
  cmdPaletteSrc.includes('getCommandCenter') && cmdPaletteSrc.includes('suggestSearch'),
  'CommandPalette integrates server-verified Command Center actions and live search suggestions'
);

const policy = verifyPolicy(repoRoot);
assert(
  policy.passed,
  `Codebase policy check passes (${policy.filesScanned} files clean, 0 TypeScript/Tailwind/boundary leaks)`,
  policy.violations.join('; ')
);

console.log('\n====================================================');
console.log(`Phase 20 Verification Summary: ${passedTests}/${totalTests} passed, ${failedTests} failed`);
console.log('====================================================');

if (failedTests > 0) {
  process.exit(1);
}
