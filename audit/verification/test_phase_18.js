/**
 * Phase 18 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 18), docs/16-NOTIFICATIONS.md, docs/13-DATA-MODEL.md (Sec 82),
 * docs/14-API-SPECIFICATION.md (Sec 82), docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md (Sec 80 & 146),
 * docs/modules/23-MODULES-SPECIFICATION.md (Sec 45 & 70), ADR-016.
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
console.log('   RUNNING PHASE 18 NOTIFICATION ENGINE CHECKS      ');
console.log('====================================================\n');

const requiredFiles = [
  'audit/adr/ADR-016-notification-engine-and-delivery-governance.md',
  'database/migrations/0012_init_notifications.sql',
  'database/migrations/0012_init_notifications.down.sql',
  'shared/contracts/notificationSchemas.js',
  'server/src/modules/notifications/index.js',
  'server/src/modules/notifications/domain/templates.js',
  'server/src/modules/notifications/domain/engine.js',
  'server/src/modules/notifications/infrastructure/providers/channelRegistry.js',
  'server/src/modules/notifications/infrastructure/realtime/streamBroker.js',
  'server/src/modules/notifications/infrastructure/repositories/notification.repository.js',
  'server/src/modules/notifications/application/notification.service.js',
  'server/src/modules/notifications/api/notification.routes.js',
  'client/src/services/notificationService.js',
  'client/src/app/notifications/page.jsx',
  'client/src/app/notifications/notifications.module.css',
  'tests/unit/server/notificationEngine.test.js',
  'tests/integration/notifications/notificationEngine.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 12,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql12 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0012_init_notifications.sql'),
  'utf8'
);
assert(
  (sql12.match(/ALTER TABLE\s+[a-z_]+\s+FORCE ROW LEVEL SECURITY;/g) || []).length === 6,
  'Migration 0012 enforces FORCE ROW LEVEL SECURITY across all 6 notification tables'
);
assert(
  sql12.includes('CREATE UNIQUE INDEX idx_notifications_dedup') &&
    sql12.includes('CREATE UNIQUE INDEX idx_notif_recipients_dedup'),
  'Migration 0012 enforces unique cooldown/event deduplication indexes'
);

const shared = require('../../shared');
assert(
  shared.PERMISSIONS.NOTIFICATIONS_INBOX_VIEW === 'notifications.inbox.view' &&
    shared.PERMISSIONS.NOTIFICATIONS_INBOX_MANAGE === 'notifications.inbox.manage' &&
    shared.PERMISSIONS.NOTIFICATIONS_TEMPLATES_MANAGE === 'notifications.templates.manage' &&
    shared.PERMISSIONS.NOTIFICATIONS_RULES_MANAGE === 'notifications.rules.manage' &&
    shared.PERMISSIONS.NOTIFICATIONS_DISPATCH_EXECUTE === 'notifications.dispatch.execute' &&
    shared.PERMISSIONS.NOTIFICATIONS_ADMIN_VIEW === 'notifications.admin.view',
  'Canonical Phase 18 notification dot-notation permissions exported cleanly'
);

const tplSrc = fs.readFileSync(
  path.join(repoRoot, 'server/src/modules/notifications/domain/templates.js'),
  'utf8'
);
assert(
  !/\beval\s*\(/.test(tplSrc) && !/\bnew\s+Function\s*\(/.test(tplSrc),
  'Notification template renderer executes safely with zero eval() or Function() calls'
);

const openapiSrc = fs.readFileSync(
  path.join(repoRoot, 'server/src/api/documentation/openapi.js'),
  'utf8'
);
assert(
  openapiSrc.includes("'/notifications'") &&
    openapiSrc.includes("'/notifications/unread-count'") &&
    openapiSrc.includes("'/notification-preferences'") &&
    openapiSrc.includes("'/notifications/deliveries/failures'"),
  'OpenAPI specification documents Phase 18 inbox, preferences, rules, and failure endpoints'
);

const topBarSrc = fs.readFileSync(
  path.join(repoRoot, 'client/src/layouts/AppShell/TopBar.jsx'),
  'utf8'
);
assert(
  topBarSrc.includes('getUnreadCount') && topBarSrc.includes('/notifications'),
  'AppShell TopBar integrates live unread notification badge link'
);

const policy = verifyPolicy(repoRoot);
assert(
  policy.passed,
  `Codebase policy check passes (${policy.filesScanned} files clean, 0 TypeScript/Tailwind/boundary leaks)`,
  policy.violations.join('; ')
);

console.log('\n====================================================');
console.log(`Phase 18 Verification Summary: ${passedTests}/${totalTests} passed, ${failedTests} failed`);
console.log('====================================================');

if (failedTests > 0) {
  process.exit(1);
}
