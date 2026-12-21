'use strict';

/**
 * Partial index tests for Phase 1.
 *
 * Exit criteria tested:
 * - Every partial index present
 * - Each partial index is actually used — verified with EXPLAIN QUERY PLAN
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const db = require('../../src/core/db');
const migrations = require('../../src/core/migrations');

// Test paths
const TEST_DIR = path.join(__dirname, 'fixtures');
const TEST_DB_PATH = path.join(TEST_DIR, 'indexes_test.db');
const MIGRATIONS_DIR = path.join(process.cwd(), 'migrations');

// Setup and teardown
function setup() {
  if (!fs.existsSync(TEST_DIR)) {
    fs.mkdirSync(TEST_DIR, { recursive: true });
  }
  cleanup();
  db.initDb({ path: TEST_DB_PATH });
  migrations.migrateUp(MIGRATIONS_DIR);

  // Insert some test data to make query plans more realistic
  insertTestData();
}

function insertTestData() {
  const now = Date.now();

  // Add test account for FK constraints
  db.run(
    `INSERT INTO accounts (id, type, enabled, display_name, accent_colour, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    ['test_account', 'paper', 1, 'Test Account', '#0000FF', now]
  );

  // Add some bars (consumed and unconsumed)
  for (let i = 0; i < 10; i++) {
    db.run(
      `INSERT INTO bars (symbol, con_id, timeframe, open_time, open_cents, high_cents, low_cents, close_cents, volume, source, consumed_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['AAPL', 12345, '1m', now + i * 60000, 15000, 15100, 14900, 15050, 1000, 'live', i < 5 ? now : null, now]
    );
  }

  // Add strategy instance for FK constraints
  db.run(
    `INSERT INTO strategy_instances (id, strategy_name, symbols, timeframes, category, account_id, params, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ['test_inst', 'Test', '[]', '[]', 'dayTrade', 'test_account', '{}', now]
  );

  // Add some orders (various statuses)
  const statuses = ['filled', 'filled', 'cancelled', 'pending', 'submitted', 'pending'];
  statuses.forEach((status, i) => {
    db.run(
      `INSERT INTO orders (id, account_id, client_order_id, instance_id, symbol, con_id, action, quantity, order_type, tif, status, last_updated)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [`ord_${i}`, 'test_account', `client_${i}`, 'test_inst', 'AAPL', 12345, 'BUY', 100, 'LMT', 'DAY', status, now]
    );
  });

  // Add some positions (open and closed)
  db.run(
    `INSERT INTO positions (account_id, instance_id, symbol, con_id, quantity, avg_entry_cents, opened_at, closed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ['test_account', 'test_inst', 'AAPL', 12345, 100, 15000, now, null]
  );
  db.run(
    `INSERT INTO positions (account_id, instance_id, symbol, con_id, quantity, avg_entry_cents, opened_at, closed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ['test_account', 'test_inst', 'MSFT', 67890, 50, 30000, now - 86400000, now]
  );

  // Add order journal entries (in-flight and completed)
  db.run(
    `INSERT INTO order_journal (account_id, client_order_id, intent, in_flight, submitted_at)
     VALUES (?, ?, ?, ?, ?)`,
    ['test_account', 'inflight_1', '{}', 1, now]
  );
  db.run(
    `INSERT INTO order_journal (account_id, client_order_id, intent, in_flight, submitted_at, confirmed_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    ['test_account', 'completed_1', '{}', 0, now - 1000, now]
  );

  // Add expected position changes (consumed and unconsumed)
  db.run(
    `INSERT INTO expected_position_changes (account_id, symbol, con_id, source, expected_quantity_delta, expected_at, valid_from, valid_until, created_at, consumed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ['test_account', 'AAPL', 12345, 'fill', 100, now, now, now + 3600000, now, null]
  );
  db.run(
    `INSERT INTO expected_position_changes (account_id, symbol, con_id, source, expected_quantity_delta, expected_at, valid_from, valid_until, created_at, consumed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ['test_account', 'MSFT', 67890, 'fill', 50, now, now, now + 3600000, now, now]
  );

  // Add mode causes (active and cleared)
  db.run(
    `INSERT INTO mode_causes (cause_key, mode, source_module, clear_condition, raised_at, cleared_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    ['active_cause', 'reduce_only', 'test', 'manual', now, null]
  );
  db.run(
    `INSERT INTO mode_causes (cause_key, mode, source_module, clear_condition, raised_at, cleared_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    ['cleared_cause', 'reduce_only', 'test', 'manual', now - 3600000, now]
  );

  // Add tripwires (active and fired)
  db.run(
    `INSERT INTO tripwires (account_id, position_id, instance_id, symbol, type, enforced_by, params, armed_at, fired_at, disarmed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ['test_account', 'pos_1', 'test_inst', 'AAPL', 'stop', 'broker', '{}', now, null, null]
  );
  db.run(
    `INSERT INTO tripwires (account_id, position_id, instance_id, symbol, type, enforced_by, params, armed_at, fired_at, disarmed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ['test_account', 'pos_2', 'test_inst', 'MSFT', 'target', 'midas', '{}', now - 3600000, now, null]
  );

  // Add deferred tasks (pending and consumed)
  db.run(
    `INSERT INTO deferred_tasks (task_type, payload, run_after, created_at, consumed_at)
     VALUES (?, ?, ?, ?, ?)`,
    ['test_task', '{}', now + 60000, now, null]
  );
  db.run(
    `INSERT INTO deferred_tasks (task_type, payload, run_after, created_at, consumed_at)
     VALUES (?, ?, ?, ?, ?)`,
    ['test_task', '{}', now - 60000, now - 120000, now]
  );

  // Add outbox entries (pending and sent)
  db.run(
    `INSERT INTO outbox (channel, severity, message, created_at, sent_at)
     VALUES (?, ?, ?, ?, ?)`,
    ['telegram', 'info', 'Test message', now, null]
  );
  db.run(
    `INSERT INTO outbox (channel, severity, message, created_at, sent_at)
     VALUES (?, ?, ?, ?, ?)`,
    ['telegram', 'info', 'Sent message', now - 1000, now]
  );

  // Add exposure reservations (active and released)
  db.run(
    `INSERT INTO exposure_reservations (id, account_id, instance_id, symbol, quantity, notional_cents, created_at, expires_at, released_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ['res_1', 'test_account', 'test_inst', 'AAPL', 100, 1500000, now, now + 60000, null]
  );
  db.run(
    `INSERT INTO exposure_reservations (id, account_id, instance_id, symbol, quantity, notional_cents, created_at, expires_at, released_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ['res_2', 'test_account', 'test_inst', 'MSFT', 50, 1500000, now - 3600000, now, now]
  );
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

// Test runner
const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// Helper to check if query uses a specific index
function assertIndexUsed(sql, indexName, params = []) {
  const plan = db.explainQueryPlan(sql, params);
  const planText = plan.map(row => row.detail).join(' ');

  assert.ok(
    planText.includes(indexName),
    `Expected index '${indexName}' to be used.\nQuery: ${sql}\nPlan: ${planText}`
  );
}

// ============================================================================
// Partial Index Existence Tests
// ============================================================================

test('all partial indexes exist', () => {
  const expectedIndexes = [
    { table: 'bars', name: 'idx_bars_unconsumed' },
    { table: 'orders', name: 'idx_orders_status' },
    { table: 'positions', name: 'idx_positions_open' },
    { table: 'order_journal', name: 'idx_journal_inflight' },
    { table: 'expected_position_changes', name: 'idx_expected_unconsumed' },
    { table: 'mode_causes', name: 'idx_mode_causes_raised' },
    { table: 'tripwires', name: 'idx_tripwires_active' },
    { table: 'deferred_tasks', name: 'idx_deferred_pending' },
    { table: 'outbox', name: 'idx_outbox_pending' },
    { table: 'exposure_reservations', name: 'idx_reservations_active' },
  ];

  for (const { table, name } of expectedIndexes) {
    const indexes = db.getIndexes(table);
    const indexNames = indexes.map(i => i.name);
    assert.ok(
      indexNames.includes(name),
      `Missing index '${name}' on table '${table}'. Found: ${indexNames.join(', ')}`
    );
  }
});

// ============================================================================
// Partial Index Usage Tests (EXPLAIN QUERY PLAN)
// ============================================================================

test('idx_bars_unconsumed: used for unconsumed bar query', () => {
  assertIndexUsed(
    `SELECT * FROM bars WHERE symbol = ? AND timeframe = ? AND consumed_at IS NULL`,
    'idx_bars_unconsumed',
    ['AAPL', '1m']
  );
});

test('idx_orders_status: used for active orders query', () => {
  assertIndexUsed(
    `SELECT * FROM orders WHERE status NOT IN ('filled', 'cancelled', 'rejected')`,
    'idx_orders_status'
  );
});

test('idx_positions_open: used for open positions query', () => {
  assertIndexUsed(
    `SELECT * FROM positions WHERE instance_id = ? AND closed_at IS NULL`,
    'idx_positions_open',
    ['test_inst']
  );
});

test('idx_journal_inflight: used for in-flight orders query', () => {
  assertIndexUsed(
    `SELECT * FROM order_journal WHERE in_flight = 1`,
    'idx_journal_inflight'
  );
});

test('idx_expected_unconsumed: used for unconsumed expectations query', () => {
  assertIndexUsed(
    `SELECT * FROM expected_position_changes WHERE symbol = ? AND consumed_at IS NULL`,
    'idx_expected_unconsumed',
    ['AAPL']
  );
});

test('active mode causes query uses a partial index (migration 331 renamed idx_halt_active)', () => {
  const plan = db.explainQueryPlan(`SELECT * FROM mode_causes WHERE cleared_at IS NULL`)
    .map(r => r.detail).join(' ');
  const used = ['idx_mode_causes_raised', 'idx_mode_causes_active', 'idx_mode_causes_account']
    .some(name => plan.includes(name));
  assert.ok(used, `Expected a mode_causes partial index, plan: ${plan}`);
});

test('idx_tripwires_active: used for active tripwires query', () => {
  assertIndexUsed(
    `SELECT * FROM tripwires WHERE position_id = ? AND fired_at IS NULL AND disarmed_at IS NULL`,
    'idx_tripwires_active',
    ['pos_1']
  );
});

test('idx_deferred_pending: used for pending deferred tasks query', () => {
  assertIndexUsed(
    `SELECT * FROM deferred_tasks WHERE run_after <= ? AND consumed_at IS NULL`,
    'idx_deferred_pending',
    [Date.now()]
  );
});

test('idx_outbox_pending: used for pending outbox query', () => {
  assertIndexUsed(
    `SELECT * FROM outbox WHERE sent_at IS NULL ORDER BY created_at`,
    'idx_outbox_pending'
  );
});

test('idx_reservations_active: used for active reservations query', () => {
  assertIndexUsed(
    `SELECT * FROM exposure_reservations WHERE symbol = ? AND released_at IS NULL`,
    'idx_reservations_active',
    ['AAPL']
  );
});

// ============================================================================
// Regular Index Tests
// ============================================================================

test('idx_bars_symbol_tf: used for bar lookup', () => {
  assertIndexUsed(
    `SELECT * FROM bars WHERE symbol = ? AND timeframe = ? ORDER BY open_time DESC LIMIT 100`,
    'idx_bars_symbol_tf',
    ['AAPL', '1m']
  );
});

test('idx_orders_instance: used for orders by instance', () => {
  assertIndexUsed(
    `SELECT * FROM orders WHERE instance_id = ? ORDER BY last_updated DESC`,
    'idx_orders_instance',
    ['test_inst']
  );
});

test('idx_fills_order: used for fills by order', () => {
  // First add a fill
  db.run(
    `INSERT INTO fills (account_id, order_id, execution_id, quantity, price_cents, filled_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    ['test_account', 'ord_0', 'exec_1', 100, 15000, Date.now()]
  );

  assertIndexUsed(
    `SELECT * FROM fills WHERE order_id = ?`,
    'idx_fills_order',
    ['ord_0']
  );
});

test('idx_decision_tick: used for decision log by tick', () => {
  // Add a decision log entry
  db.run(
    `INSERT INTO decision_log (account_id, tick_timestamp, instance_id, con_id, outcome, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    ['test_account', Date.now(), 'test_inst', 12345, 'no_signal', Date.now()]
  );

  assertIndexUsed(
    `SELECT * FROM decision_log ORDER BY tick_timestamp DESC LIMIT 100`,
    'idx_decision_tick'
  );
});

test('idx_events_type: used for events by type', () => {
  // Add an event
  db.run(
    `INSERT INTO events (type, source, created_at)
     VALUES (?, ?, ?)`,
    ['connection', 'ibkr', Date.now()]
  );

  assertIndexUsed(
    `SELECT * FROM events WHERE type = ? ORDER BY created_at DESC`,
    'idx_events_type',
    ['connection']
  );
});

test('idx_health_metric: used for health metrics', () => {
  // Add a health metric
  db.run(
    `INSERT INTO system_health (metric, value, created_at)
     VALUES (?, ?, ?)`,
    ['event_loop_delay', 50.5, Date.now()]
  );

  assertIndexUsed(
    `SELECT * FROM system_health WHERE metric = ? ORDER BY created_at DESC LIMIT 100`,
    'idx_health_metric',
    ['event_loop_delay']
  );
});

test('idx_conn_events: used for connection events', () => {
  // Add a connection event
  db.run(
    `INSERT INTO connection_events (event_type, created_at)
     VALUES (?, ?)`,
    ['connected', Date.now()]
  );

  assertIndexUsed(
    `SELECT * FROM connection_events ORDER BY created_at DESC LIMIT 100`,
    'idx_conn_events'
  );
});

test('idx_notification_key: used for notification log', () => {
  // Add a notification
  db.run(
    `INSERT INTO notification_log (alert_key, severity, channel, created_at)
     VALUES (?, ?, ?, ?)`,
    ['test_alert', 'info', 'telegram', Date.now()]
  );

  assertIndexUsed(
    `SELECT * FROM notification_log WHERE alert_key = ? ORDER BY created_at DESC`,
    'idx_notification_key',
    ['test_alert']
  );
});

test('idx_pipeline_tick: used for pipeline metrics', () => {
  // Add a pipeline metric
  db.run(
    `INSERT INTO pipeline_metrics (tick_timestamp, stage, duration_us)
     VALUES (?, ?, ?)`,
    [Date.now(), 'strategy', 1500]
  );

  assertIndexUsed(
    `SELECT * FROM pipeline_metrics ORDER BY tick_timestamp DESC LIMIT 100`,
    'idx_pipeline_tick'
  );
});

// ============================================================================
// Run Tests
// ============================================================================

async function runTests() {
  console.log('\n=== Partial Index Tests ===\n');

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
        console.log(`    ${err.stack.split('\n')[1]}`);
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

// Run if executed directly
if (require.main === module) {
  runTests();
}

module.exports = { runTests };
