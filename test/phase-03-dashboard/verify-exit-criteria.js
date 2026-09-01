'use strict';

/**
 * Phase 3 Exit Criteria Verification
 *
 * Exit criteria from LIVE_PAPER_UPDATE.md:
 * 1. Both routes reachable from the main sidebar
 * 2. The Paper Dashboard lists the Control Strategy, dimmed, marked disabled
 * 3. The Live Dashboard renders an explained empty state — no instances assigned to live
 * 4. With the live adapter unconfigured, the Live Dashboard says so rather than erroring
 * 5. Selecting a strategy shows a placeholder explaining charts arrive in Phase 11
 * 6. Account context is unmistakable — accent colour and header band per account
 * 7. Bootstrap 4 / SB Admin 2 only
 */

const fs = require('fs');
const path = require('path');

console.log('\n=== Phase 3 Exit Criteria Verification ===\n');

let passed = 0;
let failed = 0;

function check(name, condition, detail) {
  if (condition) {
    console.log(`  ✓ ${name}`);
    passed++;
  } else {
    console.log(`  ✗ ${name}`);
    if (detail) console.log(`    ${detail}`);
    failed++;
  }
}

// 1. Both routes reachable from the main sidebar
const sidebarPath = path.join(__dirname, '../../views/partials/sidebar.ejs');
const sidebarContent = fs.readFileSync(sidebarPath, 'utf8');
check(
  '1. Both routes reachable from main sidebar',
  sidebarContent.includes('/strategies/paper') && sidebarContent.includes('/strategies/live'),
  'Sidebar should contain links to /strategies/paper and /strategies/live'
);

// 2. The Paper Dashboard lists the Control Strategy, dimmed, marked disabled
// Check view supports disabled state
const paperViewPath = path.join(__dirname, '../../views/pages/strategies/paper.ejs');
const paperContent = fs.readFileSync(paperViewPath, 'utf8');
check(
  '2a. Paper Dashboard supports disabled strategy styling',
  paperContent.includes('.strategy-item.disabled') && paperContent.includes('badge badge-secondary') && paperContent.includes('Disabled'),
  'Paper view should have .disabled class and Disabled badge'
);

// Check routes return instances for paper account
const routesPath = path.join(__dirname, '../../routes/strategies.js');
const routesContent = fs.readFileSync(routesPath, 'utf8');
check(
  '2b. Routes query strategy_instances for account',
  routesContent.includes('FROM strategy_instances') && routesContent.includes('WHERE si.account_id'),
  'Routes should query strategy_instances filtered by account'
);

// 3. The Live Dashboard renders an explained empty state
const liveViewPath = path.join(__dirname, '../../views/pages/strategies/live.ejs');
const liveContent = fs.readFileSync(liveViewPath, 'utf8');
check(
  '3. Live Dashboard has empty state for no instances',
  liveContent.includes('No Strategy Instances Assigned to Live'),
  'Live view should explain why no instances appear'
);

// 4. With the live adapter unconfigured, the Live Dashboard says so
check(
  '4a. Live Dashboard handles no account configured',
  liveContent.includes('No Live Account Configured'),
  'Live view should show message when no account configured'
);
check(
  '4b. Live Dashboard handles live disabled',
  liveContent.includes('IBKR_LIVE_ENABLED') && liveContent.includes('Live Trading is Disabled'),
  'Live view should show message when IBKR_LIVE_ENABLED=false'
);

// 5. Selecting a strategy shows placeholder for Phase 11 charts
check(
  '5a. Paper view has Phase 11 placeholder',
  paperContent.includes('Charts Coming in Phase 11'),
  'Paper view should mention charts coming in Phase 11'
);
check(
  '5b. Live view has Phase 11 placeholder',
  liveContent.includes('Charts Coming in Phase 11'),
  'Live view should mention charts coming in Phase 11'
);

// 6. Account context is unmistakable
check(
  '6a. Paper view has account header band',
  paperContent.includes('account-header-band'),
  'Paper view should have accent colour header band'
);
check(
  '6b. Paper view uses account accent colour',
  paperContent.includes('account.accentColour'),
  'Paper view should use account accent colour'
);
check(
  '6c. Live view has account header band',
  liveContent.includes('account-header-band'),
  'Live view should have accent colour header band'
);
check(
  '6d. Live view uses account accent colour',
  liveContent.includes('account.accentColour'),
  'Live view should use account accent colour'
);
check(
  '6e. Paper view shows account badge',
  paperContent.includes('account-badge'),
  'Paper view should have account badge'
);
check(
  '6f. Live view shows account badge',
  liveContent.includes('account-badge'),
  'Live view should have account badge'
);

// 7. Bootstrap 4 / SB Admin 2 only
const headerPath = path.join(__dirname, '../../views/partials/header.ejs');
const headerContent = fs.readFileSync(headerPath, 'utf8');
check(
  '7a. Uses Bootstrap CSS',
  headerContent.includes('bootstrap') || headerContent.includes('css/sb-admin-2'),
  'Header should include Bootstrap CSS'
);
check(
  '7b. Paper view uses Bootstrap classes',
  paperContent.includes('card shadow') && paperContent.includes('container-fluid'),
  'Paper view should use Bootstrap card and container classes'
);
check(
  '7c. Live view uses Bootstrap classes',
  liveContent.includes('card shadow') && liveContent.includes('container-fluid'),
  'Live view should use Bootstrap card and container classes'
);

// Check app.js has routes registered
const appPath = path.join(__dirname, '../../app.js');
const appContent = fs.readFileSync(appPath, 'utf8');
check(
  'Routes registered in app.js',
  appContent.includes("require('./routes/strategies')") && appContent.includes('/strategies'),
  'app.js should require and register strategies routes'
);

// Check routes are authenticated
check(
  'Routes are authenticated',
  appContent.includes('ensureAuthenticated, strategiesRoutes'),
  'Strategy routes should require authentication'
);

console.log(`\n=== Results: ${passed} passed, ${failed} failed ===\n`);

if (failed > 0) {
  console.log('Phase 3 exit criteria NOT fully met.\n');
  process.exit(1);
} else {
  console.log('Phase 3 exit criteria VERIFIED.\n');
}
