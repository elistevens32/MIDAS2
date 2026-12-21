'use strict';

/**
 * Phase 12 - Risk Gate Tests
 *
 * THE CRITICAL TEST: Two instances, each individually within
 * max_concurrent_positions, jointly exceeding it. The second
 * must be rejected.
 *
 * This test FAILS without the exposure ledger.
 */

const path = require('path');
const fs = require('fs');
const os = require('os');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const migrations = require('../../src/core/migrations');

const riskGate = require('../../src/risk/gate');
const exposureLedger = require('../../src/risk/exposure-ledger');
const limits = require('../../src/risk/limits');
const fillBarrier = require('../../src/pipeline/fill-barrier');
const governor = require('../../src/risk/governor');
const shortability = require('../../src/risk/shortability');
const overnight = require('../../src/risk/overnight');
const postTrade = require('../../src/risk/post-trade');
const positionSizer = require('../../src/risk/position-sizer');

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

  db.run(`
    INSERT INTO strategy_instances (account_id, id, strategy_name, symbols, timeframes, category, params, enabled, created_at)
    VALUES ('paper', ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['instance-2', 'test-strategy', '["MSFT"]', '["1m"]', 'dayTrade', '{}', 1, clock.now()]);

  db.run(`
    INSERT INTO strategy_instances (account_id, id, strategy_name, symbols, timeframes, category, params, enabled, created_at)
    VALUES ('paper', ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['existing-instance', 'test-strategy', '["SPY"]', '["1m"]', 'dayTrade', '{}', 1, clock.now()]);

  // Additional instances for other tests
  for (const id of ['inst-1', 'inst-2', 'inst-3', 'inst-4', 'instance-4']) {
    db.run(`
      INSERT INTO strategy_instances (account_id, id, strategy_name, symbols, timeframes, category, params, enabled, created_at)
      VALUES ('paper', ?, ?, ?, ?, ?, ?, ?, ?)
    `, [id, 'test-strategy', '["TEST"]', '["1m"]', 'dayTrade', '{}', 1, clock.now()]);
  }

  // Configure limits for testing
  limits.configure({
    maxConcurrentPositions: 2, // Low limit for testing
    maxGrossExposureCents: 100000000
  });

  // Configure position sizer
  positionSizer.configure({
    fixedEquityCents: 10000000, // $100k
    maxPositionPercent: 0.10
  });
}

function teardown() {
  riskGate.reset();
  exposureLedger.reset();
  limits.reset();
  fillBarrier.reset();
  governor.reset();
  shortability.reset();
  overnight.reset();
  positionSizer.reset();

  db.closeDb();
  if (fs.existsSync(testDbPath)) fs.unlinkSync(testDbPath);
  const walPath = testDbPath + '-wal';
  const shmPath = testDbPath + '-shm';
  if (fs.existsSync(walPath)) fs.unlinkSync(walPath);
  if (fs.existsSync(shmPath)) fs.unlinkSync(shmPath);
}

console.log('\n=== Phase 12 - Risk Gate Tests ===\n');

// ============================================
// THE CRITICAL TEST
// ============================================

console.log('=== THE CRITICAL TEST ===\n');

console.log('Test 1: Two instances jointly exceeding max_concurrent_positions');
console.log('        (This test FAILS without the exposure ledger)');
setup();
try {
  // Set limit to 2 positions max
  limits.configure({ maxConcurrentPositions: 2 });

  // Create one existing position
  db.run(`
    INSERT INTO positions (account_id, instance_id, symbol, con_id, quantity, avg_entry_cents, opened_at)
    VALUES ('paper', ?, ?, ?, ?, ?, ?)
  `, ['existing-instance', 'SPY', 123, 100, 45000, clock.now()]);

  // Now we have 1 filled position, limit is 2
  // Instance A and Instance B both want to enter
  // Without the ledger, both would pass the check
  // With the ledger, only the first should pass

  const contextA = {
    instanceId: 'instance-1',
    symbol: 'AAPL',
    position: { quantity: 0 },
    bars: { m1: [{ open_time: clock.now() - 30000, close_cents: 15000 }] },
    session: { phase: 'regular' }
  };

  const contextB = {
    instanceId: 'instance-2',
    symbol: 'MSFT',
    position: { quantity: 0 },
    bars: { m1: [{ open_time: clock.now() - 30000, close_cents: 30000 }] },
    session: { phase: 'regular' }
  };

  const signalA = { normalizedTarget: 1.0 };
  const signalB = { normalizedTarget: 1.0 };

  // Instance A passes the gate
  const resultA = riskGate.check(contextA, signalA);
  assert(resultA.passed, 'Instance A passes (within limit)');

  // Instance A reserves exposure BEFORE order submission
  if (resultA.passed) {
    exposureLedger.reserve({ accountId: 'paper',
      instanceId: 'instance-1',
      symbol: 'AAPL',
      signedQuantity: 100,
      notionalCents: 1500000,
      clientOrderId: 'order-a-123'
    });
  }

  // Instance B now evaluates
  // With exposure ledger: should see 1 filled + 1 reserved = 2, limit is 2
  // Without exposure ledger: would see only 1 filled, would pass
  const resultB = riskGate.check(contextB, signalB);

  assertEqual(resultB.passed, false, 'Instance B REJECTED (filled + reserved = limit)');

  if (!resultB.passed) {
    assert(
      resultB.blockReason.includes('concurrent') ||
      resultB.checks.some(c => c.name === 'max_concurrent_positions' && !c.passed),
      'Rejection is due to max_concurrent_positions'
    );

    // Check that the rejection includes both filled and reserved counts
    const concurrentCheck = resultB.checks.find(c => c.name === 'max_concurrent_positions');
    if (concurrentCheck) {
      assertEqual(concurrentCheck.filledPositions, 1, 'Reports 1 filled position');
      assertEqual(concurrentCheck.reservedPositions, 1, 'Reports 1 reserved position');
    }
  }

  console.log('\n  NOTE: If this test passed on first run, the exposure ledger is working.');
  console.log('        Without the ledger, Instance B would also pass, breaching the limit.\n');

} finally {
  teardown();
}

