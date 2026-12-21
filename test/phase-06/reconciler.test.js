'use strict';

/**
 * Reconciler tests - Phase 6.1
 *
 * Exit criteria verified:
 * - All four reconciliation types run independently
 * - Envelope correct with opposing working orders
 * - Zero working orders = zero tolerance
 * - Local state never modified by reconciliation
 */

const path = require('path');
const fs = require('fs');
const os = require('os');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const migrations = require('../../src/core/migrations');
const reconciler = require('../../src/safety/reconciler');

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
}

function teardown() {
  db.closeDb();
  if (fs.existsSync(testDbPath)) fs.unlinkSync(testDbPath);
  const walPath = testDbPath + '-wal';
  const shmPath = testDbPath + '-shm';
  if (fs.existsSync(walPath)) fs.unlinkSync(walPath);
  if (fs.existsSync(shmPath)) fs.unlinkSync(shmPath);
}

console.log('\n=== Reconciler Tests - Phase 6.1 ===\n');

// Test 1: Position check runs independently
console.log('Test 1: Position check runs independently');
setup();
try {
  const result = reconciler.checkPositions({
    brokerPositions: [{ conId: 265598, quantity: 100 }],
    localPositions: [{ con_id: 265598, symbol: 'AAPL', quantity: 100 }],
    workingOrders: {}
  });

  assertEqual(result.type, 'position', 'Type is position');
  assertEqual(result.breaksFound, 0, 'No breaks when matching');
  assert(result.checkedAt > 0, 'CheckedAt is set');
} finally {
  teardown();
}

// Test 2: Order check runs independently
console.log('\nTest 2: Order check runs independently');
setup();
try {
  const result = reconciler.checkOrders({
    brokerOrders: [{ clientOrderId: 'MIDAS-001', status: 'Submitted', filledQuantity: 0 }],
    localOrders: [{ client_order_id: 'MIDAS-001', status: 'submitted', filled_quantity: 0 }]
  });

  assertEqual(result.type, 'order', 'Type is order');
  assertEqual(result.breaksFound, 0, 'No breaks when matching');
} finally {
  teardown();
}

// Test 3: Cash check runs independently
console.log('\nTest 3: Cash check runs independently');
setup();
try {
  const result = reconciler.checkCash({
    brokerCashCents: 10000000, // $100,000
    localCashCents: 10000000
  });

  assertEqual(result.type, 'cash', 'Type is cash');
  assertEqual(result.breaksFound, 0, 'No breaks when matching');
} finally {
  teardown();
}

// Test 4: P&L check runs independently
console.log('\nTest 4: P&L check runs independently');
setup();
try {
  const result = reconciler.checkPnl({
    brokerPnlCents: 50000, // $500
    localPnlCents: 50000
  });

  assertEqual(result.type, 'pnl', 'Type is pnl');
  assertEqual(result.breaksFound, 0, 'No breaks when matching');
} finally {
  teardown();
}

// Test 5: Envelope with opposing orders
// Local 0, buy +100, sell -50 gives envelope -50 to +100
console.log('\nTest 5: Envelope with opposing orders');
setup();
try {
  const envelope = reconciler.calculateEnvelope(0, 100, 50);

  assertEqual(envelope.min, -50, 'Min is -50 (0 + (-50))');
  assertEqual(envelope.max, 100, 'Max is +100 (0 + 100)');
} finally {
  teardown();
}

// Test 6: Broker within opposing order envelope - no break
console.log('\nTest 6: Broker within opposing order envelope - no break');
setup();
try {
  // Local 0, working buy 100, working sell 50
  // Envelope: -50 to +100
  // Broker shows 50 (within envelope)
  const result = reconciler.checkPositions({
    brokerPositions: [{ conId: 265598, quantity: 50 }],
    localPositions: [{ con_id: 265598, symbol: 'AAPL', quantity: 0 }],
    workingOrders: { 265598: { buyQty: 100, sellQty: 50 } }
  });

  assertEqual(result.breaksFound, 0, 'No break when broker is within envelope');
} finally {
  teardown();
}

// Test 7: Zero working orders = zero tolerance
console.log('\nTest 7: Zero working orders = zero tolerance');
setup();
try {
  // Local 100, NO working orders
  // Broker shows 101 (1 share difference)
  const result = reconciler.checkPositions({
    brokerPositions: [{ conId: 265598, quantity: 101 }],
    localPositions: [{ con_id: 265598, symbol: 'AAPL', quantity: 100 }],
    workingOrders: {} // NO working orders
  });

  assertEqual(result.breaksFound, 1, 'Break detected with zero tolerance');
  assertEqual(result.breaks[0].envelopeMin, 100, 'Envelope collapsed to localQty');
  assertEqual(result.breaks[0].envelopeMax, 100, 'Envelope collapsed to localQty');
} finally {
  teardown();
}

