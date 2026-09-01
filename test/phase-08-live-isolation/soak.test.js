'use strict';

/**
 * Phase 8 Soak Test
 *
 * Long-running test to verify heap stability and no resource leakage
 * over extended periods. Default duration is 24 hours.
 *
 * PREREQUISITES:
 * - Paper gateway running
 * - Live gateway running
 * - IBKR_LIVE_ENABLED=true
 *
 * The test monitors:
 * - Heap usage over time
 * - Listener counts per adapter
 * - Timer counts per adapter
 * - Connection stability
 *
 * Configurable via environment:
 * - SOAK_DURATION_HOURS: Test duration (default: 24)
 * - SOAK_SAMPLE_INTERVAL_MS: Sample interval (default: 60000)
 * - SOAK_HEAP_GROWTH_THRESHOLD_MB: Max allowed heap growth (default: 100)
 */

const fs = require('fs');
const path = require('path');
const db = require('../../src/core/db');
const accountRegistry = require('../../src/core/account-registry');
const adapterRegistry = require('../../src/broker/adapter-registry');
const ConnectionSupervisor = require('../../src/broker/connection-supervisor');
const { CLIENT_ID_BANDS } = require('../../config/client-id-bands');

// Database path
const REAL_DB_PATH = path.join(__dirname, '../../data/midas.db');

// Test-band client IDs (100-109) to avoid conflicts with running app (1-9)
const TEST_CLIENT_ID_PAPER = CLIENT_ID_BANDS.test.defaults.paper; // 101
const TEST_CLIENT_ID_LIVE = CLIENT_ID_BANDS.test.defaults.live;   // 102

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

// Default configuration
const DEFAULT_DURATION_HOURS = 24;
const DEFAULT_SAMPLE_INTERVAL_MS = 60000;
const DEFAULT_HEAP_GROWTH_THRESHOLD_MB = 100;

// Output directory for soak test results
const OUTPUT_DIR = path.join(__dirname, 'soak-results');

/**
 * Get current heap statistics.
 */
function getHeapStats() {
  const usage = process.memoryUsage();
  return {
    timestamp: Date.now(),
    heapUsedMB: usage.heapUsed / 1024 / 1024,
    heapTotalMB: usage.heapTotal / 1024 / 1024,
    externalMB: usage.external / 1024 / 1024,
    rssMB: usage.rss / 1024 / 1024
  };
}

/**
 * Get adapter metrics.
 */
function getAdapterMetrics(adapter) {
  try {
    const status = adapter.getStatus();
    return {
      accountId: status.accountId,
      connected: status.connected,
      listenerCount: status.listenerCount,
      timerCount: status.timerCount,
      disconnectsToday: status.disconnectsToday,
      reconnectAttempts: status.reconnectAttempts
    };
  } catch (err) {
    return {
      error: err.message
    };
  }
}

/**
 * Sample current state.
 */
function sample(adapters) {
  const heap = getHeapStats();
  const adapterMetrics = adapters.map(a => getAdapterMetrics(a));

  return {
    timestamp: heap.timestamp,
    heap,
    adapters: adapterMetrics
  };
}

/**
 * Format duration for display.
 */
function formatDuration(ms) {
  const hours = Math.floor(ms / (60 * 60 * 1000));
  const minutes = Math.floor((ms % (60 * 60 * 1000)) / (60 * 1000));
  const seconds = Math.floor((ms % (60 * 1000)) / 1000);
  return `${hours}h ${minutes}m ${seconds}s`;
}

/**
 * Analyze results for leaks.
 * @param {Array} samples - Collected samples
 * @param {Object} initialState - Initial state (unused, kept for API compatibility)
 * @param {number} heapThresholdMB - Maximum allowed heap growth in MB
 */
