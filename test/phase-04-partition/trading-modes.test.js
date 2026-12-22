'use strict';

/**
 * Trading Modes Partition Tests - Phase 4
 *
 * Tests the four-scope mode system:
 * - global: Affects every account
 * - account: Affects one account
 * - symbol: Affects one symbol across all accounts
 * - instance: Affects one strategy instance
 *
 * Key tests:
 * - Effective mode calculation across scopes
 * - Account isolation (break on one doesn't affect another)
 * - Mode ordering defined in one constant
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const db = require('../../src/core/db');
const accountRegistry = require('../../src/core/account-registry');
const tradingModes = require('../../src/safety/trading-modes');
// raiseCause/clearCause were removed from trading-modes (now enforcer.raiseModeCause);
// tests set up arbitrary causes through this helper.
const modeCauses = require('../helpers/mode-causes');

const TEST_DB_DIR = path.join(__dirname, 'fixtures');
const TEST_DB_PATH = path.join(TEST_DB_DIR, 'test-trading-modes.db');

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
}

function cleanup() {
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
// MODE ORDERING CONSTANT TEST
// ============================================================================

test('MODE_ORDER: defined as single constant', () => {
  assert.ok(tradingModes.MODE_ORDER);
  assert.strictEqual(typeof tradingModes.MODE_ORDER, 'object');
  assert.strictEqual(Object.isFrozen(tradingModes.MODE_ORDER), true, 'MODE_ORDER should be frozen');

  // Verify ordering
  assert.strictEqual(tradingModes.MODE_ORDER.normal, 0);
  assert.strictEqual(tradingModes.MODE_ORDER.reduce_only, 1);
  assert.strictEqual(tradingModes.MODE_ORDER.wind_down, 2);
  assert.strictEqual(tradingModes.MODE_ORDER.flatten, 3);
});

test('SCOPES: defines all four scopes', () => {
  assert.ok(tradingModes.SCOPES);
  assert.strictEqual(tradingModes.SCOPES.GLOBAL, 'global');
  assert.strictEqual(tradingModes.SCOPES.ACCOUNT, 'account');
  assert.strictEqual(tradingModes.SCOPES.SYMBOL, 'symbol');
  assert.strictEqual(tradingModes.SCOPES.INSTANCE, 'instance');
});

// ============================================================================
// SCOPE VALIDATION TESTS
// ============================================================================

test('raiseCause: validates scope', () => {
  assert.throws(
    () => modeCauses.raiseCause({
      causeKey: 'test:invalid-scope',
      mode: 'reduce_only',
      sourceModule: 'test',
      clearCondition: 'Test clear',
      scope: 'invalid_scope'
    }),
    /Invalid scope/
  );
});

test('raiseCause: account scope requires accountId', () => {
  assert.throws(
    () => modeCauses.raiseCause({
      causeKey: 'test:account-no-id',
      mode: 'reduce_only',
      sourceModule: 'test',
      clearCondition: 'Test clear',
      scope: 'account'
      // Missing accountId
    }),
    /accountId is required for account-scoped causes/
  );
});

test('raiseCause: creates global cause by default', () => {
  const result = modeCauses.raiseCause({
    causeKey: 'test:global-default',
    mode: 'reduce_only',
    sourceModule: 'test',
    clearCondition: 'Test clear'
  });

  assert.strictEqual(result.wasRaised, true);
  assert.strictEqual(result.cause.scope, 'global');
});

test('raiseCause: creates account-scoped cause', () => {
  const result = modeCauses.raiseCause({
    causeKey: 'test:account-scoped',
    mode: 'reduce_only',
    sourceModule: 'test',
    clearCondition: 'Test clear',
    scope: 'account',
    accountId: 'DU1234567'
  });

  assert.strictEqual(result.wasRaised, true);
  assert.strictEqual(result.cause.scope, 'account');
  assert.strictEqual(result.cause.accountId, 'DU1234567');
});

// ============================================================================
// ACCOUNT ISOLATION TESTS (HEADLINE TEST)
// ============================================================================

test('account isolation: break on TEST001 does not affect DU1234567', () => {
  // Raise a cause on the test account
  modeCauses.raiseCause({
    causeKey: 'reconciliation_break:TEST001',
    mode: 'reduce_only',
    sourceModule: 'reconciler',
    clearCondition: 'Reconciliation passes',
    scope: 'account',
    accountId: 'TEST001'
  });

  // Get mode for test account - should be reduce_only
  const testMode = tradingModes.getCurrentMode({ accountId: 'TEST001' });

  // Get mode for paper account - should be normal
  const paperMode = tradingModes.getCurrentMode({ accountId: 'DU1234567' });

  assert.strictEqual(testMode, 'reduce_only', 'Test account should be reduce_only');
  assert.strictEqual(paperMode, 'normal', 'Paper account should still be normal');
});

test('global cause: affects both accounts', () => {
  // Raise a global cause
  modeCauses.raiseCause({
    causeKey: 'clock_drift:global',
    mode: 'reduce_only',
    sourceModule: 'clock',
    clearCondition: 'Clock drift within threshold',
    scope: 'global'
  });

  // Both accounts should be affected
  const testMode = tradingModes.getCurrentMode({ accountId: 'TEST001' });
  const paperMode = tradingModes.getCurrentMode({ accountId: 'DU1234567' });

  assert.strictEqual(testMode, 'reduce_only', 'Test account should be reduce_only');
  assert.strictEqual(paperMode, 'reduce_only', 'Paper account should be reduce_only');
});

// ============================================================================
// EFFECTIVE MODE CALCULATION TESTS
// ============================================================================

test('getEffectiveModeForInstance: combines all scopes', () => {
  const instance = {
    id: 'inst-001',
    accountId: 'DU1234567',
    symbols: ['SPY', 'QQQ']
  };

  // Initially should be normal
  let result = tradingModes.getEffectiveModeForInstance(instance);
  assert.strictEqual(result.effective, 'normal');

  // Raise a global cause
  modeCauses.raiseCause({
    causeKey: 'test:global',
    mode: 'reduce_only',
    sourceModule: 'test',
    clearCondition: 'Test clear',
    scope: 'global'
  });

  result = tradingModes.getEffectiveModeForInstance(instance);
  assert.strictEqual(result.effective, 'reduce_only');
  assert.strictEqual(result.byScope.global, 'reduce_only');
});

test('effective mode resolves to maximum across scopes', () => {
  const instance = {
    id: 'inst-001',
    accountId: 'DU1234567',
    symbols: ['SPY']
  };

  // Raise causes at different levels
  modeCauses.raiseCause({
    causeKey: 'test:global-low',
    mode: 'reduce_only',  // order 1
    sourceModule: 'test',
    clearCondition: 'Test clear',
    scope: 'global'
  });

  modeCauses.raiseCause({
    causeKey: 'test:account-high',
    mode: 'wind_down',  // order 2 (higher)
    sourceModule: 'test',
    clearCondition: 'Test clear',
    scope: 'account',
    accountId: 'DU1234567'
  });

  const result = tradingModes.getEffectiveModeForInstance(instance);

  // Should be wind_down (most restrictive)
  assert.strictEqual(result.effective, 'wind_down');
  assert.strictEqual(result.byScope.global, 'reduce_only');
  assert.strictEqual(result.byScope.account, 'wind_down');
});

// ============================================================================
// MODE ORDERING COMBINATION TEST
// ============================================================================

test('all mode combinations resolve to maximum', () => {
  const modes = ['normal', 'reduce_only', 'wind_down', 'flatten'];

  for (const modeA of modes) {
    for (const modeB of modes) {
      const expectedMax = tradingModes.MODE_ORDER[modeA] > tradingModes.MODE_ORDER[modeB]
        ? modeA
        : modeB;

      const result = tradingModes.getMaxMode([
        { mode: modeA },
        { mode: modeB }
      ]);

      assert.strictEqual(
        result,
        expectedMax,
        `MAX(${modeA}, ${modeB}) should be ${expectedMax}, got ${result}`
      );
    }
  }
});

// ============================================================================
// AUTOMATED TRIGGER DIRECTION TEST
// ============================================================================

test('automated trigger can only increase mode', () => {
  // Raise a cause
  modeCauses.raiseCause({
    causeKey: 'test:auto-escalate',
    mode: 'reduce_only',
    sourceModule: 'test',
    clearCondition: 'Test clear'
  });

  const modeBefore = tradingModes.getCurrentMode();
  assert.strictEqual(modeBefore, 'reduce_only');

  // Raising the same cause again is idempotent (no-op)
  const result = modeCauses.raiseCause({
    causeKey: 'test:auto-escalate',
    mode: 'reduce_only',
    sourceModule: 'test',
    clearCondition: 'Test clear'
  });

  assert.strictEqual(result.wasRaised, false);
  assert.strictEqual(result.alreadyActive, true);
});

test('clearCause requires reason and clearedBy', () => {
  modeCauses.raiseCause({
    causeKey: 'test:require-clear-reason',
    mode: 'reduce_only',
    sourceModule: 'test',
    clearCondition: 'Test clear'
  });

  // Must have clearedBy
  assert.throws(
    () => modeCauses.clearCause({
      causeKey: 'test:require-clear-reason',
      reason: 'Condition resolved'
      // Missing clearedBy
    }),
    /clearedBy is required/
  );

  // Must have reason
  assert.throws(
    () => modeCauses.clearCause({
      causeKey: 'test:require-clear-reason',
      clearedBy: 'operator:test'
      // Missing reason
    }),
    /reason is required/
  );
});

// ============================================================================
// ACTION ALLOWED WITH INSTANCE CONTEXT
// ============================================================================

test('isActionAllowed: uses instance context', () => {
  const instance = {
    id: 'inst-001',
    accountId: 'DU1234567',
    symbols: ['SPY']
  };

  // Initially open is allowed
  let result = tradingModes.isActionAllowed('open', instance);
  assert.strictEqual(result.allowed, true);

  // Raise account-scoped cause
  modeCauses.raiseCause({
    causeKey: 'test:block-opens',
    mode: 'reduce_only',
    sourceModule: 'test',
    clearCondition: 'Test clear',
    scope: 'account',
    accountId: 'DU1234567'
  });

  result = tradingModes.isActionAllowed('open', instance);
  assert.strictEqual(result.allowed, false);

  // Close is ALWAYS allowed (Standing Constraint 18)
  result = tradingModes.isActionAllowed('close', instance);
  assert.strictEqual(result.allowed, true);
});

async function runTests() {
  console.log('\n=== Trading Modes Partition Tests (Phase 4) ===\n');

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
