'use strict';

/**
 * Graceful Shutdown tests for Phase 8.
 *
 * Tests SIGTERM/SIGINT handling and graceful drain.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const migrations = require('../../src/core/migrations');
const shutdown = require('../../src/safety/shutdown');

const migrationsDir = path.join(__dirname, '../../migrations');

let testDbPath;
let testDbDir;

function setup() {
  testDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'midas-test-'));
  testDbPath = path.join(testDbDir, 'test.db');

  db.resetDb();
  db.initDb({ path: testDbPath, walMode: true });
  migrations.migrateUp(migrationsDir);
  clock.setTestTime(1700000000000);
  shutdown.reset();
}

function cleanup() {
  db.closeDb();
  clock.resetToLive();
  shutdown.reset();
  if (testDbDir && fs.existsSync(testDbDir)) {
    fs.rmSync(testDbDir, { recursive: true, force: true });
  }
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// ===========================================================================
// Initial State
// ===========================================================================

test('initial state is RUNNING', () => {
  assert.strictEqual(shutdown.getState(), shutdown.SHUTDOWN_STATE.RUNNING);
  assert.strictEqual(shutdown.isShuttingDown(), false);
});

// ===========================================================================
// Initiate Shutdown
// ===========================================================================

test('initiateShutdown changes state to DRAINING', async () => {
  let stateAtCancel = null;

  shutdown.init({
    cancelPending: async () => {
      stateAtCancel = shutdown.getState();
      return { cancelled: 0 };
    },
    getInFlightCount: async () => 0,
    closeConnections: async () => {}
  });

  await shutdown.initiateShutdown({ reason: 'test' });

  assert.strictEqual(stateAtCancel, shutdown.SHUTDOWN_STATE.DRAINING);
});

test('initiateShutdown logs event', async () => {
  shutdown.init({
    getInFlightCount: async () => 0,
    closeConnections: async () => {}
  });

  await shutdown.initiateShutdown({ reason: 'planned_maintenance' });

  const event = db.queryOne(`
    SELECT * FROM events WHERE type = 'shutdown' ORDER BY id DESC LIMIT 1
  `);

  assert.ok(event);
  const detail = JSON.parse(event.detail);
  assert.strictEqual(detail.type, 'shutdown_completed');
});

test('initiateShutdown prevents double shutdown', async () => {
  shutdown.init({
    getInFlightCount: async () => 0,
    closeConnections: async () => {}
  });

  const first = await shutdown.initiateShutdown({ reason: 'first' });
  assert.strictEqual(first.success, true);

  // Reset to RUNNING to test the guard (since first completed)
  shutdown.reset();
  shutdown.init({
    getInFlightCount: async () => {
      // Simulate delay during drain
      return new Promise(resolve => {
        setTimeout(() => resolve(1), 100);
      });
    }
  });

  // Start shutdown but don't await
  const promise = shutdown.initiateShutdown({ reason: 'first' });

  // Try second immediately
  const second = await shutdown.initiateShutdown({ reason: 'second' });

  assert.strictEqual(second.initiated, false);
  assert.strictEqual(second.reason, 'already_shutting_down');

  // Clean up
  await promise.catch(() => {});
});

test('initiateShutdown with signal records signal', async () => {
  shutdown.init({
    getInFlightCount: async () => 0,
    closeConnections: async () => {}
  });

  await shutdown.initiateShutdown({ reason: 'signal:SIGTERM', signal: 'SIGTERM' });

  const status = shutdown.getStatus();
  assert.strictEqual(status.shutdownSignal, 'SIGTERM');
});

// ===========================================================================
// Cancel Pending
// ===========================================================================

test('shutdown cancels pending pacer items', async () => {
  let cancelCalled = false;

  shutdown.init({
    cancelPending: async () => {
      cancelCalled = true;
      return { cancelled: 5 };
    },
    getInFlightCount: async () => 0,
    closeConnections: async () => {}
  });

  await shutdown.initiateShutdown({ reason: 'test' });

  assert.strictEqual(cancelCalled, true);
});

test('shutdown continues if cancel fails', async () => {
  shutdown.init({
    cancelPending: async () => {
      throw new Error('Cancel failed');
    },
    getInFlightCount: async () => 0,
    closeConnections: async () => {}
  });

  const result = await shutdown.initiateShutdown({ reason: 'test' });

  assert.strictEqual(result.success, true);
});

// ===========================================================================
// Drain In-Flight
// ===========================================================================

test('shutdown waits for in-flight orders to drain', async () => {
  let pollCount = 0;

  shutdown.init({
    getInFlightCount: async () => {
      pollCount++;
      return pollCount >= 3 ? 0 : 2;
    },
    closeConnections: async () => {},
    pollIntervalMs: 10
  });

  const result = await shutdown.initiateShutdown({ reason: 'test' });

  assert.strictEqual(result.success, true);
  assert.strictEqual(result.drainResult.drained, true);
  assert.ok(pollCount >= 3);
});

test('shutdown proceeds after drain timeout', async () => {
  shutdown.init({
    getInFlightCount: async () => 5, // Always has in-flight
    closeConnections: async () => {},
    drainTimeoutMs: 50,
    pollIntervalMs: 10
  });

  const result = await shutdown.initiateShutdown({ reason: 'test' });

  assert.strictEqual(result.success, true);
  assert.strictEqual(result.drainResult.drained, false);
  assert.strictEqual(result.drainResult.timeout, true);
});

// ===========================================================================
// Close Connections
// ===========================================================================

test('shutdown closes connections', async () => {
  let closeCalled = false;

  shutdown.init({
    getInFlightCount: async () => 0,
    closeConnections: async () => {
      closeCalled = true;
    }
  });

  await shutdown.initiateShutdown({ reason: 'test' });

  assert.strictEqual(closeCalled, true);
});

test('shutdown state is CLOSING during connection close', async () => {
  let stateAtClose = null;

  shutdown.init({
    getInFlightCount: async () => 0,
    closeConnections: async () => {
      stateAtClose = shutdown.getState();
    }
  });

  await shutdown.initiateShutdown({ reason: 'test' });

  assert.strictEqual(stateAtClose, shutdown.SHUTDOWN_STATE.CLOSING);
});

// ===========================================================================
// Completion
// ===========================================================================

test('shutdown state is COMPLETED after success', async () => {
  shutdown.init({
    getInFlightCount: async () => 0,
    closeConnections: async () => {}
  });

  await shutdown.initiateShutdown({ reason: 'test' });

  assert.strictEqual(shutdown.getState(), shutdown.SHUTDOWN_STATE.COMPLETED);
});

test('shutdown calls onShutdownComplete callback', async () => {
  let callbackCalled = false;
  let callbackArgs = null;

  shutdown.init({
    getInFlightCount: async () => 0,
    closeConnections: async () => {},
    onShutdownComplete: async (args) => {
      callbackCalled = true;
      callbackArgs = args;
    }
  });

  await shutdown.initiateShutdown({ reason: 'test' });

  assert.strictEqual(callbackCalled, true);
  assert.strictEqual(callbackArgs.success, true);
  assert.ok(callbackArgs.duration >= 0);
});

test('shutdown logs completion event', async () => {
  shutdown.init({
    getInFlightCount: async () => 0,
    closeConnections: async () => {}
  });

  await shutdown.initiateShutdown({ reason: 'planned_stop' });

  const event = db.queryOne(`
    SELECT * FROM events WHERE type = 'shutdown' ORDER BY id DESC LIMIT 1
  `);

  const detail = JSON.parse(event.detail);
  assert.strictEqual(detail.type, 'shutdown_completed');
  assert.strictEqual(detail.reason, 'planned_stop');
  assert.ok(detail.durationMs >= 0);
});

// ===========================================================================
// Request Shutdown
// ===========================================================================

test('requestShutdown triggers graceful shutdown', async () => {
  shutdown.init({
    getInFlightCount: async () => 0,
    closeConnections: async () => {}
  });

  const result = await shutdown.requestShutdown('user_requested');

  assert.strictEqual(result.success, true);
  assert.strictEqual(shutdown.getState(), shutdown.SHUTDOWN_STATE.COMPLETED);
});

// ===========================================================================
// Status
// ===========================================================================

test('getStatus returns comprehensive status', async () => {
  shutdown.init({
    getInFlightCount: async () => 0,
    closeConnections: async () => {}
  });

  await shutdown.initiateShutdown({ reason: 'test_reason', signal: 'SIGINT' });

  const status = shutdown.getStatus();

  assert.strictEqual(status.state, shutdown.SHUTDOWN_STATE.COMPLETED);
  assert.strictEqual(status.shutdownReason, 'test_reason');
  assert.strictEqual(status.shutdownSignal, 'SIGINT');
  assert.ok(status.shutdownStartTime);
  assert.ok(status.durationMs >= 0);
});

test('isShuttingDown returns true during shutdown', async () => {
  let duringShutdown = null;

  shutdown.init({
    getInFlightCount: async () => {
      duringShutdown = shutdown.isShuttingDown();
      return 0;
    },
    closeConnections: async () => {}
  });

  await shutdown.initiateShutdown({ reason: 'test' });

  assert.strictEqual(duringShutdown, true);
});

// ===========================================================================
// History
// ===========================================================================

test('getHistory returns shutdown events', async () => {
  shutdown.init({
    getInFlightCount: async () => 0,
    closeConnections: async () => {}
  });

  await shutdown.initiateShutdown({ reason: 'first_shutdown' });

  shutdown.reset();
  shutdown.init({
    getInFlightCount: async () => 0,
    closeConnections: async () => {}
  });

  clock.advanceTestTime(1000);

  await shutdown.initiateShutdown({ reason: 'second_shutdown' });

  const history = shutdown.getHistory({ limit: 10 });

  // Should have initiated + completed events for each
  assert.ok(history.length >= 2);
});

// ===========================================================================
// Works Without Callbacks
// ===========================================================================

test('shutdown works without callbacks', async () => {
  // No init - no callbacks

  const result = await shutdown.initiateShutdown({ reason: 'minimal_test' });

  assert.strictEqual(result.success, true);
  assert.strictEqual(shutdown.getState(), shutdown.SHUTDOWN_STATE.COMPLETED);
});

// ===========================================================================
// Run tests
// ===========================================================================

async function runTests() {
  console.log('\n=== Shutdown Tests (Phase 8) ===\n');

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
