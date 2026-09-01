'use strict';

/**
 * Routing Assertion Tests - Phase 5
 *
 * Tests the boundary check that prevents orders from reaching
 * the wrong adapter.
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const db = require('../../src/core/db');
const routingAssertion = require('../../src/orders/routing-assertion');

const TEST_DB_DIR = path.join(__dirname, 'fixtures');
const TEST_DB_PATH = path.join(TEST_DB_DIR, 'test-routing-assertion.db');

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

    CREATE TABLE mode_causes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cause_key TEXT NOT NULL UNIQUE,
      mode TEXT NOT NULL,
      scope TEXT DEFAULT 'global',
      account_id TEXT,
      source_module TEXT NOT NULL,
      detail TEXT,
      clear_condition TEXT NOT NULL,
      raised_at INTEGER NOT NULL,
      cleared_at INTEGER,
      cleared_by TEXT,
      clear_reason TEXT
    );
  `);

  routingAssertion.resetStats();
}

function cleanup() {
  routingAssertion.resetStats();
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
// ORDER ROUTING ASSERTION TESTS
// ============================================================================

test('assertOrderRouting: requires order', () => {
  assert.throws(
    () => routingAssertion.assertOrderRouting(null, { accountId: 'DU1234567' }),
    /Order is required/
  );
});

test('assertOrderRouting: requires adapter', () => {
  assert.throws(
    () => routingAssertion.assertOrderRouting({ clientOrderId: 'order-001', accountId: 'DU1234567' }, null),
    /Adapter is required/
  );
});

test('assertOrderRouting: requires order accountId', () => {
  assert.throws(
    () => routingAssertion.assertOrderRouting(
      { clientOrderId: 'order-001' },
      { accountId: 'DU1234567' }
    ),
    /has no accountId/
  );
});

test('assertOrderRouting: requires adapter accountId', () => {
  assert.throws(
    () => routingAssertion.assertOrderRouting(
      { clientOrderId: 'order-001', accountId: 'DU1234567' },
      {}
    ),
    /Adapter has no accountId/
  );
});

test('assertOrderRouting: passes for matching accounts', () => {
  // Should not throw
  routingAssertion.assertOrderRouting(
    { clientOrderId: 'order-001', accountId: 'DU1234567', instanceId: 'inst-001' },
    { accountId: 'DU1234567' }
  );

  const stats = routingAssertion.getStats();
  assert.strictEqual(stats.assertionsPassed, 1);
});

test('assertOrderRouting: throws for mismatched accounts', () => {
  assert.throws(
    () => routingAssertion.assertOrderRouting(
      { clientOrderId: 'order-001', accountId: 'DU1234567', instanceId: 'inst-001' },
      { accountId: 'TEST001' }
    ),
    /CRITICAL ROUTING VIOLATION/
  );
});

test('assertOrderRouting: tracks failure statistics', () => {
  routingAssertion.resetStats();

  try {
    routingAssertion.assertOrderRouting(
      { clientOrderId: 'order-001', accountId: 'DU1234567' },
      { accountId: 'TEST001' }
    );
  } catch (err) {
    // Expected
  }

  const stats = routingAssertion.getStats();
  assert.strictEqual(stats.assertionsFailed, 1);
  assert.ok(stats.lastFailedAt !== null);
});

test('assertOrderRouting: logs to events table', () => {
  routingAssertion.assertOrderRouting(
    { clientOrderId: 'order-002', accountId: 'DU1234567', instanceId: 'inst-001' },
    { accountId: 'DU1234567' }
  );

  const events = db.query(
    "SELECT * FROM events WHERE type = 'routing_assertion_passed'"
  );

  assert.ok(events.length >= 1);
});

test('assertOrderRouting: logs failure to events table', () => {
  try {
    routingAssertion.assertOrderRouting(
      { clientOrderId: 'order-003', accountId: 'DU1234567' },
      { accountId: 'TEST001' }
    );
  } catch (err) {
    // Expected
  }

  const events = db.query(
    "SELECT * FROM events WHERE type = 'routing_assertion_failed'"
  );

  assert.ok(events.length >= 1);
});

// ============================================================================
// FILL ROUTING ASSERTION TESTS
// ============================================================================

test('assertFillRouting: requires fill', () => {
  assert.throws(
    () => routingAssertion.assertFillRouting(null, 'DU1234567'),
    /Fill is required/
  );
});

test('assertFillRouting: requires fill accountId', () => {
  assert.throws(
    () => routingAssertion.assertFillRouting({}, 'DU1234567'),
    /Fill has no accountId/
  );
});

test('assertFillRouting: passes for matching accounts', () => {
  routingAssertion.assertFillRouting(
    { accountId: 'DU1234567', orderId: 'order-001' },
    'DU1234567'
  );
});

test('assertFillRouting: throws for mismatched accounts', () => {
  assert.throws(
    () => routingAssertion.assertFillRouting(
      { accountId: 'TEST001', orderId: 'order-001' },
      'DU1234567'
    ),
    /CRITICAL FILL ROUTING VIOLATION/
  );
});

// ============================================================================
// POSITION ROUTING ASSERTION TESTS
// ============================================================================

test('assertPositionRouting: requires position', () => {
  assert.throws(
    () => routingAssertion.assertPositionRouting(null, 'DU1234567'),
    /Position is required/
  );
});

test('assertPositionRouting: requires position accountId', () => {
  assert.throws(
    () => routingAssertion.assertPositionRouting({ symbol: 'SPY' }, 'DU1234567'),
    /Position has no accountId/
  );
});

test('assertPositionRouting: passes for matching accounts', () => {
  routingAssertion.assertPositionRouting(
    { accountId: 'DU1234567', symbol: 'SPY' },
    'DU1234567'
  );
});

test('assertPositionRouting: throws for mismatched accounts', () => {
  assert.throws(
    () => routingAssertion.assertPositionRouting(
      { accountId: 'TEST001', symbol: 'SPY' },
      'DU1234567'
    ),
    /CRITICAL POSITION ROUTING VIOLATION/
  );
});

// ============================================================================
// CHECKED SUBMIT WRAPPER TESTS
// ============================================================================

test('createCheckedSubmit: wraps submit with assertion', () => {
  let submitCalled = false;

  const adapter = {
    accountId: 'DU1234567',
    submit: function(order) {
      submitCalled = true;
      return { submitted: true };
    }
  };

  const checkedSubmit = routingAssertion.createCheckedSubmit(adapter, adapter.submit);

  // Matching account - should call submit
  checkedSubmit({ clientOrderId: 'order-001', accountId: 'DU1234567' });
  assert.strictEqual(submitCalled, true);
});

test('createCheckedSubmit: blocks mismatched submit', () => {
  const adapter = {
    accountId: 'DU1234567',
    submit: function(order) {
      throw new Error('Should not be called');
    }
  };

  const checkedSubmit = routingAssertion.createCheckedSubmit(adapter, adapter.submit);

  // Mismatched account - should throw before submit
  assert.throws(
    () => checkedSubmit({ clientOrderId: 'order-001', accountId: 'TEST001' }),
    /CRITICAL ROUTING VIOLATION/
  );
});

// ============================================================================
// STATISTICS TESTS
// ============================================================================

test('hasFailures: returns false initially', () => {
  routingAssertion.resetStats();
  assert.strictEqual(routingAssertion.hasFailures(), false);
});

test('hasFailures: returns true after failure', () => {
  routingAssertion.resetStats();

  try {
    routingAssertion.assertOrderRouting(
      { clientOrderId: 'order-001', accountId: 'DU1234567' },
      { accountId: 'TEST001' }
    );
  } catch (err) {
    // Expected
  }

  assert.strictEqual(routingAssertion.hasFailures(), true);
});

async function runTests() {
  console.log('\n=== Routing Assertion Tests (Phase 5) ===\n');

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
