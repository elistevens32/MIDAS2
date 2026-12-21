'use strict';

/**
 * Kill Switch tests for Phase 8.
 *
 * Tests the kill switch sequence:
 * 1. Cancel bracket children
 * 2. CONFIRM cancellation
 * 3. Flatten all positions
 * 4. Poll until confirmed flat
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const migrations = require('../../src/core/migrations');
const killSwitch = require('../../src/safety/kill-switch');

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
  killSwitch.reset();
}

function cleanup() {
  db.closeDb();
  clock.resetToLive();
  killSwitch.reset();
  if (testDbDir && fs.existsSync(testDbDir)) {
    fs.rmSync(testDbDir, { recursive: true, force: true });
  }
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// ===========================================================================
// Trigger
// ===========================================================================

test('trigger activates kill switch', () => {
  const result = killSwitch.trigger({
    triggeredBy: 'operator:test',
    reason: 'Manual test'
  });

  assert.strictEqual(result.activated, true);
  assert.strictEqual(result.state, killSwitch.KILL_SWITCH_STATE.CANCELLING_CHILDREN);
  assert.strictEqual(result.triggeredBy, 'operator:test');
});

test('trigger logs event', () => {
  killSwitch.trigger({
    triggeredBy: 'detector:loss',
    reason: 'Loss limit exceeded'
  });

  const event = db.queryOne(`
    SELECT * FROM events WHERE type = 'kill_switch' ORDER BY created_at DESC LIMIT 1
  `);

  assert.ok(event);
  const detail = JSON.parse(event.detail);
  assert.strictEqual(detail.type, 'kill_switch_triggered');
  assert.strictEqual(detail.triggeredBy, 'detector:loss');
});

test('trigger raises critical alert', () => {
  killSwitch.trigger({
    triggeredBy: 'detector:panic',
    reason: 'Panic button pressed'
  });

  const alert = db.queryOne(`
    SELECT * FROM outbox WHERE alert_key = 'kill_switch:activated'
  `);

  assert.ok(alert);
  assert.strictEqual(alert.severity, 'critical');
  assert.ok(alert.message.includes('KILL SWITCH ACTIVATED'));
  assert.ok(alert.message.includes('Panic button pressed'));
});

test('trigger prevents double activation', () => {
  killSwitch.trigger({ triggeredBy: 'first', reason: 'First trigger' });

  const second = killSwitch.trigger({ triggeredBy: 'second', reason: 'Second trigger' });

  assert.strictEqual(second.activated, false);
  assert.strictEqual(second.reason, 'already_active');
});

test('trigger alert includes what to do', () => {
  killSwitch.trigger({ triggeredBy: 'test', reason: 'Test' });

  const alert = db.queryOne(`
    SELECT * FROM outbox WHERE alert_key = 'kill_switch:activated'
  `);

  assert.ok(alert.message.includes('WHAT IS HAPPENING'));
  assert.ok(alert.message.includes('WHAT TO DO'));
  assert.ok(alert.message.includes('RUNBOOK'));
});

// ===========================================================================
// Execute Step - Cancel Children
// ===========================================================================

test('executeStep runs cancel children first', async () => {
  let cancelled = false;

  killSwitch.init({
    cancelChildren: async () => {
      cancelled = true;
      return { cancelled: 5 };
    }
  });

  killSwitch.trigger({ triggeredBy: 'test', reason: 'Test' });

  const result = await killSwitch.executeStep();

  assert.strictEqual(result.step, 'cancel_children');
  assert.strictEqual(result.outcome, killSwitch.STEP_OUTCOME.SUCCESS);
  assert.strictEqual(cancelled, true);
  assert.strictEqual(killSwitch.getState(), killSwitch.KILL_SWITCH_STATE.AWAITING_CANCEL_CONFIRM);
});

test('cancel children error proceeds to next step', async () => {
  killSwitch.init({
    cancelChildren: async () => {
      throw new Error('Broker disconnected');
    }
  });

  killSwitch.trigger({ triggeredBy: 'test', reason: 'Test' });

  const result = await killSwitch.executeStep();

  assert.strictEqual(result.outcome, killSwitch.STEP_OUTCOME.ERROR);
  assert.ok(result.error.includes('disconnected'));
  // Still proceeds
  assert.strictEqual(killSwitch.getState(), killSwitch.KILL_SWITCH_STATE.AWAITING_CANCEL_CONFIRM);
});

// ===========================================================================
// Execute Step - Await Cancel Confirm
// ===========================================================================

test('executeStep waits for cancel confirmation', async () => {
  let confirmCalls = 0;

  killSwitch.init({
    cancelChildren: async () => ({ cancelled: 3 }),
    getCancelStatus: async () => {
      confirmCalls++;
      return confirmCalls >= 2 ? { confirmed: true } : { confirmed: false, pending: 3 };
    }
  });

  killSwitch.trigger({ triggeredBy: 'test', reason: 'Test' });
  await killSwitch.executeStep(); // Cancel children

  // First poll - pending
  let result = await killSwitch.executeStep();
  assert.strictEqual(result.outcome, killSwitch.STEP_OUTCOME.PENDING);
  assert.strictEqual(result.pending, 3);

  // Second poll - confirmed
  result = await killSwitch.executeStep();
  assert.strictEqual(result.outcome, killSwitch.STEP_OUTCOME.SUCCESS);
  assert.strictEqual(killSwitch.getState(), killSwitch.KILL_SWITCH_STATE.FLATTENING);
});

test('cancel confirmation timeout proceeds anyway', async () => {
  killSwitch.init({
    cancelChildren: async () => ({}),
    getCancelStatus: async () => ({ confirmed: false, pending: 2 }),
    cancelConfirmTimeoutMs: 5000
  });

  killSwitch.trigger({ triggeredBy: 'test', reason: 'Test' });
  await killSwitch.executeStep(); // Cancel children

  // Advance past timeout
  clock.advanceTestTime(6000);

  const result = await killSwitch.executeStep();

  assert.strictEqual(result.outcome, killSwitch.STEP_OUTCOME.TIMEOUT);
  assert.strictEqual(killSwitch.getState(), killSwitch.KILL_SWITCH_STATE.FLATTENING);

  // Should have raised warning alert
  const alert = db.queryOne(`
    SELECT * FROM outbox WHERE alert_key = 'kill_switch:cancel_timeout'
  `);
  assert.ok(alert);
  assert.strictEqual(alert.severity, 'warning');
});

// ===========================================================================
// Execute Step - Flatten
// ===========================================================================

test('executeStep runs flatten after cancel confirm', async () => {
  let flattened = false;

  killSwitch.init({
    cancelChildren: async () => ({}),
    getCancelStatus: async () => ({ confirmed: true }),
    flattenPositions: async () => {
      flattened = true;
      return { ordersSubmitted: 3 };
    }
  });

  killSwitch.trigger({ triggeredBy: 'test', reason: 'Test' });
  await killSwitch.executeStep(); // Cancel children
  await killSwitch.executeStep(); // Await cancel confirm

  const result = await killSwitch.executeStep(); // Flatten

  assert.strictEqual(result.step, 'flatten');
  assert.strictEqual(result.outcome, killSwitch.STEP_OUTCOME.SUCCESS);
  assert.strictEqual(flattened, true);
  assert.strictEqual(killSwitch.getState(), killSwitch.KILL_SWITCH_STATE.AWAITING_FLAT_CONFIRM);
});

test('flatten error proceeds to await confirm', async () => {
  killSwitch.init({
    cancelChildren: async () => ({}),
    getCancelStatus: async () => ({ confirmed: true }),
    flattenPositions: async () => {
      throw new Error('Order rejected');
    }
  });

  killSwitch.trigger({ triggeredBy: 'test', reason: 'Test' });
  await killSwitch.executeStep(); // Cancel children
  await killSwitch.executeStep(); // Await cancel confirm

  const result = await killSwitch.executeStep(); // Flatten

  assert.strictEqual(result.outcome, killSwitch.STEP_OUTCOME.ERROR);
  // Still proceeds to poll
  assert.strictEqual(killSwitch.getState(), killSwitch.KILL_SWITCH_STATE.AWAITING_FLAT_CONFIRM);
});

// ===========================================================================
// Execute Step - Await Flat Confirm
// ===========================================================================

test('executeStep polls until flat', async () => {
  let pollCount = 0;

  killSwitch.init({
    cancelChildren: async () => ({}),
    getCancelStatus: async () => ({ confirmed: true }),
    flattenPositions: async () => ({}),
    getPositions: async () => {
      pollCount++;
      if (pollCount >= 3) {
        return []; // Flat
      }
      return [{ symbol: 'SPY', quantity: 100 }];
    }
  });

  killSwitch.trigger({ triggeredBy: 'test', reason: 'Test' });
  await killSwitch.executeStep(); // Cancel children
  await killSwitch.executeStep(); // Await cancel confirm
  await killSwitch.executeStep(); // Flatten

  // Poll 1 - still has positions
  let result = await killSwitch.executeStep();
  assert.strictEqual(result.outcome, killSwitch.STEP_OUTCOME.PENDING);
  assert.strictEqual(result.remainingPositions, 1);

  // Poll 2 - still has positions
  result = await killSwitch.executeStep();
  assert.strictEqual(result.outcome, killSwitch.STEP_OUTCOME.PENDING);

  // Poll 3 - flat
  result = await killSwitch.executeStep();
  assert.strictEqual(result.outcome, killSwitch.STEP_OUTCOME.SUCCESS);
  assert.strictEqual(killSwitch.getState(), killSwitch.KILL_SWITCH_STATE.COMPLETED);
});

test('flat confirmation logs completion event', async () => {
  killSwitch.init({
    cancelChildren: async () => ({}),
    getCancelStatus: async () => ({ confirmed: true }),
    flattenPositions: async () => ({}),
    getPositions: async () => []
  });

  killSwitch.trigger({ triggeredBy: 'test', reason: 'Test' });
  await killSwitch.executeStep(); // Cancel children
  await killSwitch.executeStep(); // Await cancel confirm
  await killSwitch.executeStep(); // Flatten
  await killSwitch.executeStep(); // Await flat confirm

  const event = db.queryOne(`
    SELECT * FROM events
    WHERE type = 'kill_switch'
    ORDER BY id DESC
    LIMIT 1
  `);

  const detail = JSON.parse(event.detail);
  assert.strictEqual(detail.type, 'kill_switch_completed');
});

test('flat confirmation sends completion alert', async () => {
  killSwitch.init({
    cancelChildren: async () => ({}),
    getCancelStatus: async () => ({ confirmed: true }),
    flattenPositions: async () => ({}),
    getPositions: async () => []
  });

  killSwitch.trigger({ triggeredBy: 'test', reason: 'Test' });
  await killSwitch.executeStep();
  await killSwitch.executeStep();
  await killSwitch.executeStep();
  await killSwitch.executeStep();

  const alert = db.queryOne(`
    SELECT * FROM outbox WHERE alert_key = 'kill_switch:completed'
  `);

  assert.ok(alert);
  assert.strictEqual(alert.severity, 'info');
  assert.ok(alert.message.includes('KILL SWITCH COMPLETED'));
  assert.ok(alert.message.includes('WHAT TO DO'));
});

test('flat confirmation timeout fails kill switch', async () => {
  killSwitch.init({
    cancelChildren: async () => ({}),
    getCancelStatus: async () => ({ confirmed: true }),
    flattenPositions: async () => ({}),
    getPositions: async () => [{ symbol: 'SPY', quantity: 100 }],
    flatConfirmTimeoutMs: 5000
  });

  killSwitch.trigger({ triggeredBy: 'test', reason: 'Test' });
  await killSwitch.executeStep(); // Cancel children
  await killSwitch.executeStep(); // Await cancel confirm
  await killSwitch.executeStep(); // Flatten

  // Advance past timeout
  clock.advanceTestTime(6000);

  const result = await killSwitch.executeStep();

  assert.strictEqual(result.outcome, killSwitch.STEP_OUTCOME.TIMEOUT);
  assert.strictEqual(killSwitch.getState(), killSwitch.KILL_SWITCH_STATE.FAILED);

  // Should have raised critical alert
  const alert = db.queryOne(`
    SELECT * FROM outbox WHERE alert_key = 'kill_switch:flat_timeout'
  `);
  assert.ok(alert);
  assert.strictEqual(alert.severity, 'critical');
  assert.ok(alert.message.includes('POSITIONS REMAIN'));
  assert.ok(alert.message.includes('SPY'));
});

// ===========================================================================
// Status
// ===========================================================================

test('getStatus returns comprehensive status', () => {
  killSwitch.trigger({ triggeredBy: 'test', reason: 'Test reason' });

  const status = killSwitch.getStatus();

  assert.strictEqual(status.state, killSwitch.KILL_SWITCH_STATE.CANCELLING_CHILDREN);
  assert.strictEqual(status.isActive, true);
  assert.strictEqual(status.triggeredBy, 'test');
  assert.strictEqual(status.reason, 'Test reason');
  assert.ok(status.activationTime);
});

test('isActive returns true when active', () => {
  killSwitch.trigger({ triggeredBy: 'test', reason: 'Test' });

  assert.strictEqual(killSwitch.isActive(), true);
});

test('isActive returns false when idle', () => {
  assert.strictEqual(killSwitch.isActive(), false);
});

test('isActive returns false when completed', async () => {
  killSwitch.init({
    getPositions: async () => []
  });

  killSwitch.trigger({ triggeredBy: 'test', reason: 'Test' });
  await killSwitch.executeStep();
  await killSwitch.executeStep();
  await killSwitch.executeStep();
  await killSwitch.executeStep();

  assert.strictEqual(killSwitch.getState(), killSwitch.KILL_SWITCH_STATE.COMPLETED);
  assert.strictEqual(killSwitch.isActive(), false);
});

// ===========================================================================
// Force Reset
// ===========================================================================

test('forceReset resets active kill switch', () => {
  killSwitch.trigger({ triggeredBy: 'test', reason: 'Test' });

  const result = killSwitch.forceReset({
    resetBy: 'operator:admin',
    reason: 'Manual recovery'
  });

  assert.strictEqual(result.reset, true);
  assert.strictEqual(result.previousState, killSwitch.KILL_SWITCH_STATE.CANCELLING_CHILDREN);
  assert.strictEqual(killSwitch.getState(), killSwitch.KILL_SWITCH_STATE.IDLE);
});

test('forceReset logs event', () => {
  killSwitch.trigger({ triggeredBy: 'test', reason: 'Test' });
  killSwitch.forceReset({ resetBy: 'operator:admin', reason: 'Recovery' });

  const event = db.queryOne(`
    SELECT * FROM events
    WHERE type = 'kill_switch'
    ORDER BY id DESC
    LIMIT 1
  `);

  const detail = JSON.parse(event.detail);
  assert.strictEqual(detail.type, 'kill_switch_force_reset');
  assert.strictEqual(detail.resetBy, 'operator:admin');
});

// ===========================================================================
// History
// ===========================================================================

test('getHistory returns kill switch events', () => {
  killSwitch.trigger({ triggeredBy: 'first', reason: 'First' });
  killSwitch.forceReset({ resetBy: 'admin', reason: 'Reset' });

  clock.advanceTestTime(1000);

  killSwitch.trigger({ triggeredBy: 'second', reason: 'Second' });

  const history = killSwitch.getHistory();

  assert.ok(history.length >= 3);
  assert.strictEqual(history[0].detail.type, 'kill_switch_triggered');
  assert.strictEqual(history[0].detail.triggeredBy, 'second');
});

// ===========================================================================
// Run to Completion
// ===========================================================================

test('runToCompletion runs full sequence', async () => {
  killSwitch.init({
    cancelChildren: async () => ({ cancelled: 2 }),
    getCancelStatus: async () => ({ confirmed: true }),
    flattenPositions: async () => ({ submitted: 2 }),
    getPositions: async () => []
  });

  killSwitch.trigger({ triggeredBy: 'test', reason: 'Test' });

  const result = await killSwitch.runToCompletion();

  assert.strictEqual(result.success, true);
  assert.strictEqual(result.state, killSwitch.KILL_SWITCH_STATE.COMPLETED);
  assert.ok(result.stepResults.length >= 4);
});

test('runToCompletion returns on pending', async () => {
  let pollCount = 0;

  killSwitch.init({
    cancelChildren: async () => ({}),
    getCancelStatus: async () => ({ confirmed: true }),
    flattenPositions: async () => ({}),
    getPositions: async () => {
      pollCount++;
      return [{ symbol: 'SPY', quantity: 100 }]; // Never flat
    }
  });

  killSwitch.trigger({ triggeredBy: 'test', reason: 'Test' });

  const result = await killSwitch.runToCompletion();

  // Should stop on first pending
  assert.strictEqual(result.success, false);
  assert.strictEqual(result.state, killSwitch.KILL_SWITCH_STATE.AWAITING_FLAT_CONFIRM);
});

// ===========================================================================
// No Callbacks (Testing Mode)
// ===========================================================================

test('without callbacks it FAILS loudly instead of reporting success', async () => {
  // No init - no callbacks. This used to end COMPLETED with every step
  // recorded as success ("no_callback"), i.e. a false "all flat".

  killSwitch.trigger({ triggeredBy: 'test', reason: 'Test' });

  await killSwitch.executeStep(); // Cancel children: error, not wired
  await killSwitch.executeStep(); // Await cancel: error, not wired
  await killSwitch.executeStep(); // Flatten: error, not wired
  await killSwitch.executeStep(); // Await flat: FAILED, cannot confirm

  assert.strictEqual(killSwitch.getState(), killSwitch.KILL_SWITCH_STATE.FAILED);
  const status = killSwitch.getStatus();
  const results = status.stepResults || [];
  assert.ok(results.every(r => r.outcome !== 'success'), 'a step without a callback recorded success');
});

// ===========================================================================
// Step Results Recorded
// ===========================================================================

test('step results are recorded in status', async () => {
  killSwitch.init({
    cancelChildren: async () => ({ cancelled: 5 }),
    getCancelStatus: async () => ({ confirmed: true }),
    flattenPositions: async () => ({ submitted: 3 }),
    getPositions: async () => []
  });

  killSwitch.trigger({ triggeredBy: 'test', reason: 'Test' });
  await killSwitch.runToCompletion();

  const status = killSwitch.getStatus();

  assert.ok(status.stepResults.length >= 4);

  const steps = status.stepResults.map(s => s.step);
  assert.ok(steps.includes('cancel_children'));
  assert.ok(steps.includes('await_cancel_confirm'));
  assert.ok(steps.includes('flatten'));
  assert.ok(steps.includes('await_flat_confirm'));
});

// ===========================================================================
// Run tests
// ===========================================================================

async function runTests() {
  console.log('\n=== Kill Switch Tests (Phase 8) ===\n');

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
