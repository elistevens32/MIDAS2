'use strict';

/**
 * Account Registry Tests - Phase 1 Multi-Account
 *
 * Tests for account lookup, validation, and management.
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const db = require('../../src/core/db');
const accountRegistry = require('../../src/core/account-registry');

const TEST_DB_DIR = path.join(__dirname, 'fixtures');
const TEST_DB_PATH = path.join(TEST_DB_DIR, 'test-accounts.db');

function setup() {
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
      CHECK (type IN ('paper', 'live', 'unassigned')),
      CHECK (enabled IN (0, 1))
    );

    CREATE UNIQUE INDEX idx_accounts_client_id
      ON accounts(client_id)
      WHERE client_id IS NOT NULL;
  `);

  // Seed test accounts
  const now = Date.now();
  db.run(`
    INSERT INTO accounts (id, type, gateway_host, gateway_port, client_id, enabled, display_name, accent_colour, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['DU1234567', 'paper', '127.0.0.1', 4002, 1, 1, 'Paper Trading', '#4CAF50', now]);

  db.run(`
    INSERT INTO accounts (id, type, gateway_host, gateway_port, client_id, enabled, display_name, accent_colour, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['U7654321', 'live', '127.0.0.1', 4001, 2, 0, 'Live Trading', '#F44336', now]);

  db.run(`
    INSERT INTO accounts (id, type, enabled, display_name, accent_colour, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `, ['MIGRATION_PLACEHOLDER', 'unassigned', 0, 'Pre-migration data', '#888888', now]);

  // Force cache refresh
  accountRegistry.invalidateCache();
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
// LOOKUP TESTS
// ============================================================================

test('getAccount: returns account by ID', () => {
  const account = accountRegistry.getAccount('DU1234567');
  assert.ok(account);
  assert.strictEqual(account.id, 'DU1234567');
  assert.strictEqual(account.type, 'paper');
  assert.strictEqual(account.displayName, 'Paper Trading');
});

test('getAccount: returns null for unknown account', () => {
  const account = accountRegistry.getAccount('UNKNOWN');
  assert.strictEqual(account, null);
});

test('requireAccount: returns account by ID', () => {
  const account = accountRegistry.requireAccount('DU1234567');
  assert.strictEqual(account.id, 'DU1234567');
});

test('requireAccount: throws for unknown account', () => {
  assert.throws(
    () => accountRegistry.requireAccount('UNKNOWN'),
    /Account not found/
  );
});

test('accountExists: returns true for existing account', () => {
  assert.strictEqual(accountRegistry.accountExists('DU1234567'), true);
});

test('accountExists: returns false for unknown account', () => {
  assert.strictEqual(accountRegistry.accountExists('UNKNOWN'), false);
});

// ============================================================================
// VALIDATION TESTS
// ============================================================================

test('isAccountEnabled: returns true for enabled account', () => {
  assert.strictEqual(accountRegistry.isAccountEnabled('DU1234567'), true);
});

test('isAccountEnabled: returns false for disabled account', () => {
  assert.strictEqual(accountRegistry.isAccountEnabled('U7654321'), false);
});

test('isAccountEnabled: returns false for unknown account', () => {
  assert.strictEqual(accountRegistry.isAccountEnabled('UNKNOWN'), false);
});

test('requireEnabledAccount: returns enabled account', () => {
  const account = accountRegistry.requireEnabledAccount('DU1234567');
  assert.strictEqual(account.id, 'DU1234567');
  assert.strictEqual(account.enabled, true);
});

test('requireEnabledAccount: throws for disabled account', () => {
  assert.throws(
    () => accountRegistry.requireEnabledAccount('U7654321'),
    /Account is disabled/
  );
});

test('requireEnabledAccount: throws for placeholder account', () => {
  assert.throws(
    () => accountRegistry.requireEnabledAccount('MIGRATION_PLACEHOLDER'),
    /Account is disabled/
  );
});

test('isPaperAccount: returns true for paper account', () => {
  assert.strictEqual(accountRegistry.isPaperAccount('DU1234567'), true);
});

test('isPaperAccount: returns false for live account', () => {
  assert.strictEqual(accountRegistry.isPaperAccount('U7654321'), false);
});

test('isLiveAccount: returns true for live account', () => {
  assert.strictEqual(accountRegistry.isLiveAccount('U7654321'), true);
});

test('isLiveAccount: returns false for paper account', () => {
  assert.strictEqual(accountRegistry.isLiveAccount('DU1234567'), false);
});

test('rejectPlaceholder: throws for placeholder', () => {
  assert.throws(
    () => accountRegistry.rejectPlaceholder('MIGRATION_PLACEHOLDER'),
    /Operation not allowed on MIGRATION_PLACEHOLDER/
  );
});

test('rejectPlaceholder: does not throw for real account', () => {
  assert.doesNotThrow(() => accountRegistry.rejectPlaceholder('DU1234567'));
});

// ============================================================================
// COLLECTION TESTS
// ============================================================================

test('getAllAccounts: returns all accounts', () => {
  const accounts = accountRegistry.getAllAccounts();
  assert.strictEqual(accounts.length, 3);
});

test('getEnabledAccounts: returns only enabled accounts', () => {
  const accounts = accountRegistry.getEnabledAccounts();
  assert.strictEqual(accounts.length, 1);
  assert.strictEqual(accounts[0].id, 'DU1234567');
});

test('getPaperAccounts: returns only paper accounts', () => {
  const accounts = accountRegistry.getPaperAccounts();
  assert.strictEqual(accounts.length, 1);
  assert.strictEqual(accounts[0].type, 'paper');
});

test('getLiveAccounts: returns only live accounts', () => {
  const accounts = accountRegistry.getLiveAccounts();
  assert.strictEqual(accounts.length, 1);
  assert.strictEqual(accounts[0].type, 'live');
});

test('getAccountsByType: filters by type', () => {
  const unassigned = accountRegistry.getAccountsByType('unassigned');
  assert.strictEqual(unassigned.length, 1);
  assert.strictEqual(unassigned[0].id, 'MIGRATION_PLACEHOLDER');
});

test('getEnabledAccountsByType: filters by type and enabled', () => {
  const enabledPaper = accountRegistry.getEnabledAccountsByType('paper');
  assert.strictEqual(enabledPaper.length, 1);

  const enabledLive = accountRegistry.getEnabledAccountsByType('live');
  assert.strictEqual(enabledLive.length, 0);
});

// ============================================================================
// MUTATION TESTS
// ============================================================================

test('createAccount: creates new account', () => {
  const created = accountRegistry.createAccount({
    id: 'DU9999999',
    type: 'paper',
    gatewayHost: '127.0.0.1',
    gatewayPort: 4002,
    clientId: 99,
    enabled: true,
    displayName: 'Test Account',
    accentColour: '#0000FF'
  });

  assert.strictEqual(created.id, 'DU9999999');
  assert.strictEqual(created.enabled, true);
});

test('updateAccount: updates existing account', () => {
  const updated = accountRegistry.updateAccount('U7654321', {
    enabled: true
  });

  assert.strictEqual(updated.enabled, true);
});

test('deleteAccount: deletes account', () => {
  accountRegistry.deleteAccount('U7654321');
  assert.strictEqual(accountRegistry.accountExists('U7654321'), false);
});

test('deleteAccount: throws for placeholder', () => {
  assert.throws(
    () => accountRegistry.deleteAccount('MIGRATION_PLACEHOLDER'),
    /Operation not allowed on MIGRATION_PLACEHOLDER/
  );
});

// ============================================================================
// CACHE TESTS
// ============================================================================

test('invalidateCache: forces refresh on next access', () => {
  // Get initial value
  const initial = accountRegistry.getAccount('DU1234567');
  assert.strictEqual(initial.displayName, 'Paper Trading');

  // Update directly in database
  db.run('UPDATE accounts SET display_name = ? WHERE id = ?', ['Updated Name', 'DU1234567']);

  // Cache still has old value
  const cached = accountRegistry.getAccount('DU1234567');
  assert.strictEqual(cached.displayName, 'Paper Trading');

  // Invalidate cache
  accountRegistry.invalidateCache();

  // Now we get the new value
  const refreshed = accountRegistry.getAccount('DU1234567');
  assert.strictEqual(refreshed.displayName, 'Updated Name');
});

async function runTests() {
  console.log('\n=== Account Registry Tests ===\n');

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
