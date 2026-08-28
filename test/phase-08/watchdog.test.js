'use strict';

/**
 * Watchdog tests for Phase 8.
 *
 * Tests health monitoring and alert generation.
 * Every alert must state what happened AND what to do.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const migrations = require('../../src/core/migrations');
const watchdog = require('../../src/safety/watchdog');

const migrationsDir = path.join(__dirname, '../../migrations');

let testDbPath;
let testDbDir;

function setup() {
  testDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'midas-test-'));
  testDbPath = path.join(testDbDir, 'test.db');

  db.resetDb();
  db.initDb({ path: testDbPath, walMode: true });
  migrations.migrateUp(migrationsDir);
  clock.setTestTime(1700000000000);
  watchdog.reset();
}

function cleanup() {
  db.closeDb();
  clock.resetToLive();
  watchdog.reset();
  if (testDbDir && fs.existsSync(testDbDir)) {
    fs.rmSync(testDbDir, { recursive: true, force: true });
  }
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// ===========================================================================
// Basic Checks
// ===========================================================================

test('runChecks returns results for all check types', async () => {
  const results = await watchdog.runChecks();

  assert.ok(results.timestamp);
  assert.ok(results.checks);
  assert.ok(watchdog.CHECK_TYPE.NAKED_POSITION in results.checks);
  assert.ok(watchdog.CHECK_TYPE.STALE_DATA in results.checks);
  assert.ok(watchdog.CHECK_TYPE.INFLIGHT_TIMEOUT in results.checks);
  assert.ok(watchdog.CHECK_TYPE.CONNECTION in results.checks);
});

test('runChecks logs event', async () => {
  await watchdog.runChecks();

  const event = db.queryOne(`
    SELECT * FROM events WHERE type = 'watchdog' ORDER BY id DESC LIMIT 1
  `);

  assert.ok(event);
  const detail = JSON.parse(event.detail);
  assert.strictEqual(detail.type, 'watchdog_check');
});

test('checks without callbacks are skipped', async () => {
  const results = await watchdog.runChecks();

  assert.strictEqual(results.checks[watchdog.CHECK_TYPE.NAKED_POSITION].skipped, true);
  assert.strictEqual(results.checks[watchdog.CHECK_TYPE.STALE_DATA].skipped, true);
});

// ===========================================================================
// Naked Position Detection
// ===========================================================================

test('detects naked position after grace period', async () => {
  const now = clock.now();

  watchdog.init({
    nakedGracePeriodMs: 5000,
    getPositions: async () => [
      {
        symbol: 'SPY',
        quantity: 100,
        openedAt: now - 10000, // 10 seconds ago
        entryOrderId: 'order-001'
      }
    ],
    getBracketOrders: async () => [] // No brackets
  });

  const result = await watchdog.runSingleCheck(watchdog.CHECK_TYPE.NAKED_POSITION);

  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.nakedPositions.length, 1);
  assert.strictEqual(result.nakedPositions[0].symbol, 'SPY');
});

test('ignores position within grace period', async () => {
  const now = clock.now();

  watchdog.init({
    nakedGracePeriodMs: 10000,
    getPositions: async () => [
      {
        symbol: 'SPY',
        quantity: 100,
        openedAt: now - 5000, // 5 seconds ago, within grace
        entryOrderId: 'order-001'
      }
    ],
    getBracketOrders: async () => []
  });

  const result = await watchdog.runSingleCheck(watchdog.CHECK_TYPE.NAKED_POSITION);

  assert.strictEqual(result.ok, true);
});

test('position with bracket is not naked', async () => {
  const now = clock.now();

  watchdog.init({
    nakedGracePeriodMs: 5000,
    getPositions: async () => [
      {
        symbol: 'SPY',
        quantity: 100,
        openedAt: now - 10000,
        entryOrderId: 'order-001'
      }
    ],
    getBracketOrders: async () => [
      { symbol: 'SPY', parentId: 'order-001', orderType: 'STP' }
    ]
  });

  const result = await watchdog.runSingleCheck(watchdog.CHECK_TYPE.NAKED_POSITION);

  assert.strictEqual(result.ok, true);
});

test('naked position raises alert with what to do', async () => {
  const now = clock.now();

  watchdog.init({
    nakedGracePeriodMs: 1000,
    getPositions: async () => [
      { symbol: 'QQQ', quantity: 50, openedAt: now - 5000, entryOrderId: 'x' }
    ],
    getBracketOrders: async () => []
  });

  await watchdog.runChecks();

  const alert = db.queryOne(`
    SELECT * FROM outbox WHERE alert_key = 'watchdog:naked_position'
  `);

  assert.ok(alert);
  assert.strictEqual(alert.severity, 'warning');
  assert.ok(alert.message.includes('NAKED POSITION'));
  assert.ok(alert.message.includes('QQQ'));
  assert.ok(alert.message.includes('WHAT HAPPENED'));
  assert.ok(alert.message.includes('WHAT TO DO'));
  assert.ok(alert.message.includes('RUNBOOK'));
});

test('naked position raises trading mode cause', async () => {
  const now = clock.now();
  let raisedCause = null;

  watchdog.init({
    nakedGracePeriodMs: 1000,
    getPositions: async () => [
      { symbol: 'SPY', quantity: 100, openedAt: now - 5000, entryOrderId: 'x' }
    ],
    getBracketOrders: async () => [],
    raiseCause: (cause) => { raisedCause = cause; }
  });

  const results = await watchdog.runChecks();

  assert.ok(raisedCause);
  assert.strictEqual(raisedCause.causeId, 'naked_position');
  assert.strictEqual(raisedCause.mode, 'reduce_only');
  assert.ok(results.causesRaised.length > 0);
});

// ===========================================================================
// Stale Data Detection
// ===========================================================================

test('detects stale market data', async () => {
  watchdog.init({
    staleDataMs: 10000,
    getMarketDataAge: async () => ({
      maxAgeMs: 30000,
      staleSymbols: [{ symbol: 'SPY', ageMs: 30000 }]
    })
  });

  const result = await watchdog.runSingleCheck(watchdog.CHECK_TYPE.STALE_DATA);

  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.maxAgeMs, 30000);
});

test('fresh market data passes', async () => {
  watchdog.init({
    staleDataMs: 30000,
    getMarketDataAge: async () => ({
      maxAgeMs: 5000,
      staleSymbols: []
    })
  });

  const result = await watchdog.runSingleCheck(watchdog.CHECK_TYPE.STALE_DATA);

  assert.strictEqual(result.ok, true);
});

test('stale data raises alert with what to do', async () => {
  watchdog.init({
    staleDataMs: 5000,
    getMarketDataAge: async () => ({
      maxAgeMs: 60000,
      staleSymbols: [{ symbol: 'AAPL', ageMs: 60000 }]
    })
  });

  await watchdog.runChecks();

  const alert = db.queryOne(`
    SELECT * FROM outbox WHERE alert_key = 'watchdog:stale_data'
  `);

  assert.ok(alert);
  assert.strictEqual(alert.severity, 'warning');
  assert.ok(alert.message.includes('STALE MARKET DATA'));
  assert.ok(alert.message.includes('WHAT HAPPENED'));
  assert.ok(alert.message.includes('WHAT TO DO'));
  assert.ok(alert.message.includes('RUNBOOK'));
});

test('stale data raises reduce_only cause', async () => {
  let raisedCause = null;

  watchdog.init({
    staleDataMs: 5000,
    getMarketDataAge: async () => ({ maxAgeMs: 60000 }),
    raiseCause: (cause) => { raisedCause = cause; }
  });

  await watchdog.runChecks();

  assert.ok(raisedCause);
  assert.strictEqual(raisedCause.causeId, 'stale_market_data');
  assert.strictEqual(raisedCause.mode, 'reduce_only');
});

// ===========================================================================
// In-Flight Timeout Detection
// ===========================================================================

test('detects in-flight order timeout', async () => {
  const now = clock.now();

  watchdog.init({
    inflightTimeoutMs: 60000,
    getInFlightOrders: async () => [
      { clientOrderId: 'order-001', submittedAt: now - 120000 } // 2 minutes ago
    ]
  });

  const result = await watchdog.runSingleCheck(watchdog.CHECK_TYPE.INFLIGHT_TIMEOUT);

  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.timedOutOrders.length, 1);
});

test('recent in-flight order passes', async () => {
  const now = clock.now();

  watchdog.init({
    inflightTimeoutMs: 120000,
    getInFlightOrders: async () => [
      { clientOrderId: 'order-001', submittedAt: now - 30000 } // 30 seconds ago
    ]
  });

  const result = await watchdog.runSingleCheck(watchdog.CHECK_TYPE.INFLIGHT_TIMEOUT);

  assert.strictEqual(result.ok, true);
});

test('in-flight timeout raises error alert with what to do', async () => {
  const now = clock.now();

  watchdog.init({
    inflightTimeoutMs: 60000,
    getInFlightOrders: async () => [
      { clientOrderId: 'stuck-order', submittedAt: now - 180000 }
    ]
  });

  await watchdog.runChecks();

  const alert = db.queryOne(`
    SELECT * FROM outbox WHERE alert_key = 'watchdog:inflight_timeout'
  `);

  assert.ok(alert);
  assert.strictEqual(alert.severity, 'error');
  assert.ok(alert.message.includes('IN-FLIGHT ORDER TIMEOUT'));
  assert.ok(alert.message.includes('stuck-order'));
  assert.ok(alert.message.includes('WHAT HAPPENED'));
  assert.ok(alert.message.includes('WHAT TO DO'));
  assert.ok(alert.message.includes('RUNBOOK'));
});

// ===========================================================================
// Connection Detection
// ===========================================================================

test('detects connection loss', async () => {
  watchdog.init({
    getConnectionStatus: async () => ({
      connected: false,
      reason: 'Socket closed'
    })
  });

  const result = await watchdog.runSingleCheck(watchdog.CHECK_TYPE.CONNECTION);

  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.status.connected, false);
});

test('connection ok passes', async () => {
  watchdog.init({
    getConnectionStatus: async () => ({
      connected: true
    })
  });

  const result = await watchdog.runSingleCheck(watchdog.CHECK_TYPE.CONNECTION);

  assert.strictEqual(result.ok, true);
});

test('connection loss raises error alert with what to do', async () => {
  watchdog.init({
    getConnectionStatus: async () => ({
      connected: false,
      reason: 'Gateway not running'
    })
  });

  await watchdog.runChecks();

  const alert = db.queryOne(`
    SELECT * FROM outbox WHERE alert_key = 'watchdog:connection_lost'
  `);

  assert.ok(alert);
  assert.strictEqual(alert.severity, 'error');
  assert.ok(alert.message.includes('BROKER CONNECTION LOST'));
  assert.ok(alert.message.includes('Gateway not running'));
  assert.ok(alert.message.includes('WHAT HAPPENED'));
  assert.ok(alert.message.includes('WHAT TO DO'));
  assert.ok(alert.message.includes('RUNBOOK'));
});

test('connection loss raises wind_down cause', async () => {
  let raisedCause = null;

  watchdog.init({
    getConnectionStatus: async () => ({ connected: false, reason: 'test' }),
    raiseCause: (cause) => { raisedCause = cause; }
  });

  await watchdog.runChecks();

  assert.ok(raisedCause);
  assert.strictEqual(raisedCause.causeId, 'connection_lost');
  assert.strictEqual(raisedCause.mode, 'wind_down');
});

// ===========================================================================
// Status
// ===========================================================================

test('getStatus returns comprehensive status', async () => {
  await watchdog.runChecks();

  const status = watchdog.getStatus();

  assert.ok(status.lastCheckTime);
  assert.ok(status.checkResults);
  assert.ok(status.thresholds);
  assert.ok(status.thresholds.staleDataMs);
});

test('getLastCheckResults returns last results', async () => {
  watchdog.init({
    getConnectionStatus: async () => ({ connected: true })
  });

  await watchdog.runChecks();

  const results = watchdog.getLastCheckResults();

  assert.ok(results.timestamp);
  assert.strictEqual(results.checks[watchdog.CHECK_TYPE.CONNECTION].ok, true);
});

// ===========================================================================
// History
// ===========================================================================

test('getHistory returns watchdog events', async () => {
  await watchdog.runChecks();
  clock.advanceTestTime(1000);
  await watchdog.runChecks();

  const history = watchdog.getHistory({ limit: 5 });

  assert.strictEqual(history.length, 2);
  assert.strictEqual(history[0].detail.type, 'watchdog_check');
});

// ===========================================================================
// Error Handling
// ===========================================================================

test('check errors are captured', async () => {
  watchdog.init({
    getPositions: async () => {
      throw new Error('Database error');
    },
    getBracketOrders: async () => []
  });

  const results = await watchdog.runChecks();

  assert.strictEqual(results.checks[watchdog.CHECK_TYPE.NAKED_POSITION].ok, false);
  assert.ok(results.checks[watchdog.CHECK_TYPE.NAKED_POSITION].error.includes('Database'));
});

// ===========================================================================
// Run tests
// ===========================================================================

async function runTests() {
  console.log('\n=== Watchdog Tests (Phase 8) ===\n');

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
      console.log(`    ${err.message}`);
      if (err.stack) {
        console.log(`    ${err.stack.split('\n').slice(1, 3).join('\n    ')}`);
      }
      failed++;
    } finally {
      cleanup();
    }
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed\n`);

  if (failed > 0) {
    process.exit(1);
  }
}

if (require.main === module) {
  runTests();
}

module.exports = { runTests };