// ============================================
// Exposure Ledger Tests
// ============================================

console.log('=== Exposure Ledger Tests ===\n');

console.log('Test 2: Reserve and release exposure');
setup();
try {
  const reservationId = exposureLedger.reserve({ accountId: 'paper',
    instanceId: 'instance-1',
    symbol: 'AAPL',
    signedQuantity: 100,
    notionalCents: 1500000,
    clientOrderId: 'order-123'
  });

  assert(reservationId.startsWith('res-'), 'Reservation ID generated');

  const active = exposureLedger.getActiveReservations();
  assertEqual(active.count, 1, 'One active reservation');
  assertEqual(active.totalNotionalCents, 1500000, 'Correct notional');

  // Release on fill
  const released = exposureLedger.release(reservationId, 'filled');
  assertEqual(released, true, 'Released successfully');

  const afterRelease = exposureLedger.getActiveReservations();
  assertEqual(afterRelease.count, 0, 'No active reservations after release');
} finally {
  teardown();
}

console.log('\nTest 3: Partial fill converts reservation proportionally');
setup();
try {
  const reservationId = exposureLedger.reserve({ accountId: 'paper',
    instanceId: 'instance-1',
    symbol: 'AAPL',
    signedQuantity: 100,
    notionalCents: 1500000,
    clientOrderId: 'order-123'
  });

  // 40 shares filled
  exposureLedger.partialFill(reservationId, 40);

  const reservation = exposureLedger.getReservation(reservationId);
  assertEqual(reservation.quantity, 60, 'Remaining quantity is 60');

  // Verify proportional notional reduction
  assert(reservation.notional_cents < 1500000, 'Notional reduced proportionally');

  // Full fill releases
  exposureLedger.partialFill(reservationId, 60);
  const afterFull = exposureLedger.getReservation(reservationId);
  assert(afterFull.released_at !== null, 'Released after full fill');
} finally {
  teardown();
}

console.log('\nTest 4: Limits evaluate against filled PLUS reserved');
setup();
try {
  limits.configure({ maxConcurrentPositions: 3 });

  // Create 2 filled positions
  db.run(`INSERT INTO positions (account_id, instance_id, symbol, con_id, quantity, avg_entry_cents, opened_at)
          VALUES ('paper', ?, ?, ?, ?, ?, ?)`, ['inst-1', 'SPY', 1, 100, 45000, clock.now()]);
  db.run(`INSERT INTO positions (account_id, instance_id, symbol, con_id, quantity, avg_entry_cents, opened_at)
          VALUES ('paper', ?, ?, ?, ?, ?, ?)`, ['inst-2', 'QQQ', 2, 100, 35000, clock.now()]);

  // Add 1 reservation
  exposureLedger.reserve({ accountId: 'paper',
    instanceId: 'inst-3',
    symbol: 'IWM',
    signedQuantity: 100,
    notionalCents: 2000000,
    clientOrderId: 'order-3'
  });

  // Now: 2 filled + 1 reserved = 3, at limit
  const portfolioState = limits.getPortfolioState();
  const reservedCount = exposureLedger.getActiveCount();

  assertEqual(portfolioState.openPositions, 2, '2 filled positions');
  assertEqual(reservedCount, 1, '1 reserved position');
  assertEqual(portfolioState.openPositions + reservedCount, 3, 'Total = 3 (at limit)');

  // Try to add another - should fail
  const context = {
    instanceId: 'instance-4',
    symbol: 'AAPL',
    position: { quantity: 0 },
    bars: { m1: [{ open_time: clock.now() - 30000, close_cents: 15000 }] },
    session: { phase: 'regular' }
  };

  const result = riskGate.check(context, { normalizedTarget: 1.0 });
  assertEqual(result.passed, false, 'New entry rejected at limit');
} finally {
  teardown();
}

