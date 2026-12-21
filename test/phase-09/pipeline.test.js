'use strict';

/**
 * Pipeline Tests - Phase 9.1
 *
 * Tests the signal pipeline from signal to order submission.
 */

const path = require('path');
const fs = require('fs');
const os = require('os');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const migrations = require('../../src/core/migrations');

const signalPipeline = require('../../src/pipeline/signal-pipeline');
const contextBuilder = require('../../src/pipeline/context-builder');
const hardcodedSignal = require('./mock-signal'); // Mock replacement for Phase 10
const riskGate = require('../../src/risk/gate');
const positionSizer = require('../../src/risk/position-sizer');
const intentTranslator = require('../../src/orders/intent-translator');
const orderBuilder = require('../../src/orders/order-builder');

// Minimal order manager for testing
const orderManager = {
  submit: (orders, context) => ({
    submitted: true,
    clientOrderId: orders[0]?.clientOrderId || 'test-order',
    orders: orders.map(o => ({ clientOrderId: o.clientOrderId, status: 'enqueued' }))
  })
};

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
    console.log(`  [FAIL] ${message} - expected ${expected}, got ${actual}`);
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

  // Insert test strategy instance for foreign key constraint
  db.run(`
    INSERT INTO strategy_instances (account_id, id, strategy_name, symbols, timeframes, category, params, enabled, created_at)
    VALUES ('paper', ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['test-instance-1', 'hardcoded-test', 'AAPL', '1m', 'dayTrade', '{}', 1, clock.now()]);

  // Configure position sizer with fixed equity for testing
  positionSizer.configure({
    fixedEquityCents: 10000000, // $100,000
    defaultPriceCents: 10000    // $100 per share
  });
}

function teardown() {
  signalPipeline.reset();
  contextBuilder.reset();
  hardcodedSignal.reset();
  positionSizer.reset();
  orderBuilder.reset();

  db.closeDb();
  if (fs.existsSync(testDbPath)) fs.unlinkSync(testDbPath);
  const walPath = testDbPath + '-wal';
  const shmPath = testDbPath + '-shm';
  if (fs.existsSync(walPath)) fs.unlinkSync(walPath);
  if (fs.existsSync(shmPath)) fs.unlinkSync(shmPath);
}

console.log('\n=== Pipeline Tests - Phase 9.1 ===\n');

// Test 1: Pipeline initialization
console.log('Test 1: Pipeline initialization');
setup();
try {
  signalPipeline.init({
    instanceId: 'test-instance-1',
    contextBuilder,
    signalSource: hardcodedSignal,
    riskGate,
    positionSizer,
    intentTranslator,
    orderBuilder,
    orderManager
  });

  const status = signalPipeline.getStatus();
  assertEqual(status.initialized, true, 'Pipeline is initialized');
  assertEqual(status.instanceId, 'test-instance-1', 'Instance ID set');
  assertEqual(status.hasSignalSource, true, 'Signal source configured');
  assertEqual(status.hasRiskGate, true, 'Risk gate configured');
} finally {
  teardown();
}

// Test 2: Hardcoded signal emits normalized target
console.log('\nTest 2: Hardcoded signal emits normalized target');
setup();
try {
  // When flat, should emit +1.0
  const signal = hardcodedSignal.evaluate({
    position: { quantity: 0 }
  });

  assertEqual(signal.normalizedTarget, 1.0, 'Flat position emits +1.0 target');
  assert(signal.reason.includes('entering'), 'Reason mentions entering');
  assertEqual(signal.source, 'hardcoded-signal', 'Source identified');
} finally {
  teardown();
}

// Test 3: Signal for existing long position
console.log('\nTest 3: Signal for existing long position');
setup();
try {
  const signal = hardcodedSignal.evaluate({
    position: { quantity: 100 }
  });

  assertEqual(signal.normalizedTarget, 0.0, 'Long position emits 0.0 (exit)');
  assert(signal.reason.includes('exiting'), 'Reason mentions exiting');
} finally {
  teardown();
}

// Test 4: Risk gate blocks entries in reduce_only mode
console.log('\nTest 4: Risk gate blocks entries in reduce_only mode');
setup();
try {
  // Raise a cause to enter reduce_only mode
  const enforcer = require('../../src/triage/enforcer');
  // Triage enforcer API (raiseCause was removed in the TRIAGE_PLAN work).
  // database_error is a catalogued tier-2, global cause -> reduce_only.
  enforcer.raiseModeCause('database_error', { detail: 'Test' });

  const result = riskGate.check(
    { position: { quantity: 0 } },
    { normalizedTarget: 1.0 }
  );

  assertEqual(result.passed, false, 'Entry blocked in reduce_only');
  assert(result.blockReason.includes('reduce_only'), 'Block reason mentions mode');

  // Clean up
  enforcer.clearModeCause('database_error', { clearedBy: 'test', reason: 'Test cleanup' });
} finally {
  teardown();
}

// Test 5: Risk gate allows exits in reduce_only mode
console.log('\nTest 5: Risk gate allows exits in reduce_only mode');
setup();
try {
  const enforcer = require('../../src/triage/enforcer');
  // Triage enforcer API (raiseCause was removed in the TRIAGE_PLAN work).
  // database_error is a catalogued tier-2, global cause -> reduce_only.
  enforcer.raiseModeCause('database_error', { detail: 'Test' });

  // Exit signal from long position
  const result = riskGate.check(
    { position: { quantity: 100 } },
    { normalizedTarget: 0.0 }
  );

  assertEqual(result.passed, true, 'Exit allowed in reduce_only');
  assertEqual(result.isExit, true, 'Identified as exit');

  enforcer.clearModeCause('database_error', { clearedBy: 'test', reason: 'Test cleanup' });
} finally {
  teardown();
}

// Test 6: Position sizer uses real formula
console.log('\nTest 6: Position sizer uses real formula (not stub returning 1)');
setup();
try {
  positionSizer.configure({
    fixedEquityCents: 10000000, // $100,000
    maxPositionPercent: 0.10    // 10%
  });

  const result = positionSizer.calculate(
    { position: { quantity: 0 }, bars: { m1: [{ close_cents: 10000 }] } }, // $100 price
    { normalizedTarget: 1.0 }
  );

  // With $100k equity, 10% max, $100 stock: max = $10k / $100 = 100 shares
  // Full position (1.0) = 100 shares
  assertEqual(result.targetShares, 100, 'Real formula calculates 100 shares');
  assertEqual(result.deltaShares, 100, 'Delta is 100 (flat to long)');
  assert(result.sizing.equityCents === 10000000, 'Uses configured equity');
} finally {
  teardown();
}

// Test 7: Position sizer normalized target 0.5 = half position
console.log('\nTest 7: Normalized target 0.5 produces half size');
setup();
try {
  positionSizer.configure({
    fixedEquityCents: 10000000,
    maxPositionPercent: 0.10
  });

  const result = positionSizer.calculate(
    { position: { quantity: 0 }, bars: { m1: [{ close_cents: 10000 }] } },
    { normalizedTarget: 0.5 }
  );

  // 0.5 * 100 = 50 shares
  assertEqual(result.targetShares, 50, 'Half target produces 50 shares');
} finally {
  teardown();
}

// Test 8: Intent translator flat to long
console.log('\nTest 8: Intent translator flat to long');
setup();
try {
  const intent = intentTranslator.translate(
    { position: { quantity: 0 } },
    { currentShares: 0, targetShares: 100, deltaShares: 100 }
  );

  assertEqual(intent.action, 'BUY', 'Action is BUY');
  assertEqual(intent.quantity, 100, 'Quantity is 100');
  assertEqual(intent.isEntry, true, 'Identified as entry');
} finally {
  teardown();
}

// Test 9: Intent translator long to flat
console.log('\nTest 9: Intent translator long to flat');
setup();
try {
  const intent = intentTranslator.translate(
    { position: { quantity: 100 } },
    { currentShares: 100, targetShares: 0, deltaShares: -100 }
  );

  assertEqual(intent.action, 'SELL', 'Action is SELL');
  assertEqual(intent.quantity, 100, 'Quantity is 100');
  assertEqual(intent.isExit, true, 'Identified as exit');
} finally {
  teardown();
}

// Test 10: Order builder creates bracket
console.log('\nTest 10: Order builder creates bracket');
setup();
try {
  orderBuilder.configure({
    defaultStopDistanceCents: 200,  // $2
    defaultTargetDistanceCents: 400 // $4
  });

  const orders = orderBuilder.build(
    { symbol: 'AAPL', conId: 265598, bars: { m1: [{ close_cents: 10000 }] } },
    { action: 'BUY', quantity: 100, isEntry: true },
    { normalizedTarget: 1.0 }
  );

  assertEqual(orders.length, 3, 'Bracket has 3 orders');
  assertEqual(orders[0].action, 'BUY', 'Entry is BUY');
  assertEqual(orders[1].action, 'SELL', 'Stop is SELL');
  assertEqual(orders[2].action, 'SELL', 'Target is SELL');
  assertEqual(orders[1].orderType, 'STP', 'Stop order type is STP');
  assertEqual(orders[2].orderType, 'LMT', 'Target order type is LMT');
  // Stop below entry, target above entry
  assert(orders[1].stopPriceCents < orders[0].decisionPriceCents, 'Stop below entry');
  assert(orders[2].limitPriceCents > orders[0].decisionPriceCents, 'Target above entry');
} finally {
  teardown();
}

// Test 11: Full pipeline evaluation produces orders
console.log('\nTest 11: Full pipeline evaluation produces orders');
setup();
try {
  positionSizer.configure({
    fixedEquityCents: 10000000,
    maxPositionPercent: 0.10
  });

  // Insert bar data so data freshness check passes
  const barTimestamp = clock.now() - 60000; // 1 minute ago
  db.run(`
    INSERT INTO bars (symbol, con_id, timeframe, open_time, open_cents, high_cents, low_cents, close_cents, volume, source, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['AAPL', 265598, '1m', barTimestamp, 10000, 10100, 9950, 10050, 100000, 'live', clock.now()]);

  signalPipeline.init({
    instanceId: 'test-instance-1',
    contextBuilder,
    signalSource: hardcodedSignal,
    riskGate,
    positionSizer,
    intentTranslator,
    orderBuilder,
    orderManager
  });

  const result = signalPipeline.evaluate({
    symbol: 'AAPL',
    conId: 265598,
    barTimestamp: clock.now()
  });

  assertEqual(result.outcome, 'orders_submitted', 'Orders submitted');
  assert(result.clientOrderId !== undefined, 'Client order ID returned');
  assert(result.stages.signal.normalizedTarget === 1.0, 'Signal target is 1.0');
  assert(result.stages.riskGate.passed, 'Risk gate passed');
} finally {
  teardown();
}

// Summary
console.log('\n=== Summary ===');
console.log(`Passed: ${passCount}`);
console.log(`Failed: ${failCount}`);

if (failCount > 0) {
  process.exit(1);
}