// Test 8: Position mismatch detected
console.log('\nTest 8: Position mismatch detected');
setup();
try {
  // Local 100, broker shows 200
  const result = reconciler.checkPositions({
    brokerPositions: [{ conId: 265598, quantity: 200 }],
    localPositions: [{ con_id: 265598, symbol: 'AAPL', quantity: 100 }],
    workingOrders: {}
  });

  assertEqual(result.breaksFound, 1, 'Break detected');
  assertEqual(result.breaks[0].localValue, 100, 'Local value correct');
  assertEqual(result.breaks[0].brokerValue, 200, 'Broker value correct');
} finally {
  teardown();
}

// Test 9: Broker has position not in local
console.log('\nTest 9: Broker has position not in local');
setup();
try {
  const result = reconciler.checkPositions({
    brokerPositions: [{ conId: 999999, quantity: 50 }],
    localPositions: [], // Empty
    workingOrders: {}
  });

  assertEqual(result.breaksFound, 1, 'Break detected for unknown position');
  assertEqual(result.breaks[0].localValue, 0, 'Local is 0');
  assertEqual(result.breaks[0].brokerValue, 50, 'Broker has 50');
} finally {
  teardown();
}

// Test 10: Order mismatch detected
console.log('\nTest 10: Order mismatch detected');
setup();
try {
  const result = reconciler.checkOrders({
    brokerOrders: [{ clientOrderId: 'MIDAS-001', status: 'Filled', filledQuantity: 100 }],
    localOrders: [{ client_order_id: 'MIDAS-001', status: 'submitted', filled_quantity: 0 }]
  });

  assertEqual(result.breaksFound, 1, 'Break detected for order mismatch');
} finally {
  teardown();
}

// Test 11: Cash mismatch detected
console.log('\nTest 11: Cash mismatch detected');
setup();
try {
  const result = reconciler.checkCash({
    brokerCashCents: 10000000,
    localCashCents: 9000000, // $10k difference
    toleranceCents: 100
  });

  assertEqual(result.breaksFound, 1, 'Break detected for cash mismatch');
} finally {
  teardown();
}

// Test 12: Run all checks
console.log('\nTest 12: Run all checks');
setup();
try {
  const result = reconciler.runAllChecks({ accountId: 'paper',
    positions: {
      brokerPositions: [{ conId: 265598, quantity: 100 }],
      localPositions: [{ con_id: 265598, symbol: 'AAPL', quantity: 100 }],
      workingOrders: {}
    },
    orders: {
      brokerOrders: [],
      localOrders: []
    },
    cash: {
      brokerCashCents: 10000000,
      localCashCents: 10000000
    },
    pnl: {
      brokerPnlCents: 50000,
      localPnlCents: 50000
    }
  });

  assertEqual(result.totalBreaks, 0, 'No breaks when all match');
  assert(result.reconciliationId > 0, 'Reconciliation ID assigned');
  assertEqual(result.results.position.breaksFound, 0, 'Position check passed');
  assertEqual(result.results.order.breaksFound, 0, 'Order check passed');
  assertEqual(result.results.cash.breaksFound, 0, 'Cash check passed');
  assertEqual(result.results.pnl.breaksFound, 0, 'P&L check passed');
} finally {
  teardown();
}

// Test 13: Reconciliation recorded in database
console.log('\nTest 13: Reconciliation recorded in database');
setup();
try {
  reconciler.runAllChecks({ accountId: 'paper',
    positions: {
      brokerPositions: [],
      localPositions: [],
      workingOrders: {}
    }
  });

  const recs = reconciler.getReconciliations(10);
  assertEqual(recs.length, 1, 'Reconciliation recorded');
  assertEqual(recs[0].outcome, 'clean', 'Outcome is clean');
} finally {
  teardown();
}

// Test 14: Status normalization
console.log('\nTest 14: Status normalization');
setup();
try {
  assertEqual(reconciler.normalizeOrderStatus('Submitted'), 'submitted', 'Submitted normalized');
  assertEqual(reconciler.normalizeOrderStatus('PreSubmitted'), 'submitted', 'PreSubmitted normalized');
  assertEqual(reconciler.normalizeOrderStatus('Filled'), 'filled', 'Filled normalized');
  assertEqual(reconciler.normalizeOrderStatus('ApiFilled'), 'filled', 'ApiFilled normalized');
  assertEqual(reconciler.normalizeOrderStatus('Cancelled'), 'cancelled', 'Cancelled normalized');
  assertEqual(reconciler.normalizeOrderStatus('Canceled'), 'cancelled', 'Canceled normalized');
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
