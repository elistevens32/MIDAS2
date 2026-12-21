'use strict';

/**
 * CHECK constraint tests for Phase 1.
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const db = require('../../src/core/db');
const migrations = require('../../src/core/migrations');

const TEST_DIR = path.join(__dirname, 'fixtures');
const TEST_DB_PATH = path.join(TEST_DIR, 'constraints_test.db');
const MIGRATIONS_DIR = path.join(process.cwd(), 'migrations');

function setup() {
  if (!fs.existsSync(TEST_DIR)) {
    fs.mkdirSync(TEST_DIR, { recursive: true });
  }
  cleanup();
  db.initDb({ path: TEST_DB_PATH });
  migrations.migrateUp(MIGRATIONS_DIR);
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

function assertCheckConstraintRejects(sql, params, constraintName) {
  try {
    db.run(sql, params);
    assert.fail(`Expected CHECK constraint to reject`);
  } catch (err) {
    assert.ok(
      err.message.includes('CHECK constraint failed') ||
      err.message.includes('constraint failed'),
      `Expected CHECK constraint error for ${constraintName}, got: ${err.message}`
    );
  }
}

// Helper to create a test account for foreign key constraints
function createTestAccount(accountId = 'test_account') {
  db.run(
    `INSERT INTO accounts (id, type, enabled, display_name, accent_colour, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [accountId, 'paper', 1, 'Test Account', '#0000FF', Date.now()]
  );
  return accountId;
}

test('instruments: rejects invalid sec_type', () => {
  assertCheckConstraintRejects(
    `INSERT INTO instruments (con_id, symbol, sec_type, exchange, tick_size_cents, last_updated)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [12345, 'TEST', 'BOND', 'NYSE', 1, Date.now()],
    'sec_type IN (STK, OPT, FUT)'
  );
});

test('trading_calendar: rejects invalid status', () => {
  assertCheckConstraintRejects(
    `INSERT INTO trading_calendar (date, exchange, status, source, fetched_at)
     VALUES (?, ?, ?, ?, ?)`,
    ['2024-01-01', 'NYSE', 'half_day', 'manual', Date.now()],
    'status IN (open, early_close, closed)'
  );
});

test('strategy_instances: rejects invalid category', () => {
  createTestAccount('cat_test_account');
  assertCheckConstraintRejects(
    `INSERT INTO strategy_instances (id, strategy_name, symbols, timeframes, category, account_id, params, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ['inst1', 'TestStrategy', '["AAPL"]', '["1m"]', 'scalp', 'cat_test_account', '{}', Date.now()],
    'category IN (dayTrade, swing, wheel)'
  );
});

test('bars: rejects invalid source', () => {
  assertCheckConstraintRejects(
    `INSERT INTO bars (symbol, con_id, timeframe, open_time, open_cents, high_cents, low_cents, close_cents, volume, source, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ['AAPL', 12345, '1m', Date.now(), 15000, 15100, 14900, 15050, 1000, 'manual', Date.now()],
    'source IN (live, backfill, aggregated)'
  );
});

test('signals: rejects invalid direction', () => {
  createTestAccount('sig_test_account');
  db.run(
    `INSERT INTO strategy_instances (id, strategy_name, symbols, timeframes, category, account_id, params, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ['sig_inst', 'Test', '[]', '[]', 'dayTrade', 'sig_test_account', '{}', Date.now()]
  );

  assertCheckConstraintRejects(
    `INSERT INTO signals (account_id, id, instance_id, symbol, con_id, direction, target_position, price_at_signal_cents, bar_timestamp, created_at)
     VALUES ('paper', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ['sig1', 'sig_inst', 'AAPL', 12345, 'neutral', 1.0, 15000, Date.now(), Date.now()],
    'direction IN (long, short, flat)'
  );
});

test('orders: rejects invalid action', () => {
  createTestAccount('ord_test_account');
  db.run(
    `INSERT INTO strategy_instances (id, strategy_name, symbols, timeframes, category, account_id, params, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ['ord_inst', 'Test', '[]', '[]', 'dayTrade', 'ord_test_account', '{}', Date.now()]
  );

  assertCheckConstraintRejects(
    `INSERT INTO orders (account_id, id, client_order_id, instance_id, symbol, con_id, action, quantity, order_type, tif, status, last_updated)
     VALUES ('paper', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ['ord1', 'client1', 'ord_inst', 'AAPL', 12345, 'HOLD', 100, 'LMT', 'DAY', 'pending', Date.now()],
    'action IN (BUY, SELL)'
  );
});

test('orders: rejects invalid status', () => {
  createTestAccount('ord_test_account2');
  db.run(
    `INSERT INTO strategy_instances (id, strategy_name, symbols, timeframes, category, account_id, params, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ['ord_inst2', 'Test', '[]', '[]', 'dayTrade', 'ord_test_account2', '{}', Date.now()]
  );

  assertCheckConstraintRejects(
    `INSERT INTO orders (account_id, id, client_order_id, instance_id, symbol, con_id, action, quantity, order_type, tif, status, last_updated)
     VALUES ('paper', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ['ord2', 'client2', 'ord_inst2', 'AAPL', 12345, 'BUY', 100, 'LMT', 'DAY', 'expired', Date.now()],
    'status IN (pending, submitted, ...)'
  );
});

test('scheduled_tasks: rejects invalid catch_up_policy', () => {
  assertCheckConstraintRejects(
    `INSERT INTO scheduled_tasks (id, name, schedule, catch_up_policy)
     VALUES (?, ?, ?, ?)`,
    ['task1', 'Test Task', '* * * * *', 'panic'],
    'catch_up_policy IN (skip, run_late, reduce_only)'
  );
});

test('mode_causes: rejects invalid mode', () => {
  assertCheckConstraintRejects(
    `INSERT INTO mode_causes (cause_key, mode, source_module, clear_condition, raised_at)
     VALUES (?, ?, ?, ?, ?)`,
    ['cause1', 'halt', 'test', 'manual', Date.now()],
    'mode IN (reduce_only, wind_down)'
  );
});

test('tripwires: rejects invalid enforced_by', () => {
  assertCheckConstraintRejects(
    `INSERT INTO tripwires (account_id, position_id, instance_id, symbol, type, enforced_by, params, armed_at)
     VALUES ('paper', ?, ?, ?, ?, ?, ?, ?)`,
    ['pos1', 'inst1', 'AAPL', 'stop', 'manual', '{}', Date.now()],
    'enforced_by IN (broker, midas)'
  );
});

test('instance_health: rejects invalid circuit_state', () => {
  createTestAccount('health_test_account');
  db.run(
    `INSERT INTO strategy_instances (id, strategy_name, symbols, timeframes, category, account_id, params, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ['health_inst', 'Test', '[]', '[]', 'dayTrade', 'health_test_account', '{}', Date.now()]
  );

  assertCheckConstraintRejects(
    `INSERT INTO instance_health (instance_id, circuit_state)
     VALUES (?, ?)`,
    ['health_inst', 'broken'],
    'circuit_state IN (closed, half_open, open)'
  );
});

test('rule_health: rejects invalid circuit_state', () => {
  assertCheckConstraintRejects(
    `INSERT INTO rule_health (rule_id, circuit_state)
     VALUES (?, ?)`,
    ['rule1', 'broken'],
    'circuit_state IN (closed, half_open, open)'
  );
});

test('reconciliation_breaks: rejects invalid classification', () => {
  assertCheckConstraintRejects(
    `INSERT INTO reconciliation_breaks (account_id, type, detected_at, first_detected_at, broker_value, local_value, classification)
     VALUES ('paper', ?, ?, ?, ?, ?, ?)`,
    ['position', Date.now(), Date.now(), '100', '90', 'unknown'],
    'classification IN (timing, expected, genuine)'
  );
});

test('expected_position_changes: rejects invalid source', () => {
  assertCheckConstraintRejects(
    `INSERT INTO expected_position_changes (account_id, symbol, con_id, source, expected_quantity_delta, expected_at, valid_from, valid_until, created_at)
     VALUES ('paper', ?, ?, ?, ?, ?, ?, ?, ?)`,
    ['AAPL', 12345, 'trade', 100, Date.now(), Date.now(), Date.now() + 3600000, Date.now()],
    'source IN (fill, split, dividend, assignment, manual)'
  );
});

test('position_history: rejects invalid event_type', () => {
  createTestAccount('pos_test_account');
  db.run(
    `INSERT INTO strategy_instances (id, strategy_name, symbols, timeframes, category, account_id, params, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ['pos_inst', 'Test', '[]', '[]', 'dayTrade', 'pos_test_account', '{}', Date.now()]
  );
  db.run(
    `INSERT INTO positions (account_id, instance_id, symbol, con_id, quantity, avg_entry_cents, opened_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ['pos_test_account', 'pos_inst', 'AAPL', 12345, 100, 15000, Date.now()]
  );

  assertCheckConstraintRejects(
    `INSERT INTO position_history (account_id, position_id, event_type, quantity_delta, price_cents, created_at)
     VALUES ('paper', ?, ?, ?, ?, ?)`,
    [1, 'split', 100, 15000, Date.now()],
    'event_type IN (open, add, reduce, close, adjustment)'
  );
});

async function runTests() {
  console.log('\n=== CHECK Constraint Tests ===\n');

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
