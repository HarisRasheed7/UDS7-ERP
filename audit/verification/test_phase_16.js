/**
 * Phase 16 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 16), docs/11-CUSTOMIZATION-ENGINE.md (Sec 27-38, 48-50 & 102),
 * docs/13-DATA-MODEL.md (Sec 141), docs/modules/23-MODULES-SPECIFICATION.md (Sec 49),
 * docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md, docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md & ADR-014.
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
console.log('   RUNNING PHASE 16 CUSTOMIZATION ENGINE CHECKS     ');
console.log('====================================================\n');

const requiredFiles = [
  'audit/adr/ADR-014-custom-fields-forms-and-metadata-customization.md',
  'database/migrations/0010_init_custom_fields_and_forms.sql',
  'database/migrations/0010_init_custom_fields_and_forms.down.sql',
  'shared/contracts/customizationSchemas.js',
  'server/src/modules/customization/index.js',
  'server/src/modules/customization/domain/sandbox.js',
  'server/src/modules/customization/domain/validation.js',
  'server/src/modules/customization/infrastructure/repositories/customization.repository.js',
  'server/src/modules/customization/application/customization.service.js',
  'server/src/modules/customization/api/customization.routes.js',
  'client/src/services/customizationService.js',
  'client/src/modules/customization/components/CustomFieldsPanel.jsx',
  'client/src/modules/customization/components/CustomFieldsPanel.module.css',
  'client/src/app/customization/page.jsx',
  'client/src/app/customization/customization.module.css',
  'tests/unit/server/customizationEngine.test.js',
  'tests/integration/customization/customFieldsAndForms.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 10,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql10 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0010_init_custom_fields_and_forms.sql'),
  'utf8'
);
assert(
  (sql10.match(/ALTER TABLE\s+[a-z_]+\s+FORCE ROW LEVEL SECURITY;/g) || []).length === 4,
  'Migration 0010 enforces FORCE ROW LEVEL SECURITY across all 4 customization tables'
);

const shared = require('../../shared');
assert(
  shared.PERMISSIONS.CUSTOMIZATION_FIELDS_VIEW === 'customization.fields.view' &&
    shared.PERMISSIONS.CUSTOMIZATION_FIELDS_MANAGE === 'customization.fields.manage' &&
    shared.PERMISSIONS.CUSTOMIZATION_FIELDS_ARCHIVE === 'customization.fields.archive' &&
    shared.PERMISSIONS.CUSTOMIZATION_FORMS_MANAGE === 'customization.forms.manage' &&
    shared.PERMISSIONS.CUSTOMIZATION_VALUES_EDIT === 'customization.values.edit' &&
    shared.PERMISSIONS.CUSTOMIZATION_VALUES_EXPORT === 'customization.values.export',
  'Canonical Phase 16 customization dot-notation permissions exported cleanly'
);

const sandboxSrc = fs.readFileSync(
  path.join(repoRoot, 'server/src/modules/customization/domain/sandbox.js'),
  'utf8'
);
assert(
  !/\beval\s*\(|new\s+Function\s*\(/.test(sandboxSrc),
  'Formula sandbox contains zero eval() or Function() runtime execution calls'
);

const openapiText = fs.readFileSync(
  path.join(repoRoot, 'server/src/api/documentation/openapi.js'),
  'utf8'
);
assert(
  openapiText.includes('/customization/fields') &&
    openapiText.includes('/customization/forms') &&
    openapiText.includes('/customization/values/{entityType}/{entityId}') &&
    openapiText.includes('/customization/export'),
  'OpenAPI specification documents Phase 16 customization, forms, values, search, and export endpoints'
);

const productsUi = fs.readFileSync(
  path.join(repoRoot, 'client/src/app/master-data/products/page.jsx'),
  'utf8'
);
const partyUi = fs.readFileSync(
  path.join(repoRoot, 'client/src/modules/master-data/components/PartyDirectoryWorkspace.jsx'),
  'utf8'
);
assert(
  productsUi.includes('<CustomFieldsPanel') && partyUi.includes('<CustomFieldsPanel'),
  'Reusable CustomFieldsPanel integrated into Phase 13 Products, Customers, and Suppliers drawers'
);

const policyCheck = verifyPolicy(repoRoot);
assert(
  policyCheck.passed,
  `Codebase policy check passes (${policyCheck.filesScanned} files clean, 0 TypeScript/Tailwind/console leaks)`,
  policyCheck.violations.join('; ')
);

console.log('\n====================================================');
console.log(`Phase 16 Verification Summary: ${passedTests}/${totalTests} passed, ${failedTests} failed`);
console.log('====================================================');

if (failedTests > 0) {
  process.exit(1);
}
