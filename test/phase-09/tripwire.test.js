'use strict';

/**
 * Tripwire Tests - Phase 9.7
 *
 * Tests the tripwire registry, watcher, and types.
 */

const path = require('path');
const fs = require('fs');
const os = require('os');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const migrations = require('../../src/core/migrations');

const registry = require('../../src/tripwire/registry');
const watcher = require('../../src/tripwire/watcher');
const stopType = require('../../src/tripwire/types/stop');
const targetType = require('../../src/tripwire/types/target');
const elapsedTimeType = require('../../src/tripwire/types/elapsed-time');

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

  // Insert test strategy instance
  db.run(`
    INSERT INTO strategy_instances (account_id, id, strategy_name, symbols, timeframes, category, params, enabled, created_at)
    VALUES ('paper', ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['test-instance-1', 'hardcoded-test', 'AAPL', '1m', 'dayTrade', '{}', 1, clock.now()]);
}

function teardown() {
  registry.reset();
  watcher.reset();
  db.closeDb();
  if (fs.existsSync(testDbPath)) fs.unlinkSync(testDbPath);
  const walPath = testDbPath + '-wal';
  const shmPath = testDbPath + '-shm';
  if (fs.existsSync(walPath)) fs.unlinkSync(walPath);
  if (fs.existsSync(shmPath)) fs.unlinkSync(shmPath);
}

console.log('\n=== Tripwire Tests - Phase 9.7 ===\n');

// Test 1: Stop type validation
console.log('Test 1: Stop type validation');
setup();
try {
  const valid = stopType.validate({ stopPriceCents: 9800, quantity: 100 });
  assertEqual(valid.valid, true, 'Valid stop params accepted');

  const invalid = stopType.validate({ stopPriceCents: -100, quantity: 100 });
  assertEqual(invalid.valid, false, 'Negative price rejected');

  const description = stopType.describe({ stopPriceCents: 9800, quantity: 100 });
  assert(description.includes('$98.00'), 'Description shows price');
} finally {
  teardown();
}

// Test 2: Target type validation
console.log('\nTest 2: Target type validation');
setup();
try {
  const valid = targetType.validate({ targetPriceCents: 10400, quantity: 100 });
  assertEqual(valid.valid, true, 'Valid target params accepted');

  const invalid = targetType.validate({ targetPriceCents: 0, quantity: 100 });
  assertEqual(invalid.valid, false, 'Zero price rejected');

  const description = targetType.describe({ targetPriceCents: 10400, quantity: 100 });
  assert(description.includes('$104.00'), 'Description shows price');
} finally {
  teardown();
}

// Test 3: Elapsed time type
console.log('\nTest 3: Elapsed time type');
setup();
try {
  const now = clock.now();
  const params = elapsedTimeType.createParams(now);

  assertEqual(params.maxDurationMs, 3 * 24 * 60 * 60 * 1000, 'Default is 3 days');
  assertEqual(params.expiresAt, now + params.maxDurationMs, 'expiresAt calculated');

  const valid = elapsedTimeType.validate(params);
  assertEqual(valid.valid, true, 'Created params are valid');

  const description = elapsedTimeType.describe(params);
  assert(description.includes('3.0 days'), 'Description shows duration');
} finally {
  teardown();
}

// Test 4: Registry arm tripwire
console.log('\nTest 4: Registry arm tripwire');
setup();
try {
  registry.init();

  const now = clock.now();
  const tripwire = registry.arm({
    positionId: 'pos-123',
    instanceId: 'test-instance-1',
    symbol: 'AAPL',
    type: 'stop',
    enforcedBy: 'broker',
    params: { stopPriceCents: 9800, quantity: 100 },
    brokerOrderId: 'order-456'
  });

  assert(tripwire.id !== undefined, 'Tripwire gets ID');
  assertEqual(tripwire.type, 'stop', 'Type preserved');
  assertEqual(tripwire.enforcedBy, 'broker', 'Enforced by preserved');
  assert(tripwire.armedAt >= now, 'Armed timestamp set');
} finally {
  teardown();
}

// Test 5: Tripwires are IMMUTABLE once armed
console.log('\nTest 5: Tripwires are IMMUTABLE once armed');
setup();
try {
  registry.init();

  registry.arm({
    positionId: 'pos-123',
    instanceId: 'test-instance-1',
    symbol: 'AAPL',
    type: 'stop',
    enforcedBy: 'broker',
    params: { stopPriceCents: 9800, quantity: 100 }
  });

  // Try to arm same type for same position
  let threw = false;
  try {
    registry.arm({
      positionId: 'pos-123',
      instanceId: 'test-instance-1',
      symbol: 'AAPL',
      type: 'stop',
      enforcedBy: 'broker',
      params: { stopPriceCents: 9700, quantity: 100 }
    });
  } catch (e) {
    threw = true;
    assert(e.message.includes('IMMUTABLE'), 'Error mentions immutability');
  }

  assertEqual(threw, true, 'Duplicate arm throws error');
} finally {
  teardown();
}

// Test 6: Get armed tripwires for position
console.log('\nTest 6: Get armed tripwires for position');
setup();
try {
  registry.init();

  registry.arm({
    positionId: 'pos-123',
    instanceId: 'test-instance-1',
    symbol: 'AAPL',
    type: 'stop',
    enforcedBy: 'broker',
    params: { stopPriceCents: 9800, quantity: 100 }
  });

  registry.arm({
    positionId: 'pos-123',
    instanceId: 'test-instance-1',
    symbol: 'AAPL',
    type: 'target',
    enforcedBy: 'broker',
    params: { targetPriceCents: 10400, quantity: 100 }
  });

  registry.arm({
    positionId: 'pos-123',
    instanceId: 'test-instance-1',
    symbol: 'AAPL',
    type: 'elapsed_time',
    enforcedBy: 'midas',
    params: elapsedTimeType.createParams(clock.now())
  });

  const tripwires = registry.getForPosition('pos-123');
  assertEqual(tripwires.length, 3, 'Position has 3 tripwires');

  const brokerEnforced = tripwires.filter(t => t.enforcedBy === 'broker');
  const midasEnforced = tripwires.filter(t => t.enforcedBy === 'midas');
  assertEqual(brokerEnforced.length, 2, '2 broker-enforced');
  assertEqual(midasEnforced.length, 1, '1 MIDAS-enforced');
} finally {
  teardown();
}

// Test 7: Fire tripwire
console.log('\nTest 7: Fire tripwire');
setup();
try {
  registry.init();

  const tripwire = registry.arm({
    positionId: 'pos-123',
    instanceId: 'test-instance-1',
    symbol: 'AAPL',
    type: 'elapsed_time',
    enforcedBy: 'midas',
    params: elapsedTimeType.createParams(clock.now())
  });

  const result = registry.fire(tripwire.id, 'Time limit exceeded');
  assertEqual(result.fired, true, 'Tripwire marked as fired');
  assert(result.firedAt !== null, 'Fire timestamp set');

  // Should no longer be active
  const active = registry.getForPosition('pos-123');
  assertEqual(active.length, 0, 'Fired tripwire not in active list');
} finally {
  teardown();
}

// Test 8: Disarm tripwire (position closed)
console.log('\nTest 8: Disarm tripwire (position closed)');
setup();
try {
  registry.init();

  const tripwire = registry.arm({
    positionId: 'pos-123',
    instanceId: 'test-instance-1',
    symbol: 'AAPL',
    type: 'stop',
    enforcedBy: 'broker',
    params: { stopPriceCents: 9800, quantity: 100 }
  });

  const result = registry.disarm(tripwire.id);
  assertEqual(result.disarmed, true, 'Tripwire disarmed');

  // Should no longer be active
  const active = registry.getForPosition('pos-123');
  assertEqual(active.length, 0, 'Disarmed tripwire not in active list');
} finally {
  teardown();
}

// Test 9: Watcher evaluates FLAT LIST of MIDAS tripwires
console.log('\nTest 9: Watcher evaluates FLAT LIST');
setup();
try {
  registry.init();
  watcher.init();

  const now = clock.now();

  // Arm tripwire that has already expired
  registry.arm({
    positionId: 'pos-123',
    instanceId: 'test-instance-1',
    symbol: 'AAPL',
    type: 'elapsed_time',
    enforcedBy: 'midas',
    params: {
      maxDurationMs: 1000,
      expiresAt: now - 1000 // Already expired
    }
  });

  // Arm tripwire that hasn't expired
  registry.arm({
    positionId: 'pos-456',
    instanceId: 'test-instance-1',
    symbol: 'MSFT',
    type: 'elapsed_time',
    enforcedBy: 'midas',
    params: {
      maxDurationMs: 1000,
      expiresAt: now + 10000 // Not expired
    }
  });

  const result = watcher.evaluate({ now });

  assertEqual(result.evaluated, 2, 'Two tripwires evaluated');
  assertEqual(result.fired, 1, 'One tripwire fired');
  const firedDetails = result.details.filter(d => d.fired);
  assertEqual(firedDetails.length, 1, 'One fired detail');
  assertEqual(firedDetails[0].positionId, 'pos-123', 'Correct position');
  assertEqual(firedDetails[0].type, 'elapsed_time', 'Correct type');
} finally {
  teardown();
}

// Test 10: Position must have at least one tripwire
console.log('\nTest 10: Validate position has tripwires');
setup();
try {
  registry.init();

  // No tripwires for position
  const validation = registry.validatePosition('pos-no-tripwires');
  assertEqual(validation.valid, false, 'Position without tripwires is invalid');
  assert(validation.error.includes('no armed tripwires'), 'Error mentions no tripwires');

  // Arm a tripwire
  registry.arm({
    positionId: 'pos-with-tripwires',
    instanceId: 'test-instance-1',
    symbol: 'AAPL',
    type: 'stop',
    enforcedBy: 'broker',
    params: { stopPriceCents: 9800, quantity: 100 }
  });

  const valid = registry.validatePosition('pos-with-tripwires');
  assertEqual(valid.valid, true, 'Position with tripwire is valid');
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
