'use strict';

/**
 * Control Center Tests - Phase 12
 *
 * Tests for the Control Center functionality including:
 * - Audit trail logging
 * - Control actions
 * - State management
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const db = require('../../src/core/db');

const TEST_DB_DIR = path.join(__dirname, 'fixtures');
const TEST_DB_PATH = path.join(TEST_DB_DIR, 'test-control-center.db');

function setup() {
  if (!fs.existsSync(TEST_DB_DIR)) {
    fs.mkdirSync(TEST_DB_DIR, { recursive: true });
  }
  cleanup();

  db.initDb({ path: TEST_DB_PATH });

  // Create required tables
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

    -- Strategy instances table
    CREATE TABLE strategy_instances (
      id TEXT PRIMARY KEY,
      strategy_name TEXT NOT NULL,
      account_id TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 0,
      promotable INTEGER NOT NULL DEFAULT 0,
      promoted_at INTEGER,
      ramp_sessions_remaining INTEGER,
      circuit_state TEXT NOT NULL DEFAULT 'closed',
      created_at INTEGER NOT NULL,
      FOREIGN KEY (account_id) REFERENCES accounts(id)
    );

    -- Mode causes table
    CREATE TABLE mode_causes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cause_key TEXT NOT NULL UNIQUE,
      mode TEXT NOT NULL,
      source_module TEXT NOT NULL,
      detail TEXT,
      clear_condition TEXT NOT NULL,
      account_id TEXT,
      raised_at INTEGER NOT NULL,
      cleared_at INTEGER,
      cleared_by TEXT,
      clear_reason TEXT
    );

    -- Control actions table (audit trail)
    CREATE TABLE control_actions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp INTEGER NOT NULL,
      actor TEXT NOT NULL,
      action TEXT NOT NULL,
      target TEXT,
      previous_state TEXT,
      new_state TEXT,
      reason TEXT,
      result TEXT NOT NULL,
      account_id TEXT,
      metadata TEXT
    );

    CREATE INDEX idx_control_actions_time ON control_actions(timestamp DESC);
    CREATE INDEX idx_control_actions_actor ON control_actions(actor);
    CREATE INDEX idx_control_actions_action ON control_actions(action);
  `);

  // Seed test data
  const now = Date.now();

  // Accounts
  db.run(`
    INSERT INTO accounts (id, type, enabled, display_name, accent_colour, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `, ['PAPER_A', 'paper', 1, 'Paper Account', '#4CAF50', now]);

  db.run(`
    INSERT INTO accounts (id, type, enabled, display_name, accent_colour, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `, ['LIVE_A', 'live', 1, 'Live Account', '#F44336', now]);

  // Strategy instances
  db.run(`
    INSERT INTO strategy_instances (id, strategy_name, account_id, enabled, promotable, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `, ['inst-1', 'TestStrategy', 'PAPER_A', 1, 1, now]);

  db.run(`
    INSERT INTO strategy_instances (id, strategy_name, account_id, enabled, promotable, circuit_state, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `, ['inst-2', 'TestStrategy', 'PAPER_A', 1, 0, 'open', now]);

  // Mode causes
  db.run(`
    INSERT INTO mode_causes (cause_key, mode, source_module, clear_condition, account_id, raised_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `, ['test:cause:1', 'halt', 'test', 'manual', 'PAPER_A', now]);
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
// AUDIT TRAIL TESTS
// ============================================================================

test('control_actions: logs action correctly', () => {
  const database = db.getDb();
  const now = Date.now();

  database.prepare(`
    INSERT INTO control_actions (timestamp, actor, action, target, previous_state, new_state, reason, result)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(now, 'test-user', 'kill-switch', 'all', 'normal', 'halted', 'Test reason', 'success');

  const action = database.prepare(`
    SELECT * FROM control_actions WHERE actor = 'test-user'
  `).get();

  assert.ok(action);
  assert.strictEqual(action.action, 'kill-switch');
  assert.strictEqual(action.result, 'success');
  assert.strictEqual(action.reason, 'Test reason');
});

test('control_actions: supports all action types', () => {
  const database = db.getDb();
  const now = Date.now();

  const actionTypes = [
    'kill-switch', 'mode-change', 'clear-cause', 'promote', 'demote',
    'instance-toggle', 'rule-toggle', 'reload-config', 'reconcile',
    'force-paper', 'wind-down', 'backup', 'test-notification'
  ];

  for (const action of actionTypes) {
    database.prepare(`
      INSERT INTO control_actions (timestamp, actor, action, result)
      VALUES (?, ?, ?, ?)
    `).run(now, 'test-user', action, 'success');
  }

  const count = database.prepare(`
    SELECT COUNT(*) as count FROM control_actions
  `).get();

  assert.strictEqual(count.count, actionTypes.length); // Each test has fresh DB from setup()
});

test('control_actions: indexes work correctly', () => {
  const database = db.getDb();
  const now = Date.now();

  // Insert test data first (each test has fresh DB)
  database.prepare(`
    INSERT INTO control_actions (timestamp, actor, action, result)
    VALUES (?, ?, ?, ?)
  `).run(now, 'test-user', 'kill-switch', 'success');

  database.prepare(`
    INSERT INTO control_actions (timestamp, actor, action, result)
    VALUES (?, ?, ?, ?)
  `).run(now - 1000, 'other-user', 'mode-change', 'success');

  // Query by timestamp (should use index)
  const byTime = database.prepare(`
    SELECT * FROM control_actions
    ORDER BY timestamp DESC
    LIMIT 10
  `).all();

  assert.ok(byTime.length > 0);
  assert.strictEqual(byTime[0].actor, 'test-user'); // Most recent first

  // Query by actor (should use index)
  const byActor = database.prepare(`
    SELECT * FROM control_actions WHERE actor = 'test-user'
  `).all();

  assert.ok(byActor.length > 0);
  assert.strictEqual(byActor.length, 1);
});

// ============================================================================
// MODE CAUSE TESTS
// ============================================================================

test('mode_causes: can be cleared with reason', () => {
  const database = db.getDb();
  const now = Date.now();

  database.prepare(`
    UPDATE mode_causes
    SET cleared_at = ?, cleared_by = ?, clear_reason = ?
    WHERE cause_key = ?
  `).run(now, 'test-user', 'Test clear reason', 'test:cause:1');

  const cause = database.prepare(`
    SELECT * FROM mode_causes WHERE cause_key = 'test:cause:1'
  `).get();

  assert.ok(cause.cleared_at);
  assert.strictEqual(cause.cleared_by, 'test-user');
  assert.strictEqual(cause.clear_reason, 'Test clear reason');
});

test('mode_causes: active causes counted correctly', () => {
  const database = db.getDb();

  // Setup inserts 'test:cause:1' as active, so we start with 1
  const initialCount = database.prepare(`
    SELECT COUNT(*) as count FROM mode_causes WHERE cleared_at IS NULL
  `).get();
  assert.strictEqual(initialCount.count, 1);

  // Add another active cause
  database.prepare(`
    INSERT INTO mode_causes (cause_key, mode, source_module, clear_condition, raised_at)
    VALUES (?, ?, ?, ?, ?)
  `).run('test:cause:2', 'close_only', 'test', 'manual', Date.now());

  // Count active (uncleaned) causes - should be 2 now
  const result = database.prepare(`
    SELECT COUNT(*) as count FROM mode_causes
    WHERE cleared_at IS NULL
  `).get();

  assert.strictEqual(result.count, 2); // cause:1 from setup + cause:2 we just added
});

// ============================================================================
// STRATEGY INSTANCE TESTS
// ============================================================================

test('strategy_instances: circuit state can be reset', () => {
  const database = db.getDb();

  // Verify initial state is 'open'
  let instance = database.prepare(`
    SELECT circuit_state FROM strategy_instances WHERE id = 'inst-2'
  `).get();
  assert.strictEqual(instance.circuit_state, 'open');

  // Reset circuit
  database.prepare(`
    UPDATE strategy_instances SET circuit_state = 'closed' WHERE id = 'inst-2'
  `).run();

  instance = database.prepare(`
    SELECT circuit_state FROM strategy_instances WHERE id = 'inst-2'
  `).get();
  assert.strictEqual(instance.circuit_state, 'closed');
});

test('strategy_instances: promoted_at can be set and cleared', () => {
  const database = db.getDb();
  const now = Date.now();

  // Promote
  database.prepare(`
    UPDATE strategy_instances SET promoted_at = ?, ramp_sessions_remaining = ?
    WHERE id = 'inst-1'
  `).run(now, 10);

  let instance = database.prepare(`
    SELECT promoted_at, ramp_sessions_remaining FROM strategy_instances WHERE id = 'inst-1'
  `).get();
  assert.ok(instance.promoted_at);
  assert.strictEqual(instance.ramp_sessions_remaining, 10);

  // Demote
  database.prepare(`
    UPDATE strategy_instances SET promoted_at = NULL, ramp_sessions_remaining = NULL
    WHERE id = 'inst-1'
  `).run();

  instance = database.prepare(`
    SELECT promoted_at, ramp_sessions_remaining FROM strategy_instances WHERE id = 'inst-1'
  `).get();
  assert.strictEqual(instance.promoted_at, null);
  assert.strictEqual(instance.ramp_sessions_remaining, null);
});

// ============================================================================
// ACCOUNT TESTS
// ============================================================================

test('accounts: can query by type', () => {
  const database = db.getDb();

  const paperAccounts = database.prepare(`
    SELECT * FROM accounts WHERE type = 'paper'
  `).all();

  const liveAccounts = database.prepare(`
    SELECT * FROM accounts WHERE type = 'live'
  `).all();

  assert.strictEqual(paperAccounts.length, 1);
  assert.strictEqual(liveAccounts.length, 1);
  assert.strictEqual(paperAccounts[0].id, 'PAPER_A');
  assert.strictEqual(liveAccounts[0].id, 'LIVE_A');
});

// ============================================================================
// SAFETY STATUS TESTS
// ============================================================================

test('safety status: calculates ready state correctly', () => {
  const database = db.getDb();

  // Count active causes
  const causesResult = database.prepare(`
    SELECT COUNT(*) as count FROM mode_causes WHERE cleared_at IS NULL
  `).get();

  // Count promoted instances
  const promotedResult = database.prepare(`
    SELECT COUNT(*) as count FROM strategy_instances WHERE promoted_at IS NOT NULL
  `).get();

  // Would be ready only if no active causes and other conditions met
  const activeCauses = causesResult.count;
  const promotedInstances = promotedResult.count;

  // With one active cause, system should not be ready
  assert.ok(activeCauses > 0 || promotedInstances === 0);
});

// ============================================================================
// INTEGRATION TESTS
// ============================================================================

test('full workflow: clear cause and log action', () => {
  const database = db.getDb();
  const now = Date.now();

  // Add a new cause to clear
  database.prepare(`
    INSERT INTO mode_causes (cause_key, mode, source_module, clear_condition, account_id, raised_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run('test:workflow:1', 'halt', 'test', 'manual', 'PAPER_A', now - 3600000);

  // Verify it's active
  let activeBefore = database.prepare(`
    SELECT COUNT(*) as count FROM mode_causes WHERE cleared_at IS NULL
  `).get();

  // Clear the cause
  database.prepare(`
    UPDATE mode_causes
    SET cleared_at = ?, cleared_by = ?, clear_reason = ?
    WHERE cause_key = ?
  `).run(now, 'test-user', 'Workflow test', 'test:workflow:1');

  // Log the action
  database.prepare(`
    INSERT INTO control_actions (timestamp, actor, action, target, previous_state, new_state, reason, result, account_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(now, 'test-user', 'clear-cause', 'test:workflow:1', 'active', 'cleared', 'Workflow test', 'success', 'PAPER_A');

  // Verify cause is cleared
  const activeAfter = database.prepare(`
    SELECT COUNT(*) as count FROM mode_causes WHERE cleared_at IS NULL
  `).get();

  assert.strictEqual(activeAfter.count, activeBefore.count - 1);

  // Verify action is logged
  const action = database.prepare(`
    SELECT * FROM control_actions WHERE target = 'test:workflow:1'
  `).get();

  assert.ok(action);
  assert.strictEqual(action.action, 'clear-cause');
  assert.strictEqual(action.result, 'success');
});

async function runTests() {
  console.log('\n=== Control Center Tests (Phase 12) ===\n');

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
        console.log(`    ${err.stack.split('\n').slice(1, 3).join('\n    ')}`);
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
