'use strict';

/**
 * Market Data Type tests - Phase 5.4
 *
 * Exit criteria verified:
 * - Market data type other than live escalates to reduce_only immediately
 * - IBKR degrades silently - detection works
 */

const path = require('path');
const fs = require('fs');
const os = require('os');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const migrations = require('../../src/core/migrations');
const marketDataType = require('../../src/broker/market-data-type');
const tradingModes = require('../../src/safety/trading-modes');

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
  marketDataType.reset();
}

function teardown() {
  // Clear causes
  try {
    tradingModes.clearCause({
      causeKey: marketDataType.DELAYED_DATA_CAUSE_KEY,
      clearedBy: 'system:test',
      reason: 'Test cleanup'
    });
  } catch (e) { /* ignore */ }

  marketDataType.reset();
  db.closeDb();
  if (fs.existsSync(testDbPath)) fs.unlinkSync(testDbPath);
  const walPath = testDbPath + '-wal';
  const shmPath = testDbPath + '-shm';
  if (fs.existsSync(walPath)) fs.unlinkSync(walPath);
  if (fs.existsSync(shmPath)) fs.unlinkSync(shmPath);
}

console.log('\n=== Market Data Type Tests - Phase 5.4 ===\n');

// Test 1: Initial state is unknown
console.log('Test 1: Initial state is unknown');
setup();
try {
  const status = marketDataType.getStatus();
  assertEqual(status.type, null, 'Type is null initially');
  assertEqual(status.typeName, 'unknown', 'Type name is unknown');
} finally {
  teardown();
}

// Test 2: Live data does not escalate
console.log('\nTest 2: Live data does not escalate');
setup();
try {
  const result = marketDataType.updateType(marketDataType.MARKET_DATA_TYPES.LIVE);

  assertEqual(result.escalated, false, 'Not escalated');
  assertEqual(tradingModes.getCurrentMode(), 'normal', 'Mode is normal');
  assert(marketDataType.isLive(), 'isLive returns true');
} finally {
  teardown();
}

// Test 3: Delayed data escalates IMMEDIATELY
console.log('\nTest 3: Delayed data escalates IMMEDIATELY');
setup();
try {
  const result = marketDataType.updateType(marketDataType.MARKET_DATA_TYPES.DELAYED);

  assertEqual(result.escalated, true, 'Escalation triggered');
  assertEqual(tradingModes.getCurrentMode(), 'reduce_only', 'Mode is reduce_only');
  assert(result.reason.includes('DELAYED'), 'Reason mentions delayed');
} finally {
  teardown();
}

// Test 4: Frozen data escalates
console.log('\nTest 4: Frozen data escalates');
setup();
try {
  const result = marketDataType.updateType(marketDataType.MARKET_DATA_TYPES.FROZEN);

  assertEqual(result.escalated, true, 'Escalation triggered');
  assertEqual(tradingModes.getCurrentMode(), 'reduce_only', 'Mode is reduce_only');
} finally {
  teardown();
}

// Test 5: Delayed-frozen data escalates
console.log('\nTest 5: Delayed-frozen data escalates');
setup();
try {
  const result = marketDataType.updateType(marketDataType.MARKET_DATA_TYPES.DELAYED_FROZEN);

  assertEqual(result.escalated, true, 'Escalation triggered');
  assertEqual(tradingModes.getCurrentMode(), 'reduce_only', 'Mode is reduce_only');
} finally {
  teardown();
}

// Test 6: Escalation cleared when live returns
console.log('\nTest 6: Escalation cleared when live returns');
setup();
try {
  // First go to delayed
  marketDataType.updateType(marketDataType.MARKET_DATA_TYPES.DELAYED);
  assertEqual(tradingModes.getCurrentMode(), 'reduce_only', 'Mode is reduce_only');

  // Now live returns
  const result = marketDataType.updateType(marketDataType.MARKET_DATA_TYPES.LIVE);

  assertEqual(result.cleared, true, 'Escalation cleared');
  assertEqual(tradingModes.getCurrentMode(), 'normal', 'Mode returns to normal');
} finally {
  teardown();
}

// Test 7: isAcceptable check
console.log('\nTest 7: isAcceptable check');
setup();
try {
  // Unknown state
  let check = marketDataType.isAcceptable();
  assertEqual(check.acceptable, false, 'Not acceptable when unknown');

  // Live
  marketDataType.updateType(marketDataType.MARKET_DATA_TYPES.LIVE);
  check = marketDataType.isAcceptable();
  assertEqual(check.acceptable, true, 'Acceptable when live');

  // Delayed
  marketDataType.updateType(marketDataType.MARKET_DATA_TYPES.DELAYED);
  check = marketDataType.isAcceptable();
  assertEqual(check.acceptable, false, 'Not acceptable when delayed');
} finally {
  teardown();
}

// Test 8: Status includes all fields
console.log('\nTest 8: Status includes all fields');
setup();
try {
  marketDataType.updateType(marketDataType.MARKET_DATA_TYPES.LIVE);
  const status = marketDataType.getStatus();

  assertEqual(status.type, 1, 'Type is 1');
  assertEqual(status.typeName, 'live', 'Type name is live');
  assertEqual(status.isLive, true, 'isLive is true');
  assertEqual(status.isExpected, true, 'isExpected is true');
  assert(status.lastCheckedAt !== null, 'lastCheckedAt is set');
} finally {
  teardown();
}

// Test 9: Event logged on type change
console.log('\nTest 9: Event logged on type change');
setup();
try {
  marketDataType.updateType(marketDataType.MARKET_DATA_TYPES.DELAYED);

  const events = db.query(
    "SELECT * FROM events WHERE type = 'market_data_type' ORDER BY created_at DESC LIMIT 1"
  );

  assertEqual(events.length, 1, 'Event logged');
  const detail = JSON.parse(events[0].detail);
  assertEqual(detail.newType, 3, 'Event shows delayed type');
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
