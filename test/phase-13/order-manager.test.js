'use strict';

/**
 * Phase 13 - Order Manager Tests
 *
 * Tests for state machine, chase logic, partial fills,
 * replace tracking, commission handling, TIF verification.
 */

const path = require('path');
const fs = require('fs');
const os = require('os');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const migrations = require('../../src/core/migrations');

const stateMachine = require('../../src/orders/state-machine');
const chaser = require('../../src/orders/chaser');
const fillHandler = require('../../src/orders/fill-handler');
const inactiveClassifier = require('../../src/orders/inactive-classifier');
const replaceTracker = require('../../src/orders/replace-tracker');
const commission = require('../../src/orders/commission');
const tif = require('../../src/orders/tif');
const intentTranslator = require('../../src/orders/intent-translator');

let passCount = 0;
let failCount = 0;

function assert(condition, message) {
  if (condition) {
    passCount++;
    console.log(`  [PASS] ${message}`);
  } else {
    failCount++;
    console.log(`  [FAIL] ${message}`);
  }
}

function assertEqual(actual, expected, message) {
  if (actual === expected) {
    passCount++;
    console.log(`  [PASS] ${message}`);
  } else {
    failCount++;
    console.log(`  [FAIL] ${message} - expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

// Test setup
let testDbPath;

function setup() {
  testDbPath = path.join(os.tmpdir(), `midas-test-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
  db.initDb({ path: testDbPath });
  const migrationsDir = path.join(__dirname, '../../migrations');
  migrations.migrateUp(migrationsDir);
  clock.resetToLive();

  // Insert test instances
  db.run(`
    INSERT INTO strategy_instances (account_id, id, strategy_name, symbols, timeframes, category, params, enabled, created_at)
    VALUES ('paper', ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['instance-1', 'test-strategy', '["AAPL"]', '["1m"]', 'dayTrade', '{}', 1, clock.now()]);

  // Add order_modifications table if not exists
  db.run(`
    CREATE TABLE IF NOT EXISTS order_modifications (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      requested_limit_cents INTEGER,
      requested_quantity INTEGER,
      reason TEXT,
      requested_at INTEGER NOT NULL,
      timeout_at INTEGER NOT NULL,
      confirmed_at INTEGER,
      confirmed_limit_cents INTEGER,
      confirmed_quantity INTEGER,
      values_match INTEGER,
      superseded_at INTEGER,
      superseded_by TEXT,
      timed_out_at INTEGER
    )
  `);

  // Reset modules
  stateMachine.reset();
  chaser.reset();
  fillHandler.reset();
  inactiveClassifier.reset();
  replaceTracker.reset();
  commission.reset();
  tif.reset();
  intentTranslator.reset();
}

function teardown() {
  db.closeDb();
  if (fs.existsSync(testDbPath)) fs.unlinkSync(testDbPath);
  const walPath = testDbPath + '-wal';
  const shmPath = testDbPath + '-shm';
  if (fs.existsSync(walPath)) fs.unlinkSync(walPath);
  if (fs.existsSync(shmPath)) fs.unlinkSync(shmPath);
}

console.log('\n=== Phase 13 - Order Manager Tests ===\n');

// ============================================
// STATE MACHINE TESTS
// ============================================

console.log('=== State Machine Tests ===\n');

console.log('Test 1: Terminal states are terminal');
setup();
try {
  const now = clock.now();

  // Create a filled order
  db.run(`
    INSERT INTO orders (account_id, id, client_order_id, instance_id, symbol, con_id, action, quantity, order_type, tif, status, last_updated)
    VALUES ('paper', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['order-1', 'order-1', 'instance-1', 'AAPL', 123, 'BUY', 100, 'LMT', 'DAY', 'filled', now]);

  // Attempt transition out of filled
  const result = stateMachine.transition('order-1', stateMachine.STATES.WORKING);

  assertEqual(result.success, false, 'Transition from terminal fails');
  assertEqual(result.reason, 'terminal_state', 'Reason is terminal_state');

  // Check alert was raised
  const alerts = db.query(`SELECT * FROM outbox WHERE alert_key LIKE 'terminal_violation%'`);
  assert(alerts.length > 0, 'Alert raised for terminal violation');
} finally {
  teardown();
}

console.log('\nTest 2: Duplicate status is idempotent');
setup();
try {
  const now = clock.now();

  db.run(`
    INSERT INTO orders (account_id, id, client_order_id, instance_id, symbol, con_id, action, quantity, order_type, tif, status, last_updated)
    VALUES ('paper', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['order-2', 'order-2', 'instance-1', 'AAPL', 123, 'BUY', 100, 'LMT', 'DAY', 'submitted', now]);

  // Transition to same state
  const result = stateMachine.transition('order-2', stateMachine.STATES.SUBMITTED);

  assertEqual(result.success, true, 'Same-state transition succeeds');
  assertEqual(result.idempotent, true, 'Marked as idempotent');
} finally {
  teardown();
}

console.log('\nTest 3: Legal transition table is data');
setup();
try {
  // Verify LEGAL_TRANSITIONS is an object (data), not functions
  assert(typeof stateMachine.LEGAL_TRANSITIONS === 'object', 'LEGAL_TRANSITIONS is an object');

  // Verify all states have entries
  for (const state of Object.values(stateMachine.STATES)) {
    assert(state in stateMachine.LEGAL_TRANSITIONS, `${state} has transition entry`);
  }

  // Verify terminal states have empty arrays
  for (const terminal of stateMachine.TERMINAL_STATES) {
    assertEqual(
      stateMachine.LEGAL_TRANSITIONS[terminal].length,
      0,
      `Terminal ${terminal} has no outbound transitions`
    );
  }
} finally {
  teardown();
}

// ============================================
// CHASE LOGIC TESTS
// ============================================

console.log('\n=== Chase Logic Tests ===\n');

console.log('Test 4: Slippage cap exceeded means cancel and abandon');
setup();
try {
  const now = clock.now();

  // Create an order with low decision price
  db.run(`
    INSERT INTO orders (account_id, id, client_order_id, instance_id, symbol, con_id, action, quantity, order_type, tif, status, limit_price_cents, decision_price_cents, last_updated)
    VALUES ('paper', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['order-chase', 'order-chase', 'instance-1', 'AAPL', 123, 'BUY', 100, 'LMT', 'DAY', 'submitted', 15000, 15000, now - 10000]);

  // Configure tight slippage cap (both absolute and percent)
  chaser.configure({
    maxSlippageCents: 10,      // 10 cents max
    maxSlippagePercent: 0.0001, // 0.01% = 1.5 cents max, so absolute wins
    chaseIntervalMs: 1000
  });

  // Try to chase to a price far above cap
  const result = chaser.initiateChase('order-chase', 15100); // 100 cents above = way over cap

  assertEqual(result.action, 'abandon', 'Action is abandon');
  assert(result.reason && result.reason.includes('slippage_cap'), 'Reason includes slippage_cap');

  // Check abandon event logged
  const events = db.query(`SELECT * FROM events WHERE type = 'order_abandoned'`);
  assert(events.length > 0, 'Abandon event logged');
} finally {
  teardown();
}

console.log('\nTest 5: Chase produces exactly one reprice');
setup();
try {
  const now = clock.now();

  db.run(`
    INSERT INTO orders (account_id, id, client_order_id, instance_id, symbol, con_id, action, quantity, order_type, tif, status, limit_price_cents, decision_price_cents, last_updated)
    VALUES ('paper', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['order-reprice', 'order-reprice', 'instance-1', 'AAPL', 123, 'BUY', 100, 'LMT', 'DAY', 'submitted', 15000, 15000, now - 10000]);

  chaser.configure({
    maxSlippageCents: 100,  // 100 cents cap
    chaseIntervalMs: 1000
  });

  // Chase within cap
  const result = chaser.initiateChase('order-reprice', 15050); // 50 cents up

  assertEqual(result.action, 'reprice', 'Action is reprice');
  assert(result.newPrice > 15000, 'New price increased');
  assert(result.newPrice <= 15100, 'New price within cap');
  assertEqual(result.chaseCount, 1, 'Chase count is 1');

  // Check chase event logged
  const events = db.query(`SELECT * FROM events WHERE type = 'chase_initiated'`);
  assert(events.length === 1, 'Exactly one chase event');
} finally {
  teardown();
}

// ============================================
// FILL HANDLER TESTS
// ============================================

console.log('\n=== Fill Handler Tests ===\n');

console.log('Test 6: Partial fills tracked correctly');
setup();
try {
  const now = clock.now();

  // Create an order
  db.run(`
    INSERT INTO orders (account_id, id, client_order_id, instance_id, symbol, con_id, action, quantity, order_type, tif, status, last_updated)
    VALUES ('paper', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['order-partial', 'order-partial', 'instance-1', 'AAPL', 123, 'BUY', 100, 'LMT', 'DAY', 'submitted', now]);

  // First partial fill
  const result1 = fillHandler.handleExecution({
    clientOrderId: 'order-partial',
    execId: 'exec-1',
    shares: 30,
    price: 150.50,
    side: 'BOT'
  });

  assertEqual(result1.totalFilled, 30, 'First partial: 30 shares');
  assertEqual(result1.isFullyFilled, false, 'Not fully filled');

  // Second partial fill
  const result2 = fillHandler.handleExecution({
    clientOrderId: 'order-partial',
    execId: 'exec-2',
    shares: 70,
    price: 150.60,
    side: 'BOT'
  });

  assertEqual(result2.totalFilled, 100, 'Second partial: 100 total shares');
  assertEqual(result2.isFullyFilled, true, 'Now fully filled');

  // Check state transition
  const order = db.queryOne(`SELECT * FROM orders WHERE client_order_id = 'order-partial'`);
  assertEqual(order.status, 'filled', 'Order status is filled');
} finally {
  teardown();
}

console.log('\nTest 7: Execution deduplication by execId');
setup();
try {
  const now = clock.now();

  db.run(`
    INSERT INTO orders (account_id, id, client_order_id, instance_id, symbol, con_id, action, quantity, order_type, tif, status, last_updated)
    VALUES ('paper', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['order-dedup', 'order-dedup', 'instance-1', 'AAPL', 123, 'BUY', 100, 'LMT', 'DAY', 'submitted', now]);

  // First execution
  fillHandler.handleExecution({
    clientOrderId: 'order-dedup',
    execId: 'exec-dup',
    shares: 50,
    price: 150.00,
    side: 'BOT'
  });

  // Duplicate execution (same execId)
  const result = fillHandler.handleExecution({
    clientOrderId: 'order-dedup',
    execId: 'exec-dup',
    shares: 50,
    price: 150.00,
    side: 'BOT'
  });

  assertEqual(result.duplicate, true, 'Duplicate detected');

  // Check only one fill recorded
  const fills = db.query(`SELECT * FROM fills WHERE order_id = 'order-dedup'`);
  assertEqual(fills.length, 1, 'Only one fill recorded');
} finally {
  teardown();
}

// ============================================
// INACTIVE CLASSIFIER TESTS
// ============================================

console.log('\n=== Inactive Classifier Tests ===\n');

console.log('Test 8: Inactive with locate is temporary');
setup();
try {
  const result = inactiveClassifier.classify({
    clientOrderId: 'order-locate',
    status: 'Inactive',
    whyHeld: 'locate'
  });

  assertEqual(result.classification, inactiveClassifier.CLASSIFICATION.TEMPORARILY_INACTIVE, 'Classified as temporary');
  assertEqual(result.isLocate, true, 'Locate flag set');
  assertEqual(result.action, 'wait', 'Action is wait');
} finally {
  teardown();
}

console.log('\nTest 9: Unclassifiable raises alert');
setup();
try {
  const result = inactiveClassifier.classify({
    clientOrderId: 'order-mystery',
    status: 'Inactive'
    // No whyHeld, no errorCode, no message
  });

  assertEqual(result.classification, inactiveClassifier.CLASSIFICATION.UNCLASSIFIABLE, 'Marked unclassifiable');

  // Check alert raised
  const alerts = db.query(`SELECT * FROM outbox WHERE alert_key LIKE 'unclassifiable_inactive%'`);
  assert(alerts.length > 0, 'Alert raised');
} finally {
  teardown();
}

// ============================================
// REPLACE TRACKER TESTS
// ============================================

console.log('\n=== Replace Tracker Tests ===\n');

console.log('Test 10: Second modification refused while one pending');
setup();
try {
  const now = clock.now();

  db.run(`
    INSERT INTO orders (account_id, id, client_order_id, instance_id, symbol, con_id, action, quantity, order_type, tif, status, limit_price_cents, last_updated)
    VALUES ('paper', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['order-mod', 'order-mod', 'instance-1', 'AAPL', 123, 'BUY', 100, 'LMT', 'DAY', 'submitted', 15000, now]);

  // First modification
  const result1 = replaceTracker.requestModification({
    clientOrderId: 'order-mod',
    newLimitPriceCents: 15100,
    reason: 'chase'
  });

  assertEqual(result1.success, true, 'First modification accepted');

  // Second modification while first pending
  const result2 = replaceTracker.requestModification({
    clientOrderId: 'order-mod',
    newLimitPriceCents: 15200,
    reason: 'chase_again'
  });

  assertEqual(result2.success, false, 'Second modification refused');
  assertEqual(result2.reason, 'modification_in_flight', 'Reason is modification_in_flight');

  // Check refused event logged
  const events = db.query(`SELECT * FROM events WHERE type = 'modification_refused'`);
  assert(events.length > 0, 'Refused event logged');
} finally {
  teardown();
}

console.log('\nTest 11: Fill during modification reconciled correctly');
setup();
try {
  const now = clock.now();

  db.run(`
    INSERT INTO orders (account_id, id, client_order_id, instance_id, symbol, con_id, action, quantity, order_type, tif, status, limit_price_cents, last_updated)
    VALUES ('paper', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['order-fill-mod', 'order-fill-mod', 'instance-1', 'AAPL', 123, 'BUY', 100, 'LMT', 'DAY', 'submitted', 15000, now]);

  // Request modification
  const modResult = replaceTracker.requestModification({
    clientOrderId: 'order-fill-mod',
    newLimitPriceCents: 15100,
    reason: 'chase'
  });

  // Fill arrives before modification confirmed
  const result = replaceTracker.reconcileFillDuringModification('order-fill-mod', {
    shares: 100,
    price: 150.00
  });

  assertEqual(result.reconciled, true, 'Fill reconciled');
  assert(result.modificationSuperseded, 'Modification superseded');

  // Check no pending modification
  const pending = replaceTracker.getInFlightModification('order-fill-mod');
  assertEqual(pending, null, 'No pending modification after fill');
} finally {
  teardown();
}

// ============================================
// COMMISSION TESTS
// ============================================

console.log('\n=== Commission Tests ===\n');

console.log('Test 12: P&L provisional until commission lands');
setup();
try {
  const now = clock.now();

  // Create order and fill
  db.run(`
    INSERT INTO orders (account_id, id, client_order_id, instance_id, symbol, con_id, action, quantity, order_type, tif, status, last_updated)
    VALUES ('paper', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['order-pnl', 'order-pnl', 'instance-1', 'AAPL', 123, 'BUY', 100, 'LMT', 'DAY', 'filled', now]);

  db.run(`
    INSERT INTO fills (account_id, order_id, execution_id, quantity, price_cents, commission_cents, pnl_cents_provisional, filled_at)
    VALUES ('paper', ?, ?, ?, ?, ?, ?, ?)
  `, ['order-pnl', 'exec-pnl', 100, 15000, null, 1, now]); // commission null, provisional = 1

  // Check provisional
  const provisional = commission.getProvisionalFills();
  assert(provisional.length > 0, 'Fill is provisional');

  // Commission arrives
  const result = commission.handleCommissionReport({
    execId: 'exec-pnl',
    commission: 1.50,
    realizedPnL: 250.00
  });

  assertEqual(result.success, true, 'Commission handled');

  // Check no longer provisional
  const provisionalAfter = commission.getProvisionalFills();
  assertEqual(provisionalAfter.length, 0, 'Fill no longer provisional');
} finally {
  teardown();
}

// ============================================
// TIF TESTS
// ============================================

console.log('\n=== TIF Tests ===\n');

console.log('Test 13: Protective orders require GTC');
setup();
try {
  const result = tif.validateTimeInForce({
    orderType: 'STP',
    isProtective: true,
    tif: 'DAY'
  });

  assertEqual(result.valid, false, 'DAY on protective invalid');
  assertEqual(result.severity, 'error', 'Severity is error');

  const result2 = tif.validateTimeInForce({
    orderType: 'STP',
    isProtective: true,
    tif: 'GTC'
  });

  assertEqual(result2.valid, true, 'GTC on protective valid');
} finally {
  teardown();
}

console.log('\nTest 14: determineTimeInForce returns GTC for protective');
setup();
try {
  const tifValue = tif.determineTimeInForce({
    orderType: 'STP',
    isProtective: true
  });

  assertEqual(tifValue, 'GTC', 'TIF is GTC for stop');

  const tifValue2 = tif.determineTimeInForce({
    orderType: 'LMT',
    parentId: 'some-parent'  // Child of bracket
  });

  assertEqual(tifValue2, 'GTC', 'TIF is GTC for bracket child');
} finally {
  teardown();
}

// ============================================
// INTENT TRANSLATOR TESTS
// ============================================

console.log('\n=== Intent Translator Tests ===\n');

console.log('Test 15: Flip through zero closes first (reverse leg comes on a later evaluation)');
setup();
try {
  const result = intentTranslator.translate({}, {
    currentShares: 100,   // Long 100
    targetShares: -50,    // Short 50
    deltaShares: -150
  });

  // Since 2026-12-21 a flip is executed as close-to-flat now, open the new
  // side once flat: sending both legs together let the reverse leg fill
  // while the old bracket was still working.
  assertEqual(result.isFlip, true, 'Identified as flip');
  assertEqual(result.orders.length, 1, 'Only the close leg now');
  assertEqual(result.flipTargetPosition, -50, 'Remembers the flip target');

  const closeOrder = result.orders[0];
  assertEqual(closeOrder.action, 'SELL', 'Close order is SELL');
  assertEqual(closeOrder.quantity, 100, 'Close 100 shares');
  assertEqual(closeOrder.isExit, true, 'Close is exit');

  // translateFlip() still describes the full two-leg plan
  const plan = intentTranslator.translate({}, { currentShares: 0, targetShares: -50, deltaShares: -50 });
  assertEqual(plan.isEntry, true, 'Short from flat is an entry (gets a bracket)');
  assertEqual(plan.orders[0].action, 'SELL', 'Short entry is SELL');
} finally {
  teardown();
}

console.log('\nTest 16: No-op delta produces no order');
setup();
try {
  const result = intentTranslator.translate({}, {
    currentShares: 100,
    targetShares: 100,
    deltaShares: 0
  });

  assertEqual(result.isNoOp, true, 'Identified as no-op');
  assertEqual(result.orders.length, 0, 'Zero orders');
} finally {
  teardown();
}

console.log('\nTest 17: isFlipThroughZero detects correct cases');
setup();
try {
  // Long to short
  assert(
    intentTranslator.isFlipThroughZero(100, -50),
    'Long to short is flip'
  );

  // Short to long
  assert(
    intentTranslator.isFlipThroughZero(-100, 50),
    'Short to long is flip'
  );

  // Long to flat - NOT a flip
  assert(
    !intentTranslator.isFlipThroughZero(100, 0),
    'Long to flat is NOT flip'
  );

  // Flat to long - NOT a flip
  assert(
    !intentTranslator.isFlipThroughZero(0, 100),
    'Flat to long is NOT flip'
  );

  // Long to more long - NOT a flip
  assert(
    !intentTranslator.isFlipThroughZero(100, 150),
    'Long to more long is NOT flip'
  );
} finally {
  teardown();
}

// ============================================
// SUMMARY
// ============================================

console.log('\n=== Summary ===');
console.log(`Passed: ${passCount}`);
console.log(`Failed: ${failCount}`);

if (failCount > 0) {
  process.exit(1);
}