console.log('\nTest 5: Reservation releases on fill, rejection, cancellation, abandonment');
setup();
try {
  const reasons = ['filled', 'rejected', 'cancelled', 'abandoned'];

  for (const reason of reasons) {
    const resId = exposureLedger.reserve({ accountId: 'paper',
      instanceId: 'instance-1',
      symbol: 'TEST',
      signedQuantity: 10,
      notionalCents: 100000,
      clientOrderId: `order-${reason}`
    });

    exposureLedger.release(resId, reason);
    const res = exposureLedger.getReservation(resId);
    assertEqual(res.release_reason, reason, `Release reason recorded: ${reason}`);
  }
} finally {
  teardown();
}

// ============================================
// Fill Barrier Tests
// ============================================

console.log('\n=== Fill Barrier Tests ===\n');

console.log('Test 6: Fills queued during evaluation');
setup();
try {
  const positions = { AAPL: { quantity: 100 }, MSFT: { quantity: 50 } };

  // Open barrier
  fillBarrier.open(positions);
  assert(fillBarrier.isOpen(), 'Barrier is open');

  // Snapshot should be frozen
  const snapshot = fillBarrier.getSnapshot();
  assertEqual(snapshot.AAPL.quantity, 100, 'Snapshot has correct AAPL');
  assertEqual(snapshot.MSFT.quantity, 50, 'Snapshot has correct MSFT');

  // Queue a fill
  const result = fillBarrier.enqueueFill({ orderId: 'ord-1', quantity: 10 });
  assertEqual(result.queued, true, 'Fill queued');
  assertEqual(fillBarrier.getQueueDepth(), 1, 'Queue depth is 1');

  // Close barrier
  const fills = fillBarrier.close();
  assertEqual(fills.length, 1, 'One fill returned');
  assertEqual(fillBarrier.isOpen(), false, 'Barrier is closed');
} finally {
  teardown();
}

console.log('\nTest 7: Protective stop fills apply IMMEDIATELY');
setup();
try {
  const positions = { AAPL: { quantity: 100 } };
  fillBarrier.open(positions);

  // Protective stop fill - should NOT be queued
  const result = fillBarrier.enqueueFill(
    { orderId: 'stop-1', quantity: 100 },
    true // isProtectiveStop
  );

  assertEqual(result.queued, false, 'Protective stop not queued');
  assertEqual(result.applyNow, true, 'Protective stop applies immediately');
  assertEqual(result.reason, 'protective_stop', 'Reason is protective_stop');
  assertEqual(fillBarrier.getQueueDepth(), 0, 'Queue still empty');

  fillBarrier.close();
} finally {
  teardown();
}

console.log('\nTest 8: Every instance in tick sees same position state');
setup();
try {
  const initialPositions = { AAPL: { quantity: 100 } };
  fillBarrier.open(initialPositions);

  // Simulate multiple instances reading during evaluation
  const snapshot1 = fillBarrier.getSnapshot();
  const snapshot2 = fillBarrier.getSnapshot();
  const snapshot3 = fillBarrier.getSnapshot();

  // All should see the same state
  assertEqual(snapshot1.AAPL.quantity, 100, 'Instance 1 sees 100');
  assertEqual(snapshot2.AAPL.quantity, 100, 'Instance 2 sees 100');
  assertEqual(snapshot3.AAPL.quantity, 100, 'Instance 3 sees 100');

  // Queue a fill mid-evaluation
  fillBarrier.enqueueFill({ orderId: 'fill-1', quantity: 50 });

  // Snapshot should STILL be the same
  const snapshot4 = fillBarrier.getSnapshot();
  assertEqual(snapshot4.AAPL.quantity, 100, 'Instance 4 still sees 100 (fill queued)');

  fillBarrier.close();
} finally {
  teardown();
}

// ============================================
// Gate Token Tests
// ============================================

console.log('\n=== Structural Bypass Test ===\n');

