'use strict';

/**
 * Account Repository Tests - Phase 1 Multi-Account
 *
 * Tests for account-scoped database queries.
 * CRITICAL: Verifies that all queries are properly scoped to account_id.
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const db = require('../../src/core/db');
const accountRegistry = require('../../src/core/account-registry');
const accountRepository = require('../../src/core/account-repository');

const TEST_DB_DIR = path.join(__dirname, 'fixtures');
const TEST_DB_PATH = path.join(TEST_DB_DIR, 'test-repository.db');

function setup() {
  if (!fs.existsSync(TEST_DB_DIR)) {
    fs.mkdirSync(TEST_DB_DIR, { recursive: true });
  }
  cleanup();

  db.initDb({ path: TEST_DB_PATH });

  // Create all required tables
  db.exec(`
    -- Accounts table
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
      CHECK (type IN ('paper', 'live', 'unassigned'))
    );

    -- Positions table
    CREATE TABLE positions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      symbol TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      opened_at INTEGER NOT NULL,
      closed_at INTEGER,
      FOREIGN KEY (account_id) REFERENCES accounts(id)
    );

    -- Orders table
    CREATE TABLE orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id TEXT NOT NULL,
      client_order_id TEXT NOT NULL,
      status TEXT NOT NULL,
      last_updated INTEGER NOT NULL,
      FOREIGN KEY (account_id) REFERENCES accounts(id)
    );

    -- Fills table
    CREATE TABLE fills (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id TEXT NOT NULL,
      order_id INTEGER NOT NULL,
      commission_cents INTEGER NOT NULL,
      timestamp INTEGER NOT NULL,
      FOREIGN KEY (account_id) REFERENCES accounts(id)
    );

    -- Strategy instances table
    CREATE TABLE strategy_instances (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (account_id) REFERENCES accounts(id)
    );

    -- Signals table
    CREATE TABLE signals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (account_id) REFERENCES accounts(id)
    );

    -- Tripwires table
    CREATE TABLE tripwires (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id TEXT NOT NULL,
      position_id INTEGER,
      fired_at INTEGER,
      disarmed_at INTEGER,
      FOREIGN KEY (account_id) REFERENCES accounts(id)
    );

    -- Decision log table
    CREATE TABLE decision_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id TEXT NOT NULL,
      instance_id TEXT,
      tick_timestamp INTEGER NOT NULL,
      FOREIGN KEY (account_id) REFERENCES accounts(id)
    );

    -- Rule blocks table
    CREATE TABLE rule_blocks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id TEXT NOT NULL,
      timestamp INTEGER NOT NULL,
      FOREIGN KEY (account_id) REFERENCES accounts(id)
    );

    -- Exposure reservations table
    CREATE TABLE exposure_reservations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id TEXT NOT NULL,
      notional_cents INTEGER NOT NULL,
      released_at INTEGER,
      FOREIGN KEY (account_id) REFERENCES accounts(id)
    );

    -- Reconciliations table
    CREATE TABLE reconciliations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      FOREIGN KEY (account_id) REFERENCES accounts(id)
    );

    -- Reconciliation breaks table
    CREATE TABLE reconciliation_breaks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id TEXT NOT NULL,
      detected_at INTEGER NOT NULL,
      resolved_at INTEGER,
      FOREIGN KEY (account_id) REFERENCES accounts(id)
    );

    -- Account snapshots table
    CREATE TABLE account_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (account_id) REFERENCES accounts(id)
    );

    -- Mode causes table
    CREATE TABLE mode_causes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id TEXT,
      raised_at INTEGER NOT NULL,
      cleared_at INTEGER
    );
  `);

  // Seed test accounts
  const now = Date.now();
  db.run(`
    INSERT INTO accounts (id, type, gateway_host, gateway_port, client_id, enabled, display_name, accent_colour, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['ACCT_A', 'paper', '127.0.0.1', 4002, 1, 1, 'Account A', '#4CAF50', now]);

  db.run(`
    INSERT INTO accounts (id, type, gateway_host, gateway_port, client_id, enabled, display_name, accent_colour, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['ACCT_B', 'paper', '127.0.0.1', 4002, 2, 1, 'Account B', '#2196F3', now]);

  // Seed test data for both accounts
  seedTestData();

  // Force cache refresh
  accountRegistry.invalidateCache();
}

function seedTestData() {
  const now = Date.now();

  // Positions - 2 for ACCT_A, 1 for ACCT_B
  db.run('INSERT INTO positions (account_id, instance_id, symbol, quantity, opened_at) VALUES (?, ?, ?, ?, ?)',
    ['ACCT_A', 'inst-1', 'SPY', 100, now]);
  db.run('INSERT INTO positions (account_id, instance_id, symbol, quantity, opened_at) VALUES (?, ?, ?, ?, ?)',
    ['ACCT_A', 'inst-1', 'QQQ', 50, now]);
  db.run('INSERT INTO positions (account_id, instance_id, symbol, quantity, opened_at) VALUES (?, ?, ?, ?, ?)',
    ['ACCT_B', 'inst-2', 'IWM', 75, now]);

  // Fills - with different commissions
  db.run('INSERT INTO fills (account_id, order_id, commission_cents, timestamp) VALUES (?, ?, ?, ?)',
    ['ACCT_A', 1, 100, now]);
  db.run('INSERT INTO fills (account_id, order_id, commission_cents, timestamp) VALUES (?, ?, ?, ?)',
    ['ACCT_A', 2, 150, now]);
  db.run('INSERT INTO fills (account_id, order_id, commission_cents, timestamp) VALUES (?, ?, ?, ?)',
    ['ACCT_B', 3, 200, now]);

  // Exposure reservations - active for ACCT_A, released for ACCT_B
  db.run('INSERT INTO exposure_reservations (account_id, notional_cents, released_at) VALUES (?, ?, ?)',
    ['ACCT_A', 100000, null]);
  db.run('INSERT INTO exposure_reservations (account_id, notional_cents, released_at) VALUES (?, ?, ?)',
    ['ACCT_A', 50000, null]);
  db.run('INSERT INTO exposure_reservations (account_id, notional_cents, released_at) VALUES (?, ?, ?)',
    ['ACCT_B', 75000, now]);

  // Mode causes - global and account-specific
  db.run('INSERT INTO mode_causes (account_id, raised_at, cleared_at) VALUES (?, ?, ?)',
    [null, now, null]);  // Global
  db.run('INSERT INTO mode_causes (account_id, raised_at, cleared_at) VALUES (?, ?, ?)',
    ['ACCT_A', now, null]);  // Account A specific
  db.run('INSERT INTO mode_causes (account_id, raised_at, cleared_at) VALUES (?, ?, ?)',
    ['ACCT_B', now, now]);  // Account B (cleared)
}

function cleanup() {
  db.closeDb();
  [TEST_DB_PATH, TEST_DB_PATH + '-wal', TEST_DB_PATH + '-shm'].forEach(f => {
    if (fs.existsSync(f)) fs.unlinkSync(f);
  });
}

function teardown() {
  cleanup();
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// ============================================================================
// FACTORY TESTS
// ============================================================================

test('forAccount: returns repository for valid account', () => {
  const repo = accountRepository.forAccount('ACCT_A');
  assert.ok(repo);
  assert.strictEqual(repo.accountId, 'ACCT_A');
});

test('forAccount: throws for unknown account', () => {
  assert.throws(
    () => accountRepository.forAccount('UNKNOWN'),
    /Account not found/
  );
});

// ============================================================================
// ACCOUNT ISOLATION TESTS - CRITICAL
// ============================================================================

test('getOpenPositions: only returns positions for this account', () => {
  const repoA = accountRepository.forAccount('ACCT_A');
  const repoB = accountRepository.forAccount('ACCT_B');

  const positionsA = repoA.getOpenPositions();
  const positionsB = repoB.getOpenPositions();

  assert.strictEqual(positionsA.length, 2, 'Account A should have 2 positions');
  assert.strictEqual(positionsB.length, 1, 'Account B should have 1 position');

  // Verify no cross-contamination
  assert.ok(positionsA.every(p => p.account_id === 'ACCT_A'));
  assert.ok(positionsB.every(p => p.account_id === 'ACCT_B'));
});

test('getSumCommission: sums only this account commissions', () => {
  const repoA = accountRepository.forAccount('ACCT_A');
  const repoB = accountRepository.forAccount('ACCT_B');

  const sumA = repoA.getSumCommission();
  const sumB = repoB.getSumCommission();

  assert.strictEqual(sumA, 250, 'Account A should have 250 cents commission');
  assert.strictEqual(sumB, 200, 'Account B should have 200 cents commission');
});

test('getTotalReservedExposure: sums only active reservations for this account', () => {
  const repoA = accountRepository.forAccount('ACCT_A');
  const repoB = accountRepository.forAccount('ACCT_B');

  const reservedA = repoA.getTotalReservedExposure();
  const reservedB = repoB.getTotalReservedExposure();

  assert.strictEqual(reservedA, 150000, 'Account A should have 150000 cents reserved');
  assert.strictEqual(reservedB, 0, 'Account B should have 0 (all released)');
});

test('getActiveModeCauses: returns global + account-specific causes', () => {
  const repoA = accountRepository.forAccount('ACCT_A');
  const repoB = accountRepository.forAccount('ACCT_B');

  const causesA = repoA.getActiveModeCauses();
  const causesB = repoB.getActiveModeCauses();

  // ACCT_A should see: global cause + its own specific cause
  assert.strictEqual(causesA.length, 2);

  // ACCT_B should see: only global cause (its specific one is cleared)
  assert.strictEqual(causesB.length, 1);
});

test('countRows: counts only rows for this account', () => {
  const repoA = accountRepository.forAccount('ACCT_A');
  const repoB = accountRepository.forAccount('ACCT_B');

  const countA = repoA.countRows('positions');
  const countB = repoB.countRows('positions');

  assert.strictEqual(countA, 2);
  assert.strictEqual(countB, 1);
});

test('countRows: throws for invalid table name (SQL injection prevention)', () => {
  const repo = accountRepository.forAccount('ACCT_A');

  assert.throws(
    () => repo.countRows('positions; DROP TABLE positions;--'),
    /Invalid table name/
  );
});

// ============================================================================
// QUERY TESTS
// ============================================================================

test('getPosition: returns position by instance and symbol', () => {
  const repo = accountRepository.forAccount('ACCT_A');

  const position = repo.getPosition('inst-1', 'SPY');
  assert.ok(position);
  assert.strictEqual(position.symbol, 'SPY');
  assert.strictEqual(position.quantity, 100);

  // Wrong account should not find it
  const repoB = accountRepository.forAccount('ACCT_B');
  const notFound = repoB.getPosition('inst-1', 'SPY');
  assert.strictEqual(notFound, undefined);
});

test('getPositionQuantitiesBySymbol: aggregates by symbol', () => {
  const repo = accountRepository.forAccount('ACCT_A');
  const quantities = repo.getPositionQuantitiesBySymbol();

  assert.strictEqual(quantities.length, 2);
  const spy = quantities.find(q => q.symbol === 'SPY');
  assert.strictEqual(spy.total_quantity, 100);
});

// ============================================================================
// PLACEHOLDER MIGRATION TESTS
// ============================================================================

test('forPlaceholder: returns repository for placeholder account', () => {
  // First, create the placeholder account
  db.run(`
    INSERT INTO accounts (id, type, enabled, display_name, accent_colour, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `, ['MIGRATION_PLACEHOLDER', 'unassigned', 0, 'Pre-migration', '#888888', Date.now()]);

  accountRegistry.invalidateCache();

  const repo = accountRepository.forPlaceholder();
  assert.strictEqual(repo.accountId, 'MIGRATION_PLACEHOLDER');
});

test('reassignPlaceholder: moves all rows to target account', () => {
  // Create placeholder account
  db.run(`
    INSERT INTO accounts (id, type, enabled, display_name, accent_colour, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `, ['MIGRATION_PLACEHOLDER', 'unassigned', 0, 'Pre-migration', '#888888', Date.now()]);

  // Add a position to placeholder
  db.run('INSERT INTO positions (account_id, instance_id, symbol, quantity, opened_at) VALUES (?, ?, ?, ?, ?)',
    ['MIGRATION_PLACEHOLDER', 'old-inst', 'AAPL', 10, Date.now()]);

  accountRegistry.invalidateCache();

  // Reassign to ACCT_A
  const counts = accountRepository.reassignPlaceholder('ACCT_A');

  // Verify position was moved
  assert.ok(counts.positions >= 1);

  // Verify via repository query
  const repo = accountRepository.forAccount('ACCT_A');
  const positions = repo.getAllPositions();
  const aapl = positions.find(p => p.symbol === 'AAPL');
  assert.ok(aapl, 'AAPL position should now belong to ACCT_A');
});

test('verifyNoPlaceholderReferences: throws if references remain', () => {
  // Create placeholder account
  db.run(`
    INSERT INTO accounts (id, type, enabled, display_name, accent_colour, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `, ['MIGRATION_PLACEHOLDER', 'unassigned', 0, 'Pre-migration', '#888888', Date.now()]);

  // Add a position to placeholder
  db.run('INSERT INTO positions (account_id, instance_id, symbol, quantity, opened_at) VALUES (?, ?, ?, ?, ?)',
    ['MIGRATION_PLACEHOLDER', 'old-inst', 'AAPL', 10, Date.now()]);

  accountRegistry.invalidateCache();

  assert.throws(
    () => accountRepository.verifyNoPlaceholderReferences(),
    /still reference MIGRATION_PLACEHOLDER/
  );
});

async function runTests() {
  console.log('\n=== Account Repository Tests ===\n');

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