function analyzeResults(samples, initialState, heapThresholdMB = DEFAULT_HEAP_GROWTH_THRESHOLD_MB) {
  const analysis = {
    duration: samples.length > 0
      ? samples[samples.length - 1].timestamp - samples[0].timestamp
      : 0,
    sampleCount: samples.length,
    heapGrowthMB: 0,
    maxHeapMB: 0,
    minHeapMB: Infinity,
    listenerLeaks: [],
    timerLeaks: [],
    connectionIssues: [],
    passed: true
  };

  if (samples.length === 0) {
    analysis.passed = false;
    return analysis;
  }

  // Heap analysis
  const firstHeap = samples[0].heap.heapUsedMB;
  const lastHeap = samples[samples.length - 1].heap.heapUsedMB;
  analysis.heapGrowthMB = lastHeap - firstHeap;

  for (const sample of samples) {
    if (sample.heap.heapUsedMB > analysis.maxHeapMB) {
      analysis.maxHeapMB = sample.heap.heapUsedMB;
    }
    if (sample.heap.heapUsedMB < analysis.minHeapMB) {
      analysis.minHeapMB = sample.heap.heapUsedMB;
    }
  }

  // Check heap growth threshold
  if (analysis.heapGrowthMB > heapThresholdMB) {
    analysis.passed = false;
    analysis.listenerLeaks.push(
      `Heap grew ${analysis.heapGrowthMB.toFixed(2)} MB, exceeds threshold of ${heapThresholdMB} MB`
    );
  }

  // Adapter analysis - compare first and last samples
  const firstSample = samples[0];
  const lastSample = samples[samples.length - 1];

  for (let i = 0; i < firstSample.adapters.length; i++) {
    const first = firstSample.adapters[i];
    const last = lastSample.adapters[i];

    if (first.error || last.error) continue;

    // Check listener leaks (allow tolerance of 2)
    if (last.listenerCount - first.listenerCount > 2) {
      analysis.passed = false;
      analysis.listenerLeaks.push(
        `${first.accountId}: listeners ${first.listenerCount} -> ${last.listenerCount}`
      );
    }

    // Check timer leaks (allow tolerance of 2)
    if (last.timerCount - first.timerCount > 2) {
      analysis.passed = false;
      analysis.timerLeaks.push(
        `${first.accountId}: timers ${first.timerCount} -> ${last.timerCount}`
      );
    }

    // Check for connection issues
    if (!last.connected) {
      analysis.connectionIssues.push(`${first.accountId}: not connected at end of test`);
    }
  }

  return analysis;
}

/**
 * Run the soak test.
 */
