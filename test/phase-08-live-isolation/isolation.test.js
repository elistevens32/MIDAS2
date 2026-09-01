'use strict';

/**
 * Phase 8 Isolation Tests - Paper + Live
 *
 * These tests confirm the isolation property holds against two real broker
 * connections. They re-run the four connection-dependent tests from Phase 6
 * against actual paper and live gateways.
 *
 * PREREQUISITES:
 * - Paper gateway running and connected
 * - Live gateway running and connected
 * - IBKR_LIVE_ENABLED=true in environment
 *
 * The four connection-dependent isolation tests:
 * 1. Connection isolation: each account has independent connection state
 * 2. Routing isolation: orders are routed to correct adapters
 * 3. Mode isolation: trading modes are correctly scoped
 * 4. Reconciliation isolation: breaks on one account don't affect another
 *
 * IMPORTANT: These tests do NOT place orders. They verify isolation through
 * connection state, routing validation, and mode management only.
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const db = require('../../src/core/db');
const accountRegistry = require('../../src/core/account-registry');
const adapterRegistry = require('../../src/broker/adapter-registry');
const ConnectionSupervisor = require('../../src/broker/connection-supervisor');
const tradingModes = require('../../src/safety/trading-modes');
const accountRouter = require('../../src/orders/account-router');
const routingAssertion = require('../../src/orders/routing-assertion');
const liveGuard = require('../../src/safety/live-guard');
const { CLIENT_ID_BANDS } = require('../../config/client-id-bands');

// Test-band client IDs (100-109) to avoid conflicts with running app (1-9)
const TEST_CLIENT_ID_PAPER = CLIENT_ID_BANDS.test.defaults.paper; // 101
const TEST_CLIENT_ID_LIVE = CLIENT_ID_BANDS.test.defaults.live;   // 102

// Database path - use real database for integration tests
const REAL_DB_PATH = path.join(__dirname, '../../data/midas.db');

let paperAccount = null;
let liveAccount = null;
let paperAdapter = null;
let liveAdapter = null;
let connectionsReady = false;

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

/**
 * Initialize database if not already initialized.
 */
function ensureDatabase() {
  if (db.isInitialized()) {
    return true;
  }

  // Check if real database exists
  if (!fs.existsSync(REAL_DB_PATH)) {
    console.log(`  [SKIP] Database not found at ${REAL_DB_PATH}`);
    return false;
  }

  try {
    db.initDb({ path: REAL_DB_PATH });
    return true;
  } catch (err) {
    console.log(`  [SKIP] Failed to initialize database: ${err.message}`);
    return false;
  }
}

/**
 * Check if both connections are ready.
 */
async function checkConnections() {
  try {
    // Ensure database is initialized
    if (!ensureDatabase()) {
      return false;
    }

    // Invalidate account cache to ensure fresh data
    accountRegistry.invalidateCache();

    // Initialize adapter registry
    try {
      adapterRegistry.init();
    } catch (err) {
      // May already be initialized
    }

    // Get accounts from registry
    const accounts = accountRegistry.getAllAccounts();
    paperAccount = accounts.find(a => a.type === 'paper' && a.enabled);
    liveAccount = accounts.find(a => a.type === 'live' && a.enabled);

    if (!paperAccount) {
      console.log('  [SKIP] No enabled paper account found');
      return false;
    }

    if (!liveAccount) {
      console.log('  [SKIP] No enabled live account found');
      return false;
    }

    // Check if live trading is enabled
    if (!adapterRegistry.isLiveEnabled()) {
      console.log('  [SKIP] IBKR_LIVE_ENABLED is not true');
      return false;
    }

    // Create TEST-SPECIFIC connection supervisors with test-band client IDs
    // This allows tests to run alongside the production app (which uses client IDs 1-9)
    // Tests use client IDs 101-109 (test band) to avoid conflicts
    console.log(`  Using test-band client IDs: paper=${TEST_CLIENT_ID_PAPER}, live=${TEST_CLIENT_ID_LIVE}`);

    const paperSupervisor = new ConnectionSupervisor({
      ...paperAccount,
      clientId: TEST_CLIENT_ID_PAPER
    });

    const liveSupervisor = new ConnectionSupervisor({
      ...liveAccount,
      clientId: TEST_CLIENT_ID_LIVE
    });

    // Wrap supervisors in adapter-like objects for test compatibility
    paperAdapter = {
      accountId: paperAccount.id,
      accountType: paperAccount.type,
      supervisor: paperSupervisor,
      isConnected: () => paperSupervisor.isConnected(),
      getStatus: () => paperSupervisor.getStatus()
    };

    liveAdapter = {
      accountId: liveAccount.id,
      accountType: liveAccount.type,
      supervisor: liveSupervisor,
      isConnected: () => liveSupervisor.isConnected(),
      getStatus: () => liveSupervisor.getStatus()
    };

    // Add error handlers to prevent unhandled errors
    paperSupervisor.on('error', () => {});
    liveSupervisor.on('error', () => {});

    // Try to connect if not already connected
    if (!paperSupervisor.isConnected()) {
      console.log('  Connecting to paper gateway...');
      try {
        await Promise.race([
          paperSupervisor.connect(),
          new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout')), 10000))
        ]);
        await new Promise(resolve => setTimeout(resolve, 1000));
      } catch (err) {
        console.log(`  [SKIP] Paper connection failed: ${err.message}`);
        return false;
      }
    }

    if (!liveSupervisor.isConnected()) {
      console.log('  Connecting to live gateway...');
      try {
        await Promise.race([
          liveSupervisor.connect(),
          new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout')), 10000))
        ]);
        await new Promise(resolve => setTimeout(resolve, 1000));
      } catch (err) {
        console.log(`  [SKIP] Live connection failed: ${err.message}`);
        return false;
      }
    }

    // Check connection status
    const paperConnected = paperSupervisor.isConnected();
    const liveConnected = liveSupervisor.isConnected();

    if (!paperConnected) {
      console.log('  [SKIP] Paper adapter not connected after connect attempt');
      return false;
    }

    if (!liveConnected) {
      console.log('  [SKIP] Live adapter not connected after connect attempt');
      return false;
    }

    connectionsReady = true;
    return true;
  } catch (err) {
    console.log(`  [SKIP] Connection check failed: ${err.message}`);
    return false;
  }
}

