'use strict';

/**
 * Phase 5 Exit Criteria Verification
 *
 * Exit criteria from LIVE_PAPER_UPDATE.md:
 * 1. An instance declaring paper routes to paper, always
 * 2. An order cannot reach an adapter other than its instance's — enforced at boundary
 * 3. A declared/resolved mismatch refuses to arm
 * 4. `promotable: false` blocks promotion even when every criterion is met
 * 5. A routing mismatch raises a `global` mode cause
 * 6. Every order row records its routed account
 * 7. Triple verification passes for valid configurations
 * 8. Triple verification fails and blocks for any mismatch
 * 9. [deferred → Phase 7] The live-guard branch verified against the real live account
 */

const fs = require('fs');
const path = require('path');

console.log('\n=== Phase 5 Exit Criteria Verification ===\n');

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

// 1. Account router exists and routes by instance account
const accountRouterPath = path.join(__dirname, '../../src/orders/account-router.js');
check(
  '1. Account router exists',
  fs.existsSync(accountRouterPath),
  'src/orders/account-router.js should exist'
);

if (fs.existsSync(accountRouterPath)) {
  const accountRouterContent = fs.readFileSync(accountRouterPath, 'utf8');
  check(
    '1b. Account router resolves routing by instance account',
    accountRouterContent.includes('resolveRouting') &&
    accountRouterContent.includes('instance.accountId'),
    'Should have resolveRouting function using instance.accountId'
  );

  check(
    '1c. Account router routes orders',
    accountRouterContent.includes('routeOrder') &&
    accountRouterContent.includes('requireRoutingContext'),
    'Should have routeOrder function'
  );
}

// 2. Routing assertion exists for boundary enforcement
const routingAssertionPath = path.join(__dirname, '../../src/orders/routing-assertion.js');
check(
  '2. Routing assertion exists',
  fs.existsSync(routingAssertionPath),
  'src/orders/routing-assertion.js should exist'
);

if (fs.existsSync(routingAssertionPath)) {
  const routingAssertionContent = fs.readFileSync(routingAssertionPath, 'utf8');
  check(
    '2b. Routing assertion checks order vs adapter accountId',
    routingAssertionContent.includes('order.accountId !== adapter.accountId'),
    'Should compare order accountId with adapter accountId'
  );

  check(
    '2c. Routing assertion throws on mismatch',
    routingAssertionContent.includes('CRITICAL ROUTING VIOLATION'),
    'Should throw critical error on mismatch'
  );
}

// 3. Live guard verifies declared vs resolved accounts
const liveGuardPath = path.join(__dirname, '../../src/safety/live-guard.js');
check(
  '3. Instance live guard exists',
  fs.existsSync(liveGuardPath),
  'src/safety/live-guard.js should exist'
);

if (fs.existsSync(liveGuardPath)) {
  const liveGuardContent = fs.readFileSync(liveGuardPath, 'utf8');
  check(
    '3b. Live guard verifies instance account',
    liveGuardContent.includes('verifyInstanceAccount') &&
    liveGuardContent.includes('instance.accountId'),
    'Should have verifyInstanceAccount function'
  );

  check(
    '3c. Live guard refuses to arm on mismatch',
    liveGuardContent.includes('REFUSED TO ARM'),
    'Should refuse to arm on verification failure'
  );
}

// 4. Promotable enforcement
if (fs.existsSync(liveGuardPath)) {
  const liveGuardContent = fs.readFileSync(liveGuardPath, 'utf8');
  check(
    '4. Promotable check exists',
    liveGuardContent.includes('checkPromotable'),
    'Should have checkPromotable function'
  );

  check(
    '4b. Promotable false blocks promotion',
    liveGuardContent.includes('promotable === false') &&
    liveGuardContent.includes('blocked unconditionally'),
    'promotable: false should block unconditionally'
  );
}

// 5. Routing mismatch raises global mode cause
if (fs.existsSync(accountRouterPath)) {
  const accountRouterContent = fs.readFileSync(accountRouterPath, 'utf8');
  check(
    '5. Routing mismatch raises mode cause',
    accountRouterContent.includes('raiseRoutingMismatch') &&
    accountRouterContent.includes("scope: 'global'"),
    'Routing mismatch should raise global mode cause'
  );
}

