'use strict';

/**
 * Tests for deferred tasks (durable one-shot tasks).
 *
 * Exit criteria verified:
 * - A deferred task written before a simulated crash fires correctly after restart
 */

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const deferredTasks = require('../../src/scheduler/deferred-tasks');

// Test database path
const TEST_DB_PATH = path.join(__dirname, '../../data/test-deferred-tasks.db');
const MIGRATIONS_DIR = path.join(__dirname, '../../migrations');

// Test utilities
function setupTestDb() {
  if (fs.existsSync(TEST_DB_PATH)) {
    fs.unlinkSync(TEST_DB_PATH);
  }
  db.initDb({ path: TEST_DB_PATH });
  const migrations = require('../../src/core/migrations');
  migrations.migrateUp(MIGRATIONS_DIR);
}

function teardownTestDb() {
  db.closeDb();
  if (fs.existsSync(TEST_DB_PATH)) {
    fs.unlinkSync(TEST_DB_PATH);
  }
  clock.resetToLive();
  deferredTasks.clearHandlers();
  deferredTasks.clearExecutionLog();
}

// Simulate a process restart by resetting in-memory state but keeping DB
function simulateRestart() {
  deferredTasks.clearHandlers();
  deferredTasks.clearExecutionLog();
}

// Test runner
let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    setupTestDb();
    await fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (err) {
    console.log(`  ✗ ${name}`);
    console.log(`    Error: ${err.message}`);
    failed++;
  } finally {
    teardownTestDb();
  }
}

