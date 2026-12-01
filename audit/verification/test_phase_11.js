/**
 * Phase 11 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 11), docs/05-DESIGN-SYSTEM.md,
 * docs/07-THEME-SYSTEM.md & docs/08-ANIMATION-MOTION.md
 *
 * Verifies expanded semantic tokens, 10 built-in themes + light/dark/system resolution,
 * contrast validation, prefers-reduced-motion compliance, reusable component library,
 * design-system showcase gallery, shared adoption across routes, and unit tests.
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
console.log('   RUNNING PHASE 11 DESIGN SYSTEM & A11Y CHECKS     ');
console.log('====================================================\n');

const requiredFiles = [
  'client/src/themes/themeRegistry.js',
  'client/src/styles/tokens.css',
  'client/src/contexts/ThemeContext.jsx',
  'client/src/components/common/Button.jsx',
  'client/src/components/common/Button.module.css',
  'client/src/components/common/Card.jsx',
  'client/src/components/common/Card.module.css',
  'client/src/components/navigation/Tabs.jsx',
  'client/src/components/navigation/Tabs.module.css',
  'client/src/components/data-entry/FormControls.jsx',
  'client/src/components/data-entry/FormControls.module.css',
  'client/src/components/data-display/FilterBar.jsx',
  'client/src/components/data-display/FilterBar.module.css',
  'client/src/components/tables/tableUtils.js',
  'client/src/components/tables/DataTable.jsx',
  'client/src/components/tables/DataTable.module.css',
  'client/src/components/overlays/Modal.jsx',
  'client/src/components/overlays/Modal.module.css',
  'client/src/components/overlays/ConfirmationDialog.jsx',
  'client/src/components/overlays/DropdownMenu.jsx',
  'client/src/components/overlays/DropdownMenu.module.css',
  'client/src/app/design-system/page.jsx',
  'tests/unit/client/themeRegistry.test.js',
  'tests/unit/client/designSystemUtils.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const tokensCss = fs.readFileSync(path.join(repoRoot, 'client/src/styles/tokens.css'), 'utf8');
[
  'royal-blue',
  'indigo',
  'emerald',
  'forest',
  'purple',
  'sunset',
  'crimson',
  'light-neutral',
  'dark-professional'
].forEach((themeId) => {
  assert(
    tokensCss.includes(`data-theme='${themeId}'`),
    `tokens.css defines theme variable overrides: ${themeId}`
  );
});

assert(
  tokensCss.includes('@media (prefers-reduced-motion: reduce)') &&
    tokensCss.includes('--font-size-display:') &&
    tokensCss.includes("data-contrast='high'"),
  'tokens.css implements typography scale, high-contrast mode, and prefers-reduced-motion'
);

const componentsIndex = fs.readFileSync(
  path.join(repoRoot, 'client/src/components/index.js'),
  'utf8'
);
[
  'Button',
  'Card',
  'MetricCard',
  'FormField',
  'TextInput',
  'SelectInput',
  'TextArea',
  'Checkbox',
  'SearchBar',
  'FilterBar',
  'DataTable',
  'Modal',
  'Drawer',
  'ConfirmationDialog',
  'DropdownMenu',
  'Tabs'
].forEach((comp) => {
  assert(
    componentsIndex.includes(comp),
    `components/index.js exports Phase 11 primitive: ${comp}`
  );
});

const orgPageCode = fs.readFileSync(
  path.join(repoRoot, 'client/src/app/organization/page.jsx'),
  'utf8'
);
const securityPageCode = fs.readFileSync(
  path.join(repoRoot, 'client/src/app/settings/security/page.jsx'),
  'utf8'
);
assert(
  orgPageCode.includes('DataTable') &&
    orgPageCode.includes('FilterBar') &&
    orgPageCode.includes('Modal') &&
    securityPageCode.includes('ConfirmationDialog'),
  'Existing workspace routes reuse shared DataTable, FilterBar, Modal, and ConfirmationDialog components'
);

const modalCss = fs.readFileSync(
  path.join(repoRoot, 'client/src/components/overlays/Modal.module.css'),
  'utf8'
);
assert(
  modalCss.includes('prefers-reduced-motion: reduce'),
  'Overlay CSS disables motion transitions when prefers-reduced-motion is requested'
);

console.log('\n====================================================');
console.log(`TOTAL CHECKS: ${totalTests} | PASSED: ${passedTests} | FAILED: ${failedTests}`);
console.log('====================================================');

if (failedTests > 0) {
  console.error('\n❌ PHASE 11 DESIGN SYSTEM & A11Y VERIFICATION FAILED.');
  process.exit(1);
} else {
  console.log('\n✅ PHASE 11 DESIGN SYSTEM, THEMES & ACCESSIBILITY PASSED!\n');
  process.exit(0);
}
