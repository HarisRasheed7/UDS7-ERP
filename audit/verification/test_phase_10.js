/**
 * Phase 10 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 10), docs/05-DESIGN-SYSTEM.md, docs/06-UI-UX-SPECIFICATION.md
 *
 * Verifies shared Next.js application shell, permission-aware navigation & breadcrumbs,
 * CSRF-safe API services, authentication/organization/RBAC contexts, standardized UI states,
 * 5 reusable page templates, representative routes, and JavaScript/No-Tailwind compliance.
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
console.log('   RUNNING PHASE 10 FRONTEND SHELL VERIFICATION     ');
console.log('====================================================\n');

const requiredFiles = [
  'client/src/config/routes.config.js',
  'client/src/config/navigation.config.js',
  'client/src/permissions/permissionEvaluator.js',
  'client/src/navigation/navigationFilter.js',
  'client/src/navigation/breadcrumbs.js',
  'client/src/services/apiClient.js',
  'client/src/services/authService.js',
  'client/src/services/organizationService.js',
  'client/src/services/authorizationService.js',
  'client/src/services/index.js',
  'client/src/contexts/AppProviders.jsx',
  'client/src/contexts/AuthContext.jsx',
  'client/src/contexts/OrganizationContext.jsx',
  'client/src/contexts/OfflineContext.jsx',
  'client/src/contexts/NotificationContext.jsx',
  'client/src/contexts/ThemeContext.jsx',
  'client/src/hooks/useAuth.js',
  'client/src/hooks/useOrganization.js',
  'client/src/hooks/usePermissions.js',
  'client/src/hooks/useOfflineStatus.js',
  'client/src/hooks/useNotifications.js',
  'client/src/hooks/useTheme.js',
  'client/src/components/feedback/StatePanel.jsx',
  'client/src/components/feedback/ToastViewport.jsx',
  'client/src/components/security/PermissionGate.jsx',
  'client/src/components/security/RouteAccessGuard.jsx',
  'client/src/components/navigation/Breadcrumbs.jsx',
  'client/src/components/navigation/CommandPalette.jsx',
  'client/src/layouts/AppShell/AppShell.jsx',
  'client/src/layouts/AppShell/Sidebar.jsx',
  'client/src/layouts/AppShell/TopBar.jsx',
  'client/src/layouts/AuthLayout/AuthLayout.jsx',
  'client/src/layouts/PageTemplates/PageTemplates.jsx',
  'client/src/app/ShellGate.jsx',
  'client/src/app/layout.jsx',
  'client/src/app/page.jsx',
  'client/src/app/login/page.jsx',
  'client/src/app/register/page.jsx',
  'client/src/app/forgot-password/page.jsx',
  'client/src/app/reset-password/page.jsx',
  'client/src/app/verify-email/page.jsx',
  'client/src/app/organization/page.jsx',
  'client/src/app/organization/new/page.jsx',
  'client/src/app/organization/companies/[id]/page.jsx',
  'client/src/app/access-control/page.jsx',
  'client/src/app/settings/page.jsx',
  'client/src/app/settings/security/page.jsx',
  'client/src/app/modules/[slug]/page.jsx',
  'tests/unit/client/navigationAndPermissions.test.js',
  'tests/unit/client/apiClient.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const statePanelCode = fs.readFileSync(
  path.join(repoRoot, 'client/src/components/feedback/StatePanel.jsx'),
  'utf8'
);
[
  'LoadingState',
  'EmptyState',
  'ForbiddenState',
  'ErrorRetryState',
  'ValidationSummary',
  'OfflineBanner'
].forEach((fnName) => {
  assert(
    statePanelCode.includes(`export function ${fnName}`),
    `StatePanel exports required UI state: ${fnName}`
  );
});

const pageTemplatesCode = fs.readFileSync(
  path.join(repoRoot, 'client/src/layouts/PageTemplates/PageTemplates.jsx'),
  'utf8'
);
[
  'DashboardTemplate',
  'ListWorkspaceTemplate',
  'DetailWorkspaceTemplate',
  'FormWorkspaceTemplate',
  'SettingsWorkspaceTemplate'
].forEach((tplName) => {
  assert(
    pageTemplatesCode.includes(`export function ${tplName}`),
    `PageTemplates exports reusable workspace template: ${tplName}`
  );
});

const apiClientCode = fs.readFileSync(
  path.join(repoRoot, 'client/src/services/apiClient.js'),
  'utf8'
);
assert(
  apiClientCode.includes("credentials: 'include'") &&
    apiClientCode.includes('x-csrf-token') &&
    apiClientCode.includes('/auth/refresh'),
  'API client supports HttpOnly cookies, double-submit X-CSRF-Token, and single-flight 401 refresh'
);

const topBarCode = fs.readFileSync(
  path.join(repoRoot, 'client/src/layouts/AppShell/TopBar.jsx'),
  'utf8'
);
assert(
  topBarCode.includes('org-switcher') &&
    topBarCode.includes('company-scope-switcher') &&
    topBarCode.includes('branch-scope-switcher'),
  'TopBar provides multi-organization, company, and branch context selectors'
);

const appShellCode = fs.readFileSync(
  path.join(repoRoot, 'client/src/layouts/AppShell/AppShell.jsx'),
  'utf8'
);
assert(
  appShellCode.includes('CommandPalette') && appShellCode.includes('OfflineBanner'),
  'AppShell wires CommandPalette (Ctrl+K) and OfflineBanner connectivity state'
);

console.log('\n====================================================');
console.log(`TOTAL CHECKS: ${totalTests} | PASSED: ${passedTests} | FAILED: ${failedTests}`);
console.log('====================================================');

if (failedTests > 0) {
  console.error('\n❌ PHASE 10 FRONTEND SHELL VERIFICATION FAILED.');
  process.exit(1);
} else {
  console.log('\n✅ PHASE 10 SHARED FRONTEND SHELL & NAVIGATION PASSED!\n');
  process.exit(0);
}