async function runSoakTest(config = {}) {
  // Configuration with defaults
  const DURATION_HOURS = config.durationHours ||
    parseFloat(process.env.SOAK_DURATION_HOURS) || DEFAULT_DURATION_HOURS;
  const SAMPLE_INTERVAL_MS = config.sampleIntervalMs ||
    parseInt(process.env.SOAK_SAMPLE_INTERVAL_MS) || DEFAULT_SAMPLE_INTERVAL_MS;
  const HEAP_GROWTH_THRESHOLD_MB = config.heapGrowthThresholdMB ||
    parseFloat(process.env.SOAK_HEAP_GROWTH_THRESHOLD_MB) || DEFAULT_HEAP_GROWTH_THRESHOLD_MB;
  const DURATION_MS = DURATION_HOURS * 60 * 60 * 1000;

  console.log('\n=== Phase 8 Soak Test ===\n');
  console.log(`Duration: ${DURATION_HOURS} hours`);
  console.log(`Sample interval: ${SAMPLE_INTERVAL_MS / 1000} seconds`);
  console.log(`Heap growth threshold: ${HEAP_GROWTH_THRESHOLD_MB} MB`);
  console.log('');

  // Initialize database
  if (!ensureDatabase()) {
    console.log('[SKIP] Database not available');
    return { passed: false, skipped: true };
  }

  // Invalidate account cache
  accountRegistry.invalidateCache();

  // Create output directory
  if (!fs.existsSync(OUTPUT_DIR)) {
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  }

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

  if (paperAccounts.length === 0) {
    console.log('[SKIP] No enabled paper accounts');
    return { passed: false, skipped: true };
  }

  // Create test-specific connection supervisors with test-band client IDs
  // This allows the soak test to run alongside the production app
  const adapters = [];
  for (const account of [...paperAccounts, ...liveAccounts]) {
    try {
      const testClientId = account.type === 'paper' ? TEST_CLIENT_ID_PAPER : TEST_CLIENT_ID_LIVE;
      const supervisor = new ConnectionSupervisor({
        ...account,
        clientId: testClientId
      });

      // Wrap in adapter-like object for compatibility
      const adapter = {
        accountId: account.id,
        accountType: account.type,
        supervisor,
        isConnected: () => supervisor.isConnected(),
        getStatus: () => supervisor.getStatus()
      };

      adapters.push(adapter);
      console.log(`Monitoring: ${account.id} (${account.type}) with test client ID ${testClientId}`);
    } catch (err) {
      console.log(`Could not create supervisor for ${account.id}: ${err.message}`);
    }
  }

  if (adapters.length === 0) {
    console.log('[SKIP] No adapters available');
    return { passed: false, skipped: true };
  }

  console.log('');

  // Collect samples
  const samples = [];
  const startTime = Date.now();
  const endTime = startTime + DURATION_MS;

  // Initial sample
  const initialState = sample(adapters);
  samples.push(initialState);

  console.log('Initial state:');
  console.log(`  Heap: ${initialState.heap.heapUsedMB.toFixed(2)} MB`);
  for (const a of initialState.adapters) {
    if (a.error) {
      console.log(`  ${a.accountId || 'Unknown'}: ERROR - ${a.error}`);
    } else {
      console.log(`  ${a.accountId}: listeners=${a.listenerCount}, timers=${a.timerCount}, connected=${a.connected}`);
    }
  }
  console.log('');

  // Sample loop
  let lastProgressTime = startTime;
  const progressIntervalMs = 60 * 60 * 1000; // Report progress every hour

  console.log('Running soak test...');
  console.log('Press Ctrl+C to stop early and analyze results.\n');

  // Handle early termination
  let terminated = false;
  process.on('SIGINT', () => {
    console.log('\n\nReceived SIGINT, stopping test early...\n');
    terminated = true;
  });

  while (Date.now() < endTime && !terminated) {
    await new Promise(resolve => setTimeout(resolve, SAMPLE_INTERVAL_MS));

    const currentSample = sample(adapters);
    samples.push(currentSample);

    // Force GC if available (node --expose-gc)
    if (global.gc) {
      global.gc();
    }

    // Progress report
    const now = Date.now();
    if (now - lastProgressTime >= progressIntervalMs) {
      const elapsed = formatDuration(now - startTime);
      const remaining = formatDuration(endTime - now);
      console.log(`  [${elapsed} elapsed, ${remaining} remaining] Heap: ${currentSample.heap.heapUsedMB.toFixed(2)} MB`);
      lastProgressTime = now;
    }
  }

  // Final sample
  const finalSample = sample(adapters);
  samples.push(finalSample);

  // Analyze results
  const analysis = analyzeResults(samples, initialState, HEAP_GROWTH_THRESHOLD_MB);

  // Write results to file
  const resultFile = path.join(OUTPUT_DIR, `soak-${startTime}.json`);
  fs.writeFileSync(resultFile, JSON.stringify({
    startTime,
    endTime: Date.now(),
    configuration: {
      durationHours: DURATION_HOURS,
      sampleIntervalMs: SAMPLE_INTERVAL_MS,
      heapGrowthThresholdMB: HEAP_GROWTH_THRESHOLD_MB
    },
    analysis,
    sampleCount: samples.length,
    // Only include first/last samples to keep file size reasonable
    firstSample: samples[0],
    lastSample: samples[samples.length - 1]
  }, null, 2));

  // Report results
  console.log('\n=== Soak Test Results ===\n');
  console.log(`Duration: ${formatDuration(analysis.duration)}`);
  console.log(`Samples collected: ${analysis.sampleCount}`);
  console.log('');

  console.log('Heap Analysis:');
  console.log(`  Initial: ${samples[0].heap.heapUsedMB.toFixed(2)} MB`);
  console.log(`  Final: ${samples[samples.length - 1].heap.heapUsedMB.toFixed(2)} MB`);
  console.log(`  Growth: ${analysis.heapGrowthMB.toFixed(2)} MB`);
  console.log(`  Min: ${analysis.minHeapMB.toFixed(2)} MB`);
  console.log(`  Max: ${analysis.maxHeapMB.toFixed(2)} MB`);
  console.log('');

  if (analysis.listenerLeaks.length > 0) {
    console.log('Listener Leaks:');
    for (const leak of analysis.listenerLeaks) {
      console.log(`  ✗ ${leak}`);
    }
    console.log('');
  }

  if (analysis.timerLeaks.length > 0) {
    console.log('Timer Leaks:');
    for (const leak of analysis.timerLeaks) {
      console.log(`  ✗ ${leak}`);
    }
    console.log('');
  }

  if (analysis.connectionIssues.length > 0) {
    console.log('Connection Issues:');
    for (const issue of analysis.connectionIssues) {
      console.log(`  ✗ ${issue}`);
    }
    console.log('');
  }

  console.log(`Results written to: ${resultFile}`);
  console.log('');

  if (analysis.passed) {
    console.log('✓ SOAK TEST PASSED: No leaks detected\n');
  } else {
    console.log('✗ SOAK TEST FAILED: Resource leaks detected\n');
    process.exit(1);
  }

  return { passed: analysis.passed, analysis };
}

/**
 * Run a quick soak test (5 minutes) for CI/automated testing.
 */
async function runQuickSoak() {
  // Quick test configuration: 5 minutes with 10-second samples
  return runSoakTest({
    durationHours: 0.0833, // 5 minutes
    sampleIntervalMs: 10000 // 10 seconds
  });
}

if (require.main === module) {
  // Check for --quick flag
  if (process.argv.includes('--quick')) {
    runQuickSoak().catch(err => {
      console.error('Soak test failed:', err);
      process.exit(1);
    });
  } else {
    runSoakTest().catch(err => {
      console.error('Soak test failed:', err);
      process.exit(1);
    });
  }
}

module.exports = { runSoakTest, runQuickSoak, analyzeResults };
