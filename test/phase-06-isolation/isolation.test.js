'use strict';

/**
 * Twelve Isolation Tests - Phase 6
 *
 * These tests prove the isolation property: paper and test adapter accounts
 * cannot affect each other's state. All tests run without a live connection.
 *
 * Each test includes:
 * 1. The actual isolation test (must pass)
 * 2. A falsification path (described in comments) that would make it fail
 *
 * ISOLATION TESTS:
 * 1. Exposure ledger reserves are account-scoped
 * 2. Cross-account release is blocked
 * 3. Independent max_concurrent_positions per account
 * 4. Reconciliation break on one account doesn't affect another
 * 5. Account-scoped trading mode affects only that account
 * 6. Global trading mode affects all accounts
 * 7. Effective mode is MAX across all scopes
 * 8. Fill barrier: paper fill cannot enter test queue
 * 9. Order routing: order cannot reach wrong adapter
 * 10. Instance live guard: mismatch refuses to arm
 * 11. Promotable enforcement: promotable:false blocks promotion
 * 12. Test adapter never processes paper events
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const db = require('../../src/core/db');
const accountRegistry = require('../../src/core/account-registry');
const adapterRegistry = require('../../src/broker/adapter-registry');
const exposureLedger = require('../../src/risk/exposure-ledger');
const tradingModes = require('../../src/safety/trading-modes');
// raiseCause/clearCause were removed from trading-modes (now enforcer.raiseModeCause);
// tests set up arbitrary causes through this helper.
const modeCauses = require('../helpers/mode-causes');
const fillBarrier = require('../../src/safety/fill-barrier');
const accountRouter = require('../../src/orders/account-router');
const routingAssertion = require('../../src/orders/routing-assertion');
const liveGuard = require('../../src/safety/live-guard');

const TEST_DB_DIR = path.join(__dirname, 'fixtures');
const TEST_DB_PATH = path.join(TEST_DB_DIR, 'test-isolation.db');

// Account constants
const PAPER_ACCOUNT = 'DU1234567';
const TEST_ACCOUNT = 'TEST001';

// Mock adapters
class MockAdapter {
  constructor(accountId, accountType, port = null) {
    this.accountId = accountId;
    this.accountType = accountType;
    this.port = port;
    this.orders = [];
    this.fills = [];
    this.connected = true;
  }

  submit(order) {
    this.orders.push(order);
    return { submitted: true };
  }

  isConnected() {
    return this.connected;
  }

  reset() {
    this.orders = [];
    this.fills = [];
  }
}

let mockAdapters = {};
let originalGetAdapter;
let originalGetEffectiveAccount;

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

    CREATE TABLE mode_causes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cause_key TEXT NOT NULL,
      resource TEXT,
      mode TEXT NOT NULL,
      scope TEXT DEFAULT 'global',
      account_id TEXT,
      source_module TEXT NOT NULL,
      detail TEXT,
      clear_condition TEXT NOT NULL,
      raised_at INTEGER NOT NULL,
      cleared_at INTEGER,
      cleared_by TEXT,
      clear_reason TEXT,
      CHECK (mode IN ('reduce_only','wind_down'))
    );

    CREATE TABLE events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL,
      source TEXT NOT NULL,
      detail TEXT,
      created_at INTEGER NOT NULL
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

    CREATE TABLE reconciliations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id TEXT NOT NULL,
      status TEXT NOT NULL,
      total_checks INTEGER,
      passed_checks INTEGER,
      failed_checks INTEGER,
      skipped_checks INTEGER,
      breaks_raised INTEGER,
      breaks_cleared INTEGER,
      duration_ms INTEGER,
      created_at INTEGER NOT NULL
    );
  `);

  const now = Date.now();

  // Paper account
  db.run(`
    INSERT INTO accounts (id, type, gateway_host, gateway_port, client_id, enabled, display_name, accent_colour, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [PAPER_ACCOUNT, 'paper', '127.0.0.1', 4002, 1, 1, 'Paper Trading', '#4CAF50', now]);

  // Test account
  db.run(`
    INSERT INTO accounts (id, type, gateway_host, gateway_port, client_id, enabled, display_name, accent_colour, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [TEST_ACCOUNT, 'test', null, null, null, 1, 'Test Account', '#9E9E9E', now]);

  accountRegistry.invalidateCache();

  // Reset all modules
  exposureLedger.reset();
  exposureLedger.rebuildCache();
  fillBarrier.resetStats();
  accountRouter.reset();
  routingAssertion.resetStats();
  liveGuard.reset();

  // Setup mock adapters
  mockAdapters = {
    [PAPER_ACCOUNT]: new MockAdapter(PAPER_ACCOUNT, 'paper', 4002),
    [TEST_ACCOUNT]: new MockAdapter(TEST_ACCOUNT, 'test', null)
  };

  // Mock adapter registry
  originalGetAdapter = adapterRegistry.getAdapter;
  originalGetEffectiveAccount = adapterRegistry.getEffectiveAccount;

  adapterRegistry.getAdapter = function(accountId) {
    if (mockAdapters[accountId]) {
      return mockAdapters[accountId];
    }
    throw new Error(`Adapter not found: ${accountId}`);
  };

  adapterRegistry.getEffectiveAccount = function(accountId) {
    return accountId;
  };
}

function cleanup() {
  if (originalGetAdapter) {
    adapterRegistry.getAdapter = originalGetAdapter;
  }
  if (originalGetEffectiveAccount) {
    adapterRegistry.getEffectiveAccount = originalGetEffectiveAccount;
  }

  exposureLedger.reset();
  fillBarrier.resetStats();
  accountRouter.reset();
  routingAssertion.resetStats();
  liveGuard.reset();
  db.closeDb();

  [TEST_DB_PATH, TEST_DB_PATH + '-wal', TEST_DB_PATH + '-shm'].forEach(f => {
    if (fs.existsSync(f)) fs.unlinkSync(f);
  });
}

const tests = [];
function test(name, fn, falsification) {
  tests.push({ name, fn, falsification });
}

// ============================================================================
// TEST 1: Exposure ledger reserves are account-scoped
// ============================================================================
test(
  '1. Exposure reserves are account-scoped',
  () => {
    // Create reservations for both accounts
    exposureLedger.reserve({
      accountId: PAPER_ACCOUNT,
      instanceId: 'inst-paper',
      symbol: 'SPY',
      signedQuantity: 100,
      notionalCents: 5000000,
      clientOrderId: 'order-paper-001'
    });

    exposureLedger.reserve({
      accountId: TEST_ACCOUNT,
      instanceId: 'inst-test',
      symbol: 'QQQ',
      signedQuantity: 50,
      notionalCents: 2500000,
      clientOrderId: 'order-test-001'
    });

    // Verify each account only sees its own reservations
    const paperReservations = exposureLedger.getActiveReservations(PAPER_ACCOUNT);
    const testReservations = exposureLedger.getActiveReservations(TEST_ACCOUNT);

    assert.strictEqual(paperReservations.count, 1, 'Paper should have 1 reservation');
    assert.strictEqual(testReservations.count, 1, 'Test should have 1 reservation');
    assert.strictEqual(paperReservations.reservations[0].symbol, 'SPY');
    assert.strictEqual(testReservations.reservations[0].symbol, 'QQQ');
  },
  'FALSIFICATION: Remove accountId filter from getActiveReservations()'
);

// ============================================================================
// TEST 2: Cross-account release is blocked
// ============================================================================
test(
  '2. Cross-account release is blocked',
  () => {
    // Create a paper reservation
    exposureLedger.reserve({
      accountId: PAPER_ACCOUNT,
      instanceId: 'inst-paper',
      symbol: 'SPY',
      signedQuantity: 100,
      notionalCents: 5000000,
      clientOrderId: 'order-paper-002'
    });

    // Attempt to release with test account - should throw
    assert.throws(
      () => exposureLedger.release('res-order-paper-002', 'filled', TEST_ACCOUNT),
      /Cross-account release attempt/
    );

    // Verify reservation still exists
    assert.strictEqual(exposureLedger.getActiveCount(PAPER_ACCOUNT), 1);
  },
  'FALSIFICATION: Remove accountId check in release()'
);

// ============================================================================
// TEST 3: Independent max_concurrent_positions per account
// ============================================================================
test(
  '3. Independent max_concurrent_positions per account',
  () => {
    // Create 5 reservations for paper
    for (let i = 0; i < 5; i++) {
      exposureLedger.reserve({
        accountId: PAPER_ACCOUNT,
        instanceId: `inst-paper-${i}`,
        symbol: `SYM${i}`,
        signedQuantity: 100,
        notionalCents: 1000000,
        clientOrderId: `order-paper-${i}`
      });
    }

    // Create 3 reservations for test
    for (let i = 0; i < 3; i++) {
      exposureLedger.reserve({
        accountId: TEST_ACCOUNT,
        instanceId: `inst-test-${i}`,
        symbol: `TST${i}`,
        signedQuantity: 50,
        notionalCents: 500000,
        clientOrderId: `order-test-${i}`
      });
    }

    // Verify independent counts
    assert.strictEqual(exposureLedger.getActiveCount(PAPER_ACCOUNT), 5);
    assert.strictEqual(exposureLedger.getActiveCount(TEST_ACCOUNT), 3);
    assert.strictEqual(exposureLedger.getActiveCount(), 8); // Total
  },
  'FALSIFICATION: Remove account filter from getActiveCount()'
);

// ============================================================================
// TEST 4: Reconciliation break on one account doesn't affect another
// ============================================================================
test(
  '4. Reconciliation break isolation',
  () => {
    // Raise an account-scoped cause on test account
    modeCauses.raiseCause({
      causeKey: 'reconciliation_break:TEST001',
      mode: 'reduce_only',
      sourceModule: 'reconciler',
      clearCondition: 'Reconciliation passes',
      scope: 'account',
      accountId: TEST_ACCOUNT
    });

    // Get modes for each account
    const testMode = tradingModes.getCurrentMode({ accountId: TEST_ACCOUNT });
    const paperMode = tradingModes.getCurrentMode({ accountId: PAPER_ACCOUNT });

    // Test account should be reduce_only
    assert.strictEqual(testMode, 'reduce_only');
    // Paper account should be normal
    assert.strictEqual(paperMode, 'normal');
  },
  'FALSIFICATION: Change scope from "account" to "global" in raiseCause()'
);

// ============================================================================
// TEST 5: Account-scoped trading mode affects only that account
// ============================================================================
test(
  '5. Account-scoped trading mode isolation',
  () => {
    // Raise account-scoped cause on paper
    modeCauses.raiseCause({
      causeKey: 'daily_loss_limit:DU1234567',
      mode: 'wind_down',
      sourceModule: 'risk',
      clearCondition: 'Next session',
      scope: 'account',
      accountId: PAPER_ACCOUNT
    });

    const paperMode = tradingModes.getCurrentMode({ accountId: PAPER_ACCOUNT });
    const testMode = tradingModes.getCurrentMode({ accountId: TEST_ACCOUNT });

    assert.strictEqual(paperMode, 'wind_down');
    assert.strictEqual(testMode, 'normal');
  },
  'FALSIFICATION: Ignore scope filter when querying active causes'
);

// ============================================================================
// TEST 6: Global trading mode affects all accounts
// ============================================================================
test(
  '6. Global trading mode affects all accounts',
  () => {
    // Raise a global cause
    modeCauses.raiseCause({
      causeKey: 'market_data_stale:global',
      mode: 'reduce_only',
      sourceModule: 'market-data',
      clearCondition: 'Market data resumes',
      scope: 'global'
    });

    const paperMode = tradingModes.getCurrentMode({ accountId: PAPER_ACCOUNT });
    const testMode = tradingModes.getCurrentMode({ accountId: TEST_ACCOUNT });

    // Both should be reduce_only
    assert.strictEqual(paperMode, 'reduce_only');
    assert.strictEqual(testMode, 'reduce_only');
  },
  'FALSIFICATION: Filter global causes by accountId'
);

// ============================================================================
// TEST 7: Effective mode is MAX across all scopes
// ============================================================================
test(
  '7. Effective mode is MAX across scopes',
  () => {
    const instance = {
      id: 'inst-001',
      accountId: PAPER_ACCOUNT,
      symbols: ['SPY']
    };

    // Raise global reduce_only
    modeCauses.raiseCause({
      causeKey: 'test:global-low',
      mode: 'reduce_only',
      sourceModule: 'test',
      clearCondition: 'Test clear',
      scope: 'global'
    });

    // Raise account wind_down (more restrictive)
    modeCauses.raiseCause({
      causeKey: 'test:account-high',
      mode: 'wind_down',
      sourceModule: 'test',
      clearCondition: 'Test clear',
      scope: 'account',
      accountId: PAPER_ACCOUNT
    });

    const result = tradingModes.getEffectiveModeForInstance(instance);

    // Should be wind_down (most restrictive)
    assert.strictEqual(result.effective, 'wind_down');
    assert.strictEqual(result.byScope.global, 'reduce_only');
    assert.strictEqual(result.byScope.account, 'wind_down');
  },
  'FALSIFICATION: Return first mode found instead of MAX'
);

// ============================================================================
// TEST 8: Fill barrier - paper fill cannot enter test queue
// ============================================================================
test(
  '8. Fill barrier isolation',
  () => {
    // Validate a paper fill against paper expectation - should pass
    const validResult = fillBarrier.validateFillAccount(
      { accountId: PAPER_ACCOUNT, orderId: 'order-001', symbol: 'SPY' },
      PAPER_ACCOUNT
    );
    assert.strictEqual(validResult.valid, true);

    // Validate a paper fill against test expectation - should block
    const invalidResult = fillBarrier.validateFillAccount(
      { accountId: PAPER_ACCOUNT, orderId: 'order-002', symbol: 'SPY' },
      TEST_ACCOUNT
    );
    assert.strictEqual(invalidResult.valid, false);
    assert.strictEqual(invalidResult.blocked, true);
  },
  'FALSIFICATION: Remove accountId comparison in validateFillAccount()'
);

// ============================================================================
// TEST 9: Order routing - order cannot reach wrong adapter
// ============================================================================
test(
  '9. Order cannot reach wrong adapter',
  () => {
    // Resolve routing for paper instance
    const paperInstance = { id: 'inst-paper-route', accountId: PAPER_ACCOUNT };
    accountRouter.resolveRouting(paperInstance);

    // Route an order
    const order = {
      clientOrderId: 'order-route-001',
      instanceId: 'inst-paper-route',
      symbol: 'SPY',
      action: 'BUY'
    };

    const result = accountRouter.routeOrder(order);

    // Should route to paper adapter
    assert.strictEqual(result.accountId, PAPER_ACCOUNT);
    assert.strictEqual(result.adapter.accountId, PAPER_ACCOUNT);

    // Order should have accountId set
    assert.strictEqual(order.accountId, PAPER_ACCOUNT);

    // Routing assertion should pass for correct adapter
    routingAssertion.assertOrderRouting(order, mockAdapters[PAPER_ACCOUNT]);

    // Routing assertion should fail for wrong adapter
    assert.throws(
      () => routingAssertion.assertOrderRouting(order, mockAdapters[TEST_ACCOUNT]),
      /CRITICAL ROUTING VIOLATION/
    );
  },
  'FALSIFICATION: Remove accountId check in assertOrderRouting()'
);

// ============================================================================
// TEST 10: Instance live guard - mismatch refuses to arm
// ============================================================================
test(
  '10. Live guard mismatch refuses to arm',
  async () => {
    // Valid paper instance with matching adapter - should pass
    const validInstance = { id: 'inst-valid', accountId: PAPER_ACCOUNT };
    const validAdapter = mockAdapters[PAPER_ACCOUNT];

    const validResult = await liveGuard.verifyInstanceAccount(validInstance, validAdapter);
    assert.strictEqual(validResult.verified, true);

    // Invalid: paper instance with test adapter - should fail
    const invalidInstance = { id: 'inst-invalid', accountId: PAPER_ACCOUNT };
    const invalidAdapter = mockAdapters[TEST_ACCOUNT];

    await assert.rejects(
      async () => liveGuard.verifyInstanceAccount(invalidInstance, invalidAdapter),
      /REFUSED TO ARM/
    );
  },
  'FALSIFICATION: Skip accountId match check in verifyInstanceAccount()'
);

// ============================================================================
// TEST 11: Promotable enforcement - promotable:false blocks promotion
// ============================================================================
test(
  '11. Promotable false blocks promotion',
  () => {
    // Instance with promotable: false
    const blockedInstance = { id: 'inst-blocked', promotable: false };
    const blockedResult = liveGuard.checkPromotable(blockedInstance);

    assert.strictEqual(blockedResult.allowed, false);
    assert.ok(blockedResult.reason.includes('blocked unconditionally'));

    // Instance with promotable: true
    const allowedInstance = { id: 'inst-allowed', promotable: true };
    const allowedResult = liveGuard.checkPromotable(allowedInstance);

    assert.strictEqual(allowedResult.allowed, true);
  },
  'FALSIFICATION: Ignore promotable flag in checkPromotable()'
);

// ============================================================================
// TEST 12: Test adapter never processes paper events
// ============================================================================
test(
  '12. Test adapter never processes paper events',
  () => {
    // Create fill handlers for each account
    let paperHandlerCalled = false;
    let testHandlerCalled = false;

    const paperHandler = fillBarrier.createFillBarrier(PAPER_ACCOUNT, (fill) => {
      paperHandlerCalled = true;
      return fill;
    });

    const testHandler = fillBarrier.createFillBarrier(TEST_ACCOUNT, (fill) => {
      testHandlerCalled = true;
      return fill;
    });

    // Paper fill goes to paper handler
    paperHandler({ accountId: PAPER_ACCOUNT, orderId: 'order-001' });
    assert.strictEqual(paperHandlerCalled, true);

    // Reset
    paperHandlerCalled = false;

    // Paper fill should NOT go to test handler
    testHandler({ accountId: PAPER_ACCOUNT, orderId: 'order-002' });
    assert.strictEqual(testHandlerCalled, false);

    // Test fill should go to test handler
    testHandler({ accountId: TEST_ACCOUNT, orderId: 'order-003' });
    assert.strictEqual(testHandlerCalled, true);
  },
  'FALSIFICATION: Remove barrier check in createFillBarrier()'
);

// ============================================================================
// RUN ALL TESTS
// ============================================================================

async function runTests() {
  console.log('\n=== Twelve Isolation Tests (Phase 6) ===\n');

  let passed = 0;
  let failed = 0;

  for (const { name, fn, falsification } of tests) {
    setup();
    try {
      await fn();
      console.log(`  ✓ ${name}`);
      console.log(`    Falsification: ${falsification}`);
      passed++;
    } catch (err) {
      console.log(`  ✗ ${name}`);
      console.log(`    Error: ${err.message}`);
      console.log(`    Falsification: ${falsification}`);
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

module.exports = { runTests, tests };
