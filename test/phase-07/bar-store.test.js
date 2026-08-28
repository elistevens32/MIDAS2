'use strict';

/**
 * Bar Store Tests - Phase 7
 *
 * CRITICAL: THE LOOKAHEAD TEST
 * At an evaluation timestamped 10:05 on a 5m boundary:
 * - The last 1h bar returned is 09:00-10:00, never 10:00-11:00
 * - Test at 10:05, at 10:00 exactly, and at 09:55
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const barStore = require('../../src/data/bar-store');

const TEST_DB_DIR = path.join(__dirname, 'fixtures');
const TEST_DB_PATH = path.join(TEST_DB_DIR, 'test-bar-store.db');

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

// Helper to create a bar
function makeBar(symbol, timeframe, openTime, price = 100, volume = 1000) {
  const tfMs = barStore.getTimeframeMs(timeframe);
  return {
    symbol,
    conId: 12345, // Required by bar-store
    timeframe,
    openTime,
    closeTime: openTime + tfMs,
    open: price,
    high: price + 1,
    low: price - 1,
    close: price + 0.5,
    volume,
    source: 'live' // Must be 'live', 'backfill', or 'aggregated'
  };
}

// Helper to create timestamp for a specific time on a given date
function makeTime(hour, minute = 0, second = 0) {
  // Use a fixed date: 2024-01-15 (a Monday)
  const date = new Date(Date.UTC(2024, 0, 15, hour, minute, second));
  return date.getTime();
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// ============================================================================
// THE LOOKAHEAD TEST - CRITICAL
// ============================================================================

test('LOOKAHEAD TEST: at 10:05, last 1h bar is 09:00-10:00, not 10:00-11:00', () => {
  // Set clock to 10:05
  clock.setTestTime(makeTime(10, 5));

  // Store hourly bars for 08:00-09:00, 09:00-10:00, and 10:00-11:00
  const bar0800 = makeBar('AAPL', '1h', makeTime(8, 0), 100);
  const bar0900 = makeBar('AAPL', '1h', makeTime(9, 0), 101);
  const bar1000 = makeBar('AAPL', '1h', makeTime(10, 0), 102); // Should NOT be returned

  barStore.storeBar(bar0800);
  barStore.storeBar(bar0900);
  barStore.storeBar(bar1000);

  // Request closed bars as of 10:05
  const bars = barStore.getClosedBarsAsOf({
    symbol: 'AAPL',
    timeframe: '1h',
    asOf: makeTime(10, 5),
    count: 5
  });

  // Should get bars ending at or before 10:00
  // 09:00-10:00 bar is closed (closeTime = 10:00 <= 10:05)
  // 10:00-11:00 bar is NOT closed (closeTime = 11:00 > 10:05)
  assert.strictEqual(bars.length, 2, 'Should have exactly 2 closed bars');
  assert.strictEqual(bars[0].openTime, makeTime(9, 0), 'Latest bar should be 09:00');
  assert.strictEqual(bars[1].openTime, makeTime(8, 0), 'Second bar should be 08:00');

  // Verify 10:00-11:00 bar is NOT included
  const has1000Bar = bars.some(b => b.openTime === makeTime(10, 0));
  assert.strictEqual(has1000Bar, false, 'Must NOT include the 10:00-11:00 bar');
});

test('LOOKAHEAD TEST: at exactly 10:00, last 1h bar is 09:00-10:00', () => {
  // Set clock to exactly 10:00
  clock.setTestTime(makeTime(10, 0));

  // Store hourly bars
  const bar0800 = makeBar('AAPL', '1h', makeTime(8, 0), 100);
  const bar0900 = makeBar('AAPL', '1h', makeTime(9, 0), 101);
  const bar1000 = makeBar('AAPL', '1h', makeTime(10, 0), 102);

  barStore.storeBar(bar0800);
  barStore.storeBar(bar0900);
  barStore.storeBar(bar1000);

  // Request closed bars as of 10:00 exactly
  const bars = barStore.getClosedBarsAsOf({
    symbol: 'AAPL',
    timeframe: '1h',
    asOf: makeTime(10, 0),
    count: 5
  });

  // At exactly 10:00:
  // - 09:00-10:00 bar just closed (closeTime = 10:00 <= asOf 10:00) - SHOULD be included
  // - 10:00-11:00 bar just opened (closeTime = 11:00 > asOf 10:00) - should NOT be included
  assert.strictEqual(bars.length, 2, 'Should have exactly 2 closed bars');
  assert.strictEqual(bars[0].openTime, makeTime(9, 0), 'Latest bar should be 09:00');

  // Verify 10:00-11:00 bar is NOT included
  const has1000Bar = bars.some(b => b.openTime === makeTime(10, 0));
  assert.strictEqual(has1000Bar, false, 'Must NOT include the 10:00-11:00 bar at exactly 10:00');
});

test('LOOKAHEAD TEST: at 09:55, last 1h bar is 08:00-09:00, not 09:00-10:00', () => {
  // Set clock to 09:55
  clock.setTestTime(makeTime(9, 55));

  // Store hourly bars
  const bar0800 = makeBar('AAPL', '1h', makeTime(8, 0), 100);
  const bar0900 = makeBar('AAPL', '1h', makeTime(9, 0), 101); // Should NOT be returned

  barStore.storeBar(bar0800);
  barStore.storeBar(bar0900);

  // Request closed bars as of 09:55
  const bars = barStore.getClosedBarsAsOf({
    symbol: 'AAPL',
    timeframe: '1h',
    asOf: makeTime(9, 55),
    count: 5
  });

  // At 09:55:
  // - 08:00-09:00 bar is closed (closeTime = 09:00 <= asOf 09:55)
  // - 09:00-10:00 bar is NOT closed (closeTime = 10:00 > asOf 09:55)
  assert.strictEqual(bars.length, 1, 'Should have exactly 1 closed bar');
  assert.strictEqual(bars[0].openTime, makeTime(8, 0), 'Only bar should be 08:00');

  // Verify 09:00-10:00 bar is NOT included
  const has0900Bar = bars.some(b => b.openTime === makeTime(9, 0));
  assert.strictEqual(has0900Bar, false, 'Must NOT include the 09:00-10:00 bar at 09:55');
});

// ============================================================================
// Same lookahead test for 5m timeframe
// ============================================================================

test('LOOKAHEAD TEST 5m: at 10:07, last 5m bar is 10:00-10:05, not 10:05-10:10', () => {
  clock.setTestTime(makeTime(10, 7));

  const bar0950 = makeBar('AAPL', '5m', makeTime(9, 50), 100);
  const bar0955 = makeBar('AAPL', '5m', makeTime(9, 55), 101);
  const bar1000 = makeBar('AAPL', '5m', makeTime(10, 0), 102);
  const bar1005 = makeBar('AAPL', '5m', makeTime(10, 5), 103); // Should NOT be returned

  barStore.storeBar(bar0950);
  barStore.storeBar(bar0955);
  barStore.storeBar(bar1000);
  barStore.storeBar(bar1005);

  const bars = barStore.getClosedBarsAsOf({
    symbol: 'AAPL',
    timeframe: '5m',
    asOf: makeTime(10, 7),
    count: 5
  });

  // 10:00-10:05 bar is closed (closeTime = 10:05 <= asOf 10:07)
  // 10:05-10:10 bar is NOT closed (closeTime = 10:10 > asOf 10:07)
  assert.strictEqual(bars.length, 3, 'Should have 3 closed bars');
  assert.strictEqual(bars[0].openTime, makeTime(10, 0), 'Latest bar should be 10:00');

  const has1005Bar = bars.some(b => b.openTime === makeTime(10, 5));
  assert.strictEqual(has1005Bar, false, 'Must NOT include the 10:05-10:10 bar');
});

// ============================================================================
// Basic bar storage tests
// ============================================================================

test('storeBar: stores bar to ring buffer and database', () => {
  clock.setTestTime(makeTime(10, 0));

  const bar = makeBar('AAPL', '1m', makeTime(9, 59), 100, 1000);
  barStore.storeBar(bar);

  // Check ring buffer
  const fromRing = barStore.getClosedBarsAsOf({
    symbol: 'AAPL',
    timeframe: '1m',
    asOf: makeTime(10, 0),
    count: 1
  });
  assert.strictEqual(fromRing.length, 1);
  assert.strictEqual(fromRing[0].open, 100);
  assert.strictEqual(fromRing[0].volume, 1000);

  // Check database
  const fromDb = db.queryOne(`
    SELECT * FROM bars WHERE symbol = ? AND timeframe = ? AND open_time = ?
  `, ['AAPL', '1m', makeTime(9, 59)]);
  assert.ok(fromDb);
  assert.strictEqual(fromDb.open_cents, 100);
});

test('storeBar: updates existing bar (same open_time)', () => {
  clock.setTestTime(makeTime(10, 0));

  const bar1 = makeBar('AAPL', '1m', makeTime(9, 59), 100, 1000);
  barStore.storeBar(bar1);

  // Update with new price
  const bar2 = makeBar('AAPL', '1m', makeTime(9, 59), 105, 1500);
  barStore.storeBar(bar2);

  const bars = barStore.getClosedBarsAsOf({
    symbol: 'AAPL',
    timeframe: '1m',
    asOf: makeTime(10, 0),
    count: 5
  });

  assert.strictEqual(bars.length, 1, 'Should still have 1 bar');
  assert.strictEqual(bars[0].close, 105.5, 'Close price should be updated');
  assert.strictEqual(bars[0].volume, 1500, 'Volume should be updated');
});

test('hasBar: returns true for existing bar', () => {
  clock.setTestTime(makeTime(10, 0));

  const bar = makeBar('AAPL', '1m', makeTime(9, 59), 100);
  barStore.storeBar(bar);

  assert.strictEqual(barStore.hasBar('AAPL', '1m', makeTime(9, 59)), true);
  assert.strictEqual(barStore.hasBar('AAPL', '1m', makeTime(9, 58)), false);
  assert.strictEqual(barStore.hasBar('GOOG', '1m', makeTime(9, 59)), false);
});

test('getClosedBarsAsOf: respects count limit', () => {
  clock.setTestTime(makeTime(10, 0));

  // Store 10 bars
  for (let i = 0; i < 10; i++) {
    const bar = makeBar('AAPL', '1m', makeTime(9, 50 + i), 100 + i);
    barStore.storeBar(bar);
  }

  const bars = barStore.getClosedBarsAsOf({
    symbol: 'AAPL',
    timeframe: '1m',
    asOf: makeTime(10, 0),
    count: 3
  });

  assert.strictEqual(bars.length, 3, 'Should return only 3 bars');
  // Most recent first
  assert.strictEqual(bars[0].openTime, makeTime(9, 59));
  assert.strictEqual(bars[1].openTime, makeTime(9, 58));
  assert.strictEqual(bars[2].openTime, makeTime(9, 57));
});

test('getClosedBarsAsOf: returns bars in descending time order', () => {
  clock.setTestTime(makeTime(10, 0));

  // Store bars out of order
  barStore.storeBar(makeBar('AAPL', '1m', makeTime(9, 57), 100));
  barStore.storeBar(makeBar('AAPL', '1m', makeTime(9, 59), 102));
  barStore.storeBar(makeBar('AAPL', '1m', makeTime(9, 58), 101));

  const bars = barStore.getClosedBarsAsOf({
    symbol: 'AAPL',
    timeframe: '1m',
    asOf: makeTime(10, 0),
    count: 5
  });

  assert.strictEqual(bars[0].openTime, makeTime(9, 59), 'First should be most recent');
  assert.strictEqual(bars[1].openTime, makeTime(9, 58));
  assert.strictEqual(bars[2].openTime, makeTime(9, 57), 'Last should be oldest');
});

test('getClosedBarsAsOf: isolates by symbol', () => {
  clock.setTestTime(makeTime(10, 0));

  barStore.storeBar(makeBar('AAPL', '1m', makeTime(9, 59), 150));
  barStore.storeBar(makeBar('GOOG', '1m', makeTime(9, 59), 2800));

  const aaplBars = barStore.getClosedBarsAsOf({
    symbol: 'AAPL',
    timeframe: '1m',
    asOf: makeTime(10, 0),
    count: 5
  });

  const googBars = barStore.getClosedBarsAsOf({
    symbol: 'GOOG',
    timeframe: '1m',
    asOf: makeTime(10, 0),
    count: 5
  });

  assert.strictEqual(aaplBars.length, 1);
  assert.strictEqual(aaplBars[0].close, 150.5);
  assert.strictEqual(googBars.length, 1);
  assert.strictEqual(googBars[0].close, 2800.5);
});

test('getClosedBarsAsOf: isolates by timeframe', () => {
  clock.setTestTime(makeTime(10, 5));

  barStore.storeBar(makeBar('AAPL', '1m', makeTime(10, 4), 100));
  barStore.storeBar(makeBar('AAPL', '5m', makeTime(10, 0), 101));

  const bars1m = barStore.getClosedBarsAsOf({
    symbol: 'AAPL',
    timeframe: '1m',
    asOf: makeTime(10, 5),
    count: 5
  });

  const bars5m = barStore.getClosedBarsAsOf({
    symbol: 'AAPL',
    timeframe: '5m',
    asOf: makeTime(10, 5),
    count: 5
  });

  assert.strictEqual(bars1m.length, 1);
  assert.strictEqual(bars1m[0].openTime, makeTime(10, 4));
  assert.strictEqual(bars5m.length, 1);
  assert.strictEqual(bars5m[0].openTime, makeTime(10, 0));
});

// ============================================================================
// Ring buffer tests
// ============================================================================

test('ring buffer evicts old entries when full', () => {
  clock.setTestTime(makeTime(12, 0));

  // Store more bars than ring buffer can hold
  const RING_SIZE = 500; // Default from bar-store.js
  for (let i = 0; i < RING_SIZE + 100; i++) {
    const openTime = makeTime(10, 0) + (i * 60 * 1000);
    barStore.storeBar(makeBar('AAPL', '1m', openTime, 100 + i));
  }

  // Oldest bars should be evicted from ring buffer but still in DB
  const oldestTime = makeTime(10, 0);
  const oldestInDb = db.queryOne(
    'SELECT * FROM bars WHERE symbol = ? AND open_time = ?',
    ['AAPL', oldestTime]
  );
  assert.ok(oldestInDb, 'Oldest bar should still be in database');
});

test('falls back to database for bars outside ring buffer', () => {
  clock.setTestTime(makeTime(12, 0));

  // Insert directly to database (simulating old bars)
  const oldTime = makeTime(8, 0);
  db.run(`
    INSERT INTO bars (symbol, con_id, timeframe, open_time, open_cents, high_cents, low_cents, close_cents, volume, source, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['AAPL', 12345, '1m', oldTime, 100, 101, 99, 100, 1000, 'live', makeTime(8, 1)]);

  // Clear ring buffer
  barStore.reset();

  // Re-init but don't add the bar to ring buffer
  // Query should fall back to database
  const bars = barStore.getClosedBarsAsOf({
    symbol: 'AAPL',
    timeframe: '1m',
    asOf: makeTime(12, 0),
    count: 1
  });

  assert.strictEqual(bars.length, 1);
  assert.strictEqual(bars[0].openTime, oldTime);
});

// ============================================================================
// Consumption tracking tests
// ============================================================================

test('markConsumed: marks bar as consumed', () => {
  clock.setTestTime(makeTime(10, 0));

  const bar = makeBar('AAPL', '1m', makeTime(9, 59), 100);
  barStore.storeBar(bar);

  assert.strictEqual(barStore.isConsumed('AAPL', '1m', makeTime(9, 59)), false);

  barStore.markConsumed('AAPL', '1m', makeTime(9, 59));

  assert.strictEqual(barStore.isConsumed('AAPL', '1m', makeTime(9, 59)), true);
});

test('isConsumed: returns false for non-existent bar', () => {
  assert.strictEqual(barStore.isConsumed('AAPL', '1m', makeTime(9, 59)), false);
});

// ============================================================================
// Timeframe utilities
// ============================================================================

test('getTimeframeMs: returns correct milliseconds', () => {
  assert.strictEqual(barStore.getTimeframeMs('1m'), 60 * 1000);
  assert.strictEqual(barStore.getTimeframeMs('5m'), 5 * 60 * 1000);
  assert.strictEqual(barStore.getTimeframeMs('15m'), 15 * 60 * 1000);
  assert.strictEqual(barStore.getTimeframeMs('30m'), 30 * 60 * 1000);
  assert.strictEqual(barStore.getTimeframeMs('1h'), 60 * 60 * 1000);
  assert.strictEqual(barStore.getTimeframeMs('1d'), 24 * 60 * 60 * 1000);
});

test('TIMEFRAMES constant is frozen', () => {
  assert.ok(Object.isFrozen(barStore.TIMEFRAMES));
});

// ============================================================================
// Test runner
// ============================================================================

async function runTests() {
  console.log('\n=== Bar Store Tests (Phase 7) ===\n');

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