function setup() {
  // Reset modules that have state
  tradingModes.clearAllCauses({ clearedBy: 'operator:test', reason: 'Phase 8 test setup' });
  accountRouter.reset();
  routingAssertion.resetStats();
  liveGuard.reset();
}

function cleanup() {
  tradingModes.clearAllCauses({ clearedBy: 'operator:test', reason: 'Phase 8 test cleanup' });
  accountRouter.reset();
  routingAssertion.resetStats();
  liveGuard.reset();
}

// ============================================================================
// TEST 1: Connection Isolation - Independent connection states
// ============================================================================
test('1. Connection isolation: independent connection states', async () => {
  // Get status from both adapters
  const paperStatus = paperAdapter.getStatus();
  const liveStatus = liveAdapter.getStatus();

  // Verify both are connected
  assert.strictEqual(paperStatus.connected, true, 'Paper should be connected');
  assert.strictEqual(liveStatus.connected, true, 'Live should be connected');

  // Verify they have different account IDs
  assert.notStrictEqual(
    paperStatus.accountId,
    liveStatus.accountId,
    'Account IDs should be different'
  );

  // Verify paper account starts with D, live does not
  assert.ok(
    paperStatus.accountId.startsWith('D'),
    'Paper account should start with D'
  );
  assert.ok(
    !liveStatus.accountId.startsWith('D'),
    'Live account should NOT start with D'
  );

  // Verify different ports
  assert.notStrictEqual(
    paperStatus.port,
    liveStatus.port,
    'Ports should be different'
  );

  // Verify different client IDs
  assert.notStrictEqual(
    paperStatus.clientId,
    liveStatus.clientId,
    'Client IDs should be different'
  );

  // Verify independent metrics
  // Each connection should have its own disconnect count
  assert.ok(
    typeof paperStatus.disconnectsToday === 'number',
    'Paper should track disconnects'
  );
  assert.ok(
    typeof liveStatus.disconnectsToday === 'number',
    'Live should track disconnects'
  );
});

