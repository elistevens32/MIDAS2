'use strict';

/**
 * Phase 8 Connection Independence Test
 *
 * Verifies that paper and live connections are truly independent:
 * - Killing paper leaves live at ready
 * - Killing live leaves paper at ready
 *
 * PREREQUISITES:
 * - Both paper and live gateways running
 * - IBKR_LIVE_ENABLED=true
 *
 * IMPORTANT: This test manipulates real connections. Run with care.
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const db = require('../../src/core/db');
const accountRegistry = require('../../src/core/account-registry');
const adapterRegistry = require('../../src/broker/adapter-registry');
const ConnectionSupervisor = require('../../src/broker/connection-supervisor');
const { CLIENT_ID_BANDS } = require('../../config/client-id-bands');

// Test-band client IDs (100-109) to avoid conflicts with running app (1-9)
const TEST_CLIENT_ID_PAPER = CLIENT_ID_BANDS.test.defaults.paper; // 101
const TEST_CLIENT_ID_LIVE = CLIENT_ID_BANDS.test.defaults.live;   // 102

// Database path
const REAL_DB_PATH = path.join(__dirname, '../../data/midas.db');

/**
 * Initialize database if not already initialized.
 */
function ensureDatabase() {
  if (db.isInitialized()) {
    return true;
  }
  if (!fs.existsSync(REAL_DB_PATH)) {
    console.log(`[SKIP] Database not found at ${REAL_DB_PATH}`);
    return false;
  }
  try {
    db.initDb({ path: REAL_DB_PATH });
    return true;
  } catch (err) {
    console.log(`[SKIP] Failed to initialize database: ${err.message}`);
    return false;
  }
}

// Configuration
const DISCONNECT_SETTLE_MS = 2000; // Time to wait after disconnect
const RECONNECT_TIMEOUT_MS = 30000; // Timeout for reconnection

/**
 * Sleep for a given number of milliseconds.
 */
function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Check if adapter is connected.
 */
function isConnected(adapter) {
  try {
    return adapter.isConnected && adapter.isConnected();
  } catch {
    return false;
  }
}

/**
 * Get adapter status safely.
 */
function getStatus(adapter) {
  try {
    return adapter.getStatus();
  } catch (err) {
    return { error: err.message };
  }
}

/**
 * Test that killing one connection doesn't affect the other.
 */
