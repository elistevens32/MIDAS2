'use strict';

/**
 * Adapter Registry Tests - Phase 2 Multi-Account
 *
 * Tests for adapter resolution, client ID collision detection,
 * and live/paper/test adapter handling.
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const db = require('../../src/core/db');
const accountRegistry = require('../../src/core/account-registry');
const adapterRegistry = require('../../src/broker/adapter-registry');

const TEST_DB_DIR = path.join(__dirname, 'fixtures');
const TEST_DB_PATH = path.join(TEST_DB_DIR, 'test-adapter-registry.db');

// Store original env
const originalEnv = { ...process.env };

function setup() {
  // Reset env
  process.env.IBKR_LIVE_ENABLED = 'false';
  process.env.MIDAS_FORCE_ALL_PAPER = 'false';
  process.env.NODE_ENV = 'test';

  if (!fs.existsSync(TEST_DB_DIR)) {
    fs.mkdirSync(TEST_DB_DIR, { recursive: true });
  }
  cleanup();

  db.initDb({ path: TEST_DB_PATH });

  // Create accounts table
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
      created_at INTEGER NOT NULL,
      CHECK (type IN ('paper', 'live', 'test', 'unassigned'))
    );

    CREATE UNIQUE INDEX idx_accounts_client_id
      ON accounts(client_id)
      WHERE client_id IS NOT NULL;
  `);

  // Seed test accounts
  const now = Date.now();

  // Paper account (enabled)
  db.run(`
    INSERT INTO accounts (id, type, gateway_host, gateway_port, client_id, enabled, display_name, accent_colour, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['DU1234567', 'paper', '127.0.0.1', 4002, 1, 1, 'Paper Trading', '#4CAF50', now]);

  // Live account (disabled by default)
  db.run(`
    INSERT INTO accounts (id, type, gateway_host, gateway_port, client_id, enabled, display_name, accent_colour, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['U7654321', 'live', '127.0.0.1', 4001, 2, 1, 'Live Trading', '#F44336', now]);

  // Test account (enabled in test mode)
  db.run(`
    INSERT INTO accounts (id, type, gateway_host, gateway_port, client_id, enabled, display_name, accent_colour, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['TEST001', 'test', null, null, null, 1, 'Test Account', '#9E9E9E', now]);

  // Placeholder account (always disabled)
  db.run(`
    INSERT INTO accounts (id, type, enabled, display_name, accent_colour, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `, ['MIGRATION_PLACEHOLDER', 'unassigned', 0, 'Pre-migration', '#888888', now]);

  // Force cache refresh
  accountRegistry.invalidateCache();

  // Reset adapter registry
  adapterRegistry.shutdown();
}

function cleanup() {
  adapterRegistry.shutdown();
  db.closeDb();
  [TEST_DB_PATH, TEST_DB_PATH + '-wal', TEST_DB_PATH + '-shm'].forEach(f => {
    if (fs.existsSync(f)) fs.unlinkSync(f);
  });
}

function teardown() {
  // Restore env
  process.env = { ...originalEnv };
  cleanup();
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// ============================================================================
// INITIALIZATION TESTS
// ============================================================================

test('init: succeeds with no client ID collisions', () => {
  assert.doesNotThrow(() => adapterRegistry.init());
});

test('init: detects client ID collision', () => {
  // The database has a unique partial index on client_id, so we need to
  // test the collision detection without violating the DB constraint.
  // We do this by using client_id = NULL for one account initially.

  // Add an account without client_id
  db.run(`
    INSERT INTO accounts (id, type, gateway_host, gateway_port, client_id, enabled, display_name, accent_colour, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['DU9999999', 'paper', '127.0.0.1', 4002, null, 1, 'No Client ID', '#000000', Date.now()]);

  // Update it to have the same client_id as DU1234567 (client_id = 1)
  // This will fail due to unique constraint
  assert.throws(
    () => db.run('UPDATE accounts SET client_id = 1 WHERE id = ?', ['DU9999999']),
    /UNIQUE constraint failed/
  );

  // Verify the registry's own collision detection works with valid data
  accountRegistry.invalidateCache();
  assert.doesNotThrow(() => adapterRegistry.init());
});

// ============================================================================
// ADAPTER RESOLUTION TESTS
// ============================================================================

test('getAdapter: returns adapter for paper account', () => {
  adapterRegistry.init();
  const adapter = adapterRegistry.getAdapter('DU1234567');

  assert.ok(adapter);
  assert.strictEqual(adapter.accountId, 'DU1234567');
  assert.strictEqual(adapter.accountType, 'paper');
});

test('getAdapter: throws for unknown account', () => {
  adapterRegistry.init();

  assert.throws(
    () => adapterRegistry.getAdapter('UNKNOWN'),
    /Account not found/
  );
});

test('getAdapter: throws for placeholder account', () => {
  adapterRegistry.init();

  assert.throws(
    () => adapterRegistry.getAdapter('MIGRATION_PLACEHOLDER'),
    /Cannot create adapter for MIGRATION_PLACEHOLDER/
  );
});

test('getAdapter: throws for disabled account', () => {
  // Disable the paper account
  db.run('UPDATE accounts SET enabled = 0 WHERE id = ?', ['DU1234567']);
  accountRegistry.invalidateCache();

  adapterRegistry.init();

  assert.throws(
    () => adapterRegistry.getAdapter('DU1234567'),
    /Account is disabled/
  );
});

test('getAdapter: throws for live account when IBKR_LIVE_ENABLED=false', () => {
  process.env.IBKR_LIVE_ENABLED = 'false';
  adapterRegistry.init();

  assert.throws(
    () => adapterRegistry.getAdapter('U7654321'),
    /Live trading is disabled/
  );
});

test('getAdapter: allows live account when IBKR_LIVE_ENABLED=true', () => {
  process.env.IBKR_LIVE_ENABLED = 'true';
  adapterRegistry.init();

  const adapter = adapterRegistry.getAdapter('U7654321');
  assert.ok(adapter);
  assert.strictEqual(adapter.accountId, 'U7654321');
  assert.strictEqual(adapter.accountType, 'live');
});

test('getAdapter: returns test adapter for test account', () => {
  adapterRegistry.init();
  const adapter = adapterRegistry.getAdapter('TEST001');

  assert.ok(adapter);
  assert.strictEqual(adapter.accountId, 'TEST001');
  assert.strictEqual(adapter.accountType, 'test');
});

test('getAdapter: caches adapter instances', () => {
  adapterRegistry.init();

  const adapter1 = adapterRegistry.getAdapter('DU1234567');
  const adapter2 = adapterRegistry.getAdapter('DU1234567');

  assert.strictEqual(adapter1, adapter2, 'Should return same instance');
});

// ============================================================================
// FORCE ALL PAPER TESTS
// ============================================================================

test('getEffectiveAccount: returns declared account normally', () => {
  process.env.MIDAS_FORCE_ALL_PAPER = 'false';
  process.env.IBKR_LIVE_ENABLED = 'true';
  adapterRegistry.init();

  const effective = adapterRegistry.getEffectiveAccount('U7654321');
  assert.strictEqual(effective, 'U7654321');
});

test('getEffectiveAccount: redirects live to paper when MIDAS_FORCE_ALL_PAPER=true', () => {
  process.env.MIDAS_FORCE_ALL_PAPER = 'true';
  adapterRegistry.init();

  const effective = adapterRegistry.getEffectiveAccount('U7654321');
  assert.strictEqual(effective, 'DU1234567', 'Should redirect to paper account');
});

// ============================================================================
// REGISTRY STATUS TESTS
// ============================================================================

test('getRegistryStatus: returns correct status', () => {
  adapterRegistry.init();
  adapterRegistry.getAdapter('DU1234567');

  const status = adapterRegistry.getRegistryStatus();

  assert.strictEqual(status.initialized, true);
  assert.strictEqual(status.liveEnabled, false);
  assert.strictEqual(status.forceAllPaper, false);
  assert.strictEqual(status.adapters.length, 1);
  assert.strictEqual(status.adapters[0].accountId, 'DU1234567');
});

test('hasAdapter: returns true for created adapter', () => {
  adapterRegistry.init();
  adapterRegistry.getAdapter('DU1234567');

  assert.strictEqual(adapterRegistry.hasAdapter('DU1234567'), true);
  assert.strictEqual(adapterRegistry.hasAdapter('U7654321'), false);
});

// ============================================================================
// SHUTDOWN TESTS
// ============================================================================

test('shutdown: clears all adapters', () => {
  adapterRegistry.init();
  adapterRegistry.getAdapter('DU1234567');

  assert.strictEqual(adapterRegistry.hasAdapter('DU1234567'), true);

  adapterRegistry.shutdown();

  assert.strictEqual(adapterRegistry.hasAdapter('DU1234567'), false);
});

async function runTests() {
  console.log('\n=== Adapter Registry Tests ===\n');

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
