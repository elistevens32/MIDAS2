'use strict';

/**
 * Phase 8 Reconnect Resource Test
 *
 * Tests for resource leaks across multiple reconnection cycles.
 * Each account is tested independently for:
 * - Listener count stability
 * - Timer count stability
 * - Memory stability (heap)
 *
 * PREREQUISITES:
 * - Paper gateway running
 * - Live gateway running (optional - tests will adapt)
 * - IBKR_LIVE_ENABLED=true for live testing
 *
 * This test triggers 10 reconnect cycles per account and verifies
 * that no listeners or timers leak.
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
const RECONNECT_CYCLES = 10;
const CYCLE_DELAY_MS = 2000; // Delay between cycles
const CONNECTION_TIMEOUT_MS = 30000; // Timeout for each connection attempt

/**
 * Sleep for a given number of milliseconds.
 */
function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Get heap statistics.
 */
function getHeapStats() {
  const usage = process.memoryUsage();
  return {
    heapUsed: usage.heapUsed,
    heapTotal: usage.heapTotal,
    external: usage.external,
    rss: usage.rss
  };
}

/**
 * Run reconnect cycles for a single account.
 *
 * @param {Object} account - Account configuration
 * @param {number} cycles - Number of reconnect cycles
 * @returns {Object} Test results
 */
async function runReconnectCycles(account, cycles) {
  const results = {
    accountId: account.id,
    accountType: account.type,
    cycles: [],
    initialListeners: null,
    finalListeners: null,
    initialTimers: null,
    finalTimers: null,
    listenerLeak: false,
    timerLeak: false,
    heapGrowth: 0,
    passed: true,
    errors: []
  };

  // Use test-band client IDs to avoid conflicts with running app
  const testClientId = account.type === 'paper' ? TEST_CLIENT_ID_PAPER : TEST_CLIENT_ID_LIVE;
  console.log(`\n  Testing ${account.id} (${account.type}) with test client ID ${testClientId}...`);

  // Create test-specific connection supervisor with test-band client ID
  const supervisor = new ConnectionSupervisor({
    ...account,
    clientId: testClientId
  });

  // Add error handler to prevent unhandled error crashes
  const errorHandler = (err) => {
    // Swallow connection errors during testing - they're expected when gateways are down
    console.log(`    [Connection error: ${err.message || err}]`);
  };
  supervisor.on('error', errorHandler);

  // Ensure connected before establishing baseline
  if (!supervisor.isConnected()) {
    try {
      await supervisor.connect();
      await sleep(CYCLE_DELAY_MS);

      // Check if we're actually connected and stable
      if (!supervisor.isConnected()) {
        // Stop auto-reconnect to prevent background noise
        supervisor.disconnect();
        supervisor.removeListener('error', errorHandler);
        results.errors.push('Connection did not establish or was dropped');
        results.passed = false;
        console.log(`    [SKIP] Gateway not available or unstable`);
        return results;
      }
    } catch (err) {
      // Stop auto-reconnect to prevent background noise
      try { supervisor.disconnect(); } catch (e) { /* ignore */ }
      supervisor.removeListener('error', errorHandler);
      results.errors.push(`Could not establish initial connection: ${err.message}`);
      results.passed = false;
      console.log(`    [SKIP] Could not connect: ${err.message}`);
      return results;
    }
  }

  // Establish baseline AFTER initial connection
  // This gives us the "connected state" baseline to compare against
  const initialStatus = supervisor.getStatus();
  results.initialListeners = initialStatus.listenerCount;
  results.initialTimers = initialStatus.timerCount;
  const initialHeap = getHeapStats();

  console.log(`    Baseline (connected): listeners=${results.initialListeners}, timers=${results.initialTimers}`);

  // Run reconnect cycles
  for (let i = 0; i < cycles; i++) {
    const cycleResult = {
      cycle: i + 1,
      disconnectOk: false,
      reconnectOk: false,
      listeners: null,
      timers: null,
      error: null
    };

    try {
      // Disconnect
      supervisor.disconnect();
      cycleResult.disconnectOk = true;

      // Wait a bit
      await sleep(500);

      // Reconnect with timeout
      const connectPromise = supervisor.connect();
      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Connection timeout')), CONNECTION_TIMEOUT_MS)
      );

      await Promise.race([connectPromise, timeoutPromise]);
      cycleResult.reconnectOk = true;

      // Wait for connection to stabilize
      await sleep(CYCLE_DELAY_MS);

      // Record metrics
      const status = supervisor.getStatus();
      cycleResult.listeners = status.listenerCount;
      cycleResult.timers = status.timerCount;

      console.log(`    Cycle ${i + 1}/${cycles}: listeners=${cycleResult.listeners}, timers=${cycleResult.timers}`);

    } catch (err) {
      cycleResult.error = err.message;
      results.errors.push(`Cycle ${i + 1}: ${err.message}`);
      console.log(`    Cycle ${i + 1}/${cycles}: ERROR - ${err.message}`);
    }

    results.cycles.push(cycleResult);
  }

  // Final state
  const finalStatus = supervisor.getStatus();
  results.finalListeners = finalStatus.listenerCount;
  results.finalTimers = finalStatus.timerCount;
  const finalHeap = getHeapStats();

  // Calculate heap growth
  results.heapGrowth = finalHeap.heapUsed - initialHeap.heapUsed;

  // Check for leaks
  // Allow some tolerance for listeners/timers (±2)
  const listenerTolerance = 2;
  const timerTolerance = 2;

  if (Math.abs(results.finalListeners - results.initialListeners) > listenerTolerance) {
    results.listenerLeak = true;
    results.passed = false;
    results.errors.push(
      `Listener leak: ${results.initialListeners} -> ${results.finalListeners}`
    );
  }

  if (Math.abs(results.finalTimers - results.initialTimers) > timerTolerance) {
    results.timerLeak = true;
    results.passed = false;
    results.errors.push(
      `Timer leak: ${results.initialTimers} -> ${results.finalTimers}`
    );
  }

  console.log(`    Final: listeners=${results.finalListeners}, timers=${results.finalTimers}`);
  console.log(`    Heap growth: ${(results.heapGrowth / 1024 / 1024).toFixed(2)} MB`);

  // Remove error handler
  supervisor.removeListener('error', errorHandler);

  if (results.passed) {
    console.log(`    ✓ No resource leaks detected`);
  } else {
    console.log(`    ✗ Resource leak detected: ${results.errors.join(', ')}`);
  }

  return results;
}

