'use strict';

/**
 * Phase 2: Event Response Tests
 *
 * Verifies:
 * - wire-event-handlers.js wires market data handlers only
 * - restart-window.js correctly classifies disconnects
 * - Zero orders submitted (safety)
 */

const path = require('path');
const fs = require('fs');
const os = require('os');

// Test framework
let passCount = 0;
let failCount = 0;

function pass(message) {
  passCount++;
  console.log(`  [PASS] ${message}`);
}

function fail(message, err) {
  failCount++;
  console.log(`  [FAIL] ${message}`);
  if (err) console.log(`         ${err.message}`);
}

// Modules under test
const clock = require('../../src/core/clock');
const db = require('../../src/core/db');
const migrations = require('../../src/core/migrations');
const restartWindow = require('../../src/broker/restart-window');
// H4.6: windows are local wall-clock times; these cases are written in UTC with the IBC defaults.
restartWindow.configure({ timeZone: 'UTC', dailyRestartHour: 23, dailyRestartMinute: 45, coldRestartHour: 7, coldRestartMinute: 5 });
const wireEventHandlers = require('../../src/startup/wire-event-handlers');
const { dispatcher, EventType } = require('../../src/broker/event-dispatcher');

// Test database setup
let testDbPath;

function setupTestDb() {
  testDbPath = path.join(os.tmpdir(), `midas-phase2-test-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
  db.initDb({ path: testDbPath });
  const migrationsDir = path.join(__dirname, '../../migrations');
  migrations.migrateUp(migrationsDir);
}

function teardownTestDb() {
  db.closeDb();
  if (fs.existsSync(testDbPath)) fs.unlinkSync(testDbPath);
  const walPath = testDbPath + '-wal';
  const shmPath = testDbPath + '-shm';
  if (fs.existsSync(walPath)) fs.unlinkSync(walPath);
  if (fs.existsSync(shmPath)) fs.unlinkSync(shmPath);
}

// ═══════════════════════════════════════════════════════════════════════════
// TESTS
// ═══════════════════════════════════════════════════════════════════════════

console.log('\n=== Phase 2: Event Response Tests ===\n');

// ---------------------------------------------------------------------------
// Test 1: Wire Event Handlers Module
// ---------------------------------------------------------------------------
console.log('Test 1: Wire Event Handlers Module');

try {
  // Should export required functions
  if (typeof wireEventHandlers.wireMarketDataHandlers === 'function') {
    pass('wireMarketDataHandlers is exported');
  } else {
    fail('wireMarketDataHandlers is not a function');
  }

  if (typeof wireEventHandlers.unwireMarketDataHandlers === 'function') {
    pass('unwireMarketDataHandlers is exported');
  } else {
    fail('unwireMarketDataHandlers is not a function');
  }

  if (typeof wireEventHandlers.isWired === 'function') {
    pass('isWired is exported');
  } else {
    fail('isWired is not a function');
  }

  // Test wiring for an account
  wireEventHandlers.reset();
  wireEventHandlers.wireMarketDataHandlers('DUT000001');

  if (wireEventHandlers.isWired('DUT000001')) {
    pass('Account marked as wired after wiring');
  } else {
    fail('Account not marked as wired');
  }

  if (wireEventHandlers.getWiredCount() === 1) {
    pass('Wired count is 1');
  } else {
    fail(`Wired count is ${wireEventHandlers.getWiredCount()}, expected 1`);
  }

  // Test double-wiring prevention
  wireEventHandlers.wireMarketDataHandlers('DUT000001');
  if (wireEventHandlers.getWiredCount() === 1) {
    pass('Double-wiring prevented');
  } else {
    fail('Double-wiring not prevented');
  }

  // Test unwiring
  wireEventHandlers.unwireMarketDataHandlers('DUT000001');
  if (!wireEventHandlers.isWired('DUT000001')) {
    pass('Account unmarked after unwiring');
  } else {
    fail('Account still marked as wired');
  }

  wireEventHandlers.reset();

} catch (err) {
  fail('Wire event handlers test threw error', err);
}

// ---------------------------------------------------------------------------
// Test 2: Restart Window - Daily Window Detection
// ---------------------------------------------------------------------------
console.log('\nTest 2: Restart Window - Daily Window Detection');

try {
  const config = restartWindow.getConfig();

  // Test inside daily window (23:46 UTC)
  // Default window is 23:45 UTC for 10 minutes
  const insideDaily = Date.UTC(2024, 0, 16, 23, 46, 0);
  clock.setTestTime(insideDaily);

  const statusInside = restartWindow.getWindowStatus(insideDaily);

  if (statusInside.inWindow) {
    pass('Inside daily window detected');
  } else {
    fail('Not detected as inside daily window');
  }

  if (statusInside.type === restartWindow.WINDOW_TYPE.DAILY) {
    pass('Correctly identified as daily window');
  } else {
    fail(`Window type is ${statusInside.type}, expected daily`);
  }

  if (statusInside.status === restartWindow.STATUS.SCHEDULED_RESTART) {
    pass('Status is SCHEDULED_RESTART');
  } else {
    fail(`Status is ${statusInside.status}, expected scheduled_restart`);
  }

  // Test outside any window (15:00 UTC)
  const outside = Date.UTC(2024, 0, 16, 15, 0, 0);
  const statusOutside = restartWindow.getWindowStatus(outside);

  if (!statusOutside.inWindow) {
    pass('Outside window correctly detected');
  } else {
    fail('Incorrectly detected as inside window');
  }

  if (statusOutside.type === restartWindow.WINDOW_TYPE.NONE) {
    pass('Window type is NONE outside windows');
  } else {
    fail(`Window type is ${statusOutside.type}, expected none`);
  }

  clock.resetToLive();

} catch (err) {
  fail('Daily window detection test threw error', err);
  clock.resetToLive();
}

// ---------------------------------------------------------------------------
// Test 3: Restart Window - Cold Window Detection (Sunday)
// ---------------------------------------------------------------------------
console.log('\nTest 3: Restart Window - Cold Window Detection');

try {
  // Test inside cold window on Sunday (07:05 UTC)
  // Default cold window is 07:00 UTC for 30 minutes
  // Jan 14, 2024 is a Sunday
  const insideCold = Date.UTC(2024, 0, 14, 7, 5, 0);
  clock.setTestTime(insideCold);

  const statusCold = restartWindow.getWindowStatus(insideCold);

  if (statusCold.inWindow) {
    pass('Inside cold restart window detected');
  } else {
    fail('Not detected as inside cold window');
  }

  if (statusCold.type === restartWindow.WINDOW_TYPE.COLD) {
    pass('Correctly identified as cold window');
  } else {
    fail(`Window type is ${statusCold.type}, expected cold`);
  }

  if (statusCold.status === restartWindow.STATUS.AWAITING_2FA) {
    pass('Status is AWAITING_2FA');
  } else {
    fail(`Status is ${statusCold.status}, expected awaiting_2fa`);
  }

  // Test same time on Monday (not cold restart day)
  // Jan 15, 2024 is a Monday
  const monday = Date.UTC(2024, 0, 15, 7, 5, 0);
  const statusMonday = restartWindow.getWindowStatus(monday);

  if (!statusMonday.inWindow) {
    pass('Same time on Monday is not cold window');
  } else {
    fail('Incorrectly detected cold window on Monday');
  }

  clock.resetToLive();

} catch (err) {
  fail('Cold window detection test threw error', err);
  clock.resetToLive();
}

// ---------------------------------------------------------------------------
// Test 4: Restart Window - Disconnect Classification
// ---------------------------------------------------------------------------
console.log('\nTest 4: Restart Window - Disconnect Classification');

try {
  // Test disconnect during daily window
  const duringWindow = Date.UTC(2024, 0, 16, 23, 46, 0);
  const classificationInside = restartWindow.classifyDisconnect(duringWindow);

  if (classificationInside.expected) {
    pass('Disconnect during window marked as expected');
  } else {
    fail('Disconnect during window not marked as expected');
  }

  if (!classificationInside.shouldAlert) {
    pass('No alert during expected disconnect');
  } else {
    fail('Alert flagged during expected disconnect');
  }

  if (!classificationInside.shouldIncrementCounter) {
    pass('Counter not incremented during expected disconnect');
  } else {
    fail('Counter incremented during expected disconnect');
  }

  // Test disconnect outside window
  const outsideWindow = Date.UTC(2024, 0, 16, 15, 0, 0);
  const classificationOutside = restartWindow.classifyDisconnect(outsideWindow);

  if (!classificationOutside.expected) {
    pass('Disconnect outside window marked as unexpected');
  } else {
    fail('Disconnect outside window marked as expected');
  }

  if (classificationOutside.shouldAlert) {
    pass('Alert flagged for unexpected disconnect');
  } else {
    fail('No alert for unexpected disconnect');
  }

  if (classificationOutside.shouldIncrementCounter) {
    pass('Counter incremented for unexpected disconnect');
  } else {
    fail('Counter not incremented for unexpected disconnect');
  }

} catch (err) {
  fail('Disconnect classification test threw error', err);
}

// ---------------------------------------------------------------------------
// Test 5: Restart Window - Missed Recovery
// ---------------------------------------------------------------------------
console.log('\nTest 5: Restart Window - Missed Recovery');

try {
  // Connected at window end - no problem
  const okRecovery = restartWindow.checkMissedRecovery(true, 'daily');
  if (!okRecovery.missed) {
    pass('Connected at window end is not missed');
  } else {
    fail('Connected at window end incorrectly marked as missed');
  }

  if (!okRecovery.shouldAlert) {
    pass('No alert when connected at window end');
  } else {
    fail('Alert flagged when connected');
  }

  // Not connected at window end - problem
  const missedRecovery = restartWindow.checkMissedRecovery(false, 'daily');
  if (missedRecovery.missed) {
    pass('Disconnected at window end is missed recovery');
  } else {
    fail('Disconnected at window end not marked as missed');
  }

  if (missedRecovery.shouldAlert) {
    pass('Alert flagged for missed recovery');
  } else {
    fail('No alert for missed recovery');
  }

  if (missedRecovery.status === restartWindow.STATUS.MISSED_RECOVERY) {
    pass('Status is MISSED_RECOVERY');
  } else {
    fail(`Status is ${missedRecovery.status}, expected missed_recovery`);
  }

} catch (err) {
  fail('Missed recovery test threw error', err);
}

// ---------------------------------------------------------------------------
// Test 6: Restart Window - Logging with Database
// ---------------------------------------------------------------------------
console.log('\nTest 6: Restart Window - Logging');

try {
  setupTestDb();
  clock.setTestTime(Date.UTC(2024, 0, 16, 23, 46, 0));

  // Log expected disconnect
  const classification = restartWindow.logDisconnect({
    accountId: 'DUT000001',
    timestamp: clock.now()
  });

  if (classification.expected) {
    pass('logDisconnect returns expected classification');
  } else {
    fail('logDisconnect did not return expected classification');
  }

  // Check dashboard status was stored
  const status = restartWindow.getDashboardStatus();
  if (status.status === 'scheduled_restart') {
    pass('Dashboard status stored correctly');
  } else {
    fail(`Dashboard status is ${status.status}, expected scheduled_restart`);
  }

  // Log reconnect
  restartWindow.logReconnect({ accountId: 'DUT000001' });
  const reconnectStatus = restartWindow.getDashboardStatus();
  if (reconnectStatus.status === 'connected') {
    pass('Dashboard status cleared on reconnect');
  } else {
    fail(`Dashboard status is ${reconnectStatus.status} after reconnect`);
  }

  clock.resetToLive();
  teardownTestDb();

} catch (err) {
  fail('Logging test threw error', err);
  try {
    clock.resetToLive();
    teardownTestDb();
  } catch (e) {}
}

// ---------------------------------------------------------------------------
// Test 7: MIDAS_NO_TRADE Guard Verification
// ---------------------------------------------------------------------------
console.log('\nTest 7: MIDAS_NO_TRADE Guard Verification');

try {
  const noTradeGuard = require('../../src/broker/no-trade-guard');

  if (typeof noTradeGuard.assertTradingAllowed === 'function') {
    pass('No-trade guard assertTradingAllowed exists');
  } else {
    fail('No-trade guard assertTradingAllowed is missing');
  }

  // Verify the guard is used in pacer.js
  const pacerPath = path.join(__dirname, '../../src/orders/pacer.js');
  if (fs.existsSync(pacerPath)) {
    const pacerContent = fs.readFileSync(pacerPath, 'utf8');
    if (pacerContent.includes('assertTradingAllowed')) {
      pass('pacer.js uses assertTradingAllowed');
    } else {
      fail('pacer.js does not use assertTradingAllowed');
    }
  } else {
    fail('pacer.js not found');
  }

} catch (err) {
  fail('MIDAS_NO_TRADE guard verification threw error', err);
}

// ---------------------------------------------------------------------------
// Test 8: Safety - Zero Orders
// ---------------------------------------------------------------------------
console.log('\nTest 8: Safety - Zero Orders');

try {
  setupTestDb();

  const orders = db.query('SELECT COUNT(*) as count FROM orders');
  const orderCount = orders[0]?.count || 0;

  if (orderCount === 0) {
    pass('Zero orders in database');
  } else {
    fail(`Found ${orderCount} orders - safety violation!`);
  }

  teardownTestDb();

} catch (err) {
  fail('Safety verification threw error', err);
  try {
    teardownTestDb();
  } catch (e) {}
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
console.log('\n=== Summary ===');
console.log(`Passed: ${passCount}`);
console.log(`Failed: ${failCount}`);

if (failCount > 0) {
  process.exitCode = 1;
}
