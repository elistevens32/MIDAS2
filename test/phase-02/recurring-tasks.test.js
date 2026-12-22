'use strict';

/**
 * Tests for recurring tasks with catch-up policies.
 *
 * Exit criteria verified:
 * - Each catch-up policy behaves as declared: skip skips, run_late fires,
 *   reduce_only escalates to reduce_only mode
 * - Every tick decision logged, including tasks that were due but skipped,
 *   with the reason
 */

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const recurringTasks = require('../../src/scheduler/recurring-tasks');

// Test database path
const TEST_DB_PATH = path.join(__dirname, '../../data/test-recurring-tasks.db');
const MIGRATIONS_DIR = path.join(__dirname, '../../migrations');

// Test utilities
function setupTestDb() {
  // Clean up any existing test database
  if (fs.existsSync(TEST_DB_PATH)) {
    fs.unlinkSync(TEST_DB_PATH);
  }

  // Initialize database
  db.initDb({ path: TEST_DB_PATH });

  // Run migrations
  const migrations = require('../../src/core/migrations');
  migrations.migrateUp(MIGRATIONS_DIR);

  // These tests drive the task engine with their own tasks; drop the ones
  // migrations seed (336 connection_daily_reset, 380 decision_log_rollup).
  db.run('DELETE FROM scheduled_tasks');
}

