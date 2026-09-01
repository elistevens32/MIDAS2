'use strict';

/**
 * Account Router Tests - Phase 5
 *
 * Tests the routing layer that directs orders to the correct adapter
 * based on instance's declared account.
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const db = require('../../src/core/db');
const accountRegistry = require('../../src/core/account-registry');
const adapterRegistry = require('../../src/broker/adapter-registry');
const accountRouter = require('../../src/orders/account-router');

const TEST_DB_DIR = path.join(__dirname, 'fixtures');
const TEST_DB_PATH = path.join(TEST_DB_DIR, 'test-account-router.db');

// Mock adapter for testing
class MockAdapter {
  constructor(accountId, accountType) {
    this.accountId = accountId;
    this.accountType = accountType;
    this.orders = [];
  }

  submit(order) {
    this.orders.push(order);
    return { submitted: true };
  }

  isConnected() {
    return true;
  }
}

// Store original functions for mocking
let originalGetAdapter;
let originalGetEffectiveAccount;
let mockAdapters = {};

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

  const now = Date.now();

  // Paper account
  db.run(`
    INSERT INTO accounts (id, type, gateway_host, gateway_port, client_id, enabled, display_name, accent_colour, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['DU1234567', 'paper', '127.0.0.1', 4002, 1, 1, 'Paper Trading', '#4CAF50', now]);

  // Test account
  db.run(`
    INSERT INTO accounts (id, type, gateway_host, gateway_port, client_id, enabled, display_name, accent_colour, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['TEST001', 'test', null, null, null, 1, 'Test Account', '#9E9E9E', now]);

  accountRegistry.invalidateCache();
  accountRouter.reset();

  // Setup mock adapters
  mockAdapters = {
    'DU1234567': new MockAdapter('DU1234567', 'paper'),
    'TEST001': new MockAdapter('TEST001', 'test')
  };

  // Mock adapter registry functions
  originalGetAdapter = adapterRegistry.getAdapter;
  originalGetEffectiveAccount = adapterRegistry.getEffectiveAccount;

  adapterRegistry.getAdapter = function(accountId) {
    if (mockAdapters[accountId]) {
      return mockAdapters[accountId];
    }
    throw new Error(`Adapter not found: ${accountId}`);
  };

  adapterRegistry.getEffectiveAccount = function(accountId) {
    return accountId; // No MIDAS_FORCE_ALL_PAPER in tests
  };
}

function cleanup() {
  // Restore mocks
  if (originalGetAdapter) {
    adapterRegistry.getAdapter = originalGetAdapter;
  }
  if (originalGetEffectiveAccount) {
    adapterRegistry.getEffectiveAccount = originalGetEffectiveAccount;
  }

  accountRouter.reset();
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
// ROUTING RESOLUTION TESTS
// ============================================================================

test('resolveRouting: requires instance', () => {
  assert.throws(
    () => accountRouter.resolveRouting(null),
    /Instance is required/
  );
});

test('resolveRouting: requires instance ID', () => {
  assert.throws(
    () => accountRouter.resolveRouting({}),
    /Instance ID is required/
  );
});

test('resolveRouting: requires accountId', () => {
  assert.throws(
    () => accountRouter.resolveRouting({ id: 'inst-001' }),
    /has no declared accountId/
  );
});

test('resolveRouting: validates account exists', () => {
  assert.throws(
    () => accountRouter.resolveRouting({ id: 'inst-001', accountId: 'NONEXISTENT' }),
    /Account not found/
  );
});

test('resolveRouting: creates routing context', () => {
  const instance = { id: 'inst-001', accountId: 'DU1234567' };
  const context = accountRouter.resolveRouting(instance);

  assert.strictEqual(context.instanceId, 'inst-001');
  assert.strictEqual(context.accountId, 'DU1234567');
  assert.ok(context.adapter);
  assert.strictEqual(context.adapter.accountId, 'DU1234567');
});

test('resolveRouting: caches routing context', () => {
  const instance = { id: 'inst-002', accountId: 'DU1234567' };

  const context1 = accountRouter.resolveRouting(instance);
  const context2 = accountRouter.resolveRouting(instance);

  assert.strictEqual(context1, context2);
});

test('resolveRouting: detects account change', () => {
  const instance1 = { id: 'inst-003', accountId: 'DU1234567' };
  accountRouter.resolveRouting(instance1);

  const instance2 = { id: 'inst-003', accountId: 'TEST001' };
  assert.throws(
    () => accountRouter.resolveRouting(instance2),
    /accountId changed/
  );
});

test('resolveRouting: separate contexts for different instances', () => {
  const instance1 = { id: 'inst-004', accountId: 'DU1234567' };
  const instance2 = { id: 'inst-005', accountId: 'TEST001' };

  const context1 = accountRouter.resolveRouting(instance1);
  const context2 = accountRouter.resolveRouting(instance2);

  assert.notStrictEqual(context1, context2);
  assert.strictEqual(context1.accountId, 'DU1234567');
  assert.strictEqual(context2.accountId, 'TEST001');
});

// ============================================================================
// ORDER ROUTING TESTS
// ============================================================================

test('routeOrder: requires order', () => {
  assert.throws(
    () => accountRouter.routeOrder(null),
    /Order is required/
  );
});

test('routeOrder: requires instanceId', () => {
  assert.throws(
    () => accountRouter.routeOrder({ clientOrderId: 'order-001' }),
    /Order must have instanceId/
  );
});

test('routeOrder: requires resolved routing', () => {
  assert.throws(
    () => accountRouter.routeOrder({ clientOrderId: 'order-001', instanceId: 'inst-unresolved' }),
    /Routing not resolved/
  );
});

test('routeOrder: routes to correct adapter', () => {
  const instance = { id: 'inst-006', accountId: 'DU1234567' };
  accountRouter.resolveRouting(instance);

  const result = accountRouter.routeOrder({
    clientOrderId: 'order-001',
    instanceId: 'inst-006',
    symbol: 'SPY',
    action: 'BUY'
  });

  assert.strictEqual(result.routed, true);
  assert.strictEqual(result.accountId, 'DU1234567');
  assert.ok(result.adapter);
});

test('routeOrder: sets accountId on order', () => {
  const instance = { id: 'inst-007', accountId: 'DU1234567' };
  accountRouter.resolveRouting(instance);

  const order = {
    clientOrderId: 'order-002',
    instanceId: 'inst-007',
    symbol: 'SPY'
  };

  accountRouter.routeOrder(order);
  assert.strictEqual(order.accountId, 'DU1234567');
});

test('routeOrder: validates order accountId matches', () => {
  const instance = { id: 'inst-008', accountId: 'DU1234567' };
  accountRouter.resolveRouting(instance);

  assert.throws(
    () => accountRouter.routeOrder({
      clientOrderId: 'order-003',
      instanceId: 'inst-008',
      accountId: 'TEST001' // Wrong account!
    }),
    /does not match routing context/
  );
});

// ============================================================================
// VALIDATION TESTS
// ============================================================================

test('validateOrderRouting: returns valid for correct routing', () => {
  const instance = { id: 'inst-009', accountId: 'DU1234567' };
  accountRouter.resolveRouting(instance);

  const result = accountRouter.validateOrderRouting(
    { instanceId: 'inst-009' },
    'DU1234567'
  );

  assert.strictEqual(result.valid, true);
});

test('validateOrderRouting: returns invalid for wrong account', () => {
  const instance = { id: 'inst-010', accountId: 'DU1234567' };
  accountRouter.resolveRouting(instance);

  const result = accountRouter.validateOrderRouting(
    { instanceId: 'inst-010' },
    'TEST001'
  );

  assert.strictEqual(result.valid, false);
});

test('validateOrderRouting: returns invalid for unresolved routing', () => {
  const result = accountRouter.validateOrderRouting(
    { instanceId: 'inst-unresolved' },
    'DU1234567'
  );

  assert.strictEqual(result.valid, false);
});

// ============================================================================
// LIFECYCLE TESTS
// ============================================================================

test('clearRouting: removes routing context', () => {
  const instance = { id: 'inst-011', accountId: 'DU1234567' };
  accountRouter.resolveRouting(instance);

  assert.strictEqual(accountRouter.hasRouting('inst-011'), true);

  accountRouter.clearRouting('inst-011');

  assert.strictEqual(accountRouter.hasRouting('inst-011'), false);
});

test('clearAllRouting: removes all contexts', () => {
  accountRouter.resolveRouting({ id: 'inst-012', accountId: 'DU1234567' });
  accountRouter.resolveRouting({ id: 'inst-013', accountId: 'TEST001' });

  assert.strictEqual(accountRouter.getAllRoutingContexts().length, 2);

  accountRouter.clearAllRouting();

  assert.strictEqual(accountRouter.getAllRoutingContexts().length, 0);
});

// ============================================================================
// STATISTICS TESTS
// ============================================================================

test('getStats: tracks routing statistics', () => {
  accountRouter.resetStats();

  accountRouter.resolveRouting({ id: 'inst-014', accountId: 'DU1234567' });
  accountRouter.routeOrder({
    clientOrderId: 'order-004',
    instanceId: 'inst-014'
  });

  const stats = accountRouter.getStats();
  assert.strictEqual(stats.routingsResolved, 1);
  assert.strictEqual(stats.ordersRouted, 1);
  assert.strictEqual(stats.activeContexts, 1);
});

async function runTests() {
  console.log('\n=== Account Router Tests (Phase 5) ===\n');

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
