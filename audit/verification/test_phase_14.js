/**
 * Phase 14 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 14), docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md (Sec 34 & Media),
 * docs/09-AUTH-SECURITY.md (Sec 53-55 & 85), docs/13-DATA-MODEL.md (Sec 78-80),
 * docs/modules/23-MODULES-SPECIFICATION.md (Module 36) & ADR-012.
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
console.log('   RUNNING PHASE 14 DOCUMENT MANAGEMENT CHECKS      ');
console.log('====================================================\n');

const requiredFiles = [
  'audit/adr/ADR-012-document-storage-security-and-versioning.md',
  'database/migrations/0008_init_document_management.sql',
  'database/migrations/0008_init_document_management.down.sql',
  'shared/contracts/documentSchemas.js',
  'server/src/modules/documents/index.js',
  'server/src/modules/documents/adapters/storageProvider.js',
  'server/src/modules/documents/domain/validation.js',
  'server/src/modules/documents/infrastructure/repositories/documents.repository.js',
  'server/src/modules/documents/application/documents.service.js',
  'server/src/modules/documents/api/documents.routes.js',
  'client/src/services/documentService.js',
  'client/src/modules/documents/components/RecordAttachmentsPanel.jsx',
  'client/src/modules/documents/components/RecordAttachmentsPanel.module.css',
  'client/src/app/documents/page.jsx',
  'client/src/app/documents/documents.module.css',
  'tests/unit/server/documentSecurity.test.js',
  'tests/integration/documents/documentManagement.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 8,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql08 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0008_init_document_management.sql'),
  'utf8'
);
assert(
  (sql08.match(/ALTER TABLE\s+[a-z_]+\s+FORCE ROW LEVEL SECURITY;/g) || []).length === 4,
  'Migration 0008 enforces FORCE ROW LEVEL SECURITY across all 4 document tables'
);
assert(
  !/\bBYTEA\b/i.test(sql08),
  'Migration 0008 stores zero BYTEA binary blobs inside PostgreSQL'
);

const shared = require('../../shared');
assert(
  shared.PERMISSIONS.DOCUMENTS_FILE_VIEW === 'documents.file.view' &&
    shared.PERMISSIONS.DOCUMENTS_FILE_UPLOAD === 'documents.file.upload' &&
    shared.PERMISSIONS.DOCUMENTS_FILE_DOWNLOAD === 'documents.file.download' &&
    shared.PERMISSIONS.DOCUMENTS_FILE_EDIT === 'documents.file.edit' &&
    shared.PERMISSIONS.DOCUMENTS_FILE_ARCHIVE === 'documents.file.archive' &&
    shared.PERMISSIONS.DOCUMENTS_FILE_DELETE === 'documents.file.delete' &&
    shared.PERMISSIONS.DOCUMENTS_ADMIN_MANAGE === 'documents.admin.manage',
  'Canonical Phase 14 document dot-notation permissions exported cleanly'
);

const validation = require('../../server/src/modules/documents/domain/validation');
const serialized = validation.serializeDocument({
  id: '11111111-1111-4111-8111-111111111111',
  organization_id: '22222222-2222-4222-8222-222222222222',
  title: 'Spec',
  original_filename: 'spec.pdf',
  safe_extension: '.pdf',
  mime_type: 'application/pdf',
  byte_size: 100,
  checksum_sha256: 'a'.repeat(64),
  category: 'SPECIFICATION',
  tags: [],
  visibility_scope: 'ORGANIZATION',
  scan_status: 'CLEAN',
  current_version: 1,
  retention_days: 30,
  status: 'ACTIVE',
  version: 1,
  storage_key: 'orgs/222/documents/secret/v1.pdf',
  storage_provider: 'local'
});
assert(
  serialized.storageKey === undefined && serialized.storage_key === undefined,
  'Document serializer strips raw internal storageKey / storageProvider fields'
);

const openapiText = fs.readFileSync(
  path.join(repoRoot, 'server/src/api/documentation/openapi.js'),
  'utf8'
);
assert(
  openapiText.includes('/documents/{id}/download') &&
    openapiText.includes('/documents/{id}/signed-url') &&
    openapiText.includes('/documents/links/{entityType}/{entityId}'),
  'OpenAPI specification documents Phase 14 upload, download, signed URL, and linking endpoints'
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
  productsUi.includes('<RecordAttachmentsPanel') && partyUi.includes('<RecordAttachmentsPanel'),
  'Reusable RecordAttachmentsPanel integrated into Phase 13 Products, Customers, and Suppliers drawers'
);

const policyCheck = verifyPolicy(repoRoot);
assert(
  policyCheck.passed,
  `Codebase policy check passes (${policyCheck.filesScanned} files clean, 0 TypeScript/Tailwind/console leaks)`,
  policyCheck.violations.join('; ')
);

console.log('\n====================================================');
console.log(`Phase 14 Verification Summary: ${passedTests}/${totalTests} passed, ${failedTests} failed`);
console.log('====================================================');

if (failedTests > 0) {
  process.exit(1);
}
