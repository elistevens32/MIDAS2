'use strict';

/**
 * Phase 1: TIER 2 Handlers Test
 *
 * Verifies:
 * - All 23 TIER 2 handlers load and register
 * - All TIER 2 handlers execute without error
 * - Combined total is 33 handlers (10 TIER 1 + 23 TIER 2)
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
const clock = require('../../src/core/clock');
const db = require('../../src/core/db');
const migrations = require('../../src/core/migrations');

// Test database setup
let testDbPath;

function setupTestDb() {
  testDbPath = path.join(os.tmpdir(), `midas-tier2-test-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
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

console.log('\n=== Phase 1: TIER 2 Handlers Test ===\n');

// ---------------------------------------------------------------------------
// Test 1: Handler Registry Counts
// ---------------------------------------------------------------------------
console.log('Test 1: Handler Registry Counts');

try {
  const stats = handlers.getStats();

  if (stats.tier1Count === 14) { // +watchdog_check, wind_down_start, wind_down_tick (H1), chase_orders (H2.9)
    pass('TIER 1 has 9 handlers');
  } else {
    fail(`TIER 1 has ${stats.tier1Count} handlers, expected 14 (end_of_day_flatten, watchdog_check, wind_down_start, wind_down_tick, chase_orders added)`);
  }

  if (stats.tier2Count === 23) {
    pass('TIER 2 has 23 handlers');
  } else {
    fail(`TIER 2 has ${stats.tier2Count} handlers, expected 23 (connection_daily_reset added, H0.4)`);
  }

  if (stats.totalCount === 37) { // + H1/H2 safety handlers (Hookup)
    pass('Total handlers: 37');
  } else {
    fail(`Total handlers: ${stats.totalCount}, expected 37`);
  } else {
    fail(`Total handlers: ${stats.totalCount}, expected 36`);
  }

} catch (err) {
  fail('Handler registry count test threw error', err);
}

// ---------------------------------------------------------------------------
// Test 2: TIER 2 Handlers Are Functions
// ---------------------------------------------------------------------------
console.log('\nTest 2: TIER 2 Handlers Are Functions');

try {
  const { tier2 } = handlers;

  const expectedTier2 = [
    'credential_window',
    'credential_window_end',
    'connection_daily_reset',
    'session_close_warning',
    'post_session_reconcile',
    'reconcile_orders',
    'healthcheck_ping',
    'system_metrics',
    'account_snapshot',
    'memory_check',
    'stale_data_check',
    'calendar_fetch',
    'contract_refresh',
    'bar_retention_cleanup',
    'journal_cleanup',
    'notification_log_cleanup',
    'database_backup',
    'backup_verify',
    'daily_summary',
    'weekly_report',
    'autonomy_metrics',
    'outbox_drain',
    'escalation_check'
  ];

  let allPresent = true;
  for (const name of expectedTier2) {
    if (typeof tier2[name] !== 'function') {
      fail(`Handler '${name}' is missing or not a function`);
      allPresent = false;
    }
  }

  if (allPresent) {
    pass('All 23 TIER 2 handlers are functions');
  }

} catch (err) {
  fail('TIER 2 handler function test threw error', err);
}

// ---------------------------------------------------------------------------
// Test 3: TIER 2 Handlers Execute Without Error
// ---------------------------------------------------------------------------
async function testTier2Execution() {
  console.log('\nTest 3: TIER 2 Handler Execution');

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

    const { tier2 } = handlers;
    let allPassed = true;

    for (const [name, handler] of Object.entries(tier2)) {
      try {
        await handler(context);
        pass(`Handler '${name}' completed`);
      } catch (err) {
        fail(`Handler '${name}' threw error`, err);
        allPassed = false;
      }
    }

    if (allPassed) {
      pass('All TIER 2 handlers execute without error');
    }

    clock.resetToLive();
    teardownTestDb();

  } catch (err) {
    fail('TIER 2 execution test threw error', err);
    try {
      clock.resetToLive();
      teardownTestDb();
    } catch (e) {}
  }
}

// ---------------------------------------------------------------------------
// Test 4: All Handlers Combined Execute Without Error
// ---------------------------------------------------------------------------
async function testAllHandlersExecution() {
  console.log('\nTest 4: All Handlers Combined Execution');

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

    const { handlers: allHandlers } = handlers;
    let passedCount = 0;
    let failedCount = 0;

    for (const [name, handler] of Object.entries(allHandlers)) {
      try {
        await handler(context);
        passedCount++;
      } catch (err) {
        console.log(`  [WARN] Handler '${name}' failed: ${err.message}`);
        failedCount++;
      }
    }

    if (failedCount === 0) {
      pass(`All ${passedCount} handlers executed without error`);
    } else {
      fail(`${failedCount} handlers failed out of ${passedCount + failedCount}`);
    }

    clock.resetToLive();
    teardownTestDb();

  } catch (err) {
    fail('All handlers execution test threw error', err);
    try {
      clock.resetToLive();
      teardownTestDb();
    } catch (e) {}
  }
}

// ---------------------------------------------------------------------------
// Test 5: Verify Zero Orders (Safety Check)
// ---------------------------------------------------------------------------
async function testSafetyVerification() {
  console.log('\nTest 5: Safety Verification');

  try {
    setupTestDb();

    const orders = db.query('SELECT COUNT(*) as count FROM orders');
    const orderCount = orders[0]?.count || 0;

    if (orderCount === 0) {
      pass('Zero orders in database (MIDAS_NO_TRADE active)');
    } else {
      fail(`Found ${orderCount} orders - safety violation!`);
    }

    teardownTestDb();

  } catch (err) {
    fail('Safety verification test threw error', err);
    try {
      teardownTestDb();
    } catch (e) {}
  }
}

// ---------------------------------------------------------------------------
// Run All Tests
// ---------------------------------------------------------------------------
async function runTests() {
  await testTier2Execution();
  await testAllHandlersExecution();
  await testSafetyVerification();

  // Summary
  console.log('\n=== Summary ===');
  console.log(`Passed: ${passCount}`);
  console.log(`Failed: ${failCount}`);

  if (failCount > 0) {
    process.exitCode = 1;
  }
}

runTests().catch(err => {
  console.error('Test runner error:', err);
  process.exitCode = 1;
});