async function testConnectionIndependence() {
  console.log('\n=== Phase 8 Connection Independence Test ===\n');

  // Initialize database
  if (!ensureDatabase()) {
    console.log('[SKIP] Database not available');
    return { passed: false, skipped: true };
  }

  // Invalidate account cache
  accountRegistry.invalidateCache();

  // Initialize adapter registry
  try {
    adapterRegistry.init();
  } catch (err) {
    // May already be initialized
  }

  // Get accounts
  const accounts = accountRegistry.getAllAccounts().filter(a => a.enabled);
  const paperAccount = accounts.find(a => a.type === 'paper');
  const liveAccount = accounts.find(a => a.type === 'live' && adapterRegistry.isLiveEnabled());

  if (!paperAccount) {
    console.log('[SKIP] No enabled paper account found');
    return { passed: false, skipped: true };
  }

  if (!liveAccount) {
    console.log('[SKIP] No enabled live account found or IBKR_LIVE_ENABLED is not true');
    return { passed: false, skipped: true };
  }

  // Create test-specific connection supervisors with test-band client IDs
  // This allows the test to run alongside the production app
  console.log(`Using test-band client IDs: paper=${TEST_CLIENT_ID_PAPER}, live=${TEST_CLIENT_ID_LIVE}`);

  const paperSupervisor = new ConnectionSupervisor({
    ...paperAccount,
    clientId: TEST_CLIENT_ID_PAPER
  });

  const liveSupervisor = new ConnectionSupervisor({
    ...liveAccount,
    clientId: TEST_CLIENT_ID_LIVE
  });

  // Add error handlers
  paperSupervisor.on('error', () => {});
  liveSupervisor.on('error', () => {});

  // Wrap in adapter-like objects for compatibility
  let paperAdapter = {
    accountId: paperAccount.id,
    accountType: paperAccount.type,
    supervisor: paperSupervisor,
    isConnected: () => paperSupervisor.isConnected(),
    getStatus: () => paperSupervisor.getStatus()
  };

  let liveAdapter = {
    accountId: liveAccount.id,
    accountType: liveAccount.type,
    supervisor: liveSupervisor,
    isConnected: () => liveSupervisor.isConnected(),
    getStatus: () => liveSupervisor.getStatus()
  };

  // Connect both
  console.log('Connecting paper...');
  try {
    await paperSupervisor.connect();
  } catch (err) {
    console.log(`[SKIP] Paper connection failed: ${err.message}`);
    return { passed: false, skipped: true };
  }

  console.log('Connecting live...');
  try {
    await liveSupervisor.connect();
  } catch (err) {
    console.log(`[SKIP] Live connection failed: ${err.message}`);
    paperSupervisor.disconnect();
    return { passed: false, skipped: true };
  }

  // Verify both are connected initially
  await new Promise(resolve => setTimeout(resolve, 1000));

  if (!isConnected(paperAdapter)) {
    console.log('[SKIP] Paper adapter not connected after connect attempt');
    return { passed: false, skipped: true };
  }

  if (!isConnected(liveAdapter)) {
    console.log('[SKIP] Live adapter not connected after connect attempt');
    return { passed: false, skipped: true };
  }

  console.log('Initial state:');
  console.log(`  Paper (${paperAccount.id}): connected`);
  console.log(`  Live (${liveAccount.id}): connected`);
  console.log('');

  let passed = true;
  const results = [];

  // ============================================================================
  // TEST 1: Killing paper leaves live at ready
  // ============================================================================
  console.log('Test 1: Killing paper leaves live at ready...');

  try {
    // Disconnect paper
    paperAdapter.supervisor.disconnect();
    await sleep(DISCONNECT_SETTLE_MS);

    // Check paper is disconnected
    const paperDisconnected = !isConnected(paperAdapter);
    console.log(`  Paper disconnected: ${paperDisconnected}`);

    // Check live is still connected
    const liveStillConnected = isConnected(liveAdapter);
    console.log(`  Live still connected: ${liveStillConnected}`);

    if (!paperDisconnected) {
      results.push({ test: 1, passed: false, reason: 'Paper did not disconnect' });
      passed = false;
    } else if (!liveStillConnected) {
      results.push({ test: 1, passed: false, reason: 'Live disconnected when paper was killed' });
      passed = false;
    } else {
      results.push({ test: 1, passed: true });
      console.log('  ✓ Passed: Live remained connected');
    }

    // Reconnect paper
    console.log('  Reconnecting paper...');
    await paperAdapter.supervisor.connect();
    await sleep(DISCONNECT_SETTLE_MS);

    if (!isConnected(paperAdapter)) {
      console.log('  WARNING: Paper did not reconnect');
    } else {
      console.log('  Paper reconnected');
    }

  } catch (err) {
    results.push({ test: 1, passed: false, reason: err.message });
    passed = false;
    console.log(`  ✗ Error: ${err.message}`);
  }

  console.log('');

  // ============================================================================
  // TEST 2: Killing live leaves paper at ready
  // ============================================================================
  console.log('Test 2: Killing live leaves paper at ready...');

  try {
    // Ensure both are connected
    if (!isConnected(paperAdapter)) {
      await paperAdapter.supervisor.connect();
      await sleep(DISCONNECT_SETTLE_MS);
    }
    if (!isConnected(liveAdapter)) {
      await liveAdapter.supervisor.connect();
      await sleep(DISCONNECT_SETTLE_MS);
    }

    // Disconnect live
    liveAdapter.supervisor.disconnect();
    await sleep(DISCONNECT_SETTLE_MS);

    // Check live is disconnected
    const liveDisconnected = !isConnected(liveAdapter);
    console.log(`  Live disconnected: ${liveDisconnected}`);

    // Check paper is still connected
    const paperStillConnected = isConnected(paperAdapter);
    console.log(`  Paper still connected: ${paperStillConnected}`);

    if (!liveDisconnected) {
      results.push({ test: 2, passed: false, reason: 'Live did not disconnect' });
      passed = false;
    } else if (!paperStillConnected) {
      results.push({ test: 2, passed: false, reason: 'Paper disconnected when live was killed' });
      passed = false;
    } else {
      results.push({ test: 2, passed: true });
      console.log('  ✓ Passed: Paper remained connected');
    }

    // Reconnect live
    console.log('  Reconnecting live...');
    await liveAdapter.supervisor.connect();
    await sleep(DISCONNECT_SETTLE_MS);

    if (!isConnected(liveAdapter)) {
      console.log('  WARNING: Live did not reconnect');
    } else {
      console.log('  Live reconnected');
    }

  } catch (err) {
    results.push({ test: 2, passed: false, reason: err.message });
    passed = false;
    console.log(`  ✗ Error: ${err.message}`);
  }

  console.log('');

  // ============================================================================
  // Summary
  // ============================================================================
  console.log('=== Results ===\n');

  for (const result of results) {
    const status = result.passed ? '✓' : '✗';
    console.log(`  ${status} Test ${result.test}: ${result.passed ? 'PASSED' : `FAILED - ${result.reason}`}`);
  }

  console.log('');

  if (passed) {
    console.log('✓ CONNECTION INDEPENDENCE VERIFIED\n');
  } else {
    console.log('✗ CONNECTION INDEPENDENCE TEST FAILED\n');
    process.exit(1);
  }

  return { passed, results };
}

if (require.main === module) {
  testConnectionIndependence().catch(err => {
    console.error('Test failed:', err);
    process.exit(1);
  });
}

module.exports = { testConnectionIndependence };
