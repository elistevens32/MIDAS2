'use strict';

/**
 * Staleness Detection Tests - Phase 7
 *
 * CRITICAL:
 * - Feed death escalates to reduce_only
 * - Exchange halt skips symbol only, continues trading others
 * - Multi-symbol: if ANY declared symbol lacks closed bar at boundary, skip evaluation
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const barStore = require('../../src/data/bar-store');
const staleness = require('../../src/data/staleness');

const TEST_DB_DIR = path.join(__dirname, 'fixtures');
const TEST_DB_PATH = path.join(TEST_DB_DIR, 'test-staleness.db');

function setup() {
  if (!fs.existsSync(TEST_DB_DIR)) {
    fs.mkdirSync(TEST_DB_DIR, { recursive: true });
  }
  cleanup();
  db.initDb({ path: TEST_DB_PATH });
  db.exec(`
    CREATE TABLE IF NOT EXISTS bars (
      id INTEGER PRIMARY KEY,
      symbol TEXT NOT NULL,
      con_id INTEGER NOT NULL,
      timeframe TEXT NOT NULL,
      open_time INTEGER NOT NULL,
      open_cents INTEGER NOT NULL,
      high_cents INTEGER NOT NULL,
      low_cents INTEGER NOT NULL,
      close_cents INTEGER NOT NULL,
      volume REAL NOT NULL,
      vwap_cents INTEGER,
      bar_count INTEGER,
      source TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      consumed_at INTEGER,
      UNIQUE(symbol, timeframe, open_time)
    );
    CREATE INDEX IF NOT EXISTS idx_bars_symbol_tf_time ON bars(symbol, timeframe, open_time);
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY,
      type TEXT NOT NULL,
      source TEXT NOT NULL,
      detail TEXT,
      created_at INTEGER NOT NULL
    );
  `);
  barStore.reset();
  staleness.reset();
}

function cleanup() {
  db.closeDb();
  [TEST_DB_PATH, TEST_DB_PATH + '-wal', TEST_DB_PATH + '-shm'].forEach(f => {
    if (fs.existsSync(f)) fs.unlinkSync(f);
  });
  clock.resetToLive();
}

function teardown() {
  cleanup();
}

function makeTime(hour, minute = 0) {
  const date = new Date(Date.UTC(2024, 0, 15, hour, minute, 0));
  return date.getTime();
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// ============================================================================
// Multi-Symbol Synchronization Tests - CRITICAL
// ============================================================================

test('MULTI-SYMBOL SYNC: skips evaluation if ANY symbol lacks bar', () => {
  clock.setTestTime(makeTime(10, 5));

  staleness.setDeclaredSymbols(['AAPL', 'GOOG', 'MSFT']);

  // Record bars for AAPL and GOOG only
  staleness.recordBarReceived('AAPL', makeTime(10, 0));
  staleness.recordBarReceived('GOOG', makeTime(10, 0));
  // MSFT is missing

  // Store bars in bar-store for AAPL and GOOG
  barStore.storeBar({
    symbol: 'AAPL',
    conId: 12345,
    timeframe: '5m',
    openTime: makeTime(10, 0),
    closeTime: makeTime(10, 5),
    open: 150, high: 151, low: 149, close: 150.5,
    volume: 1000, source: 'live'
  });
  barStore.storeBar({
    symbol: 'GOOG',
    conId: 67890,
    timeframe: '5m',
    openTime: makeTime(10, 0),
    closeTime: makeTime(10, 5),
    open: 2800, high: 2810, low: 2790, close: 2805,
    volume: 500, source: 'live'
  });

  const result = staleness.checkMultiSymbolSync({
    boundaryTime: makeTime(10, 5),
    timeframe: '5m'
  });

  assert.strictEqual(result.synced, false, 'Should not be synced when symbol missing');
  assert.strictEqual(result.missingSymbols.length, 1, 'Should report 1 missing symbol');
  assert.strictEqual(result.missingSymbols[0].symbol, 'MSFT', 'Missing symbol should be MSFT');
});

test('MULTI-SYMBOL SYNC: allows evaluation when all symbols have bars', () => {
  clock.setTestTime(makeTime(10, 5));

  staleness.setDeclaredSymbols(['AAPL', 'GOOG']);

  // Record bars for both
  staleness.recordBarReceived('AAPL', makeTime(10, 0));
  staleness.recordBarReceived('GOOG', makeTime(10, 0));

  // Store bars
  barStore.storeBar({
    symbol: 'AAPL',
    conId: 12345,
    timeframe: '5m',
    openTime: makeTime(10, 0),
    closeTime: makeTime(10, 5),
    open: 150, high: 151, low: 149, close: 150.5,
    volume: 1000, source: 'live'
  });
  barStore.storeBar({
    symbol: 'GOOG',
    conId: 67890,
    timeframe: '5m',
    openTime: makeTime(10, 0),
    closeTime: makeTime(10, 5),
    open: 2800, high: 2810, low: 2790, close: 2805,
    volume: 500, source: 'live'
  });

  const result = staleness.checkMultiSymbolSync({
    boundaryTime: makeTime(10, 5),
    timeframe: '5m'
  });

  assert.strictEqual(result.synced, true, 'Should be synced when all symbols have bars');
  assert.strictEqual(result.missingSymbols.length, 0);
});

test('MULTI-SYMBOL SYNC: halted symbols are skipped', () => {
  clock.setTestTime(makeTime(10, 5));

  staleness.setDeclaredSymbols(['AAPL', 'GOOG', 'HALT']);

  // HALT is halted
  staleness.markHalted('HALT', 'Circuit breaker');

  // Record bars for AAPL and GOOG
  staleness.recordBarReceived('AAPL', makeTime(10, 0));
  staleness.recordBarReceived('GOOG', makeTime(10, 0));

  // Store bars
  barStore.storeBar({
    symbol: 'AAPL',
    conId: 12345,
    timeframe: '5m',
    openTime: makeTime(10, 0),
    closeTime: makeTime(10, 5),
    open: 150, high: 151, low: 149, close: 150.5,
    volume: 1000, source: 'live'
  });
  barStore.storeBar({
    symbol: 'GOOG',
    conId: 67890,
    timeframe: '5m',
    openTime: makeTime(10, 0),
    closeTime: makeTime(10, 5),
    open: 2800, high: 2810, low: 2790, close: 2805,
    volume: 500, source: 'live'
  });

  const result = staleness.checkMultiSymbolSync({
    boundaryTime: makeTime(10, 5),
    timeframe: '5m'
  });

  // Should be synced - halted symbols are excluded from check
  assert.strictEqual(result.synced, true, 'Should be synced (halted symbol excluded)');
});

test('MULTI-SYMBOL SYNC: escalates after consecutive skips', () => {
  clock.setTestTime(makeTime(10, 5));

  let causeRaised = false;
  staleness.init({
    skipLimit: 3,
    raiseCause: ({ causeId, mode }) => {
      causeRaised = true;
      assert.strictEqual(causeId, 'consecutive_evaluation_skips');
      assert.strictEqual(mode, 'reduce_only');
    }
  });

  staleness.setDeclaredSymbols(['AAPL', 'MISSING']);

  // Record AAPL but not MISSING
  staleness.recordBarReceived('AAPL', makeTime(10, 0));
  barStore.storeBar({
    symbol: 'AAPL',
    conId: 12345,
    timeframe: '5m',
    openTime: makeTime(10, 0),
    closeTime: makeTime(10, 5),
    open: 150, high: 151, low: 149, close: 150.5,
    volume: 1000, source: 'live'
  });

  // Try sync 3 times
  for (let i = 0; i < 3; i++) {
    staleness.checkMultiSymbolSync({
      boundaryTime: makeTime(10, 5),
      timeframe: '5m'
    });
  }

  assert.strictEqual(causeRaised, true, 'Should raise cause after consecutive skips');
});

// ============================================================================
// Feed Death Detection Tests - CRITICAL
// ============================================================================

test('FEED DEATH: escalates when all symbols stale', () => {
  clock.setTestTime(makeTime(10, 0));

  // Record bars, then advance time beyond threshold
  staleness.recordBarReceived('AAPL', makeTime(9, 55));
  staleness.recordBarReceived('GOOG', makeTime(9, 55));

  // Advance time past freshness threshold (2 minutes for 1m)
  clock.setTestTime(makeTime(10, 3));

  let causeRaised = false;
  staleness.init({
    raiseCause: ({ causeId, mode }) => {
      causeRaised = true;
      assert.strictEqual(causeId, 'feed_death');
      assert.strictEqual(mode, 'reduce_only');
    }
  });

  const result = staleness.detectFeedDeath();

  assert.strictEqual(result.feedDead, true, 'Should detect feed death');
  assert.strictEqual(result.escalated, true, 'Should escalate');
  assert.strictEqual(causeRaised, true, 'Should raise cause');
});

test('FEED DEATH: does not escalate when some symbols fresh', () => {
  clock.setTestTime(makeTime(10, 0));

  // AAPL is fresh, GOOG is stale
  staleness.recordBarReceived('AAPL', makeTime(10, 0));
  staleness.recordBarReceived('GOOG', makeTime(9, 55));

  // Advance just a bit
  clock.setTestTime(makeTime(10, 1));

  const result = staleness.detectFeedDeath();

  assert.strictEqual(result.feedDead, false, 'Should not detect feed death');
  assert.strictEqual(result.escalated, false);
});

test('FEED DEATH: sends critical alert', () => {
  clock.setTestTime(makeTime(10, 0));

  staleness.recordBarReceived('AAPL', makeTime(9, 55));

  clock.setTestTime(makeTime(10, 3));

  let alertSent = false;
  staleness.init({
    sendAlert: ({ severity, alertKey, message }) => {
      alertSent = true;
      assert.strictEqual(severity, 'critical');
      assert.strictEqual(alertKey, 'staleness:feed_death');
      assert.ok(message.includes('FEED DEATH'));
    },
    raiseCause: () => {} // Prevent error
  });

  staleness.detectFeedDeath();

  assert.strictEqual(alertSent, true, 'Should send alert');
});

// ============================================================================
// Exchange Halt Tests - CRITICAL
// ============================================================================

test('EXCHANGE HALT: marks symbol as halted', () => {
  clock.setTestTime(makeTime(10, 0));

  staleness.recordBarReceived('AAPL', makeTime(10, 0));
  staleness.markHalted('AAPL', 'News pending');

  const status = staleness.getSymbolStatus('AAPL');

  assert.strictEqual(status.isHalted, true);
  assert.strictEqual(status.haltReason, 'News pending');
  assert.ok(status.haltedSince);
});

test('EXCHANGE HALT: halted symbol auto-resumes on bar received', () => {
  clock.setTestTime(makeTime(10, 0));

  staleness.recordBarReceived('AAPL', makeTime(10, 0));
  staleness.markHalted('AAPL', 'News pending');

  assert.strictEqual(staleness.getSymbolStatus('AAPL').isHalted, true);

  // Receive a new bar
  clock.setTestTime(makeTime(10, 5));
  staleness.recordBarReceived('AAPL', makeTime(10, 5));

  assert.strictEqual(staleness.getSymbolStatus('AAPL').isHalted, false, 'Should auto-resume');
});

test('EXCHANGE HALT: sends warning alert', () => {
  clock.setTestTime(makeTime(10, 0));

  let alertSent = false;
  staleness.init({
    sendAlert: ({ severity, alertKey, message }) => {
      alertSent = true;
      assert.strictEqual(severity, 'warning');
      assert.ok(alertKey.includes('halted'));
      assert.ok(message.includes('SYMBOL HALTED'));
    }
  });

  staleness.recordBarReceived('AAPL', makeTime(10, 0));
  staleness.markHalted('AAPL', 'Circuit breaker');

  assert.strictEqual(alertSent, true);
});

// ============================================================================
// Freshness Tests
// ============================================================================

test('isFresh: returns true for recent data', () => {
  clock.setTestTime(makeTime(10, 0));

  staleness.recordBarReceived('AAPL', makeTime(10, 0));

  assert.strictEqual(staleness.isFresh('AAPL'), true);
});

test('isFresh: returns false for stale data', () => {
  clock.setTestTime(makeTime(10, 0));

  staleness.recordBarReceived('AAPL', makeTime(10, 0));

  // Advance past threshold
  clock.setTestTime(makeTime(10, 3));

  assert.strictEqual(staleness.isFresh('AAPL'), false);
});

test('isFresh: respects timeframe-specific thresholds', () => {
  clock.setTestTime(makeTime(10, 0));

  staleness.recordBarReceived('AAPL', makeTime(10, 0));

  // Advance 5 minutes - stale for 1m but fresh for 5m
  clock.setTestTime(makeTime(10, 5));

  assert.strictEqual(staleness.isFresh('AAPL', '1m'), false, 'Should be stale for 1m');
  assert.strictEqual(staleness.isFresh('AAPL', '5m'), true, 'Should be fresh for 5m');
});

test('isFresh: returns false for unknown symbol', () => {
  assert.strictEqual(staleness.isFresh('UNKNOWN'), false);
});

// ============================================================================
// Staleness Check Tests
// ============================================================================

test('checkStaleness: identifies stale and fresh symbols', () => {
  // Record STALE bar first at an earlier time
  clock.setTestTime(makeTime(9, 55));
  staleness.recordBarReceived('STALE', makeTime(9, 55));

  // Record FRESH bar at current time
  clock.setTestTime(makeTime(10, 0));
  staleness.recordBarReceived('FRESH', makeTime(10, 0));

  // Advance time slightly - FRESH is within 2min threshold, STALE is 5+ min old
  clock.setTestTime(makeTime(10, 1));

  const result = staleness.checkStaleness();

  // STALE: recorded at 9:55, now is 10:01 = 6 min old (stale)
  // FRESH: recorded at 10:00, now is 10:01 = 1 min old (fresh)
  assert.strictEqual(result.feedAlive, true, 'Feed should be alive');
  assert.strictEqual(result.staleSymbols.length, 1, 'Should have 1 stale symbol');
  assert.strictEqual(result.staleSymbols[0].symbol, 'STALE');
});

test('checkStaleness: includes halted symbols in report', () => {
  clock.setTestTime(makeTime(10, 0));

  staleness.recordBarReceived('AAPL', makeTime(10, 0));
  staleness.markHalted('AAPL', 'test');

  // Advance past threshold
  clock.setTestTime(makeTime(10, 3));

  const result = staleness.checkStaleness();

  const aaplStale = result.staleSymbols.find(s => s.symbol === 'AAPL');
  assert.ok(aaplStale);
  assert.strictEqual(aaplStale.isHalted, true);
});

// ============================================================================
// Status Tests
// ============================================================================

test('getStatus: returns comprehensive status', () => {
  clock.setTestTime(makeTime(10, 0));

  staleness.init({ skipLimit: 5 });
  staleness.setDeclaredSymbols(['AAPL', 'GOOG']);
  staleness.recordBarReceived('AAPL', makeTime(10, 0));

  const status = staleness.getStatus();

  assert.strictEqual(status.skipLimit, 5);
  assert.strictEqual(status.declaredSymbols, 2);
  assert.strictEqual(status.consecutiveSkips, 0);
  assert.strictEqual(status.totalSymbols, 1); // Only AAPL has been recorded
});

test('getAllStatuses: returns all symbol statuses', () => {
  clock.setTestTime(makeTime(10, 0));

  staleness.recordBarReceived('AAPL', makeTime(10, 0));
  staleness.recordBarReceived('GOOG', makeTime(10, 0));

  const statuses = staleness.getAllStatuses();

  assert.strictEqual(statuses.length, 2);
  assert.ok(statuses.some(s => s.symbol === 'AAPL'));
  assert.ok(statuses.some(s => s.symbol === 'GOOG'));
});

// ============================================================================
// Test runner
// ============================================================================

async function runTests() {
  console.log('\n=== Staleness Detection Tests (Phase 7) ===\n');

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
        const lines = err.stack.split('\n').slice(1, 3);
        lines.forEach(l => console.log(`    ${l.trim()}`));
      }
      failed++;
    } finally {
      teardown();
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