// ============================================================================
// TEST 2: Routing Isolation - Orders route to correct adapters
// ============================================================================
test('2. Routing isolation: orders route to correct adapters', async () => {
  // Resolve routing for paper instance
  const paperInstance = { id: 'inst-paper-p8', accountId: paperAccount.id };
  accountRouter.resolveRouting(paperInstance);

  // Resolve routing for live instance
  const liveInstance = { id: 'inst-live-p8', accountId: liveAccount.id };
  accountRouter.resolveRouting(liveInstance);

  // Create paper order
  const paperOrder = {
    clientOrderId: 'order-paper-p8-001',
    instanceId: 'inst-paper-p8',
    symbol: 'SPY',
    action: 'BUY'
  };

  // Create live order
  const liveOrder = {
    clientOrderId: 'order-live-p8-001',
    instanceId: 'inst-live-p8',
    symbol: 'SPY',
    action: 'BUY'
  };

  // Route orders
  const paperResult = accountRouter.routeOrder(paperOrder);
  const liveResult = accountRouter.routeOrder(liveOrder);

  // Verify paper order routes to paper adapter
  assert.strictEqual(paperResult.accountId, paperAccount.id);
  assert.strictEqual(paperOrder.accountId, paperAccount.id);

  // Verify live order routes to live adapter
  assert.strictEqual(liveResult.accountId, liveAccount.id);
  assert.strictEqual(liveOrder.accountId, liveAccount.id);

  // Verify routing assertions pass for correct adapters
  routingAssertion.assertOrderRouting(paperOrder, paperAdapter);
  routingAssertion.assertOrderRouting(liveOrder, liveAdapter);

  // Verify routing assertions FAIL for wrong adapters
  assert.throws(
    () => routingAssertion.assertOrderRouting(paperOrder, liveAdapter),
    /CRITICAL ROUTING VIOLATION/,
    'Paper order to live adapter should fail'
  );

  assert.throws(
    () => routingAssertion.assertOrderRouting(liveOrder, paperAdapter),
    /CRITICAL ROUTING VIOLATION/,
    'Live order to paper adapter should fail'
  );
});

// ============================================================================
// TEST 3: Mode Isolation - Account-scoped modes don't cross accounts
// ============================================================================
test('3. Mode isolation: account-scoped modes respect boundaries', async () => {
  // Raise account-scoped cause on paper
  tradingModes.raiseCause({
    causeKey: `test:paper-mode-${paperAccount.id}`,
    mode: 'wind_down',
    sourceModule: 'test',
    clearCondition: 'Test clear',
    scope: 'account',
    accountId: paperAccount.id
  });

  // Get modes for each account
  const paperMode = tradingModes.getCurrentMode({ accountId: paperAccount.id });
  const liveMode = tradingModes.getCurrentMode({ accountId: liveAccount.id });

  // Paper should be wind_down
  assert.strictEqual(paperMode, 'wind_down', 'Paper should be wind_down');
  // Live should be normal
  assert.strictEqual(liveMode, 'normal', 'Live should be normal');

  // Clear and test the reverse
  tradingModes.clearAllCauses({ clearedBy: 'operator:test', reason: 'Phase 8 test' });

  // Raise account-scoped cause on live
  tradingModes.raiseCause({
    causeKey: `test:live-mode-${liveAccount.id}`,
    mode: 'reduce_only',
    sourceModule: 'test',
    clearCondition: 'Test clear',
    scope: 'account',
    accountId: liveAccount.id
  });

  const paperMode2 = tradingModes.getCurrentMode({ accountId: paperAccount.id });
  const liveMode2 = tradingModes.getCurrentMode({ accountId: liveAccount.id });

  // Paper should be normal
  assert.strictEqual(paperMode2, 'normal', 'Paper should be normal');
  // Live should be reduce_only
  assert.strictEqual(liveMode2, 'reduce_only', 'Live should be reduce_only');

  // Global mode should affect both
  tradingModes.raiseCause({
    causeKey: 'test:global-mode',
    mode: 'wind_down',
    sourceModule: 'test',
    clearCondition: 'Test clear',
    scope: 'global'
  });

  const paperMode3 = tradingModes.getCurrentMode({ accountId: paperAccount.id });
  const liveMode3 = tradingModes.getCurrentMode({ accountId: liveAccount.id });

  // Both should be wind_down (more restrictive than reduce_only)
  assert.strictEqual(paperMode3, 'wind_down', 'Paper should be wind_down (global)');
  assert.strictEqual(liveMode3, 'wind_down', 'Live should be wind_down (global > account)');
});

// ============================================================================
// TEST 4: Reconciliation Isolation - Breaks don't cross accounts
// ============================================================================
test('4. Reconciliation isolation: breaks are account-scoped', async () => {
  // Simulate reconciliation break on paper
  tradingModes.raiseCause({
    causeKey: `reconciliation_break:${paperAccount.id}`,
    mode: 'reduce_only',
    sourceModule: 'reconciler',
    clearCondition: 'Reconciliation passes',
    scope: 'account',
    accountId: paperAccount.id
  });

  const paperMode = tradingModes.getCurrentMode({ accountId: paperAccount.id });
  const liveMode = tradingModes.getCurrentMode({ accountId: liveAccount.id });

  // Paper should be reduce_only due to break
  assert.strictEqual(paperMode, 'reduce_only', 'Paper should be reduce_only');
  // Live should be unaffected
  assert.strictEqual(liveMode, 'normal', 'Live should be normal');

  // Clear and test the reverse
  tradingModes.clearAllCauses({ clearedBy: 'operator:test', reason: 'Phase 8 test' });

  // Simulate reconciliation break on live
  tradingModes.raiseCause({
    causeKey: `reconciliation_break:${liveAccount.id}`,
    mode: 'reduce_only',
    sourceModule: 'reconciler',
    clearCondition: 'Reconciliation passes',
    scope: 'account',
    accountId: liveAccount.id
  });

  const paperMode2 = tradingModes.getCurrentMode({ accountId: paperAccount.id });
  const liveMode2 = tradingModes.getCurrentMode({ accountId: liveAccount.id });

  // Paper should be unaffected
  assert.strictEqual(paperMode2, 'normal', 'Paper should be normal');
  // Live should be reduce_only due to break
  assert.strictEqual(liveMode2, 'reduce_only', 'Live should be reduce_only');
});

