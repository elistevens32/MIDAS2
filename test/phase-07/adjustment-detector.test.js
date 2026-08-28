'use strict';

/**
 * Adjustment Detector Tests - Phase 7
 *
 * Compares refetched bars against stored bars.
 * Raises alert on divergence beyond threshold (e.g., stock split).
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const barStore = require('../../src/data/bar-store');
const adjustmentDetector = require('../../src/data/adjustment-detector');

const TEST_DB_DIR = path.join(__dirname, 'fixtures');
const TEST_DB_PATH = path.join(TEST_DB_DIR, 'test-adjustment.db');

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
  adjustmentDetector.reset();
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

function makeBar(symbol, timeframe, openTime, ohlc, volume) {
  const tfMs = barStore.getTimeframeMs(timeframe);
  return {
    symbol,
    conId: 12345,
    timeframe,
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

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// ============================================================================
// Bar Comparison Tests
// ============================================================================

test('compareBar: matches identical bars', () => {
  const stored = makeBar('AAPL', '1m', makeTime(10, 0), { o: 100, h: 101, l: 99, c: 100.5 }, 1000);
  const refetched = makeBar('AAPL', '1m', makeTime(10, 0), { o: 100, h: 101, l: 99, c: 100.5 }, 1000);

  const result = adjustmentDetector.compareBar({ storedBar: stored, refetchedBar: refetched });

  assert.strictEqual(result.matches, true);
  assert.strictEqual(result.divergences.length, 0);
});

test('compareBar: detects price divergence', () => {
  adjustmentDetector.init({ divergenceThreshold: 0.05 }); // 5%

  const stored = makeBar('AAPL', '1m', makeTime(10, 0), { o: 100, h: 101, l: 99, c: 100.5 }, 1000);
  // 10% higher prices
  const refetched = makeBar('AAPL', '1m', makeTime(10, 0), { o: 110, h: 111, l: 109, c: 110.5 }, 1000);

  const result = adjustmentDetector.compareBar({ storedBar: stored, refetchedBar: refetched });

  assert.strictEqual(result.matches, false);
  assert.ok(result.divergences.length > 0);
  assert.ok(result.divergences.some(d => d.field === 'open'));
});

test('compareBar: detects volume divergence', () => {
  adjustmentDetector.init({ volumeDivergenceThreshold: 0.10 }); // 10%

  const stored = makeBar('AAPL', '1m', makeTime(10, 0), { o: 100, h: 101, l: 99, c: 100.5 }, 1000);
  // 50% higher volume
  const refetched = makeBar('AAPL', '1m', makeTime(10, 0), { o: 100, h: 101, l: 99, c: 100.5 }, 1500);

  const result = adjustmentDetector.compareBar({ storedBar: stored, refetchedBar: refetched });

  assert.strictEqual(result.matches, false);
  assert.ok(result.divergences.some(d => d.field === 'volume'));
});

test('compareBar: tolerates small variations within threshold', () => {
  adjustmentDetector.init({ divergenceThreshold: 0.05 }); // 5%

  const stored = makeBar('AAPL', '1m', makeTime(10, 0), { o: 100, h: 101, l: 99, c: 100.5 }, 1000);
  // 2% variation (within threshold)
  const refetched = makeBar('AAPL', '1m', makeTime(10, 0), { o: 102, h: 103, l: 101, c: 102.5 }, 1000);

  const result = adjustmentDetector.compareBar({ storedBar: stored, refetchedBar: refetched });

  assert.strictEqual(result.matches, true);
});

// ============================================================================
// Split Detection Tests
// ============================================================================

test('detectSplit: identifies 2:1 split', () => {
  const comparison = {
    divergences: [
      { field: 'open', storedValue: 200, refetchedValue: 100, ratio: 0.5 },
      { field: 'high', storedValue: 210, refetchedValue: 105, ratio: 0.5 },
      { field: 'low', storedValue: 190, refetchedValue: 95, ratio: 0.5 },
      { field: 'close', storedValue: 200, refetchedValue: 100, ratio: 0.5 },
    ]
  };

  const result = adjustmentDetector.detectSplit(comparison);

  assert.strictEqual(result.isSplit, true);
  assert.ok(result.suspectedRatio.includes('2:1'));
});

test('detectSplit: identifies 3:1 split', () => {
  const comparison = {
    divergences: [
      { field: 'open', storedValue: 300, refetchedValue: 100, ratio: 0.666 },
      { field: 'high', storedValue: 315, refetchedValue: 105, ratio: 0.666 },
      { field: 'low', storedValue: 285, refetchedValue: 95, ratio: 0.666 },
      { field: 'close', storedValue: 300, refetchedValue: 100, ratio: 0.666 },
    ]
  };

  const result = adjustmentDetector.detectSplit(comparison);

  assert.strictEqual(result.isSplit, true);
  assert.ok(result.suspectedRatio.includes('3:1'));
});

test('detectSplit: identifies reverse split', () => {
  const comparison = {
    divergences: [
      { field: 'open', storedValue: 50, refetchedValue: 100, ratio: 1.0 },
      { field: 'close', storedValue: 50, refetchedValue: 100, ratio: 1.0 },
    ]
  };

  const result = adjustmentDetector.detectSplit(comparison);

  assert.strictEqual(result.isSplit, true);
  assert.ok(result.suspectedRatio.includes('1:2') || result.suspectedRatio.includes('2'));
});

test('detectSplit: rejects non-split divergence', () => {
  const comparison = {
    divergences: [
      { field: 'open', storedValue: 100, refetchedValue: 107, ratio: 0.07 },
    ]
  };

  const result = adjustmentDetector.detectSplit(comparison);

  assert.strictEqual(result.isSplit, false);
});

// ============================================================================
// Correction Handling Tests
// ============================================================================

test('handleCorrection: accepts pre-evaluation correction', () => {
  clock.setTestTime(makeTime(10, 5));

  const stored = makeBar('AAPL', '1m', makeTime(10, 0), { o: 100, h: 101, l: 99, c: 100.5 }, 1000);
  const refetched = makeBar('AAPL', '1m', makeTime(10, 0), { o: 105, h: 106, l: 104, c: 105.5 }, 1000);

  barStore.storeBar(stored);
  // Bar NOT consumed yet

  const comparison = adjustmentDetector.compareBar({ storedBar: stored, refetchedBar: refetched });

  const result = adjustmentDetector.handleCorrection({
    storedBar: stored,
    refetchedBar: refetched,
    comparison
  });

  assert.strictEqual(result.accepted, true);
  assert.strictEqual(result.reason, 'not_yet_evaluated');
});

test('handleCorrection: rejects post-evaluation correction', () => {
  clock.setTestTime(makeTime(10, 5));

  const stored = makeBar('AAPL', '1m', makeTime(10, 0), { o: 100, h: 101, l: 99, c: 100.5 }, 1000);
  const refetched = makeBar('AAPL', '1m', makeTime(10, 0), { o: 105, h: 106, l: 104, c: 105.5 }, 1000);

  barStore.storeBar(stored);
  barStore.markConsumed('AAPL', '1m', makeTime(10, 0)); // Mark as consumed

  const comparison = adjustmentDetector.compareBar({ storedBar: stored, refetchedBar: refetched });

  let alertSent = false;
  adjustmentDetector.init({
    sendAlert: ({ severity, alertKey }) => {
      alertSent = true;
      assert.strictEqual(severity, 'error');
      assert.ok(alertKey.includes('post_eval'));
    }
  });

  const result = adjustmentDetector.handleCorrection({
    storedBar: stored,
    refetchedBar: refetched,
    comparison
  });

  assert.strictEqual(result.accepted, false);
  assert.strictEqual(result.reason, 'already_evaluated');
  assert.strictEqual(result.alertRaised, true);
  assert.strictEqual(alertSent, true);
});

// ============================================================================
// Batch Check Tests
// ============================================================================

test('checkBatch: processes multiple bars', () => {
  clock.setTestTime(makeTime(10, 10));

  // Store original bars
  barStore.storeBar(makeBar('AAPL', '1m', makeTime(10, 0), { o: 100, h: 101, l: 99, c: 100 }, 1000));
  barStore.storeBar(makeBar('AAPL', '1m', makeTime(10, 1), { o: 100, h: 101, l: 99, c: 100 }, 1000));
  barStore.storeBar(makeBar('AAPL', '1m', makeTime(10, 2), { o: 100, h: 101, l: 99, c: 100 }, 1000));

  // Refetch with one divergent bar
  const refetchedBars = [
    makeBar('AAPL', '1m', makeTime(10, 0), { o: 100, h: 101, l: 99, c: 100 }, 1000), // Same
    makeBar('AAPL', '1m', makeTime(10, 1), { o: 150, h: 151, l: 149, c: 150 }, 1000), // Divergent
    makeBar('AAPL', '1m', makeTime(10, 2), { o: 100, h: 101, l: 99, c: 100 }, 1000), // Same
  ];

  const result = adjustmentDetector.checkBatch({
    symbol: 'AAPL',
    timeframe: '1m',
    refetchedBars
  });

  assert.strictEqual(result.checked, 3);
  assert.strictEqual(result.matched, 2);
  assert.strictEqual(result.diverged, 1);
});

test('checkBatch: detects possible split', () => {
  clock.setTestTime(makeTime(10, 10));

  // Store original bars at $200
  barStore.storeBar(makeBar('AAPL', '1m', makeTime(10, 0), { o: 200, h: 201, l: 199, c: 200 }, 1000));
  barStore.storeBar(makeBar('AAPL', '1m', makeTime(10, 1), { o: 200, h: 201, l: 199, c: 200 }, 1000));

  // Refetch at $100 (2:1 split)
  const refetchedBars = [
    makeBar('AAPL', '1m', makeTime(10, 0), { o: 100, h: 100.5, l: 99.5, c: 100 }, 1000),
    makeBar('AAPL', '1m', makeTime(10, 1), { o: 100, h: 100.5, l: 99.5, c: 100 }, 1000),
  ];

  let splitAlertSent = false;
  adjustmentDetector.init({
    sendAlert: ({ severity, alertKey, message }) => {
      if (alertKey.includes('split')) {
        splitAlertSent = true;
        assert.strictEqual(severity, 'critical');
        assert.ok(message.includes('POSSIBLE STOCK SPLIT'));
      }
    }
  });

  const result = adjustmentDetector.checkBatch({
    symbol: 'AAPL',
    timeframe: '1m',
    refetchedBars
  });

  assert.strictEqual(result.possibleSplit, true);
  assert.ok(result.suspectedRatio);
  assert.strictEqual(splitAlertSent, true);
});

// ============================================================================
// Configuration Tests
// ============================================================================

test('getConfig: returns current configuration', () => {
  adjustmentDetector.init({
    divergenceThreshold: 0.03,
    volumeDivergenceThreshold: 0.15
  });

  const config = adjustmentDetector.getConfig();

  assert.strictEqual(config.divergenceThreshold, 0.03);
  assert.strictEqual(config.volumeDivergenceThreshold, 0.15);
});

// ============================================================================
// Test runner
// ============================================================================

async function runTests() {
  console.log('\n=== Adjustment Detector Tests (Phase 7) ===\n');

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