function teardownTestDb() {
  db.closeDb();
  if (fs.existsSync(TEST_DB_PATH)) {
    fs.unlinkSync(TEST_DB_PATH);
  }
  clock.resetToLive();
  recurringTasks.clearHandlers();
  recurringTasks.clearExecutionLog();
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
  console.log('\nRecurring Tasks Tests');
  console.log('═'.repeat(50));

  // ─────────────────────────────────────────────────────────────────
  // Basic task management
  // ─────────────────────────────────────────────────────────────────

  await test('upsertTask creates a new task', () => {
    const task = recurringTasks.upsertTask({
      id: 'test_task_1',
      name: 'test_handler',
      schedule: '*/5 * * * *',
      catch_up_policy: 'skip'
    });

    assert.strictEqual(task.id, 'test_task_1');
    assert.strictEqual(task.name, 'test_handler');
    assert.strictEqual(task.schedule, '*/5 * * * *');
    assert.strictEqual(task.catch_up_policy, 'skip');
    assert.strictEqual(task.enabled, 1);
  });

  await test('upsertTask updates an existing task', () => {
    recurringTasks.upsertTask({
      id: 'test_task_1',
      name: 'test_handler',
      schedule: '*/5 * * * *',
      catch_up_policy: 'skip'
    });

    const updated = recurringTasks.upsertTask({
      id: 'test_task_1',
      name: 'test_handler',
      schedule: '*/10 * * * *',
      catch_up_policy: 'run_late'
    });

    assert.strictEqual(updated.schedule, '*/10 * * * *');
    assert.strictEqual(updated.catch_up_policy, 'run_late');

    // Should still be only one task
    const tasks = recurringTasks.loadTasks();
    assert.strictEqual(tasks.length, 1);
  });

  await test('loadTasks only returns enabled tasks', () => {
    recurringTasks.upsertTask({
      id: 'enabled_task',
      name: 'handler',
      schedule: '*/5 * * * *',
      catch_up_policy: 'skip',
      enabled: 1
    });

    recurringTasks.upsertTask({
      id: 'disabled_task',
      name: 'handler',
      schedule: '*/5 * * * *',
      catch_up_policy: 'skip',
      enabled: 0
    });

    const tasks = recurringTasks.loadTasks();
    assert.strictEqual(tasks.length, 1);
    assert.strictEqual(tasks[0].id, 'enabled_task');
  });

  // ─────────────────────────────────────────────────────────────────
  // Task execution
  // ─────────────────────────────────────────────────────────────────

  await test('task with registered handler executes successfully', async () => {
    let executedWith = null;

    recurringTasks.registerHandler('test_handler', async (ctx) => {
      executedWith = ctx;
    });

    const baseTime = Date.UTC(2024, 0, 15, 12, 0, 0); // Jan 15, 2024 12:00 UTC
    clock.setTestTime(baseTime);

    recurringTasks.upsertTask({
      id: 'exec_test',
      name: 'test_handler',
      schedule: '0 12 * * *',  // Noon UTC daily
      catch_up_policy: 'skip'
    });

    // Set next_run_at to now
    recurringTasks.updateTaskRun('exec_test', null, baseTime);

    const results = await recurringTasks.evaluateTick(baseTime);

    assert.strictEqual(results.length, 1);
    assert.strictEqual(results[0].outcome, 'success');
    assert.strictEqual(executedWith.taskId, 'exec_test');
    assert.strictEqual(executedWith.taskName, 'test_handler');
  });

  await test('task without handler records no_handler outcome', async () => {
    const baseTime = Date.UTC(2024, 0, 15, 12, 0, 0);
    clock.setTestTime(baseTime);

    recurringTasks.upsertTask({
      id: 'no_handler_test',
      name: 'unregistered_handler',
      schedule: '0 12 * * *',
      catch_up_policy: 'skip'
    });

    recurringTasks.updateTaskRun('no_handler_test', null, baseTime);

    const results = await recurringTasks.evaluateTick(baseTime);

    assert.strictEqual(results.length, 1);
    assert.strictEqual(results[0].outcome, 'no_handler');
    assert.ok(results[0].reason.includes('No handler registered'));
  });

  // ─────────────────────────────────────────────────────────────────
  // Catch-up policy: skip
  // ─────────────────────────────────────────────────────────────────

  await test('skip policy skips missed tasks', async () => {
    let executed = false;

    recurringTasks.registerHandler('skip_test', async () => {
      executed = true;
    });

    const scheduledTime = Date.UTC(2024, 0, 15, 12, 0, 0);
    const currentTime = scheduledTime + 30000; // 30 seconds late (beyond threshold)
    clock.setTestTime(currentTime);

    recurringTasks.upsertTask({
      id: 'skip_task',
      name: 'skip_test',
      schedule: '0 12 * * *',
      catch_up_policy: 'skip'
    });

    recurringTasks.updateTaskRun('skip_task', null, scheduledTime);

    const results = await recurringTasks.evaluateTick(currentTime);

    assert.strictEqual(results.length, 1);
    assert.strictEqual(results[0].outcome, 'skipped');
    assert.strictEqual(executed, false, 'Task should not have executed');
    assert.ok(results[0].reason.includes('policy is skip'));
  });

  await test('skip policy logs reason for skipping', async () => {
    recurringTasks.registerHandler('skip_test', async () => {});

    const scheduledTime = Date.UTC(2024, 0, 15, 12, 0, 0);
    const currentTime = scheduledTime + 10000; // 10 seconds late
    clock.setTestTime(currentTime);

    recurringTasks.upsertTask({
      id: 'skip_log_task',
      name: 'skip_test',
      schedule: '0 12 * * *',
      catch_up_policy: 'skip'
    });

    recurringTasks.updateTaskRun('skip_log_task', null, scheduledTime);

    await recurringTasks.evaluateTick(currentTime);

    const log = recurringTasks.getExecutionLog();
    assert.strictEqual(log.length, 1);
    assert.strictEqual(log[0].outcome, 'skipped');
    assert.ok(log[0].missedBy > 0);
    assert.ok(log[0].reason !== null);
  });

  // ─────────────────────────────────────────────────────────────────
  // Catch-up policy: run_late
  // ─────────────────────────────────────────────────────────────────

  await test('run_late policy executes missed tasks', async () => {
    let executed = false;

    recurringTasks.registerHandler('run_late_test', async () => {
      executed = true;
    });

    const scheduledTime = Date.UTC(2024, 0, 15, 12, 0, 0);
    const currentTime = scheduledTime + 30000; // 30 seconds late
    clock.setTestTime(currentTime);

    recurringTasks.upsertTask({
      id: 'run_late_task',
      name: 'run_late_test',
      schedule: '0 12 * * *',
      catch_up_policy: 'run_late'
    });

    recurringTasks.updateTaskRun('run_late_task', null, scheduledTime);

    const results = await recurringTasks.evaluateTick(currentTime);

    assert.strictEqual(results.length, 1);
    assert.strictEqual(results[0].outcome, 'success');
    assert.strictEqual(executed, true, 'Task should have executed');
    assert.ok(results[0].reason.includes('running late'));
  });

  await test('run_late policy records late execution in log', async () => {
    recurringTasks.registerHandler('run_late_test', async () => {});

    const scheduledTime = Date.UTC(2024, 0, 15, 12, 0, 0);
    const currentTime = scheduledTime + 10000;
    clock.setTestTime(currentTime);

    recurringTasks.upsertTask({
      id: 'run_late_log_task',
      name: 'run_late_test',
      schedule: '0 12 * * *',
      catch_up_policy: 'run_late'
    });

    recurringTasks.updateTaskRun('run_late_log_task', null, scheduledTime);

    await recurringTasks.evaluateTick(currentTime);

    const log = recurringTasks.getExecutionLog();
    assert.strictEqual(log.length, 1);
    assert.strictEqual(log[0].outcome, 'success');
    assert.ok(log[0].missedBy > 0);
  });

  // ─────────────────────────────────────────────────────────────────
  // Catch-up policy: reduce_only
  // ─────────────────────────────────────────────────────────────────

  await test('reduce_only policy escalates on missed tasks', async () => {
    let escalationCalled = false;
    let escalationCause = null;

    recurringTasks.setModeEscalationCallback(async (cause) => {
      escalationCalled = true;
      escalationCause = cause;
    });

    recurringTasks.registerHandler('critical_test', async () => {});

    const scheduledTime = Date.UTC(2024, 0, 15, 12, 0, 0);
    const currentTime = scheduledTime + 30000; // 30 seconds late
    clock.setTestTime(currentTime);

    recurringTasks.upsertTask({
      id: 'critical_task',
      name: 'critical_test',
      schedule: '0 12 * * *',
      catch_up_policy: 'reduce_only'
    });

    recurringTasks.updateTaskRun('critical_task', null, scheduledTime);

    const results = await recurringTasks.evaluateTick(currentTime);

    assert.strictEqual(results.length, 1);
    assert.strictEqual(results[0].outcome, 'escalated');
    assert.strictEqual(escalationCalled, true);
    assert.strictEqual(escalationCause.cause, 'missed_critical_task');
    assert.strictEqual(escalationCause.taskId, 'critical_task');
  });

  await test('reduce_only policy logs escalation with reason', async () => {
    recurringTasks.setModeEscalationCallback(async () => {});
    recurringTasks.registerHandler('critical_test', async () => {});

    const scheduledTime = Date.UTC(2024, 0, 15, 12, 0, 0);
    const currentTime = scheduledTime + 10000;
    clock.setTestTime(currentTime);

    recurringTasks.upsertTask({
      id: 'critical_log_task',
      name: 'critical_test',
      schedule: '0 12 * * *',
      catch_up_policy: 'reduce_only'
    });

    recurringTasks.updateTaskRun('critical_log_task', null, scheduledTime);

    await recurringTasks.evaluateTick(currentTime);

    const log = recurringTasks.getExecutionLog();
    assert.strictEqual(log.length, 1);
    assert.strictEqual(log[0].outcome, 'escalated');
    assert.ok(log[0].reason.includes('reduce_only'));
  });

  // ─────────────────────────────────────────────────────────────────
  // Execution logging
  // ─────────────────────────────────────────────────────────────────

  await test('execution log includes all required fields', async () => {
    recurringTasks.registerHandler('log_test', async () => {});

    const baseTime = Date.UTC(2024, 0, 15, 12, 0, 0);
    clock.setTestTime(baseTime);

    recurringTasks.upsertTask({
      id: 'log_fields_task',
      name: 'log_test',
      schedule: '0 12 * * *',
      catch_up_policy: 'skip'
    });

    recurringTasks.updateTaskRun('log_fields_task', null, baseTime);

    await recurringTasks.evaluateTick(baseTime);

    const log = recurringTasks.getExecutionLog();
    const entry = log[0];

    assert.ok('taskId' in entry);
    assert.ok('taskName' in entry);
    assert.ok('scheduledTime' in entry);
    assert.ok('actualTime' in entry);
    assert.ok('missedBy' in entry);
    assert.ok('policy' in entry);
    assert.ok('outcome' in entry);
  });

  await test('execution log records handler errors', async () => {
    recurringTasks.registerHandler('error_test', async () => {
      throw new Error('Handler failed intentionally');
    });

    const baseTime = Date.UTC(2024, 0, 15, 12, 0, 0);
    clock.setTestTime(baseTime);

    recurringTasks.upsertTask({
      id: 'error_task',
      name: 'error_test',
      schedule: '0 12 * * *',
      catch_up_policy: 'skip'
    });

    recurringTasks.updateTaskRun('error_task', null, baseTime);

    const results = await recurringTasks.evaluateTick(baseTime);

    assert.strictEqual(results[0].outcome, 'error');
    assert.ok(results[0].error.includes('Handler failed'));
  });

  // ─────────────────────────────────────────────────────────────────
  // Task scheduling
  // ─────────────────────────────────────────────────────────────────

  await test('calculateNextRun works with cron expressions', () => {
    const task = recurringTasks.upsertTask({
      id: 'cron_calc_task',
      name: 'handler',
      schedule: '0 12 * * *',  // Noon UTC daily
      catch_up_policy: 'skip'
    });

    const baseTime = Date.UTC(2024, 0, 15, 10, 0, 0); // 10:00 AM
    const nextRun = recurringTasks.calculateNextRun(task, baseTime);

    // Should be noon same day
    const expected = Date.UTC(2024, 0, 15, 12, 0, 0);
    assert.strictEqual(nextRun, expected);
  });

  await test('task next_run_at is updated after execution', async () => {
    recurringTasks.registerHandler('update_test', async () => {});

    const baseTime = Date.UTC(2024, 0, 15, 12, 0, 0);
    clock.setTestTime(baseTime);

    recurringTasks.upsertTask({
      id: 'update_next_task',
      name: 'update_test',
      schedule: '0 12 * * *',
      catch_up_policy: 'skip'
    });

    recurringTasks.updateTaskRun('update_next_task', null, baseTime);

    await recurringTasks.evaluateTick(baseTime);

    const task = recurringTasks.getTask('update_next_task');
    assert.strictEqual(task.last_run_at, baseTime);
    assert.ok(task.next_run_at > baseTime);
  });

  // ─────────────────────────────────────────────────────────────────
  // Enable/disable tasks
  // ─────────────────────────────────────────────────────────────────

  await test('disableTask prevents task from running', async () => {
    let executed = false;

    recurringTasks.registerHandler('disable_test', async () => {
      executed = true;
    });

    const baseTime = Date.UTC(2024, 0, 15, 12, 0, 0);
    clock.setTestTime(baseTime);

    recurringTasks.upsertTask({
      id: 'disable_task',
      name: 'disable_test',
      schedule: '0 12 * * *',
      catch_up_policy: 'skip'
    });

    recurringTasks.updateTaskRun('disable_task', null, baseTime);
    recurringTasks.disableTask('disable_task');

    const results = await recurringTasks.evaluateTick(baseTime);

    assert.strictEqual(results.length, 0);
    assert.strictEqual(executed, false);
  });

  await test('enableTask allows task to run again', async () => {
    let executed = false;

    recurringTasks.registerHandler('enable_test', async () => {
      executed = true;
    });

    const baseTime = Date.UTC(2024, 0, 15, 12, 0, 0);
    clock.setTestTime(baseTime);

    recurringTasks.upsertTask({
      id: 'enable_task',
      name: 'enable_test',
      schedule: '0 12 * * *',
      catch_up_policy: 'skip',
      enabled: 0
    });

    recurringTasks.updateTaskRun('enable_task', null, baseTime);
    recurringTasks.enableTask('enable_task');

    const results = await recurringTasks.evaluateTick(baseTime);

    assert.strictEqual(results.length, 1);
    assert.strictEqual(executed, true);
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