// ============================================================================
// TEST 5: Live Guard - Verifies correct adapter assignment
// ============================================================================
test('5. Live guard verifies correct adapter assignment', async () => {
  // Paper instance with paper adapter should pass
  const paperInstance = { id: 'inst-guard-paper', accountId: paperAccount.id };
  const paperResult = await liveGuard.verifyInstanceAccount(paperInstance, paperAdapter);
  assert.strictEqual(paperResult.verified, true, 'Paper instance + paper adapter should verify');

  // Live instance with live adapter should pass
  const liveInstance = { id: 'inst-guard-live', accountId: liveAccount.id };
  const liveResult = await liveGuard.verifyInstanceAccount(liveInstance, liveAdapter);
  assert.strictEqual(liveResult.verified, true, 'Live instance + live adapter should verify');

  // Paper instance with live adapter should FAIL
  const crossInstance1 = { id: 'inst-guard-cross1', accountId: paperAccount.id };
  await assert.rejects(
    async () => liveGuard.verifyInstanceAccount(crossInstance1, liveAdapter),
    /REFUSED TO ARM/,
    'Paper instance + live adapter should reject'
  );

  // Live instance with paper adapter should FAIL
  const crossInstance2 = { id: 'inst-guard-cross2', accountId: liveAccount.id };
  await assert.rejects(
    async () => liveGuard.verifyInstanceAccount(crossInstance2, paperAdapter),
    /REFUSED TO ARM/,
    'Live instance + paper adapter should reject'
  );
});

// ============================================================================
// TEST 6: Account ID Validation
// ============================================================================
test('6. Account IDs follow correct conventions', async () => {
  // Get verified account IDs from adapters
  const paperStatus = paperAdapter.getStatus();
  const liveStatus = liveAdapter.getStatus();

  const paperVerified = paperStatus.verifiedAccountId || paperStatus.accountId;
  const liveVerified = liveStatus.verifiedAccountId || liveStatus.accountId;

  // Paper verified ID should start with D
  assert.ok(
    paperVerified.startsWith('D'),
    `Paper verified account ${paperVerified} should start with D`
  );

  // Live verified ID should NOT start with D
  assert.ok(
    !liveVerified.startsWith('D'),
    `Live verified account ${liveVerified} should NOT start with D`
  );

  // They should be different
  assert.notStrictEqual(
    paperVerified,
    liveVerified,
    'Verified account IDs should be different'
  );
});

// ============================================================================
// RUN TESTS
// ============================================================================

async function runTests() {
  console.log('\n=== Phase 8 Isolation Tests (Paper + Live) ===\n');
  console.log('Checking connections...\n');

  // Initialize adapter registry
  try {
    adapterRegistry.init();
  } catch (err) {
    // May already be initialized
  }

  // Check if connections are ready
  const ready = await checkConnections();

  if (!ready) {
    console.log('\n--- Connection Prerequisites Not Met ---\n');
    console.log('These tests require both paper and live gateways to be running.');
    console.log('Ensure:');
    console.log('  1. Paper gateway is running and connected');
    console.log('  2. Live gateway is running and connected');
    console.log('  3. IBKR_LIVE_ENABLED=true is set');
    console.log('\nSkipping connection-dependent tests.\n');
    return { passed: 0, failed: 0, skipped: tests.length };
  }

  console.log(`Paper account: ${paperAccount.id}`);
  console.log(`Live account: ${liveAccount.id}`);
  console.log('');

  let passed = 0;
  let failed = 0;

  for (const { name, fn } of tests) {
    setup();
    try {
      await fn();
      console.log(`  ✓ ${name}`);
      passed++;
    } catch (err) {
      console.log(`  ✗ ${name}`);
      console.log(`    Error: ${err.message}`);
      failed++;
    } finally {
      cleanup();
    }
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed\n`);

  if (failed > 0) {
    process.exit(1);
  }

  return { passed, failed, skipped: 0 };
}

if (require.main === module) {
  runTests();
}

module.exports = { runTests, tests, checkConnections };
