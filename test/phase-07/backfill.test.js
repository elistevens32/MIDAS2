'use strict';

/**
 * Backfill Tests - Phase 7
 *
 * CRITICAL: Never attempt more than 60 historical requests in 10 minutes.
 * Restart-loop guard: N restarts in M minutes escalates rather than re-requesting.
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const backfill = require('../../src/data/backfill');

const TEST_DB_DIR = path.join(__dirname, 'fixtures');
const TEST_DB_PATH = path.join(TEST_DB_DIR, 'test-backfill.db');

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
      timeframe TEXT NOT NULL,
      open_time INTEGER NOT NULL,
      close_time INTEGER NOT NULL,
      open REAL NOT NULL,
      high REAL NOT NULL,
      low REAL NOT NULL,
      close REAL NOT NULL,
      volume REAL NOT NULL,
      source TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      UNIQUE(symbol, timeframe, open_time)
    );
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY,
      type TEXT NOT NULL,
      source TEXT NOT NULL,
      detail TEXT,
      created_at INTEGER NOT NULL
    );
  `);
  backfill.reset();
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
// CRITICAL: Pacing Throttle Tests
// ============================================================================

test('PACING: checkPacing allows first request', () => {
  clock.setTestTime(makeTime(10, 0));

  const result = backfill.checkPacing();

  assert.strictEqual(result.canRequest, true, 'First request should be allowed');
  assert.strictEqual(result.requestsInWindow, 0, 'Should have 0 requests in window');
});

test('PACING: enforces 60 requests per 10 minutes limit', () => {
  clock.setTestTime(makeTime(10, 0));

  // Record 60 requests
  for (let i = 0; i < 60; i++) {
    backfill.recordRequest();
  }

  const result = backfill.checkPacing();

  assert.strictEqual(result.canRequest, false, 'Should block after 60 requests');
  assert.strictEqual(result.reason, 'rate_limit', 'Reason should be rate_limit');
  assert.ok(result.waitMs > 0, 'Should report wait time');
});

test('PACING: allows requests after window expires', () => {
  clock.setTestTime(makeTime(10, 0));

  // Record 60 requests
  for (let i = 0; i < 60; i++) {
    backfill.recordRequest();
  }

  // Advance time by 10 minutes + 1 second
  clock.setTestTime(makeTime(10, 10, 1));

  const result = backfill.checkPacing();

  assert.strictEqual(result.canRequest, true, 'Should allow after window expires');
  assert.strictEqual(result.requestsInWindow, 0, 'Window should be clear');
});

test('PACING: enforces minimum 10 second interval', () => {
  clock.setTestTime(makeTime(10, 0));

  backfill.recordRequest();

  // Try again immediately
  const result = backfill.checkPacing();

  assert.strictEqual(result.canRequest, false, 'Should block within min interval');
  assert.strictEqual(result.reason, 'min_interval', 'Reason should be min_interval');
  assert.ok(result.waitMs > 0, 'Should report wait time');
});

test('PACING: allows request after minimum interval', () => {
  clock.setTestTime(makeTime(10, 0));

  backfill.recordRequest();

  // Advance 11 seconds
  clock.setTestTime(makeTime(10, 0) + 11000);

  const result = backfill.checkPacing();

  assert.strictEqual(result.canRequest, true, 'Should allow after min interval');
});

test('PACING: getPacingStatus reports correct limits', () => {
  const status = backfill.getPacingStatus();

  assert.strictEqual(status.limits.maxRequestsPer10Min, 60);
  assert.strictEqual(status.limits.windowMs, 10 * 60 * 1000);
  assert.strictEqual(status.limits.minIntervalMs, 10 * 1000);
});

// ============================================================================
// CRITICAL: Restart-Loop Guard Tests
// ============================================================================

test('RESTART GUARD: first restart does not escalate', () => {
  clock.setTestTime(makeTime(10, 0));

  const result = backfill.recordRestart();

  assert.strictEqual(result.shouldEscalate, false, 'First restart should not escalate');
  assert.strictEqual(result.restartsInWindow, 1);
});

test('RESTART GUARD: escalates after 5 restarts in 30 minutes', () => {
  clock.setTestTime(makeTime(10, 0));

  let escalated = false;
  backfill.init({
    raiseCause: ({ causeId, mode }) => {
      escalated = true;
      assert.strictEqual(causeId, 'restart_loop');
      assert.strictEqual(mode, 'reduce_only');
    }
  });

  // Record 5 restarts
  for (let i = 0; i < 5; i++) {
    const result = backfill.recordRestart();
    if (i < 4) {
      assert.strictEqual(result.shouldEscalate, false, `Restart ${i + 1} should not escalate`);
    } else {
      assert.strictEqual(result.shouldEscalate, true, 'Fifth restart should escalate');
    }
  }

  assert.strictEqual(escalated, true, 'Should have called raiseCause');
});

test('RESTART GUARD: clears after window expires', () => {
  clock.setTestTime(makeTime(10, 0));

  // Record 4 restarts
  for (let i = 0; i < 4; i++) {
    backfill.recordRestart();
  }

  // Advance past 30 minute window
  clock.setTestTime(makeTime(10, 31));

  // Should be able to restart without escalation
  const result = backfill.recordRestart();
  assert.strictEqual(result.shouldEscalate, false, 'Should not escalate after window clears');
  assert.strictEqual(result.restartsInWindow, 1, 'Should only count recent restart');
});

test('RESTART GUARD: sends alert on escalation', () => {
  clock.setTestTime(makeTime(10, 0));

  let alertSent = false;
  backfill.init({
    sendAlert: ({ severity, alertKey, message }) => {
      alertSent = true;
      assert.strictEqual(severity, 'error');
      assert.strictEqual(alertKey, 'backfill:restart_loop');
      assert.ok(message.includes('RESTART LOOP'));
    }
  });

  // Record 5 restarts
  for (let i = 0; i < 5; i++) {
    backfill.recordRestart();
  }

  assert.strictEqual(alertSent, true, 'Should have sent alert');
});

test('RESTART GUARD: getRestartGuardStatus reports correct state', () => {
  clock.setTestTime(makeTime(10, 0));

  backfill.recordRestart();
  backfill.recordRestart();

  const status = backfill.getRestartGuardStatus();

  assert.strictEqual(status.restartsInWindow, 2);
  assert.strictEqual(status.maxAllowed, 5);
  assert.strictEqual(status.windowMs, 30 * 60 * 1000);
  assert.strictEqual(status.wouldEscalate, false);
});

// ============================================================================
// Gap Deduplication Tests
// ============================================================================

test('computeLookback: identifies gap-only fetch when bars exist', () => {
  clock.setTestTime(makeTime(10, 0));

  // Insert some existing bars
  const oneMinMs = 60 * 1000;
  for (let i = 0; i < 100; i++) {
    const openTime = makeTime(9, 0) + (i * oneMinMs);
    db.run(`
      INSERT INTO bars (symbol, timeframe, open_time, close_time, open, high, low, close, volume, source, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, ['AAPL', '1m', openTime, openTime + oneMinMs, 100, 101, 99, 100, 1000, 'test', openTime]);
  }

  const result = backfill.computeLookback({
    symbol: 'AAPL',
    requiredBars: 200
  });

  // Should detect we have recent bars and only need the gap
  assert.ok(result.isGapOnly || result.existingBars > 0, 'Should detect existing bars');
  assert.ok(result.fetchBars < result.totalBarsNeeded, 'Should fetch less than total needed');
});

test('computeLookback: requires full backfill when no bars exist', () => {
  clock.setTestTime(makeTime(10, 0));

  const result = backfill.computeLookback({
    symbol: 'NEWSTOCK',
    requiredBars: 500
  });

  assert.strictEqual(result.isGapOnly, false, 'Should not be gap-only');
  assert.strictEqual(result.fetchBars, 550, 'Should fetch required + margin');
  assert.strictEqual(result.existingBars, 0, 'Should have no existing bars');
});

// ============================================================================
// Planning Tests
// ============================================================================

test('planBackfill: creates batches respecting pacing limits', () => {
  const symbols = [];
  for (let i = 0; i < 100; i++) {
    symbols.push({ symbol: `SYM${i}`, conId: 1000 + i, requiredBars: 500 });
  }

  const plan = backfill.planBackfill({ symbols });

  // Should split into 2 batches (60 + 40)
  assert.strictEqual(plan.batches.length, 2, 'Should have 2 batches');
  assert.strictEqual(plan.batches[0].requests.length, 60, 'First batch should have 60 requests');
  assert.strictEqual(plan.batches[1].requests.length, 40, 'Second batch should have 40 requests');
  assert.ok(plan.batches[0].waitAfterMs > 0, 'First batch should have wait time');
  assert.strictEqual(plan.batches[1].waitAfterMs, 0, 'Last batch should have no wait');
});

test('planBackfill: single batch for small request count', () => {
  const symbols = [];
  for (let i = 0; i < 10; i++) {
    symbols.push({ symbol: `SYM${i}`, conId: 1000 + i, requiredBars: 500 });
  }

  const plan = backfill.planBackfill({ symbols });

  assert.strictEqual(plan.batches.length, 1, 'Should have 1 batch');
  assert.strictEqual(plan.batches[0].requests.length, 10);
  assert.strictEqual(plan.totalRequests, 10);
});

test('estimateFirstRunVolume: calculates pacing impact', () => {
  const estimate = backfill.estimateFirstRunVolume({
    symbols: Array(100).fill('SYM'),
    barsPerSymbol: 500
  });

  assert.strictEqual(estimate.symbols, 100);
  assert.strictEqual(estimate.totalRequests, 100);
  assert.strictEqual(estimate.exceedsPacing, true, 'Should exceed pacing with 100 symbols');
  assert.ok(estimate.estimatedTimeMs > 0, 'Should estimate non-zero time');
});

test('estimateFirstRunVolume: fits within pacing for small set', () => {
  const estimate = backfill.estimateFirstRunVolume({
    symbols: Array(20).fill('SYM'),
    barsPerSymbol: 500
  });

  assert.strictEqual(estimate.exceedsPacing, false, '20 symbols should fit within pacing');
});

// ============================================================================
// Execution Tests
// ============================================================================

test('executeBackfill: respects pacing', async () => {
  clock.setTestTime(makeTime(10, 0));

  // Fill up pacing window
  for (let i = 0; i < 60; i++) {
    backfill.recordRequest();
  }

  const result = await backfill.executeBackfill({
    symbol: 'AAPL',
    conId: 12345,
    subscribeCallback: async () => {}
  });

  assert.strictEqual(result.success, false, 'Should fail due to pacing');
  assert.strictEqual(result.reason, 'rate_limit');
  assert.ok(result.waitMs > 0);
});

test('executeBackfill: rejects if restart loop detected', async () => {
  clock.setTestTime(makeTime(10, 0));

  // Trigger restart loop
  for (let i = 0; i < 5; i++) {
    backfill.recordRestart();
  }

  const result = await backfill.executeBackfill({
    symbol: 'AAPL',
    conId: 12345,
    subscribeCallback: async () => {}
  });

  assert.strictEqual(result.success, false);
  assert.strictEqual(result.reason, 'restart_loop_escalated');
});

test('executeBackfill: success path', async () => {
  clock.setTestTime(makeTime(10, 0));

  let callbackCalled = false;
  const result = await backfill.executeBackfill({
    symbol: 'AAPL',
    conId: 12345,
    subscribeCallback: async ({ symbol, conId }) => {
      callbackCalled = true;
      assert.strictEqual(symbol, 'AAPL');
      assert.strictEqual(conId, 12345);
    }
  });

  assert.strictEqual(result.success, true);
  assert.strictEqual(callbackCalled, true);
});

test('getBackfillStatus: tracks in-progress backfill', async () => {
  clock.setTestTime(makeTime(10, 0));

  await backfill.executeBackfill({
    symbol: 'AAPL',
    conId: 12345,
    subscribeCallback: async () => {}
  });

  const status = backfill.getBackfillStatus('AAPL');

  assert.ok(status);
  assert.strictEqual(status.status, 'completed');
  assert.ok(status.completedAt);
});

// ============================================================================
// Progress Reporting Tests
// ============================================================================

test('reportProgress: logs progress to events table', () => {
  clock.setTestTime(makeTime(10, 0));

  const progress = backfill.reportProgress({
    completed: 25,
    total: 100,
    currentSymbol: 'AAPL'
  });

  assert.strictEqual(progress.percentComplete, 25);

  // Check event was logged
  const event = db.queryOne(`
    SELECT * FROM events WHERE type = 'backfill_progress' ORDER BY id DESC LIMIT 1
  `);
  assert.ok(event);
  const detail = JSON.parse(event.detail);
  assert.strictEqual(detail.completed, 25);
  assert.strictEqual(detail.total, 100);
});

// ============================================================================
// Test runner
// ============================================================================

async function runTests() {
  console.log('\n=== Backfill Tests (Phase 7) ===\n');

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