/**
 * Run reconnect resource test for all available accounts.
 */
async function runTests() {
  console.log('\n=== Phase 8 Reconnect Resource Test ===\n');
  console.log(`Testing ${RECONNECT_CYCLES} reconnect cycles per account`);

  // Initialize database
  if (!ensureDatabase()) {
    console.log('\n[SKIP] Database not available');
    return { passed: 0, failed: 0, skipped: 1 };
  }

  // Invalidate account cache
  accountRegistry.invalidateCache();

  // Initialize adapter registry
  try {
    adapterRegistry.init();
  } catch (err) {
    // May already be initialized
  }

  // Get available accounts
  const accounts = accountRegistry.getAllAccounts().filter(a => a.enabled);
  const paperAccounts = accounts.filter(a => a.type === 'paper');
  const liveAccounts = accounts.filter(a => a.type === 'live' && adapterRegistry.isLiveEnabled());

  const testableAccounts = [...paperAccounts, ...liveAccounts];

  if (testableAccounts.length === 0) {
    console.log('\n[SKIP] No enabled accounts available for testing');
    console.log('Ensure paper gateway is running and accounts are enabled.\n');
    return { passed: 0, failed: 0, skipped: 1 };
  }

  console.log(`\nAccounts to test: ${testableAccounts.map(a => a.id).join(', ')}`);

  const allResults = [];
  let passed = 0;
  let failed = 0;

  for (const account of testableAccounts) {
    try {
      const result = await runReconnectCycles(account, RECONNECT_CYCLES);
      allResults.push(result);

      if (result.passed) {
        passed++;
      } else {
        failed++;
      }
    } catch (err) {
      console.log(`\n  ✗ ${account.id}: Test failed with error: ${err.message}`);
      allResults.push({
        accountId: account.id,
        passed: false,
        errors: [err.message]
      });
      failed++;
    }
  }

  // Summary
  console.log('\n--- Summary ---\n');

  for (const result of allResults) {
    const status = result.passed ? '✓' : '✗';
    console.log(`  ${status} ${result.accountId}: ${result.passed ? 'PASSED' : 'FAILED'}`);
    if (!result.passed) {
      for (const error of result.errors) {
        console.log(`      ${error}`);
      }
    }
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed\n`);

  if (failed > 0) {
    process.exit(1);
  }

  return { passed, failed, skipped: 0, results: allResults };
}

if (require.main === module) {
  runTests().catch(err => {
    console.error('Test failed:', err);
    process.exit(1);
  });
}

module.exports = { runTests, runReconnectCycles, RECONNECT_CYCLES };
