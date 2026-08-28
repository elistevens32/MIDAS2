'use strict';

/**
 * Subscription Manager Tests - Phase 7
 *
 * CRITICAL: ONE subscription per symbol using reqHistoricalData with keepUpToDate=true
 * Reference-counted across instances.
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const barStore = require('../../src/data/bar-store');
const subscriptionManager = require('../../src/data/subscription-manager');

const TEST_DB_DIR = path.join(__dirname, 'fixtures');
const TEST_DB_PATH = path.join(TEST_DB_DIR, 'test-subscription.db');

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
  subscriptionManager.reset();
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
// ONE Subscription Per Symbol Tests - CRITICAL
// ============================================================================

test('ONE SUB: creates single subscription per symbol', () => {
  clock.setTestTime(makeTime(10, 0));

  const result1 = subscriptionManager.subscribe({
    symbol: 'AAPL',
    conId: 12345,
    instanceId: 'instance-1',
    lookbackDays: 5
  });

  const result2 = subscriptionManager.subscribe({
    symbol: 'AAPL',
    conId: 12345,
    instanceId: 'instance-2',
    lookbackDays: 7
  });

  // Second subscribe should not create new subscription
  assert.strictEqual(result1.isNew, true, 'First subscribe should create');
  assert.strictEqual(result2.isNew, false, 'Second subscribe should not create');

  // Only one active subscription
  const subs = subscriptionManager.getAllSubscriptions();
  assert.strictEqual(subs.length, 1, 'Should have exactly one subscription');
});

test('ONE SUB: second subscriber shares same requestId', () => {
  clock.setTestTime(makeTime(10, 0));

  const result1 = subscriptionManager.subscribe({
    symbol: 'AAPL',
    conId: 12345,
    instanceId: 'instance-1',
    lookbackDays: 5
  });

  const result2 = subscriptionManager.subscribe({
    symbol: 'AAPL',
    conId: 12345,
    instanceId: 'instance-2',
    lookbackDays: 10
  });

  assert.strictEqual(result1.requestId, result2.requestId, 'Should share same requestId');
});

// ============================================================================
// Reference Counting Tests
// ============================================================================

test('REFCOUNT: increments on subscribe', () => {
  clock.setTestTime(makeTime(10, 0));

  subscriptionManager.subscribe({
    symbol: 'AAPL',
    conId: 12345,
    instanceId: 'instance-1',
    lookbackDays: 5
  });

  let sub = subscriptionManager.getSubscriptionStatus('AAPL');
  assert.strictEqual(sub.refCount, 1);

  subscriptionManager.subscribe({
    symbol: 'AAPL',
    conId: 12345,
    instanceId: 'instance-2',
    lookbackDays: 5
  });

  sub = subscriptionManager.getSubscriptionStatus('AAPL');
  assert.strictEqual(sub.refCount, 2);
});

test('REFCOUNT: decrements on unsubscribe', () => {
  clock.setTestTime(makeTime(10, 0));

  subscriptionManager.subscribe({
    symbol: 'AAPL',
    conId: 12345,
    instanceId: 'instance-1',
    lookbackDays: 5
  });

  subscriptionManager.subscribe({
    symbol: 'AAPL',
    conId: 12345,
    instanceId: 'instance-2',
    lookbackDays: 5
  });

  const result = subscriptionManager.unsubscribe({
    symbol: 'AAPL',
    instanceId: 'instance-1'
  });

  assert.strictEqual(result.cancelled, false, 'Should not cancel with remaining refs');
  assert.strictEqual(result.remainingRefs, 1);

  const sub = subscriptionManager.getSubscriptionStatus('AAPL');
  assert.strictEqual(sub.refCount, 1);
});

test('REFCOUNT: removes subscription when count reaches zero', () => {
  clock.setTestTime(makeTime(10, 0));

  subscriptionManager.subscribe({
    symbol: 'AAPL',
    conId: 12345,
    instanceId: 'instance-1',
    lookbackDays: 5
  });

  const result = subscriptionManager.unsubscribe({
    symbol: 'AAPL',
    instanceId: 'instance-1'
  });

  assert.strictEqual(result.cancelled, true, 'Should cancel when no refs');
  assert.strictEqual(subscriptionManager.getSubscriptionStatus('AAPL'), null);
});

test('REFCOUNT: same instance subscribing twice does not double count', () => {
  clock.setTestTime(makeTime(10, 0));

  subscriptionManager.subscribe({
    symbol: 'AAPL',
    conId: 12345,
    instanceId: 'instance-1',
    lookbackDays: 5
  });

  subscriptionManager.subscribe({
    symbol: 'AAPL',
    conId: 12345,
    instanceId: 'instance-1', // Same instance
    lookbackDays: 7
  });

  const sub = subscriptionManager.getSubscriptionStatus('AAPL');
  assert.strictEqual(sub.refCount, 1, 'Should not double count same instance');
});

// ============================================================================
// Subscription State Tests
// ============================================================================

test('subscription starts in pending state', () => {
  clock.setTestTime(makeTime(10, 0));

  subscriptionManager.subscribe({
    symbol: 'AAPL',
    conId: 12345,
    instanceId: 'instance-1',
    lookbackDays: 5
  });

  const sub = subscriptionManager.getSubscriptionStatus('AAPL');
  assert.strictEqual(sub.state, 'pending');
});

test('isSubscribed: returns true for subscribed symbol', () => {
  clock.setTestTime(makeTime(10, 0));

  assert.strictEqual(subscriptionManager.isSubscribed('AAPL'), false);

  subscriptionManager.subscribe({
    symbol: 'AAPL',
    conId: 12345,
    instanceId: 'instance-1',
    lookbackDays: 5
  });

  assert.strictEqual(subscriptionManager.isSubscribed('AAPL'), true);
});

test('getAllSubscriptions: returns all subscriptions', () => {
  clock.setTestTime(makeTime(10, 0));

  subscriptionManager.subscribe({
    symbol: 'AAPL',
    conId: 12345,
    instanceId: 'instance-1',
    lookbackDays: 5
  });

  subscriptionManager.subscribe({
    symbol: 'GOOG',
    conId: 67890,
    instanceId: 'instance-1',
    lookbackDays: 5
  });

  const subs = subscriptionManager.getAllSubscriptions();
  assert.strictEqual(subs.length, 2);
  assert.ok(subs.some(s => s.symbol === 'AAPL'));
  assert.ok(subs.some(s => s.symbol === 'GOOG'));
});

// ============================================================================
// Bar Handling Tests
// ============================================================================

test('handleBar: stores bar and updates subscription state', () => {
  clock.setTestTime(makeTime(10, 5));

  // Subscribe first
  const subResult = subscriptionManager.subscribe({
    symbol: 'AAPL',
    conId: 12345,
    instanceId: 'instance-1',
    lookbackDays: 5
  });

  // Simulate bar received (Unix timestamp in seconds)
  const barTime = Math.floor(makeTime(10, 0) / 1000);
  const result = subscriptionManager.handleBar({
    reqId: subResult.requestId,
    bar: {
      time: barTime,
      open: 150.00,
      high: 151.00,
      low: 149.00,
      close: 150.50,
      volume: 1000
    }
  });

  assert.strictEqual(result.handled, true);
  assert.strictEqual(result.symbol, 'AAPL');

  // Check subscription updated
  const sub = subscriptionManager.getSubscriptionStatus('AAPL');
  assert.strictEqual(sub.barsReceived, 1);
  assert.ok(sub.lastBarTime > 0);
});

test('handleBar: rejects unknown request ID', () => {
  clock.setTestTime(makeTime(10, 0));

  const result = subscriptionManager.handleBar({
    reqId: 99999,
    bar: {
      time: Math.floor(makeTime(10, 0) / 1000),
      open: 150.00,
      high: 151.00,
      low: 149.00,
      close: 150.50,
      volume: 1000
    }
  });

  assert.strictEqual(result.handled, false);
  assert.strictEqual(result.reason, 'unknown_request_id');
});

// ============================================================================
// Timestamp Normalization Tests
// ============================================================================

test('normalizeTimestamp: handles Unix seconds', () => {
  const seconds = 1705320000; // 2024-01-15 12:00:00 UTC
  const result = subscriptionManager.normalizeTimestamp(seconds);

  assert.strictEqual(result, seconds * 1000);
});

test('normalizeTimestamp: handles Unix milliseconds', () => {
  const ms = 1705320000000;
  const result = subscriptionManager.normalizeTimestamp(ms);

  assert.strictEqual(result, ms);
});

test('normalizeTimestamp: handles string timestamp', () => {
  const seconds = '1705320000';
  const result = subscriptionManager.normalizeTimestamp(seconds);

  assert.strictEqual(result, 1705320000000);
});

test('normalizeTimestamp: returns null for invalid', () => {
  const result = subscriptionManager.normalizeTimestamp('not-a-timestamp');

  assert.strictEqual(result, null);
});

// ============================================================================
// SUBSCRIPTION_STATE constant test
// ============================================================================

test('SUBSCRIPTION_STATE constant is frozen', () => {
  assert.strictEqual(Object.isFrozen(subscriptionManager.SUBSCRIPTION_STATE), true);
  assert.strictEqual(subscriptionManager.SUBSCRIPTION_STATE.PENDING, 'pending');
  assert.strictEqual(subscriptionManager.SUBSCRIPTION_STATE.BACKFILLING, 'backfilling');
  assert.strictEqual(subscriptionManager.SUBSCRIPTION_STATE.STREAMING, 'streaming');
});

// ============================================================================
// Test runner
// ============================================================================

async function runTests() {
  console.log('\n=== Subscription Manager Tests (Phase 7) ===\n');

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
