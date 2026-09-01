'use strict';

/**
 * Fill Barrier Tests - Phase 4
 *
 * Tests that fills from one account cannot affect another account's state.
 * This is a CRITICAL safety component.
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const db = require('../../src/core/db');
const fillBarrier = require('../../src/safety/fill-barrier');

const TEST_DB_DIR = path.join(__dirname, 'fixtures');
const TEST_DB_PATH = path.join(TEST_DB_DIR, 'test-fill-barrier.db');

function setup() {
  if (!fs.existsSync(TEST_DB_DIR)) {
    fs.mkdirSync(TEST_DB_DIR, { recursive: true });
  }
  cleanup();

  db.initDb({ path: TEST_DB_PATH });

  // Create required tables
  db.exec(`
    CREATE TABLE events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL,
      source TEXT NOT NULL,
      detail TEXT,
      created_at INTEGER NOT NULL
    );
  `);

  fillBarrier.resetStats();
}

function cleanup() {
  fillBarrier.resetStats();
  db.closeDb();
  [TEST_DB_PATH, TEST_DB_PATH + '-wal', TEST_DB_PATH + '-shm'].forEach(f => {
    if (fs.existsSync(f)) fs.unlinkSync(f);
  });
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// ============================================================================
// FILL VALIDATION TESTS
// ============================================================================

test('validateFillAccount: requires fill.accountId', () => {
  assert.throws(
    () => fillBarrier.validateFillAccount({}, 'DU1234567'),
    /Fill event must have accountId/
  );
});

test('validateFillAccount: requires expectedAccountId', () => {
  assert.throws(
    () => fillBarrier.validateFillAccount({ accountId: 'DU1234567' }, null),
    /expectedAccountId is required/
  );
});

test('validateFillAccount: validates matching accounts', () => {
  const result = fillBarrier.validateFillAccount(
    { accountId: 'DU1234567', orderId: 'order-001', symbol: 'SPY' },
    'DU1234567'
  );

  assert.strictEqual(result.valid, true);
  assert.strictEqual(result.fillAccountId, 'DU1234567');
  assert.strictEqual(result.expectedAccountId, 'DU1234567');
});

test('validateFillAccount: blocks cross-account fill', () => {
  const result = fillBarrier.validateFillAccount(
    { accountId: 'TEST001', orderId: 'order-001', symbol: 'SPY' },
    'DU1234567'
  );

  assert.strictEqual(result.valid, false);
  assert.strictEqual(result.blocked, true);
  assert.ok(result.reason.includes('blocked'));
});

test('validateFillAccount: updates stats on block', () => {
  fillBarrier.resetStats();

  fillBarrier.validateFillAccount(
    { accountId: 'TEST001', orderId: 'order-001' },
    'DU1234567'
  );

  const stats = fillBarrier.getStats();
  assert.strictEqual(stats.blockedCrossAccount, 1);
  assert.ok(stats.lastBlockedAt !== null);
});

// ============================================================================
// ORDER VALIDATION TESTS
// ============================================================================

test('validateOrderAccount: validates matching accounts', () => {
  const result = fillBarrier.validateOrderAccount(
    { accountId: 'DU1234567', orderId: 'order-001', status: 'Filled' },
    'DU1234567'
  );

  assert.strictEqual(result.valid, true);
});

test('validateOrderAccount: blocks cross-account order', () => {
  const result = fillBarrier.validateOrderAccount(
    { accountId: 'TEST001', orderId: 'order-001', status: 'Filled' },
    'DU1234567'
  );

  assert.strictEqual(result.valid, false);
  assert.strictEqual(result.blocked, true);
});

// ============================================================================
// POSITION VALIDATION TESTS
// ============================================================================

test('validatePositionAccount: validates matching accounts', () => {
  const result = fillBarrier.validatePositionAccount(
    { accountId: 'DU1234567', symbol: 'SPY', quantity: 100 },
    'DU1234567'
  );

  assert.strictEqual(result.valid, true);
});

test('validatePositionAccount: blocks cross-account position', () => {
  const result = fillBarrier.validatePositionAccount(
    { accountId: 'TEST001', symbol: 'SPY', quantity: 100 },
    'DU1234567'
  );

  assert.strictEqual(result.valid, false);
  assert.strictEqual(result.blocked, true);
});

// ============================================================================
// BARRIER WRAPPER TESTS
// ============================================================================

test('createFillBarrier: wraps handler with validation', () => {
  let handlerCalled = false;

  const wrappedHandler = fillBarrier.createFillBarrier('DU1234567', (fill) => {
    handlerCalled = true;
    return fill;
  });

  // Same account - should call handler
  wrappedHandler({ accountId: 'DU1234567', orderId: 'order-001' });
  assert.strictEqual(handlerCalled, true);
});

test('createFillBarrier: blocks cross-account and does not call handler', () => {
  let handlerCalled = false;

  const wrappedHandler = fillBarrier.createFillBarrier('DU1234567', (fill) => {
    handlerCalled = true;
    return fill;
  });

  // Different account - should NOT call handler
  wrappedHandler({ accountId: 'TEST001', orderId: 'order-001' });
  assert.strictEqual(handlerCalled, false);
});

test('createFillBarrier: requires accountId', () => {
  assert.throws(
    () => fillBarrier.createFillBarrier(null, () => {}),
    /accountId is required/
  );
});

test('createFillBarrier: requires handler function', () => {
  assert.throws(
    () => fillBarrier.createFillBarrier('DU1234567', 'not-a-function'),
    /handler must be a function/
  );
});

// ============================================================================
// ORDER BARRIER WRAPPER TESTS
// ============================================================================

test('createOrderBarrier: wraps handler with validation', () => {
  let handlerCalled = false;

  const wrappedHandler = fillBarrier.createOrderBarrier('DU1234567', (order) => {
    handlerCalled = true;
    return order;
  });

  // Same account - should call handler
  wrappedHandler({ accountId: 'DU1234567', orderId: 'order-001' });
  assert.strictEqual(handlerCalled, true);
});

test('createOrderBarrier: blocks cross-account', () => {
  let handlerCalled = false;

  const wrappedHandler = fillBarrier.createOrderBarrier('DU1234567', (order) => {
    handlerCalled = true;
    return order;
  });

  // Different account - should NOT call handler
  wrappedHandler({ accountId: 'TEST001', orderId: 'order-001' });
  assert.strictEqual(handlerCalled, false);
});

// ============================================================================
// STATISTICS TESTS
// ============================================================================

test('hasViolations: returns false initially', () => {
  fillBarrier.resetStats();
  assert.strictEqual(fillBarrier.hasViolations(), false);
});

test('hasViolations: returns true after violation', () => {
  fillBarrier.resetStats();

  fillBarrier.validateFillAccount(
    { accountId: 'TEST001', orderId: 'order-001' },
    'DU1234567'
  );

  assert.strictEqual(fillBarrier.hasViolations(), true);
});

test('getStats: tracks violations correctly', () => {
  fillBarrier.resetStats();

  // Valid fills
  fillBarrier.validateFillAccount({ accountId: 'DU1234567' }, 'DU1234567');
  fillBarrier.validateFillAccount({ accountId: 'DU1234567' }, 'DU1234567');

  // Invalid fills
  fillBarrier.validateFillAccount({ accountId: 'TEST001' }, 'DU1234567');
  fillBarrier.validateFillAccount({ accountId: 'TEST001' }, 'DU1234567');
  fillBarrier.validateFillAccount({ accountId: 'TEST001' }, 'DU1234567');

  const stats = fillBarrier.getStats();
  assert.strictEqual(stats.validatedFills, 2);
  assert.strictEqual(stats.blockedCrossAccount, 3);
});

// ============================================================================
// VIOLATION LOGGING TEST
// ============================================================================

test('barrier violation is logged to events table', () => {
  fillBarrier.validateFillAccount(
    { accountId: 'TEST001', orderId: 'order-001', symbol: 'SPY', quantity: 100, price: 450.50 },
    'DU1234567'
  );

  const events = db.query(
    "SELECT * FROM events WHERE type = 'barrier_violation'"
  );

  assert.strictEqual(events.length, 1);
  const detail = JSON.parse(events[0].detail);
  assert.strictEqual(detail.type, 'cross_account_fill');
  assert.strictEqual(detail.fillAccountId, 'TEST001');
  assert.strictEqual(detail.expectedAccountId, 'DU1234567');
});

async function runTests() {
  console.log('\n=== Fill Barrier Tests (Phase 4) ===\n');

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
