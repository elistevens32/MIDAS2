'use strict';

/**
 * Gap Detector Tests - Phase 7
 *
 * Detects gaps in bar data and coordinates repairs.
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const barStore = require('../../src/data/bar-store');
const gapDetector = require('../../src/data/gap-detector');

const TEST_DB_DIR = path.join(__dirname, 'fixtures');
const TEST_DB_PATH = path.join(TEST_DB_DIR, 'test-gap-detector.db');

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
  gapDetector.reset();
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

function insertBar(symbol, timeframe, openTime) {
  db.run(`
    INSERT INTO bars (symbol, con_id, timeframe, open_time, open_cents, high_cents, low_cents, close_cents, volume, source, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [symbol, 12345, timeframe, openTime, 100, 101, 99, 100, 1000, 'live', openTime]);
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// ============================================================================
// Gap Detection Tests
// ============================================================================

test('detectGaps: finds no gaps in continuous data', () => {
  // Insert continuous 1m bars from 10:00 to 10:09
  for (let i = 0; i < 10; i++) {
    insertBar('AAPL', '1m', makeTime(10, i));
  }

  const result = gapDetector.detectGaps({
    symbol: 'AAPL',
    timeframe: '1m',
    startTime: makeTime(10, 0),
    endTime: makeTime(10, 9)
  });

  assert.strictEqual(result.totalGaps, 0);
  assert.strictEqual(result.existingBars, 10);
});

test('detectGaps: finds single gap', () => {
  // Insert bars at 10:00, 10:01, 10:02, then gap, then 10:05
  insertBar('AAPL', '1m', makeTime(10, 0));
  insertBar('AAPL', '1m', makeTime(10, 1));
  insertBar('AAPL', '1m', makeTime(10, 2));
  // Gap: 10:03, 10:04
  insertBar('AAPL', '1m', makeTime(10, 5));

  const result = gapDetector.detectGaps({
    symbol: 'AAPL',
    timeframe: '1m',
    startTime: makeTime(10, 0),
    endTime: makeTime(10, 5)
  });

  assert.strictEqual(result.totalGaps, 1);
  assert.strictEqual(result.gaps[0].missingBars, 2); // 10:03, 10:04
  assert.strictEqual(result.gaps[0].startTime, makeTime(10, 3));
  assert.strictEqual(result.gaps[0].endTime, makeTime(10, 4));
});

test('detectGaps: finds multiple gaps', () => {
  // Insert bars with multiple gaps
  insertBar('AAPL', '1m', makeTime(10, 0));
  // Gap: 10:01, 10:02
  insertBar('AAPL', '1m', makeTime(10, 3));
  // Gap: 10:04
  insertBar('AAPL', '1m', makeTime(10, 5));

  const result = gapDetector.detectGaps({
    symbol: 'AAPL',
    timeframe: '1m',
    startTime: makeTime(10, 0),
    endTime: makeTime(10, 5)
  });

  assert.strictEqual(result.totalGaps, 2);
  assert.strictEqual(result.totalMissingBars, 3);
});

test('detectGaps: handles 5m timeframe', () => {
  insertBar('AAPL', '5m', makeTime(10, 0));
  // Gap: 10:05, 10:10
  insertBar('AAPL', '5m', makeTime(10, 15));

  const result = gapDetector.detectGaps({
    symbol: 'AAPL',
    timeframe: '5m',
    startTime: makeTime(10, 0),
    endTime: makeTime(10, 15)
  });

  assert.strictEqual(result.totalGaps, 1);
  assert.strictEqual(result.gaps[0].missingBars, 2); // 10:05, 10:10
});

// ============================================================================
// Repairable Gap Tests
// ============================================================================

test('detectRepairableGaps: separates small and large gaps', () => {
  gapDetector.init({ maxGapBars: 5 });

  // Insert bars with small gap (3 bars) and large gap (10 bars)
  insertBar('AAPL', '1m', makeTime(10, 0));
  // Small gap: 10:01, 10:02, 10:03
  insertBar('AAPL', '1m', makeTime(10, 4));
  // Large gap: 10:05 through 10:14 (10 bars)
  insertBar('AAPL', '1m', makeTime(10, 15));

  const result = gapDetector.detectRepairableGaps({
    symbol: 'AAPL',
    timeframe: '1m',
    startTime: makeTime(10, 0),
    endTime: makeTime(10, 15)
  });

  assert.strictEqual(result.repairableGaps.length, 1, 'Should have 1 repairable gap');
  assert.strictEqual(result.largeGaps.length, 1, 'Should have 1 large gap');
  assert.strictEqual(result.repairableGaps[0].missingBars, 3);
  assert.strictEqual(result.largeGaps[0].missingBars, 10);
});

test('detectRepairableGaps: alerts on large gaps', () => {
  gapDetector.init({ maxGapBars: 5 });

  let alertSent = false;
  gapDetector.init({
    maxGapBars: 5,
    sendAlert: ({ severity, message }) => {
      alertSent = true;
      assert.strictEqual(severity, 'warning');
      assert.ok(message.includes('LARGE GAP'));
    }
  });

  insertBar('AAPL', '1m', makeTime(10, 0));
  // Large gap
  insertBar('AAPL', '1m', makeTime(10, 20));

  gapDetector.detectRepairableGaps({
    symbol: 'AAPL',
    timeframe: '1m',
    startTime: makeTime(10, 0),
    endTime: makeTime(10, 20)
  });

  assert.strictEqual(alertSent, true);
});

test('detectRepairableGaps: canAutoRepair is true when no large gaps', () => {
  gapDetector.init({ maxGapBars: 10 });

  insertBar('AAPL', '1m', makeTime(10, 0));
  // Small gap
  insertBar('AAPL', '1m', makeTime(10, 5));

  const result = gapDetector.detectRepairableGaps({
    symbol: 'AAPL',
    timeframe: '1m',
    startTime: makeTime(10, 0),
    endTime: makeTime(10, 5)
  });

  assert.strictEqual(result.canAutoRepair, true);
});

// ============================================================================
// Gap Repair Planning Tests
// ============================================================================

test('planGapRepair: creates backfill requests for gaps', () => {
  const gaps = [
    { startTime: makeTime(10, 3), endTime: makeTime(10, 4), missingBars: 2 },
    { startTime: makeTime(10, 10), endTime: makeTime(10, 12), missingBars: 3 }
  ];

  const requests = gapDetector.planGapRepair({
    symbol: 'AAPL',
    conId: 12345,
    timeframe: '1m',
    gaps
  });

  assert.strictEqual(requests.length, 2);
  assert.strictEqual(requests[0].symbol, 'AAPL');
  assert.strictEqual(requests[0].conId, 12345);
  assert.ok(requests[0].duration.includes('mins'));
});

// ============================================================================
// Gap Verification Tests
// ============================================================================

test('verifyGapRepaired: confirms gap is filled', () => {
  const originalGap = {
    startTime: makeTime(10, 3),
    endTime: makeTime(10, 4),
    missingBars: 2
  };

  // Insert bars that fill the gap
  insertBar('AAPL', '1m', makeTime(10, 2));
  insertBar('AAPL', '1m', makeTime(10, 3)); // Gap filled
  insertBar('AAPL', '1m', makeTime(10, 4)); // Gap filled
  insertBar('AAPL', '1m', makeTime(10, 5));

  const result = gapDetector.verifyGapRepaired({
    symbol: 'AAPL',
    timeframe: '1m',
    originalGap
  });

  assert.strictEqual(result.repaired, true);
});

test('verifyGapRepaired: detects unfilled gap', () => {
  const originalGap = {
    startTime: makeTime(10, 3),
    endTime: makeTime(10, 4),
    missingBars: 2
  };

  // Insert bars but leave gap
  insertBar('AAPL', '1m', makeTime(10, 2));
  // Gap still exists
  insertBar('AAPL', '1m', makeTime(10, 5));

  const result = gapDetector.verifyGapRepaired({
    symbol: 'AAPL',
    timeframe: '1m',
    originalGap
  });

  assert.strictEqual(result.repaired, false);
});

// ============================================================================
// Gap Statistics Tests
// ============================================================================

test('getGapStats: returns stats for all timeframes', () => {
  clock.setTestTime(makeTime(12, 0));

  // Insert some bars for 1m
  insertBar('AAPL', '1m', makeTime(10, 0));
  insertBar('AAPL', '1m', makeTime(10, 5)); // Gap

  const stats = gapDetector.getGapStats({
    symbol: 'AAPL',
    lookbackMs: 3 * 60 * 60 * 1000 // 3 hours
  });

  assert.ok(stats['1m']);
  assert.ok(stats['1m'].totalGaps >= 0);
});

// ============================================================================
// Test runner
// ============================================================================

async function runTests() {
  console.log('\n=== Gap Detector Tests (Phase 7) ===\n');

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
