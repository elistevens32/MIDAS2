'use strict';

/**
 * Phase 7 Exit Criteria Verification
 *
 * Exit criteria from LIVE_PAPER_UPDATE.md:
 * 1. Live connection reaches `ready` and holds for a full session
 * 2. Live account ID confirmed, does NOT begin with `D`
 * 3. Both Gateways hold real-time market data simultaneously for 15+ minutes
 * 4. Killing paper leaves live at `ready`, visibly in the UI
 * 5. Killing live leaves paper at `ready`, visibly in the UI
 * 6. Listener and timer counts asserted per account across ten reconnect cycles
 * 7. Client ID collision between the two is impossible (unique index enforced)
 * 8. The Phase 5 live-guard branch verified against the real account
 * 9. No live order is placed in this phase
 * 10. Live account equity is within a stated tolerance of paper equity
 *
 * NOTE: Some criteria require real gateway connections and manual verification.
 * This script verifies what can be automated.
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const yaml = require('js-yaml');

console.log('\n=== Phase 7 Exit Criteria Verification ===\n');

let passed = 0;
let failed = 0;
let manual = 0;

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

function checkManual(name, instruction) {
  console.log(`  ◯ ${name} [MANUAL]`);
  console.log(`    ${instruction}`);
  manual++;
}

// ============================================================================
// 1. Configuration files exist
// ============================================================================
console.log('\n--- Configuration Files ---\n');

const gatewayLivePath = path.join(__dirname, '../../config/gateway-live.yaml');
check(
  'Live gateway config exists',
  fs.existsSync(gatewayLivePath),
  'config/gateway-live.yaml should exist'
);

if (fs.existsSync(gatewayLivePath)) {
  const config = yaml.load(fs.readFileSync(gatewayLivePath, 'utf8'));
  check(
    'Live gateway uses port 4001',
    config.gateway.port === 4001,
    `Expected port 4001, got ${config.gateway.port}`
  );
  check(
    'Live gateway uses client ID 2',
    config.gateway.clientId === 2,
    `Expected client ID 2, got ${config.gateway.clientId}`
  );
}

const serviceFilePath = path.join(__dirname, '../../systemd/midas-gateway-live.service');
check(
  'Live systemd service exists',
  fs.existsSync(serviceFilePath),
  'systemd/midas-gateway-live.service should exist'
);

if (fs.existsSync(serviceFilePath)) {
  const content = fs.readFileSync(serviceFilePath, 'utf8');
  check(
    'Service uses --mode=live',
    content.includes('--mode=live'),
    'Service should use --mode=live'
  );
  check(
    'Service uses --port=4001',
    content.includes('--port=4001'),
    'Service should use --port=4001'
  );
}

const ibcTemplatePath = path.join(__dirname, '../../deploy/ibc/config-live.ini.template');
check(
  'Live IBC config template exists',
  fs.existsSync(ibcTemplatePath),
  'deploy/ibc/config-live.ini.template should exist'
);

// ============================================================================
// 2. Account configuration
// ============================================================================
console.log('\n--- Account Configuration ---\n');

const accountsPath = path.join(__dirname, '../../config/accounts.yaml');
if (fs.existsSync(accountsPath)) {
  const accounts = yaml.load(fs.readFileSync(accountsPath, 'utf8'));

  const paperAccounts = accounts.accounts.filter(a => a.type === 'paper');
  const liveAccounts = accounts.accounts.filter(a => a.type === 'live');

  check(
    'Paper account configured',
    paperAccounts.length > 0,
    'Should have at least one paper account'
  );

  check(
    'Live account configured',
    liveAccounts.length > 0,
    'Should have at least one live account'
  );

  if (paperAccounts.length > 0) {
    check(
      'Paper account ID starts with D',
      paperAccounts.every(a => a.id.startsWith('D')),
      'All paper accounts should have IDs starting with D'
    );
  }

  if (liveAccounts.length > 0) {
    check(
      'Live account ID does NOT start with D',
      liveAccounts.every(a => !a.id.startsWith('D')),
      'Live accounts should NOT have IDs starting with D'
    );
  }

  // Check for client ID uniqueness
  const clientIds = new Set();
  const duplicates = [];
  for (const account of accounts.accounts) {
    if (account.clientId != null) {
      if (clientIds.has(account.clientId)) {
        duplicates.push(account.clientId);
      }
      clientIds.add(account.clientId);
    }
  }

  check(
    'No client ID collisions in config',
    duplicates.length === 0,
    duplicates.length > 0 ? `Duplicate client IDs: ${duplicates}` : ''
  );

  // Verify distinct ports
  if (paperAccounts.length > 0 && liveAccounts.length > 0) {
    const paperPorts = new Set(paperAccounts.map(a => a.gatewayPort));
    const livePorts = new Set(liveAccounts.map(a => a.gatewayPort));
    const overlap = [...paperPorts].filter(p => livePorts.has(p));

    check(
      'Paper and live use distinct ports',
      overlap.length === 0,
      overlap.length > 0 ? `Overlapping ports: ${overlap}` : ''
    );
  }
}

// ============================================================================
// 3. Connection tests pass
// ============================================================================
console.log('\n--- Phase 7 Tests ---\n');

let testsPass = false;
try {
  execSync('node test/phase-07-live-connection/connection.test.js', {
    cwd: path.join(__dirname, '../..'),
    stdio: 'pipe'
  });
  testsPass = true;
} catch (err) {
  // Tests failed
}

check(
  'All Phase 7 connection tests pass',
  testsPass,
  'Run: node test/phase-07-live-connection/connection.test.js'
);

// ============================================================================
// 4. Previous phases still pass
// ============================================================================
console.log('\n--- Previous Phase Verification ---\n');

let phase6Passes = false;
try {
  execSync('node test/phase-06-isolation/verify-exit-criteria.js', {
    cwd: path.join(__dirname, '../..'),
    stdio: 'pipe'
  });
  phase6Passes = true;
} catch (err) {
  // Failed
}

check(
  'Phase 6 exit criteria still pass',
  phase6Passes,
  'Run: node test/phase-06-isolation/verify-exit-criteria.js'
);

// ============================================================================
// 5. Manual verification items
// ============================================================================
console.log('\n--- Manual Verification Required ---\n');

checkManual(
  'Live connection reaches ready and holds',
  'Start live gateway, verify connection state shows "ready" for full session'
);

checkManual(
  'Both Gateways hold real-time market data for 15+ minutes',
  'Run both gateways simultaneously, subscribe to market data on both'
);

checkManual(
  'Killing paper leaves live at ready',
  'With both running, stop paper gateway, verify live still shows "ready"'
);

checkManual(
  'Killing live leaves paper at ready',
  'With both running, stop live gateway, verify paper still shows "ready"'
);

checkManual(
  'Listener/timer counts verified over 10 reconnect cycles',
  'Trigger 10 reconnects per account, verify no listener/timer leaks'
);

checkManual(
  'Live account equity within tolerance of paper',
  'Compare equity values, document if materially different'
);

checkManual(
  'No live order placed in this phase',
  'Verify order log shows no orders placed on live account'
);

// ============================================================================
// Summary
// ============================================================================
console.log(`\n=== Results: ${passed} passed, ${failed} failed, ${manual} manual ===\n`);

if (failed > 0) {
  console.log('Phase 7 exit criteria NOT fully met.\n');
  process.exit(1);
} else if (manual > 0) {
  console.log('Phase 7 automated criteria VERIFIED.');
  console.log('Complete manual verification items above before proceeding.\n');
} else {
  console.log('Phase 7 exit criteria VERIFIED.\n');
  console.log('=== READY FOR PHASE 8 ===');
  console.log('Live connection established and verified alongside paper.\n');
}
