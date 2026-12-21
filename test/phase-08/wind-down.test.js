'use strict';

/**
 * Wind-Down tests for Phase 8.
 *
 * Tests wind-down mode: grace period, force-flatten, cancellation.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const migrations = require('../../src/core/migrations');
const tradingModes = require('../../src/safety/trading-modes');
const windDown = require('../../src/safety/wind-down');

const migrationsDir = path.join(__dirname, '../../migrations');

let testDbPath;
let testDbDir;

function setup() {
  testDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'midas-test-'));
  testDbPath = path.join(testDbDir, 'test.db');

  db.resetDb();
  db.initDb({ path: testDbPath, walMode: true });
  migrations.migrateUp(migrationsDir);
  clock.setTestTime(1700000000000); // Fixed test time
}

function cleanup() {
  db.closeDb();
  clock.resetToLive();
  if (testDbDir && fs.existsSync(testDbDir)) {
    fs.rmSync(testDbDir, { recursive: true, force: true });
  }
}

// Helper to create a mock open position
function createOpenPosition(instanceId = 'test-instance', symbol = 'SPY') {
  db.run(`
    INSERT INTO strategy_instances (account_id, id, strategy_name, symbols, timeframes, category, params, created_at)
    VALUES ('paper', ?, 'test', '["SPY"]', '["1m"]', 'dayTrade', '{}', ?)
  `, [instanceId, clock.now()]);

  db.run(`
    INSERT INTO positions (account_id, instance_id, symbol, con_id, quantity, avg_entry_cents, opened_at)
    VALUES ('paper', ?, ?, 12345, 100, 45000, ?)
  `, [instanceId, symbol, clock.now()]);
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// ===========================================================================
// Basic State
// ===========================================================================

test('isActive returns false when not initiated', () => {
  assert.strictEqual(windDown.isActive(), false);
});

test('getState returns null when not initiated', () => {
  assert.strictEqual(windDown.getState(), null);
});

test('getStatus returns inactive when not initiated', () => {
  const status = windDown.getStatus();
  assert.strictEqual(status.active, false);
});

// ===========================================================================
// Initiation
// ===========================================================================

test('initiate activates wind-down mode', () => {
  const result = windDown.initiate({
    initiatedBy: 'operator:test'
  });

  assert.strictEqual(result.success, true);
  assert.strictEqual(result.state.active, true);
  assert.strictEqual(result.state.initiatedBy, 'operator:test');
  assert.ok(result.state.expiresAt > clock.now());
});

test('initiate raises wind_down cause', () => {
  windDown.initiate({
    initiatedBy: 'operator:test'
  });

  assert.strictEqual(tradingModes.getCurrentMode(), 'wind_down');
});

test('initiate with custom grace period', () => {
  const gracePeriodMs = 10 * 60 * 1000; // 10 minutes

  const result = windDown.initiate({
    initiatedBy: 'operator:test',
    gracePeriodMs
  });

  assert.strictEqual(result.state.gracePeriodMs, gracePeriodMs);
  assert.strictEqual(result.state.expiresAt, clock.now() + gracePeriodMs);
});

test('initiate counts open positions', () => {
  createOpenPosition('inst-1', 'SPY');
  createOpenPosition('inst-2', 'QQQ');

  const result = windDown.initiate({
    initiatedBy: 'operator:test'
  });

  assert.strictEqual(result.state.positionsAtStart, 2);
});

test('initiate fails if already active', () => {
  windDown.initiate({ initiatedBy: 'operator:test' });

  const result = windDown.initiate({ initiatedBy: 'operator:other' });

  assert.strictEqual(result.success, false);
  assert.ok(result.reason.includes('already active'));
});

test('initiate requires initiatedBy', () => {
  assert.throws(() => {
    windDown.initiate({});
  }, /initiatedBy is required/);
});

// ===========================================================================
// Status and Time
// ===========================================================================

test('getStatus returns correct info when active', () => {
  createOpenPosition();

  windDown.initiate({
    initiatedBy: 'operator:test',
    gracePeriodMs: 30 * 60 * 1000
  });

  const status = windDown.getStatus();

  assert.strictEqual(status.active, true);
  assert.strictEqual(status.positionsAtStart, 1);
  assert.strictEqual(status.positionsNow, 1);
  assert.strictEqual(status.positionsClosed, 0);
  assert.strictEqual(status.forceFlattened, false);
  assert.strictEqual(status.timeRemainingMinutes, 30);
});

test('isGracePeriodExpired returns false before expiry', () => {
  windDown.initiate({
    initiatedBy: 'operator:test',
    gracePeriodMs: 30 * 60 * 1000
  });

  assert.strictEqual(windDown.isGracePeriodExpired(), false);
});

test('isGracePeriodExpired returns true after expiry', () => {
  windDown.initiate({
    initiatedBy: 'operator:test',
    gracePeriodMs: 10 * 60 * 1000 // 10 minutes
  });

  // Advance time past grace period
  clock.advanceTestTime(15 * 60 * 1000); // 15 minutes

  assert.strictEqual(windDown.isGracePeriodExpired(), true);
});

test('getTimeRemaining decreases over time', () => {
  windDown.initiate({
    initiatedBy: 'operator:test',
    gracePeriodMs: 30 * 60 * 1000
  });

  const initial = windDown.getTimeRemaining();
  assert.ok(initial > 0);

  clock.advanceTestTime(5 * 60 * 1000); // 5 minutes

  const later = windDown.getTimeRemaining();
  assert.ok(later < initial);
  assert.strictEqual(initial - later, 5 * 60 * 1000);
});

test('getTimeRemaining returns 0 after expiry', () => {
  windDown.initiate({
    initiatedBy: 'operator:test',
    gracePeriodMs: 10 * 60 * 1000
  });

  clock.advanceTestTime(15 * 60 * 1000);

  assert.strictEqual(windDown.getTimeRemaining(), 0);
});

// ===========================================================================
// Cancellation
// ===========================================================================

test('cancel succeeds if no force-flatten', () => {
  windDown.initiate({ initiatedBy: 'operator:test' });

  const result = windDown.cancel({
    cancelledBy: 'operator:test',
    reason: 'Changed mind'
  });

  assert.strictEqual(result.success, true);
  assert.strictEqual(windDown.isActive(), false);
});

test('cancel clears wind_down cause', () => {
  windDown.initiate({ initiatedBy: 'operator:test' });
  assert.strictEqual(tradingModes.getCurrentMode(), 'wind_down');

  windDown.cancel({
    cancelledBy: 'operator:test',
    reason: 'Cancelled'
  });

  assert.strictEqual(tradingModes.getCurrentMode(), 'normal');
});

test('cancel fails after force-flatten', () => {
  windDown.initiate({ initiatedBy: 'operator:test' });

  // Record that positions were force-flattened
  windDown.recordForceFlattened({ count: 3 });

  const result = windDown.cancel({
    cancelledBy: 'operator:test',
    reason: 'Want to cancel'
  });

  assert.strictEqual(result.success, false);
  assert.ok(result.reason.includes('force-flattened'));
  assert.strictEqual(result.forceFlattenedCount, 3);
});

test('cancel fails when not active', () => {
  const result = windDown.cancel({
    cancelledBy: 'operator:test',
    reason: 'Test'
  });

  assert.strictEqual(result.success, false);
  assert.ok(result.reason.includes('not active'));
});

test('cancel requires cancelledBy', () => {
  windDown.initiate({ initiatedBy: 'operator:test' });

  assert.throws(() => {
    windDown.cancel({ reason: 'Test' });
  }, /cancelledBy is required/);
});

test('cancel requires reason', () => {
  windDown.initiate({ initiatedBy: 'operator:test' });

  assert.throws(() => {
    windDown.cancel({ cancelledBy: 'operator:test' });
  }, /reason is required/);
});

// ===========================================================================
// Force Flatten
// ===========================================================================

test('recordForceFlattened updates state', () => {
  windDown.initiate({ initiatedBy: 'operator:test' });

  windDown.recordForceFlattened({ count: 5 });

  const state = windDown.getState();
  assert.strictEqual(state.forceFlattened, true);
  assert.ok(state.forceFlattenedAt);
  assert.strictEqual(state.forceFlattenedCount, 5);
});

test('recordForceFlattened accumulates count', () => {
  windDown.initiate({ initiatedBy: 'operator:test' });

  windDown.recordForceFlattened({ count: 3 });
  windDown.recordForceFlattened({ count: 2 });

  const state = windDown.getState();
  assert.strictEqual(state.forceFlattenedCount, 5);
});

test('recordForceFlattened fails when not active', () => {
  assert.throws(() => {
    windDown.recordForceFlattened({ count: 1 });
  }, /not active/);
});

// ===========================================================================
// Completion
// ===========================================================================

test('complete deactivates wind-down', () => {
  windDown.initiate({ initiatedBy: 'operator:test' });

  const result = windDown.complete({ completedBy: 'system:all_closed' });

  assert.strictEqual(result.success, true);
  assert.strictEqual(windDown.isActive(), false);
});

test('complete clears wind_down cause', () => {
  windDown.initiate({ initiatedBy: 'operator:test' });
  assert.strictEqual(tradingModes.getCurrentMode(), 'wind_down');

  windDown.complete({ completedBy: 'system:all_closed' });

  assert.strictEqual(tradingModes.getCurrentMode(), 'normal');
});

test('complete fails when not active', () => {
  const result = windDown.complete({ completedBy: 'system:test' });

  assert.strictEqual(result.success, false);
  assert.ok(result.reason.includes('not active'));
});

// ===========================================================================
// Progress Message
// ===========================================================================

test('getProgressMessage when not active', () => {
  const msg = windDown.getProgressMessage();
  assert.ok(msg.includes('not active'));
});

test('getProgressMessage shows position counts', () => {
  createOpenPosition('inst-1', 'SPY');

  windDown.initiate({
    initiatedBy: 'operator:test',
    gracePeriodMs: 30 * 60 * 1000
  });

  const msg = windDown.getProgressMessage();
  assert.ok(msg.includes('1 remaining'));
  assert.ok(msg.includes('started with 1'));
  assert.ok(msg.includes('30 minutes'));
});

test('getProgressMessage shows expired state', () => {
  createOpenPosition();

  windDown.initiate({
    initiatedBy: 'operator:test',
    gracePeriodMs: 10 * 60 * 1000
  });

  clock.advanceTestTime(15 * 60 * 1000);

  const msg = windDown.getProgressMessage();
  assert.ok(msg.includes('EXPIRED'));
});

test('getProgressMessage shows force-flattened count', () => {
  windDown.initiate({
    initiatedBy: 'operator:test',
    gracePeriodMs: 10 * 60 * 1000
  });

  clock.advanceTestTime(15 * 60 * 1000);
  windDown.recordForceFlattened({ count: 3 });

  const msg = windDown.getProgressMessage();
  assert.ok(msg.includes('Force-flattened: 3'));
});

// ===========================================================================
// History
// ===========================================================================

test('getHistory returns events', () => {
  windDown.initiate({ initiatedBy: 'operator:test' });
  clock.advanceTestTime(1000); // Advance time so events have different timestamps
  windDown.cancel({ cancelledBy: 'operator:test', reason: 'Test' });

  const history = windDown.getHistory();

  assert.ok(history.length >= 2);

  // Find the events by type since order may depend on timestamp tie-breaking
  const types = history.map(h => h.detail.type);
  assert.ok(types.includes('wind_down_initiated'));
  assert.ok(types.includes('wind_down_cancelled'));
});

// ===========================================================================
// State Persistence
// ===========================================================================

test('wind-down state persists across db reconnect', () => {
  windDown.initiate({
    initiatedBy: 'operator:test',
    gracePeriodMs: 30 * 60 * 1000
  });

  const stateBefore = windDown.getState();

  // Close and reopen database
  const dbPath = testDbPath;
  db.closeDb();
  db.initDb({ path: dbPath, walMode: true });

  const stateAfter = windDown.getState();

  assert.strictEqual(stateAfter.active, true);
  assert.strictEqual(stateAfter.initiatedBy, stateBefore.initiatedBy);
  assert.strictEqual(stateAfter.expiresAt, stateBefore.expiresAt);
});

// ===========================================================================
// Run tests
// ===========================================================================

async function runTests() {
  console.log('\n=== Wind-Down Tests (Phase 8) ===\n');

  let passed = 0;
  let failed = 0;

  for (const { name, fn } of tests) {
    setup();
    try {
      await fn();
      console.log(`  ✓ ${name}`);
      passed++;
    } catch (err) {
      console.log(`  ✗ ${name}`);
      console.log(`    ${err.message}`);
      if (err.stack) {
        console.log(`    ${err.stack.split('\n').slice(1, 3).join('\n    ')}`);
      }
      failed++;
    } finally {
      cleanup();
    }
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed\n`);

  if (failed > 0) {
    process.exit(1);
  }
}

if (require.main === module) {
  runTests();
}

module.exports = { runTests };