console.log('Test 9: Gate pass token required for orders');
setup();
try {
  const context = {
    instanceId: 'instance-1',
    symbol: 'AAPL',
    position: { quantity: 0 },
    bars: { m1: [{ open_time: clock.now() - 30000, close_cents: 15000 }] },
    session: { phase: 'regular' }
  };

  const result = riskGate.check(context, { normalizedTarget: 1.0 });

  if (result.passed) {
    assert(result.gatePassToken !== undefined, 'Gate pass token provided on approval');
    assert(riskGate.validateGatePass(result.gatePassToken), 'Token is valid');
  }

  // Invalid tokens should fail
  assertEqual(riskGate.validateGatePass(null), false, 'Null token invalid');
  assertEqual(riskGate.validateGatePass(''), false, 'Empty token invalid');
  assertEqual(riskGate.validateGatePass('fake-token'), false, 'Fake token invalid');
} finally {
  teardown();
}

// ============================================
// Risk Gate Check Order Tests
// ============================================

console.log('\n=== Risk Gate Check Order Tests ===\n');

console.log('Test 10: Exits are NEVER blocked');
setup();
try {
  // Set up conditions that would block an entry
  limits.configure({ maxConcurrentPositions: 0 }); // No entries allowed

  const context = {
    instanceId: 'instance-1',
    symbol: 'AAPL',
    position: { quantity: 100 }, // Has position
    bars: { m1: [{ open_time: clock.now() - 30000, close_cents: 15000 }] },
    session: { phase: 'regular' }
  };

  // Exit signal (reduce position)
  const exitResult = riskGate.check(context, { normalizedTarget: 0.0 });
  assertEqual(exitResult.passed, true, 'Exit passes despite restrictions');
  assertEqual(exitResult.isExit, true, 'Identified as exit');
  assert(exitResult.gatePassToken !== undefined, 'Exit gets gate pass');

  // Entry signal should fail
  const contextFlat = { ...context, position: { quantity: 0 } };
  const entryResult = riskGate.check(contextFlat, { normalizedTarget: 1.0 });
  assertEqual(entryResult.passed, false, 'Entry blocked');
} finally {
  teardown();
}

console.log('\nTest 11: Rejections record check name and values');
setup();
try {
  limits.configure({ maxConcurrentPositions: 0 }); // Block all

  const context = {
    instanceId: 'instance-1',
    symbol: 'AAPL',
    position: { quantity: 0 },
    bars: { m1: [{ open_time: clock.now() - 30000, close_cents: 15000 }] },
    session: { phase: 'regular' }
  };

  const result = riskGate.check(context, { normalizedTarget: 1.0 });

  assert(result.blockReason !== undefined, 'Block reason provided');
  assert(result.checks.length > 0, 'Checks array populated');

  const failedCheck = result.checks.find(c => !c.passed);
  assert(failedCheck !== undefined, 'Failed check identified');
  assert(failedCheck.name !== undefined, 'Check name recorded');

  // Check events table for logged rejection
  const event = db.queryOne(`
    SELECT * FROM events WHERE type = 'risk_gate_rejection' ORDER BY created_at DESC LIMIT 1
  `);
  assert(event !== null, 'Rejection logged to events');
} finally {
  teardown();
}

// ============================================
// Governor Tests
// ============================================

console.log('\n=== Governor Tests ===\n');

console.log('Test 12: Exits never governed');
setup();
try {
  // Fill up the governor window
  for (let i = 0; i < 20; i++) {
    governor.recordAction(governor.ACTION_TYPES.ENTRY, 'instance-1');
  }

  // Entry should be blocked
  const entryCheck = governor.check(governor.ACTION_TYPES.ENTRY, 'instance-1');
  assertEqual(entryCheck.allowed, false, 'Entry blocked by governor');

  // Exit should ALWAYS pass
  const exitCheck = governor.check(governor.ACTION_TYPES.EXIT, 'instance-1');
  assertEqual(exitCheck.allowed, true, 'Exit NEVER governed');
  assertEqual(exitCheck.reason, 'exits_never_governed', 'Reason confirms exits unrestricted');
} finally {
  teardown();
}

console.log('\nTest 13: Governor blocks rather than queues');
setup();
try {
  limits.configure({ entryRateLimit: 1, governorWindowMs: 60000 });

  // First action
  governor.recordAction(governor.ACTION_TYPES.ENTRY, 'instance-1');

  // Second should be blocked, not queued
  const result = governor.check(governor.ACTION_TYPES.ENTRY, 'instance-1');

  assertEqual(result.allowed, false, 'Second entry blocked');
  assertEqual(result.reason, 'rate_limit_exceeded', 'Reason is rate limit');

  // Check that an alert was raised
  const alert = db.queryOne(`
    SELECT * FROM outbox WHERE alert_key LIKE 'governor_breach%' ORDER BY created_at DESC LIMIT 1
  `);
  assert(alert !== null, 'Alert raised on breach');
} finally {
  teardown();
}

// ============================================
// Summary
// ============================================

console.log('\n=== Summary ===');
console.log(`Passed: ${passCount}`);
console.log(`Failed: ${failCount}`);

if (failCount > 0) {
  process.exit(1);
}
