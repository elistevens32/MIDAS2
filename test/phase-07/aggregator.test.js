'use strict';

/**
 * Aggregator Tests - Phase 7
 *
 * CRITICAL: Volume is SUMMED through aggregation, never averaged.
 * Locally aggregated bars must match IBKR's own bars.
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const barStore = require('../../src/data/bar-store');
const aggregator = require('../../src/data/aggregator');

const TEST_DB_DIR = path.join(__dirname, 'fixtures');
const TEST_DB_PATH = path.join(TEST_DB_DIR, 'test-aggregator.db');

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
  aggregator.reset();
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

// Helper to create a 1m bar
function make1mBar(symbol, openTime, ohlc, volume) {
  const tfMs = 60 * 1000;
  return {
    symbol,
    conId: 12345,
    timeframe: '1m',
    openTime,
    closeTime: openTime + tfMs,
    open: ohlc.o,
    high: ohlc.h,
    low: ohlc.l,
    close: ohlc.c,
    volume,
    source: 'live'
  };
}

// Helper to create timestamp
function makeTime(hour, minute = 0) {
  const date = new Date(Date.UTC(2024, 0, 15, hour, minute, 0));
  return date.getTime();
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// ============================================================================
// CRITICAL: Volume Summing Tests
// ============================================================================

test('VOLUME SUMMING: aggregated volume is SUM not average', () => {
  clock.setTestTime(makeTime(10, 5));

  // Create 5 1m bars that will aggregate to one 5m bar
  // 10:00, 10:01, 10:02, 10:03, 10:04 -> 10:00-10:05 5m bar
  const bars = [
    make1mBar('AAPL', makeTime(10, 0), { o: 100, h: 101, l: 99, c: 100.5 }, 1000),
    make1mBar('AAPL', makeTime(10, 1), { o: 100.5, h: 102, l: 100, c: 101 }, 1500),
    make1mBar('AAPL', makeTime(10, 2), { o: 101, h: 103, l: 100.5, c: 102 }, 2000),
    make1mBar('AAPL', makeTime(10, 3), { o: 102, h: 104, l: 101, c: 103 }, 2500),
    make1mBar('AAPL', makeTime(10, 4), { o: 103, h: 105, l: 102, c: 104 }, 3000),
  ];

  // Store bars
  bars.forEach(b => barStore.storeBar(b));

  // Aggregate to 5m
  const aggBar = aggregator.aggregate({
    symbol: 'AAPL',
    conId: 12345,
    targetTimeframe: '5m',
    targetOpenTime: makeTime(10, 0)
  });

  // Volume should be SUM: 1000 + 1500 + 2000 + 2500 + 3000 = 10000
  const expectedSum = 1000 + 1500 + 2000 + 2500 + 3000;
  const wrongAverage = expectedSum / 5;

  assert.ok(aggBar, 'Should have aggregated bar');
  assert.strictEqual(aggBar.volume, expectedSum, `Volume should be SUM (${expectedSum}), not average (${wrongAverage})`);
  assert.notStrictEqual(aggBar.volume, wrongAverage, 'Volume must NOT be averaged');
});

test('VOLUME SUMMING: multiple 5m bars all have summed volumes', () => {
  clock.setTestTime(makeTime(10, 10));

  // Create 10 1m bars -> two 5m bars
  for (let i = 0; i < 10; i++) {
    const bar = make1mBar('AAPL', makeTime(10, i), { o: 100, h: 101, l: 99, c: 100 }, 100 * (i + 1));
    barStore.storeBar(bar);
  }

  // First 5m bar (10:00-10:05): volumes 100, 200, 300, 400, 500 = 1500
  const bar1 = aggregator.aggregate({
    symbol: 'AAPL',
    conId: 12345,
    targetTimeframe: '5m',
    targetOpenTime: makeTime(10, 0)
  });
  assert.ok(bar1, 'Should have first 5m bar');
  assert.strictEqual(bar1.volume, 100 + 200 + 300 + 400 + 500, 'First 5m bar volume should be summed');

  // Second 5m bar (10:05-10:10): volumes 600, 700, 800, 900, 1000 = 4000
  const bar2 = aggregator.aggregate({
    symbol: 'AAPL',
    conId: 12345,
    targetTimeframe: '5m',
    targetOpenTime: makeTime(10, 5)
  });
  assert.ok(bar2, 'Should have second 5m bar');
  assert.strictEqual(bar2.volume, 600 + 700 + 800 + 900 + 1000, 'Second 5m bar volume should be summed');
});

// ============================================================================
// OHLC Aggregation Rules
// ============================================================================

test('OHLC: open is first bar open', () => {
  clock.setTestTime(makeTime(10, 5));

  const bars = [
    make1mBar('AAPL', makeTime(10, 0), { o: 100, h: 105, l: 95, c: 102 }, 1000),
    make1mBar('AAPL', makeTime(10, 1), { o: 102, h: 110, l: 98, c: 108 }, 1000),
    make1mBar('AAPL', makeTime(10, 2), { o: 108, h: 112, l: 100, c: 105 }, 1000),
    make1mBar('AAPL', makeTime(10, 3), { o: 105, h: 107, l: 99, c: 101 }, 1000),
    make1mBar('AAPL', makeTime(10, 4), { o: 101, h: 106, l: 97, c: 104 }, 1000),
  ];

  bars.forEach(b => barStore.storeBar(b));

  const aggBar = aggregator.aggregate({
    symbol: 'AAPL',
    conId: 12345,
    targetTimeframe: '5m',
    targetOpenTime: makeTime(10, 0)
  });

  assert.ok(aggBar);
  assert.strictEqual(aggBar.open, 100, 'Open should be first bar open');
});

test('OHLC: high is max of all highs', () => {
  clock.setTestTime(makeTime(10, 5));

  const bars = [
    make1mBar('AAPL', makeTime(10, 0), { o: 100, h: 105, l: 95, c: 102 }, 1000),
    make1mBar('AAPL', makeTime(10, 1), { o: 102, h: 110, l: 98, c: 108 }, 1000),
    make1mBar('AAPL', makeTime(10, 2), { o: 108, h: 112, l: 100, c: 105 }, 1000), // Max high = 112
    make1mBar('AAPL', makeTime(10, 3), { o: 105, h: 107, l: 99, c: 101 }, 1000),
    make1mBar('AAPL', makeTime(10, 4), { o: 101, h: 106, l: 97, c: 104 }, 1000),
  ];

  bars.forEach(b => barStore.storeBar(b));

  const aggBar = aggregator.aggregate({
    symbol: 'AAPL',
    conId: 12345,
    targetTimeframe: '5m',
    targetOpenTime: makeTime(10, 0)
  });

  assert.ok(aggBar);
  assert.strictEqual(aggBar.high, 112, 'High should be max of all highs');
});

test('OHLC: low is min of all lows', () => {
  clock.setTestTime(makeTime(10, 5));

  const bars = [
    make1mBar('AAPL', makeTime(10, 0), { o: 100, h: 105, l: 95, c: 102 }, 1000), // Min low = 95
    make1mBar('AAPL', makeTime(10, 1), { o: 102, h: 110, l: 98, c: 108 }, 1000),
    make1mBar('AAPL', makeTime(10, 2), { o: 108, h: 112, l: 100, c: 105 }, 1000),
    make1mBar('AAPL', makeTime(10, 3), { o: 105, h: 107, l: 99, c: 101 }, 1000),
    make1mBar('AAPL', makeTime(10, 4), { o: 101, h: 106, l: 97, c: 104 }, 1000),
  ];

  bars.forEach(b => barStore.storeBar(b));

  const aggBar = aggregator.aggregate({
    symbol: 'AAPL',
    conId: 12345,
    targetTimeframe: '5m',
    targetOpenTime: makeTime(10, 0)
  });

  assert.ok(aggBar);
  assert.strictEqual(aggBar.low, 95, 'Low should be min of all lows');
});

test('OHLC: close is last bar close', () => {
  clock.setTestTime(makeTime(10, 5));

  const bars = [
    make1mBar('AAPL', makeTime(10, 0), { o: 100, h: 105, l: 95, c: 102 }, 1000),
    make1mBar('AAPL', makeTime(10, 1), { o: 102, h: 110, l: 98, c: 108 }, 1000),
    make1mBar('AAPL', makeTime(10, 2), { o: 108, h: 112, l: 100, c: 105 }, 1000),
    make1mBar('AAPL', makeTime(10, 3), { o: 105, h: 107, l: 99, c: 101 }, 1000),
    make1mBar('AAPL', makeTime(10, 4), { o: 101, h: 106, l: 97, c: 104 }, 1000), // Last close = 104
  ];

  bars.forEach(b => barStore.storeBar(b));

  const aggBar = aggregator.aggregate({
    symbol: 'AAPL',
    conId: 12345,
    targetTimeframe: '5m',
    targetOpenTime: makeTime(10, 0)
  });

  assert.ok(aggBar);
  assert.strictEqual(aggBar.close, 104, 'Close should be last bar close');
});

// ============================================================================
// Aggregation Boundary Tests
// ============================================================================

test('aggregation aligns to target timeframe boundaries', () => {
  clock.setTestTime(makeTime(10, 5));

  // Create 5 1m bars starting at 10:00
  for (let i = 0; i < 5; i++) {
    barStore.storeBar(make1mBar('AAPL', makeTime(10, i), { o: 100, h: 101, l: 99, c: 100 }, 1000));
  }

  const aggBar = aggregator.aggregate({
    symbol: 'AAPL',
    conId: 12345,
    targetTimeframe: '5m',
    targetOpenTime: makeTime(10, 0)
  });

  assert.ok(aggBar);
  // Verify it's aligned to 5m boundary
  assert.strictEqual(aggBar.openTime % (5 * 60 * 1000), 0, 'Aggregated bar should align to 5m boundary');
});

test('aggregation handles 15m from 1m bars', () => {
  clock.setTestTime(makeTime(10, 15));

  // Create 15 1m bars for one 15m bar
  let totalVolume = 0;
  for (let i = 0; i < 15; i++) {
    const volume = 100 * (i + 1);
    totalVolume += volume;
    barStore.storeBar(make1mBar('AAPL', makeTime(10, i), { o: 100 + i, h: 105 + i, l: 95 + i, c: 102 + i }, volume));
  }

  const aggBar = aggregator.aggregate({
    symbol: 'AAPL',
    conId: 12345,
    targetTimeframe: '15m',
    targetOpenTime: makeTime(10, 0)
  });

  assert.ok(aggBar, 'Should have 15m bar');
  assert.strictEqual(aggBar.volume, totalVolume, 'Volume should be summed across all 15 bars');
});

test('aggregation handles 1h from 1m bars', () => {
  clock.setTestTime(makeTime(11, 0));

  // Create 60 1m bars for one 1h bar (10:00 - 11:00)
  let totalVolume = 0;
  for (let i = 0; i < 60; i++) {
    const volume = 100 + i;
    totalVolume += volume;
    barStore.storeBar(make1mBar('AAPL', makeTime(10, i), { o: 100, h: 110, l: 90, c: 100 }, volume));
  }

  const aggBar = aggregator.aggregate({
    symbol: 'AAPL',
    conId: 12345,
    targetTimeframe: '1h',
    targetOpenTime: makeTime(10, 0)
  });

  assert.ok(aggBar, 'Should have 1h bar');
  assert.strictEqual(aggBar.volume, totalVolume, 'Volume should be summed across all 60 bars');
});

// ============================================================================
// Edge Cases
// ============================================================================

test('aggregation returns null with missing bars', () => {
  clock.setTestTime(makeTime(10, 5));

  // Only store bars 0, 2, 4 (missing 1, 3)
  barStore.storeBar(make1mBar('AAPL', makeTime(10, 0), { o: 100, h: 101, l: 99, c: 100 }, 1000));
  barStore.storeBar(make1mBar('AAPL', makeTime(10, 2), { o: 102, h: 103, l: 101, c: 102 }, 2000));
  barStore.storeBar(make1mBar('AAPL', makeTime(10, 4), { o: 104, h: 105, l: 103, c: 104 }, 3000));

  const aggBar = aggregator.aggregate({
    symbol: 'AAPL',
    conId: 12345,
    targetTimeframe: '5m',
    targetOpenTime: makeTime(10, 0)
  });

  // Should return null because not all bars are present
  assert.strictEqual(aggBar, null, 'Should return null with missing bars');
});

test('AGGREGATION_TARGETS constant is frozen', () => {
  assert.ok(Object.isFrozen(aggregator.AGGREGATION_TARGETS));
});

test('getAnchoredOpenTime returns correct boundaries', () => {
  // 5m boundaries
  assert.strictEqual(
    aggregator.getAnchoredOpenTime(makeTime(10, 3), '5m'),
    makeTime(10, 0),
    '10:03 should anchor to 10:00 for 5m'
  );
  assert.strictEqual(
    aggregator.getAnchoredOpenTime(makeTime(10, 7), '5m'),
    makeTime(10, 5),
    '10:07 should anchor to 10:05 for 5m'
  );

  // 15m boundaries
  assert.strictEqual(
    aggregator.getAnchoredOpenTime(makeTime(10, 20), '15m'),
    makeTime(10, 15),
    '10:20 should anchor to 10:15 for 15m'
  );

  // 1h boundaries
  assert.strictEqual(
    aggregator.getAnchoredOpenTime(makeTime(10, 45), '1h'),
    makeTime(10, 0),
    '10:45 should anchor to 10:00 for 1h'
  );
});

test('isAtBoundary correctly identifies boundaries', () => {
  assert.strictEqual(aggregator.isAtBoundary(makeTime(10, 0), '5m'), true);
  assert.strictEqual(aggregator.isAtBoundary(makeTime(10, 5), '5m'), true);
  assert.strictEqual(aggregator.isAtBoundary(makeTime(10, 3), '5m'), false);

  assert.strictEqual(aggregator.isAtBoundary(makeTime(10, 0), '15m'), true);
  assert.strictEqual(aggregator.isAtBoundary(makeTime(10, 15), '15m'), true);
  assert.strictEqual(aggregator.isAtBoundary(makeTime(10, 10), '15m'), false);

  assert.strictEqual(aggregator.isAtBoundary(makeTime(10, 0), '1h'), true);
  assert.strictEqual(aggregator.isAtBoundary(makeTime(10, 30), '1h'), false);
});

// ============================================================================
// Test runner
// ============================================================================

async function runTests() {
  console.log('\n=== Aggregator Tests (Phase 7) ===\n');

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
