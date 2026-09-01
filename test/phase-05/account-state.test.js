'use strict';

/**
 * Account State tests - Phase 5.1
 *
 * Exit criteria verified:
 * - Account equity fetched live and feeds a sizing calculation
 * - No config constant is used anywhere for sizing
 * - Account data older than staleness threshold blocks sizing
 * - Stale data escalates to reduce_only
 * - State Store registration: equity, buying power, margin, staleness timestamp
 */

const path = require('path');
const fs = require('fs');
const os = require('os');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const migrations = require('../../src/core/migrations');
const accountState = require('../../src/broker/account-state');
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

function assertNotNull(actual, message) {
  if (actual !== null && actual !== undefined) {
    passCount++;
    console.log(`  [PASS] ${message}`);
  } else {
    failCount++;
    console.log(`  [FAIL] ${message} - expected non-null value`);
  }
}

function assertNull(actual, message) {
  if (actual === null) {
    passCount++;
    console.log(`  [PASS] ${message}`);
  } else {
    failCount++;
    console.log(`  [FAIL] ${message} - expected null, got ${actual}`);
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
  accountState.configure({ stalenessThresholdMs: 60000 });

  // Create test account for foreign key constraint
  db.run(`
    INSERT INTO accounts (id, type, enabled, display_name, accent_colour, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `, ['DU123456', 'paper', 1, 'Test Account', '#4CAF50', Date.now()]);
}

function teardown() {
  accountState.clearState();
  // Clear any mode causes
  try {
    tradingModes.clearCause({
      causeKey: accountState.STALENESS_CAUSE_KEY,
      clearedBy: 'system:test',
      reason: 'Test cleanup'
    });
  } catch (e) {
    // Ignore if not found
  }
  db.closeDb();
  if (fs.existsSync(testDbPath)) {
    fs.unlinkSync(testDbPath);
  }
  const walPath = testDbPath + '-wal';
  const shmPath = testDbPath + '-shm';
  if (fs.existsSync(walPath)) fs.unlinkSync(walPath);
  if (fs.existsSync(shmPath)) fs.unlinkSync(shmPath);
}

// Tests
console.log('\n=== Account State Tests - Phase 5.1 ===\n');

// Test 1: State management - null when empty
console.log('Test 1: State is null when no account data exists');
setup();
try {
  const state = accountState.getState();
  assertNull(state, 'State is null before any data');
} finally {
  teardown();
}

// Test 2: Store and retrieve account state
console.log('\nTest 2: Store and retrieve account state');
setup();
try {
  accountState.updateFromIBKR({
    accountId: 'DU123456',
    netLiquidation: 100000.50,
    availableFunds: 80000.25,
    buyingPower: 320000.00,
    marginUsed: 20000.00,
    unrealizedPnl: 500.00,
    realizedPnl: 1000.00
  });

  const state = accountState.getState();
  assertEqual(state.accountId, 'DU123456', 'Account ID stored');
  assertEqual(state.netLiquidationCents, 10000050, 'Net liquidation converted to cents');
  assertEqual(state.availableFundsCents, 8000025, 'Available funds converted to cents');
  assertEqual(state.buyingPowerCents, 32000000, 'Buying power converted to cents');
  assertEqual(state.marginUsedCents, 2000000, 'Margin used converted to cents');
  assert(state.lastUpdatedAt > 0, 'Last updated timestamp set');
} finally {
  teardown();
}

// Test 3: Snapshots recorded in account_snapshots table
console.log('\nTest 3: Snapshots recorded in account_snapshots table');
setup();
try {
  accountState.updateFromIBKR({
    accountId: 'DU123456',
    netLiquidation: 100000.00,
    availableFunds: 80000.00,
    buyingPower: 320000.00,
    marginUsed: 20000.00,
    unrealizedPnl: 0,
    realizedPnl: 0
  });

  const snapshots = accountState.getSnapshots({ limit: 10 });
  assertEqual(snapshots.length, 1, 'One snapshot recorded');
  assertEqual(snapshots[0].net_liquidation_cents, 10000000, 'Snapshot has correct value');
} finally {
  teardown();
}

// Test 4: Staleness - reports stale when no data
console.log('\nTest 4: Staleness detection - no data');
setup();
try {
  const result = accountState.checkStaleness();
  assertEqual(result.isStale, true, 'Is stale when no data');
  assertEqual(result.reason, 'no_account_data', 'Reason is no_account_data');
} finally {
  teardown();
}

// Test 5: Staleness - reports fresh within threshold
console.log('\nTest 5: Staleness detection - fresh data');
setup();
try {
  accountState.updateFromIBKR({
    accountId: 'DU123456',
    netLiquidation: 100000.00,
    availableFunds: 80000.00,
    buyingPower: 320000.00,
    marginUsed: 20000.00,
    unrealizedPnl: 0,
    realizedPnl: 0
  });

  const result = accountState.checkStaleness();
  assertEqual(result.isStale, false, 'Data is fresh');
  assert(result.ageMs < 1000, 'Age is less than 1 second');
} finally {
  teardown();
}

// Test 6: Staleness - reports stale when exceeds threshold
console.log('\nTest 6: Staleness detection - stale data');
setup();
try {
  accountState.configure({ stalenessThresholdMs: 1000 });

  accountState.updateFromIBKR({
    accountId: 'DU123456',
    netLiquidation: 100000.00,
    availableFunds: 80000.00,
    buyingPower: 320000.00,
    marginUsed: 20000.00,
    unrealizedPnl: 0,
    realizedPnl: 0
  });

  // Simulate time passing
  clock.setTestTime(Date.now() + 2000);

  const result = accountState.checkStaleness();
  assertEqual(result.isStale, true, 'Data is stale after threshold');
  assertEqual(result.reason, 'exceeded_threshold', 'Reason is exceeded_threshold');
  assert(result.ageMs >= 2000, 'Age reflects elapsed time');
} finally {
  teardown();
}

// Test 7: Equity for sizing - fresh data
console.log('\nTest 7: Equity for sizing - fresh data');
setup();
try {
  accountState.updateFromIBKR({
    accountId: 'DU123456',
    netLiquidation: 100000.00,
    availableFunds: 80000.00,
    buyingPower: 320000.00,
    marginUsed: 20000.00,
    unrealizedPnl: 0,
    realizedPnl: 0
  });

  const result = accountState.getEquityForSizing();
  assertEqual(result.isValid, true, 'Equity is valid');
  assertEqual(result.equityCents, 10000000, 'Equity value correct');
  assertNull(result.error, 'No error');
} finally {
  teardown();
}

// Test 8: Equity for sizing - blocked when no data (NO CONFIG CONSTANT)
console.log('\nTest 8: Equity for sizing - blocked when no data (NO CONFIG CONSTANT)');
setup();
try {
  const result = accountState.getEquityForSizing();
  assertEqual(result.isValid, false, 'Equity is NOT valid with no data');
  assertNull(result.equityCents, 'Equity is null');
  assert(result.error.includes('No account data'), 'Error message indicates no data');
} finally {
  teardown();
}

// Test 9: Equity for sizing - blocked when stale (NO CONFIG CONSTANT)
console.log('\nTest 9: Equity for sizing - blocked when stale (NO CONFIG CONSTANT)');
setup();
try {
  accountState.configure({ stalenessThresholdMs: 1000 });

  accountState.updateFromIBKR({
    accountId: 'DU123456',
    netLiquidation: 100000.00,
    availableFunds: 80000.00,
    buyingPower: 320000.00,
    marginUsed: 20000.00,
    unrealizedPnl: 0,
    realizedPnl: 0
  });

  clock.setTestTime(Date.now() + 2000);

  const result = accountState.getEquityForSizing();
  assertEqual(result.isValid, false, 'Equity is NOT valid with stale data');
  assertNull(result.equityCents, 'Equity is null');
  assert(result.error.includes('stale'), 'Error message indicates stale');
} finally {
  teardown();
}

// Test 10: Mode escalation to reduce_only on staleness
console.log('\nTest 10: Mode escalation to reduce_only on staleness');
setup();
try {
  accountState.configure({ stalenessThresholdMs: 1000 });

  accountState.updateFromIBKR({
    accountId: 'DU123456',
    netLiquidation: 100000.00,
    availableFunds: 80000.00,
    buyingPower: 320000.00,
    marginUsed: 20000.00,
    unrealizedPnl: 0,
    realizedPnl: 0
  });

  assertEqual(tradingModes.getCurrentMode(), 'normal', 'Initially in normal mode');

  clock.setTestTime(Date.now() + 2000);
  accountState.enforceStaleness();

  assertEqual(tradingModes.getCurrentMode(), 'reduce_only', 'Mode escalated to reduce_only');

  const causes = tradingModes.getActiveCauses();
  const stalenessCause = causes.find(c => c.cause_key === accountState.STALENESS_CAUSE_KEY);
  assertNotNull(stalenessCause, 'Staleness cause is active');
  assertEqual(stalenessCause.mode, 'reduce_only', 'Cause mode is reduce_only');
} finally {
  teardown();
}

// Test 11: Staleness cause cleared when fresh data arrives
console.log('\nTest 11: Staleness cause cleared when fresh data arrives');
setup();
try {
  accountState.configure({ stalenessThresholdMs: 1000 });

  accountState.updateFromIBKR({
    accountId: 'DU123456',
    netLiquidation: 100000.00,
    availableFunds: 80000.00,
    buyingPower: 320000.00,
    marginUsed: 20000.00,
    unrealizedPnl: 0,
    realizedPnl: 0
  });

  clock.setTestTime(Date.now() + 2000);
  accountState.enforceStaleness();
  assertEqual(tradingModes.getCurrentMode(), 'reduce_only', 'Mode is reduce_only after staleness');

  // Fresh data arrives
  clock.resetToLive();
  accountState.updateFromIBKR({
    accountId: 'DU123456',
    netLiquidation: 100000.00,
    availableFunds: 80000.00,
    buyingPower: 320000.00,
    marginUsed: 20000.00,
    unrealizedPnl: 0,
    realizedPnl: 0
  });

  assertEqual(tradingModes.getCurrentMode(), 'normal', 'Mode returns to normal after fresh data');
} finally {
  teardown();
}

// Test 12: Escalation on startup with no data
console.log('\nTest 12: Escalation on startup with no data');
setup();
try {
  accountState.enforceStaleness();
  assertEqual(tradingModes.getCurrentMode(), 'reduce_only', 'Mode is reduce_only with no data');
} finally {
  teardown();
}

// Test 13: Buying power access
console.log('\nTest 13: Buying power access');
setup();
try {
  accountState.updateFromIBKR({
    accountId: 'DU123456',
    netLiquidation: 100000.00,
    availableFunds: 80000.00,
    buyingPower: 320000.00,
    marginUsed: 20000.00,
    unrealizedPnl: 0,
    realizedPnl: 0
  });

  const result = accountState.getBuyingPower();
  assertEqual(result.isValid, true, 'Buying power is valid');
  assertEqual(result.buyingPowerCents, 32000000, 'Buying power value correct');
} finally {
  teardown();
}

// Test 14: Margin used access
console.log('\nTest 14: Margin used access');
setup();
try {
  accountState.updateFromIBKR({
    accountId: 'DU123456',
    netLiquidation: 100000.00,
    availableFunds: 80000.00,
    buyingPower: 320000.00,
    marginUsed: 20000.00,
    unrealizedPnl: 0,
    realizedPnl: 0
  });

  const result = accountState.getMarginUsed();
  assertEqual(result.isValid, true, 'Margin used is valid');
  assertEqual(result.marginUsedCents, 2000000, 'Margin used value correct');
} finally {
  teardown();
}

// Test 15: Account status display
console.log('\nTest 15: Account status display');
setup();
try {
  accountState.updateFromIBKR({
    accountId: 'DU123456',
    netLiquidation: 100000.00,
    availableFunds: 80000.00,
    buyingPower: 320000.00,
    marginUsed: 20000.00,
    unrealizedPnl: 500.00,
    realizedPnl: 1000.00
  });

  const status = accountState.getAccountStatus();
  assertEqual(status.hasData, true, 'Status shows has data');
  assertEqual(status.isStale, false, 'Status shows not stale');
  assertEqual(status.accountId, 'DU123456', 'Status includes account ID');
  assertEqual(status.netLiquidationCents, 10000000, 'Status includes equity');
} finally {
  teardown();
}

// Test 16: Account status when empty
console.log('\nTest 16: Account status when empty');
setup();
try {
  const status = accountState.getAccountStatus();
  assertEqual(status.hasData, false, 'Status shows no data');
  assertEqual(status.isStale, true, 'Status shows stale');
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
