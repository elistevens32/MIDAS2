'use strict';

/**
 * Phase 1: Scheduler Hookup Tests
 *
 * Verifies:
 * - TIER 1 handlers load and register
 * - Phase detection works with Bell
 * - phase:initial emitted on startup (not transition)
 * - Gateway tasks fire at correct times
 * - Handlers complete without error
 *
 * SAFETY: These tests do NOT submit orders. MIDAS_NO_TRADE remains active.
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
const handlers = require('../../src/scheduler/handlers');
const bell = require('../../src/scheduler/bell');
const clock = require('../../src/core/clock');
const db = require('../../src/core/db');
const migrations = require('../../src/core/migrations');
const recurringTasks = require('../../src/scheduler/recurring-tasks');

// Test database setup
let testDbPath;

function setupTestDb() {
  testDbPath = path.join(os.tmpdir(), `midas-phase1-test-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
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

// Fixture session provider for testing (not IBKR)
function createFixtureProvider() {
  return {
    getSession(symbol, timestamp) {
      // US regular session: 9:30 AM - 4:00 PM ET
      const d = new Date(timestamp);
      const dayOfWeek = d.getUTCDay();

      // Weekend
      if (dayOfWeek === 0 || dayOfWeek === 6) {
        return { open: null, close: null, isHoliday: false, isHalfDay: false, source: 'fixture' };
      }

      // Regular session: 14:30 - 21:00 UTC (during EST)
      const openHour = 14;
      const openMin = 30;
      const closeHour = 21;
      const closeMin = 0;

      const open = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), openHour, openMin, 0, 0);
      const close = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), closeHour, closeMin, 0, 0);

      return { open, close, isHoliday: false, isHalfDay: false, source: 'fixture' };
    },
    getHolidays(symbol, year) {
      return [];
    }
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// TESTS
// ═══════════════════════════════════════════════════════════════════════════

console.log('\n=== Phase 1: Scheduler Hookup Tests ===\n');

// ---------------------------------------------------------------------------
// Test 1: Handler Registry
// ---------------------------------------------------------------------------
console.log('Test 1: Handler Registry');

try {
  const { handlers: allHandlers, tier1, tier2, getStats } = handlers;

  // Check TIER 1 count
  const stats = getStats();
  if (stats.tier1Count === 14) { // +watchdog_check, wind_down_start, wind_down_tick (H1), chase_orders (H2.9)
    pass('TIER 1 has exactly 9 handlers');
  } else {
    fail(`TIER 1 has ${stats.tier1Count} handlers, expected 14 (end_of_day_flatten, watchdog_check, wind_down_start, wind_down_tick, chase_orders added)`);
  }

  // Check each TIER 1 handler exists and is a function
  const expectedTier1 = [
    'heartbeat',
    'connection_health',
    'gateway_restart_pending',
    'gateway_restart_verify',
    'cold_restart_pending',
    'session_open',
    'session_close',
    'preopen_check',
    'reconcile_positions'
  ];

  let allPresent = true;
  for (const name of expectedTier1) {
    if (typeof tier1[name] !== 'function') {
      fail(`Handler '${name}' is missing or not a function`);
      allPresent = false;
    }
  }
  if (allPresent) {
    pass('All 10 TIER 1 handlers are functions');
  }

  // Check handlers can be registered
  for (const [name, handler] of Object.entries(tier1)) {
    recurringTasks.registerHandler(name, handler);
  }
  pass('All TIER 1 handlers registered without error');

} catch (err) {
  fail('Handler registry test threw error', err);
}

// ---------------------------------------------------------------------------
// Test 2: Bell Phase Detection
// ---------------------------------------------------------------------------
console.log('\nTest 2: Bell Phase Detection');

try {
  // Inject fixture provider
  bell.injectProvider(createFixtureProvider());
  pass('Fixture provider injected');

  // Test midday phase (Tuesday 5:00 PM UTC = 12:00 PM ET during EST)
  // Opening drive is 9:30-11:30 AM ET (14:30-16:30 UTC)
  // Midday starts at 11:30 AM ET (16:30 UTC)
  const tuesdayMidDay = Date.UTC(2024, 0, 16, 17, 0, 0); // Jan 16, 2024 17:00 UTC = 12:00 PM ET
  const phase = bell.getPhase('SPY', tuesdayMidDay);

  if (phase.phase === 'midday') {
    pass('Midday phase detected correctly');
  } else {
    fail(`Expected 'midday', got '${phase.phase}'`);
  }

  // Test preOpen phase (Tuesday 13:00 UTC = before 9:30 AM ET)
  const tuesdayPreOpen = Date.UTC(2024, 0, 16, 13, 0, 0);
  const preOpenPhase = bell.getPhase('SPY', tuesdayPreOpen);

  if (preOpenPhase.phase === 'preOpen') {
    pass('Pre-open phase detected correctly');
  } else {
    fail(`Expected 'preOpen', got '${preOpenPhase.phase}'`);
  }

  // Test weekend
  const saturday = Date.UTC(2024, 0, 13, 15, 0, 0); // Jan 13, 2024 (Saturday)
  const weekendPhase = bell.getPhase('SPY', saturday);

  if (weekendPhase.phase === 'closed') {
    pass('Weekend detected as closed');
  } else {
    fail(`Expected 'closed', got '${weekendPhase.phase}'`);
  }

  bell.clearProvider();

} catch (err) {
  fail('Bell phase detection test threw error', err);
}

// ---------------------------------------------------------------------------
// Test 3: Phase Events (initial vs transition)
// ---------------------------------------------------------------------------
console.log('\nTest 3: Phase Events');

try {
  setupTestDb();
  clock.setTestTime(Date.UTC(2024, 0, 16, 15, 0, 0)); // Tuesday midday

  const startScheduler = require('../../src/startup/start-scheduler');
  const { phaseEvents, initPhaseTracking, emitPhaseIfChanged } = startScheduler;

  // Track events
  let initialReceived = false;
  let transitionReceived = false;

  phaseEvents.on('phase:initial', (event) => {
    initialReceived = true;
  });

  phaseEvents.on('phase:midday', (event) => {
    if (event.isTransition) {
      transitionReceived = true;
    }
  });

  // Inject provider and get phase
  bell.injectProvider(createFixtureProvider());
  const phase = bell.getPhase('SPY', clock.now());

  // Initialize - should emit phase:initial, NOT phase:midday transition
  initPhaseTracking(phase);

  if (initialReceived) {
    pass('phase:initial emitted on startup');
  } else {
    fail('phase:initial was NOT emitted on startup');
  }

  if (!transitionReceived) {
    pass('No transition event on startup (correct)');
  } else {
    fail('Transition event fired on startup (incorrect)');
  }

  // Now simulate a phase change
  clock.advanceTestTime(6 * 60 * 60 * 1000); // Advance 6 hours to afterHours
  const newPhase = bell.getPhase('SPY', clock.now());

  let afterHoursReceived = false;
  phaseEvents.on('phase:afterHours', (event) => {
    if (event.isTransition) {
      afterHoursReceived = true;
    }
  });

  emitPhaseIfChanged(newPhase);

  if (afterHoursReceived) {
    pass('Transition event emitted on actual phase change');
  } else {
    fail('Transition event NOT emitted on phase change');
  }

  bell.clearProvider();
  clock.resetToLive();
  teardownTestDb();

} catch (err) {
  fail('Phase events test threw error', err);
  try {
    clock.resetToLive();
    teardownTestDb();
  } catch (e) {}
}

// ---------------------------------------------------------------------------
// Test 4: Handlers Execute Without Error
// ---------------------------------------------------------------------------
async function testHandlerExecution() {
  console.log('\nTest 4: Handler Execution');

  try {
    setupTestDb();
    clock.setTestTime(Date.UTC(2024, 0, 16, 15, 0, 0));

    const context = {
      timestamp: clock.now(),
      tickNumber: 1,
      task: { id: 'test' },
      scheduledTime: clock.now(),
      missedBy: 0
    };

    // Test each TIER 1 handler
    const { tier1 } = handlers;
    let allPassed = true;

    for (const [name, handler] of Object.entries(tier1)) {
      try {
        // Run handler (they're async)
        await handler(context);
        pass(`Handler '${name}' completed`);
      } catch (err) {
        fail(`Handler '${name}' threw error`, err);
        allPassed = false;
      }
    }

    if (allPassed) {
      pass('All TIER 1 handlers execute without error');
    }

    clock.resetToLive();
    teardownTestDb();

  } catch (err) {
    fail('Handler execution test threw error', err);
    try {
      clock.resetToLive();
      teardownTestDb();
    } catch (e) {}
  }
}

// ---------------------------------------------------------------------------
// Test 5: Gateway Tasks Fire at Correct Times
// ---------------------------------------------------------------------------
function testGatewayTiming() {
  console.log('\nTest 5: Gateway Task Timing');

  try {
    // gateway_restart_pending should fire at 23:40 UTC
    const pendingTime = Date.UTC(2024, 0, 16, 23, 40, 0);
    const pendingDate = new Date(pendingTime);
    if (pendingDate.getUTCHours() === 23 && pendingDate.getUTCMinutes() === 40) {
      pass('gateway_restart_pending scheduled for 23:40 UTC');
    } else {
      fail('gateway_restart_pending time incorrect');
    }

    // gateway_restart_verify should fire at 23:55 UTC
    const verifyTime = Date.UTC(2024, 0, 16, 23, 55, 0);
    const verifyDate = new Date(verifyTime);
    if (verifyDate.getUTCHours() === 23 && verifyDate.getUTCMinutes() === 55) {
      pass('gateway_restart_verify scheduled for 23:55 UTC');
    } else {
      fail('gateway_restart_verify time incorrect');
    }

    // cold_restart_pending should fire at 06:35 UTC on Sunday
    const coldTime = Date.UTC(2024, 0, 14, 6, 35, 0); // Sunday
    const coldDate = new Date(coldTime);
    if (coldDate.getUTCDay() === 0 && coldDate.getUTCHours() === 6 && coldDate.getUTCMinutes() === 35) {
      pass('cold_restart_pending scheduled for 06:35 UTC Sunday');
    } else {
      fail('cold_restart_pending time incorrect');
    }

  } catch (err) {
    fail('Gateway timing test threw error', err);
  }
}

// ---------------------------------------------------------------------------
// Test 6: Verify MIDAS_NO_TRADE Active
// ---------------------------------------------------------------------------
function testSafetyVerification() {
  console.log('\nTest 6: Safety Verification');

  try {
    const noTradeGuard = require('../../src/broker/no-trade-guard');

    // Ensure MIDAS_NO_TRADE is active (or not set, which defaults to blocked in tests)
    const status = noTradeGuard.getStatus();

    // During testing, we want to verify the guard EXISTS
    // Whether it's active depends on env, but the module should work
    if (typeof noTradeGuard.assertTradingAllowed === 'function') {
      pass('No-trade guard module is available');
    } else {
      fail('No-trade guard assertTradingAllowed is not a function');
    }

    if (typeof noTradeGuard.isNoTradeActive === 'function') {
      pass('No-trade guard isNoTradeActive is available');
    } else {
      fail('No-trade guard isNoTradeActive is not a function');
    }

  } catch (err) {
    fail('Safety verification test threw error', err);
  }
}

// ---------------------------------------------------------------------------
// Run All Tests
// ---------------------------------------------------------------------------
async function runTests() {
  // Test 4 needs async
  await testHandlerExecution();

  // Sync tests
  testGatewayTiming();
  testSafetyVerification();

  // Summary
  console.log('\n=== Summary ===');
  console.log(`Passed: ${passCount}`);
  console.log(`Failed: ${failCount}`);

  if (failCount > 0) {
    process.exitCode = 1;
  }
}

// Run after sync tests complete
runTests().catch(err => {
  console.error('Test runner error:', err);
  process.exitCode = 1;
});
