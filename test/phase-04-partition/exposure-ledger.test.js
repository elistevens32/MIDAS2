'use strict';

/**
 * Exposure Ledger Partition Tests - Phase 4
 *
 * Tests that exposure reservations are properly scoped to accounts
 * and that cross-account operations are blocked.
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const db = require('../../src/core/db');
const accountRegistry = require('../../src/core/account-registry');
const exposureLedger = require('../../src/risk/exposure-ledger');

const TEST_DB_DIR = path.join(__dirname, 'fixtures');
const TEST_DB_PATH = path.join(TEST_DB_DIR, 'test-exposure.db');

function setup() {
  if (!fs.existsSync(TEST_DB_DIR)) {
    fs.mkdirSync(TEST_DB_DIR, { recursive: true });
  }
  cleanup();

  db.initDb({ path: TEST_DB_PATH });

  // Create required tables
  db.exec(`
    CREATE TABLE accounts (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      gateway_host TEXT,
      gateway_port INTEGER,
      client_id INTEGER,
      enabled INTEGER NOT NULL DEFAULT 0,
      display_name TEXT NOT NULL,
      accent_colour TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE exposure_reservations (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      symbol TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      notional_cents INTEGER NOT NULL,
      order_id TEXT,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      released_at INTEGER,
      release_reason TEXT,
      FOREIGN KEY (account_id) REFERENCES accounts(id)
    );

    CREATE TABLE outbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      channel TEXT NOT NULL,
      severity TEXT NOT NULL,
      message TEXT NOT NULL,
      alert_key TEXT,
      created_at INTEGER NOT NULL,
      sent_at INTEGER,
      send_error TEXT
    );
  `);

  const now = Date.now();

  // Paper account
  db.run(`
    INSERT INTO accounts (id, type, gateway_host, gateway_port, client_id, enabled, display_name, accent_colour, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['DU1234567', 'paper', '127.0.0.1', 4002, 1, 1, 'Paper Trading', '#4CAF50', now]);

  // Test account (simulates live for partition testing)
  db.run(`
    INSERT INTO accounts (id, type, gateway_host, gateway_port, client_id, enabled, display_name, accent_colour, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['TEST001', 'test', null, null, null, 1, 'Test Account', '#9E9E9E', now]);

  accountRegistry.invalidateCache();
  exposureLedger.reset();
  exposureLedger.rebuildCache();
}

function cleanup() {
  exposureLedger.reset();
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
// ACCOUNT SCOPING TESTS
// ============================================================================

test('reserve: requires accountId', () => {
  assert.throws(
    () => exposureLedger.reserve({
      instanceId: 'inst-001',
      symbol: 'SPY',
      signedQuantity: 100,
      notionalCents: 5000000,
      clientOrderId: 'order-001'
    }),
    /accountId is required/
  );
});

test('reserve: validates account exists', () => {
  assert.throws(
    () => exposureLedger.reserve({
      accountId: 'NONEXISTENT',
      instanceId: 'inst-001',
      symbol: 'SPY',
      signedQuantity: 100,
      notionalCents: 5000000,
      clientOrderId: 'order-001'
    }),
    /Account not found/
  );
});

test('reserve: creates reservation with accountId', () => {
  const reservationId = exposureLedger.reserve({
    accountId: 'DU1234567',
    instanceId: 'inst-001',
    symbol: 'SPY',
    signedQuantity: 100,
    notionalCents: 5000000,
    clientOrderId: 'order-001'
  });

  assert.strictEqual(reservationId, 'res-order-001');

  const reservation = exposureLedger.getReservation(reservationId);
  assert.strictEqual(reservation.account_id, 'DU1234567');
});

test('getActiveReservations: filters by accountId', () => {
  // Create reservations for both accounts
  exposureLedger.reserve({
    accountId: 'DU1234567',
    instanceId: 'inst-001',
    symbol: 'SPY',
    signedQuantity: 100,
    notionalCents: 5000000,
    clientOrderId: 'order-paper-001'
  });

  exposureLedger.reserve({
    accountId: 'TEST001',
    instanceId: 'inst-002',
    symbol: 'QQQ',
    signedQuantity: 50,
    notionalCents: 2500000,
    clientOrderId: 'order-test-001'
  });

  // Get all reservations
  const allReservations = exposureLedger.getActiveReservations();
  assert.strictEqual(allReservations.count, 2);

  // Get paper account reservations only
  const paperReservations = exposureLedger.getActiveReservations('DU1234567');
  assert.strictEqual(paperReservations.count, 1);
  assert.strictEqual(paperReservations.reservations[0].account_id, 'DU1234567');

  // Get test account reservations only
  const testReservations = exposureLedger.getActiveReservations('TEST001');
  assert.strictEqual(testReservations.count, 1);
  assert.strictEqual(testReservations.reservations[0].account_id, 'TEST001');
});

test('getActiveCount: filters by accountId', () => {
  exposureLedger.reserve({
    accountId: 'DU1234567',
    instanceId: 'inst-001',
    symbol: 'SPY',
    signedQuantity: 100,
    notionalCents: 5000000,
    clientOrderId: 'order-paper-001'
  });

  exposureLedger.reserve({
    accountId: 'TEST001',
    instanceId: 'inst-002',
    symbol: 'QQQ',
    signedQuantity: 50,
    notionalCents: 2500000,
    clientOrderId: 'order-test-001'
  });

  assert.strictEqual(exposureLedger.getActiveCount(), 2);
  assert.strictEqual(exposureLedger.getActiveCount('DU1234567'), 1);
  assert.strictEqual(exposureLedger.getActiveCount('TEST001'), 1);
});

test('getTotalExposureCents: filters by accountId', () => {
  exposureLedger.reserve({
    accountId: 'DU1234567',
    instanceId: 'inst-001',
    symbol: 'SPY',
    signedQuantity: 100,
    notionalCents: 5000000,
    clientOrderId: 'order-paper-001'
  });

  exposureLedger.reserve({
    accountId: 'TEST001',
    instanceId: 'inst-002',
    symbol: 'QQQ',
    signedQuantity: 50,
    notionalCents: 2500000,
    clientOrderId: 'order-test-001'
  });

  assert.strictEqual(exposureLedger.getTotalExposureCents(), 7500000);
  assert.strictEqual(exposureLedger.getTotalExposureCents('DU1234567'), 5000000);
  assert.strictEqual(exposureLedger.getTotalExposureCents('TEST001'), 2500000);
});

// ============================================================================
// CROSS-ACCOUNT RELEASE PREVENTION TESTS (CRITICAL)
// ============================================================================

test('release: blocks cross-account release attempt', () => {
  // Create a paper reservation
  exposureLedger.reserve({
    accountId: 'DU1234567',
    instanceId: 'inst-001',
    symbol: 'SPY',
    signedQuantity: 100,
    notionalCents: 5000000,
    clientOrderId: 'order-paper-001'
  });

  // Try to release it with test account ID
  assert.throws(
    () => exposureLedger.release('res-order-paper-001', 'filled', 'TEST001'),
    /CRITICAL: Cross-account release attempt/
  );

  // Verify reservation still exists
  assert.strictEqual(exposureLedger.getActiveCount('DU1234567'), 1);
});

test('releaseByOrderId: blocks cross-account release attempt', () => {
  exposureLedger.reserve({
    accountId: 'DU1234567',
    instanceId: 'inst-001',
    symbol: 'SPY',
    signedQuantity: 100,
    notionalCents: 5000000,
    clientOrderId: 'order-paper-001'
  });

  // Try to release with wrong account
  assert.throws(
    () => exposureLedger.releaseByOrderId('order-paper-001', 'filled', 'TEST001'),
    /CRITICAL: Cross-account release attempt/
  );
});

test('release: allows same-account release', () => {
  exposureLedger.reserve({
    accountId: 'DU1234567',
    instanceId: 'inst-001',
    symbol: 'SPY',
    signedQuantity: 100,
    notionalCents: 5000000,
    clientOrderId: 'order-paper-001'
  });

  // Release with correct account
  const released = exposureLedger.release('res-order-paper-001', 'filled', 'DU1234567');
  assert.strictEqual(released, true);
  assert.strictEqual(exposureLedger.getActiveCount('DU1234567'), 0);
});

test('release: allows release without account validation (backwards compat)', () => {
  exposureLedger.reserve({
    accountId: 'DU1234567',
    instanceId: 'inst-001',
    symbol: 'SPY',
    signedQuantity: 100,
    notionalCents: 5000000,
    clientOrderId: 'order-paper-001'
  });

  // Release without account ID (legacy behavior)
  const released = exposureLedger.release('res-order-paper-001', 'filled');
  assert.strictEqual(released, true);
});

// ============================================================================
// INDEPENDENT LIMITS TEST
// ============================================================================

test('independent max_concurrent_positions per account', () => {
  // Create multiple reservations for paper
  for (let i = 0; i < 5; i++) {
    exposureLedger.reserve({
      accountId: 'DU1234567',
      instanceId: `inst-paper-${i}`,
      symbol: `SYM${i}`,
      signedQuantity: 100,
      notionalCents: 1000000,
      clientOrderId: `order-paper-${i}`
    });
  }

  // Create multiple reservations for test
  for (let i = 0; i < 3; i++) {
    exposureLedger.reserve({
      accountId: 'TEST001',
      instanceId: `inst-test-${i}`,
      symbol: `TST${i}`,
      signedQuantity: 50,
      notionalCents: 500000,
      clientOrderId: `order-test-${i}`
    });
  }

  // Verify independent counts
  assert.strictEqual(exposureLedger.getActiveCount('DU1234567'), 5);
  assert.strictEqual(exposureLedger.getActiveCount('TEST001'), 3);
  assert.strictEqual(exposureLedger.getActiveCount(), 8);

  // Verify byAccount summary
  const allReservations = exposureLedger.getActiveReservations();
  assert.strictEqual(allReservations.byAccount['DU1234567'].count, 5);
  assert.strictEqual(allReservations.byAccount['TEST001'].count, 3);
});

// ============================================================================
// RECONCILE ON STARTUP TEST
// ============================================================================

test('reconcileOnStartup: scoped to account', () => {
  // Create reservations for both accounts
  exposureLedger.reserve({
    accountId: 'DU1234567',
    instanceId: 'inst-001',
    symbol: 'SPY',
    signedQuantity: 100,
    notionalCents: 5000000,
    clientOrderId: 'order-paper-orphan'
  });

  exposureLedger.reserve({
    accountId: 'TEST001',
    instanceId: 'inst-002',
    symbol: 'QQQ',
    signedQuantity: 50,
    notionalCents: 2500000,
    clientOrderId: 'order-test-active'
  });

  // Reconcile paper account with no broker orders (will orphan paper reservation)
  const paperResult = exposureLedger.reconcileOnStartup([], 'DU1234567');
  assert.strictEqual(paperResult.orphaned, 1);
  assert.strictEqual(paperResult.accountId, 'DU1234567');

  // Test account reservation should still exist
  assert.strictEqual(exposureLedger.getActiveCount('TEST001'), 1);
  assert.strictEqual(exposureLedger.getActiveCount('DU1234567'), 0);
});

async function runTests() {
  console.log('\n=== Exposure Ledger Partition Tests (Phase 4) ===\n');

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