async function runTests() {
  console.log('\nDeferred Tasks Tests');
  console.log('═'.repeat(50));

  // ─────────────────────────────────────────────────────────────────
  // Basic scheduling
  // ─────────────────────────────────────────────────────────────────

  await test('schedule creates a deferred task', () => {
    const baseTime = Date.UTC(2024, 0, 15, 12, 0, 0);
    clock.setTestTime(baseTime);

    const taskId = deferredTasks.schedule({
      taskType: 'test_task',
      payload: { foo: 'bar' },
      runAfter: baseTime + 5000
    });

    assert.ok(taskId > 0);

    const task = deferredTasks.getTask(taskId);
    assert.strictEqual(task.task_type, 'test_task');
    assert.strictEqual(JSON.parse(task.payload).foo, 'bar');
    assert.strictEqual(task.run_after, baseTime + 5000);
    assert.strictEqual(task.consumed_at, null);
  });

  await test('scheduleAfter creates task with delay', () => {
    const baseTime = Date.UTC(2024, 0, 15, 12, 0, 0);
    clock.setTestTime(baseTime);

    const taskId = deferredTasks.scheduleAfter('delayed_task', { value: 42 }, 10000);

    const task = deferredTasks.getTask(taskId);
    assert.strictEqual(task.task_type, 'delayed_task');
    assert.strictEqual(task.run_after, baseTime + 10000);
  });

  await test('schedule requires taskType', () => {
    assert.throws(() => {
      deferredTasks.schedule({
        payload: {},
        runAfter: Date.now() + 1000
      });
    }, /taskType is required/);
  });

  await test('schedule requires runAfter', () => {
    assert.throws(() => {
      deferredTasks.schedule({
        taskType: 'test'
      });
    }, /runAfter is required/);
  });

  // ─────────────────────────────────────────────────────────────────
  // Task execution
  // ─────────────────────────────────────────────────────────────────

  await test('pending task executes when time arrives', async () => {
    let executed = false;
    let receivedPayload = null;

    deferredTasks.registerHandler('exec_test', async (ctx) => {
      executed = true;
      receivedPayload = ctx.payload;
    });

    const baseTime = Date.UTC(2024, 0, 15, 12, 0, 0);
    clock.setTestTime(baseTime);

    deferredTasks.schedule({
      taskType: 'exec_test',
      payload: { message: 'hello' },
      runAfter: baseTime
    });

    const results = await deferredTasks.processPending(baseTime);

    assert.strictEqual(results.length, 1);
    assert.strictEqual(results[0].outcome, 'success');
    assert.strictEqual(executed, true);
    assert.strictEqual(receivedPayload.message, 'hello');
  });

  await test('task not executed before runAfter time', async () => {
    let executed = false;

    deferredTasks.registerHandler('timing_test', async () => {
      executed = true;
    });

    const baseTime = Date.UTC(2024, 0, 15, 12, 0, 0);
    clock.setTestTime(baseTime);

    deferredTasks.schedule({
      taskType: 'timing_test',
      payload: {},
      runAfter: baseTime + 10000  // 10 seconds in the future
    });

    const results = await deferredTasks.processPending(baseTime);

    assert.strictEqual(results.length, 0);
    assert.strictEqual(executed, false);
  });

  await test('executed task is marked consumed', async () => {
    deferredTasks.registerHandler('consume_test', async () => {});

    const baseTime = Date.UTC(2024, 0, 15, 12, 0, 0);
    clock.setTestTime(baseTime);

    const taskId = deferredTasks.schedule({
      taskType: 'consume_test',
      payload: {},
      runAfter: baseTime
    });

    await deferredTasks.processPending(baseTime);

    const task = deferredTasks.getTask(taskId);
    assert.ok(task.consumed_at !== null);
    assert.strictEqual(task.consumed_at, baseTime);
  });

  await test('consumed task is not executed again', async () => {
    let execCount = 0;

    deferredTasks.registerHandler('no_double_exec', async () => {
      execCount++;
    });

    const baseTime = Date.UTC(2024, 0, 15, 12, 0, 0);
    clock.setTestTime(baseTime);

    deferredTasks.schedule({
      taskType: 'no_double_exec',
      payload: {},
      runAfter: baseTime
    });

    // Execute twice
    await deferredTasks.processPending(baseTime);
    await deferredTasks.processPending(baseTime);

    assert.strictEqual(execCount, 1);
  });

  // ─────────────────────────────────────────────────────────────────
  // CRITICAL: Restart survival
  // ─────────────────────────────────────────────────────────────────

  await test('task survives simulated restart and executes', async () => {
    // Phase 1: Schedule task before "crash"
    const baseTime = Date.UTC(2024, 0, 15, 12, 0, 0);
    clock.setTestTime(baseTime);

    deferredTasks.registerHandler('restart_test', async () => {});

    const taskId = deferredTasks.schedule({
      taskType: 'restart_test',
      payload: { important: 'data' },
      runAfter: baseTime + 5000
    });

    // Verify task is in DB before "crash"
    const beforeCrash = deferredTasks.getTask(taskId);
    assert.strictEqual(beforeCrash.consumed_at, null);

    // Phase 2: Simulate crash (clear in-memory state, keep DB)
    simulateRestart();

    // Phase 3: After restart, time has advanced
    const afterRestartTime = baseTime + 6000;
    clock.setTestTime(afterRestartTime);

    // Re-register handler (as would happen on restart)
    let executed = false;
    let receivedPayload = null;

    deferredTasks.registerHandler('restart_test', async (ctx) => {
      executed = true;
      receivedPayload = ctx.payload;
    });

    // Phase 4: Process pending tasks
    const results = await deferredTasks.processPending(afterRestartTime);

    // Verify task executed correctly
    assert.strictEqual(results.length, 1);
    assert.strictEqual(results[0].outcome, 'success');
    assert.strictEqual(executed, true);
    assert.strictEqual(receivedPayload.important, 'data');

    // Verify task is now consumed
    const afterExec = deferredTasks.getTask(taskId);
    assert.ok(afterExec.consumed_at !== null);
  });

  await test('multiple tasks survive restart and execute in order', async () => {
    const baseTime = Date.UTC(2024, 0, 15, 12, 0, 0);
    clock.setTestTime(baseTime);

    deferredTasks.registerHandler('multi_restart', async () => {});

    // Schedule 3 tasks at different times
    deferredTasks.schedule({
      taskType: 'multi_restart',
      payload: { order: 1 },
      runAfter: baseTime + 1000
    });
    deferredTasks.schedule({
      taskType: 'multi_restart',
      payload: { order: 2 },
      runAfter: baseTime + 2000
    });
    deferredTasks.schedule({
      taskType: 'multi_restart',
      payload: { order: 3 },
      runAfter: baseTime + 3000
    });

    // Simulate crash
    simulateRestart();

    // After restart, all tasks are due
    const afterRestartTime = baseTime + 5000;
    clock.setTestTime(afterRestartTime);

    const executionOrder = [];
    deferredTasks.registerHandler('multi_restart', async (ctx) => {
      executionOrder.push(ctx.payload.order);
    });

    const results = await deferredTasks.processPending(afterRestartTime);

    // All 3 should execute in order (by run_after)
    assert.strictEqual(results.length, 3);
    assert.deepStrictEqual(executionOrder, [1, 2, 3]);
  });

  await test('unconsumed tasks are recoverable after restart', async () => {
    const baseTime = Date.UTC(2024, 0, 15, 12, 0, 0);
    clock.setTestTime(baseTime);

    deferredTasks.registerHandler('recovery_test', async () => {});

    // Schedule a task
    const taskId = deferredTasks.schedule({
      taskType: 'recovery_test',
      payload: { recovery: true },
      runAfter: baseTime + 1000
    });

    // Simulate crash
    simulateRestart();

    // After restart, check getAllPending
    const pending = deferredTasks.getAllPending();
    assert.strictEqual(pending.length, 1);
    assert.strictEqual(pending[0].id, taskId);
    assert.strictEqual(JSON.parse(pending[0].payload).recovery, true);
  });

  // ─────────────────────────────────────────────────────────────────
  // Error handling
  // ─────────────────────────────────────────────────────────────────

  await test('task without handler records no_handler outcome', async () => {
    const baseTime = Date.UTC(2024, 0, 15, 12, 0, 0);
    clock.setTestTime(baseTime);

    const taskId = deferredTasks.schedule({
      taskType: 'unregistered_handler',
      payload: {},
      runAfter: baseTime
    });

    const results = await deferredTasks.processPending(baseTime);

    assert.strictEqual(results.length, 1);
    assert.strictEqual(results[0].outcome, 'no_handler');

    // Task should still be consumed to prevent infinite retry
    const task = deferredTasks.getTask(taskId);
    assert.ok(task.consumed_at !== null);
  });

  await test('handler error is recorded but task is consumed', async () => {
    deferredTasks.registerHandler('error_test', async () => {
      throw new Error('Intentional failure');
    });

    const baseTime = Date.UTC(2024, 0, 15, 12, 0, 0);
    clock.setTestTime(baseTime);

    const taskId = deferredTasks.schedule({
      taskType: 'error_test',
      payload: {},
      runAfter: baseTime
    });

    const results = await deferredTasks.processPending(baseTime);

    assert.strictEqual(results.length, 1);
    assert.strictEqual(results[0].outcome, 'error');
    assert.ok(results[0].error.includes('Intentional failure'));

    // Task should be consumed (no automatic retry)
    const task = deferredTasks.getTask(taskId);
    assert.ok(task.consumed_at !== null);
  });

  await test('invalid JSON payload records invalid_payload outcome', async () => {
    const baseTime = Date.UTC(2024, 0, 15, 12, 0, 0);
    clock.setTestTime(baseTime);

    // Manually insert task with invalid JSON
    db.run(
      `INSERT INTO deferred_tasks (task_type, payload, run_after, created_at)
       VALUES (?, ?, ?, ?)`,
      ['invalid_json_test', 'not{valid:json', baseTime, baseTime]
    );

    deferredTasks.registerHandler('invalid_json_test', async () => {});

    const results = await deferredTasks.processPending(baseTime);

    assert.strictEqual(results.length, 1);
    assert.strictEqual(results[0].outcome, 'invalid_payload');
  });

  // ─────────────────────────────────────────────────────────────────
  // Task management
  // ─────────────────────────────────────────────────────────────────

  await test('cancel prevents task execution', async () => {
    let executed = false;

    deferredTasks.registerHandler('cancel_test', async () => {
      executed = true;
    });

    const baseTime = Date.UTC(2024, 0, 15, 12, 0, 0);
    clock.setTestTime(baseTime);

    const taskId = deferredTasks.schedule({
      taskType: 'cancel_test',
      payload: {},
      runAfter: baseTime
    });

    const cancelled = deferredTasks.cancel(taskId);
    assert.strictEqual(cancelled, true);

    const results = await deferredTasks.processPending(baseTime);
    assert.strictEqual(results.length, 0);
    assert.strictEqual(executed, false);
  });

  await test('getPendingCounts returns correct counts', () => {
    const baseTime = Date.UTC(2024, 0, 15, 12, 0, 0);
    clock.setTestTime(baseTime);

    deferredTasks.schedule({ taskType: 'type_a', payload: {}, runAfter: baseTime });
    deferredTasks.schedule({ taskType: 'type_a', payload: {}, runAfter: baseTime });
    deferredTasks.schedule({ taskType: 'type_b', payload: {}, runAfter: baseTime });

    const counts = deferredTasks.getPendingCounts();
    assert.strictEqual(counts.type_a, 2);
    assert.strictEqual(counts.type_b, 1);
  });

  await test('cleanup removes old consumed tasks', async () => {
    deferredTasks.registerHandler('cleanup_test', async () => {});

    const baseTime = Date.UTC(2024, 0, 15, 12, 0, 0);
    clock.setTestTime(baseTime);

    const taskId = deferredTasks.schedule({
      taskType: 'cleanup_test',
      payload: {},
      runAfter: baseTime
    });

    await deferredTasks.processPending(baseTime);

    // Advance time past retention window
    clock.setTestTime(baseTime + 86400000 * 8); // 8 days later

    const removed = deferredTasks.cleanup(86400000 * 7); // 7 day retention
    assert.strictEqual(removed, 1);

    const task = deferredTasks.getTask(taskId);
    assert.strictEqual(task, undefined);
  });

  // ─────────────────────────────────────────────────────────────────
  // Execution log
  // ─────────────────────────────────────────────────────────────────

  await test('execution log contains required fields', async () => {
    deferredTasks.registerHandler('log_fields_test', async () => {});

    const baseTime = Date.UTC(2024, 0, 15, 12, 0, 0);
    clock.setTestTime(baseTime);

    deferredTasks.schedule({
      taskType: 'log_fields_test',
      payload: {},
      runAfter: baseTime
    });

    await deferredTasks.processPending(baseTime);

    const log = deferredTasks.getExecutionLog();
    const entry = log[0];

    assert.ok('taskId' in entry);
    assert.ok('taskType' in entry);
    assert.ok('scheduledTime' in entry);
    assert.ok('actualTime' in entry);
    assert.ok('missedBy' in entry);
    assert.ok('outcome' in entry);
  });

  // ─────────────────────────────────────────────────────────────────
  // Summary
  // ─────────────────────────────────────────────────────────────────

  console.log('\n' + '─'.repeat(50));
  console.log(`Results: ${passed} passed, ${failed} failed`);

  return failed === 0;
}

// Run if executed directly
if (require.main === module) {
  runTests()
    .then(success => process.exit(success ? 0 : 1))
    .catch(err => {
      console.error('Test runner error:', err);
      process.exit(1);
    });
}

module.exports = { runTests };