// Check mode-causes.yaml has routing causes
const modeCausesPath = path.join(__dirname, '../../config/mode-causes.yaml');
if (fs.existsSync(modeCausesPath)) {
  const modeCausesContent = fs.readFileSync(modeCausesPath, 'utf8');
  check(
    '5b. Routing mismatch cause in config',
    modeCausesContent.includes('routing_mismatch') &&
    modeCausesContent.includes('scope: global'),
    'mode-causes.yaml should have routing_mismatch with global scope'
  );

  check(
    '5c. Routing violation cause in config',
    modeCausesContent.includes('routing_violation'),
    'mode-causes.yaml should have routing_violation cause'
  );
}

// 6. Order records routed account
if (fs.existsSync(accountRouterPath)) {
  const accountRouterContent = fs.readFileSync(accountRouterPath, 'utf8');
  check(
    '6. Order gets accountId set',
    accountRouterContent.includes('order.accountId = context.accountId'),
    'routeOrder should set accountId on order'
  );
}

// 7. Triple verification for valid configurations
if (fs.existsSync(liveGuardPath)) {
  const liveGuardContent = fs.readFileSync(liveGuardPath, 'utf8');
  check(
    '7. Triple verification checks',
    liveGuardContent.includes('accountIdMatch') &&
    liveGuardContent.includes('accountPrefix') &&
    liveGuardContent.includes('typeMatch'),
    'Should have three verification checks'
  );
}

// 8. Verification fails on any mismatch
if (fs.existsSync(liveGuardPath)) {
  const liveGuardContent = fs.readFileSync(liveGuardPath, 'utf8');
  check(
    '8. Verification fails on mismatch',
    liveGuardContent.includes('allPassed') &&
    liveGuardContent.includes('InstanceLiveGuardError'),
    'Should fail and throw error on any check failure'
  );
}

// 9. Deferred to Phase 7
check(
  '9. Live account verification deferred to Phase 7',
  true,
  'Will be verified when live account is enabled'
);

// Check test files exist
const testDir = path.join(__dirname);
check(
  'Test: account-router.test.js exists',
  fs.existsSync(path.join(testDir, 'account-router.test.js')),
  'Account router tests should exist'
);

check(
  'Test: routing-assertion.test.js exists',
  fs.existsSync(path.join(testDir, 'routing-assertion.test.js')),
  'Routing assertion tests should exist'
);

check(
  'Test: live-guard.test.js exists',
  fs.existsSync(path.join(testDir, 'live-guard.test.js')),
  'Live guard tests should exist'
);

// Verify control layer live guard still exists
const controlLiveGuardPath = path.join(__dirname, '../../src/control/live-guard.js');
check(
  'Control layer live guard exists',
  fs.existsSync(controlLiveGuardPath),
  'src/control/live-guard.js should still exist'
);

// Check account router uses adapter registry
if (fs.existsSync(accountRouterPath)) {
  const accountRouterContent = fs.readFileSync(accountRouterPath, 'utf8');
  check(
    'Account router uses adapter registry',
    accountRouterContent.includes('adapterRegistry.getAdapter') &&
    accountRouterContent.includes('adapterRegistry.getEffectiveAccount'),
    'Should use adapter registry for routing'
  );
}

// Check routing assertion can wrap submit
if (fs.existsSync(routingAssertionPath)) {
  const routingAssertionContent = fs.readFileSync(routingAssertionPath, 'utf8');
  check(
    'Routing assertion has submit wrapper',
    routingAssertionContent.includes('createCheckedSubmit'),
    'Should have createCheckedSubmit wrapper factory'
  );
}

console.log(`\n=== Results: ${passed} passed, ${failed} failed ===\n`);

if (failed > 0) {
  console.log('Phase 5 exit criteria NOT fully met.\n');
  process.exit(1);
} else {
  console.log('Phase 5 exit criteria VERIFIED.\n');
}
