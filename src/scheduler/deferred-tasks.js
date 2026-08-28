'use strict';

/**
 * Deferred tasks module - durable one-shot tasks that survive restart.
 *
 * Standing Constraints applied:
 * - #7: All times UTC via clock.js
 * - #22: No bare setInterval/setTimeout - works with the tick loop
 *
 * Key property: tasks written to the database before crash will be
 * executed after restart. This is the durability guarantee.
 *
 * Use cases:
 * - Delayed order cancellation
 * - Scheduled notifications
 * - Post-event cleanup
 * - Retry with delay
 */

const db = require('../core/db');
const clock = require('../core/clock');

// Task handlers registered at runtime
const taskHandlers = new Map();

// Execution log for this session
const executionLog = [];

/**
 * Register a deferred task handler.
 *
 * @param {string} taskType - The task type identifier
 * @param {Function} handler - Async function(payload) to execute the task
 */
function registerHandler(taskType, handler) {
  if (typeof handler !== 'function') {
    throw new Error(`Handler for ${taskType} must be a function`);
  }
  taskHandlers.set(taskType, handler);
}

/**
 * Get all registered handlers.
 *
 * @returns {Array} Array of registered handler names
 */
function getRegisteredHandlers() {
  return Array.from(taskHandlers.keys());
}

/**
 * Clear all handlers (for testing).
 */
function clearHandlers() {
  taskHandlers.clear();
}

/**
 * Schedule a deferred task.
 *
 * @param {object} task - Task definition
 * @param {string} task.taskType - Handler type to execute
 * @param {object} task.payload - JSON-serializable payload for the handler
 * @param {number} task.runAfter - UTC epoch ms when to run
 * @returns {number} The inserted task ID
 */
function schedule(task) {
  const { taskType, payload, runAfter } = task;

  if (!taskType) {
    throw new Error('taskType is required');
  }
  if (runAfter === undefined || runAfter === null) {
    throw new Error('runAfter is required');
  }

  const now = clock.now();
  const payloadJson = JSON.stringify(payload ?? {});

  const result = db.run(
    `INSERT INTO deferred_tasks (task_type, payload, run_after, created_at)
     VALUES (?, ?, ?, ?)`,
    [taskType, payloadJson, runAfter, now]
  );

  return result.lastInsertRowid;
}

/**
 * Schedule a task to run after a delay.
 *
 * @param {string} taskType - Handler type
 * @param {object} payload - Task payload
 * @param {number} delayMs - Delay in milliseconds
 * @returns {number} The inserted task ID
 */
function scheduleAfter(taskType, payload, delayMs) {
  const runAfter = clock.now() + delayMs;
  return schedule({ taskType, payload, runAfter });
}

/**
 * Get pending tasks that are ready to run.
 *
 * @param {number} [currentTime] - Current timestamp (defaults to clock.now())
 * @param {number} [limit=100] - Maximum tasks to return
 * @returns {Array} Array of task records
 */
function getPendingTasks(currentTime, limit = 100) {
  const now = currentTime ?? clock.now();

  return db.query(
    `SELECT * FROM deferred_tasks
     WHERE consumed_at IS NULL AND run_after <= ?
     ORDER BY run_after ASC
     LIMIT ?`,
    [now, limit]
  );
}

/**
 * Get all unconsumed tasks (for inspection).
 *
 * @returns {Array} Array of unconsumed task records
 */
function getAllPending() {
  return db.query(
    `SELECT * FROM deferred_tasks
     WHERE consumed_at IS NULL
     ORDER BY run_after ASC`
  );
}

/**
 * Get a task by ID.
 *
 * @param {number} taskId - Task ID
 * @returns {object|undefined} Task record or undefined
 */
function getTask(taskId) {
  return db.queryOne(
    'SELECT * FROM deferred_tasks WHERE id = ?',
    [taskId]
  );
}

/**
 * Mark a task as consumed.
 *
 * @param {number} taskId - Task ID
 * @param {number} [consumedAt] - Consumption timestamp (defaults to clock.now())
 */
function markConsumed(taskId, consumedAt) {
  const now = consumedAt ?? clock.now();
  db.run(
    'UPDATE deferred_tasks SET consumed_at = ? WHERE id = ?',
    [now, taskId]
  );
}

/**
 * Execute a single deferred task.
 *
 * @param {object} task - Task record from database
 * @param {number} currentTime - Current timestamp
 * @returns {object} Execution result
 */
async function executeTask(task, currentTime) {
  const { id, task_type, payload, run_after, created_at } = task;

  const logEntry = {
    taskId: id,
    taskType: task_type,
    scheduledTime: run_after,
    actualTime: currentTime,
    missedBy: currentTime - run_after,
    createdAt: created_at,
    outcome: null,
    error: null
  };

  const handler = taskHandlers.get(task_type);

  if (!handler) {
    logEntry.outcome = 'no_handler';
    logEntry.error = `No handler registered for task type: ${task_type}`;
    executionLog.push(logEntry);

    // Mark consumed even without handler to prevent infinite retry
    markConsumed(id, currentTime);

    return logEntry;
  }

  let parsedPayload;
  try {
    parsedPayload = JSON.parse(payload);
  } catch (err) {
    logEntry.outcome = 'invalid_payload';
    logEntry.error = `Failed to parse payload: ${err.message}`;
    executionLog.push(logEntry);
    markConsumed(id, currentTime);
    return logEntry;
  }

  try {
    const startTime = clock.monotonicMs();
    await handler({
      taskId: id,
      taskType: task_type,
      payload: parsedPayload,
      scheduledTime: run_after,
      actualTime: currentTime,
      createdAt: created_at
    });
    const duration = clock.monotonicMs() - startTime;

    logEntry.outcome = 'success';
    logEntry.durationMs = duration;
  } catch (err) {
    logEntry.outcome = 'error';
    logEntry.error = err.message;
  }

  executionLog.push(logEntry);
  markConsumed(id, currentTime);

  return logEntry;
}

/**
 * Process all pending deferred tasks.
 * Called by the scheduler tick loop.
 *
 * @param {number} tickTimestamp - Current tick timestamp
 * @returns {Array} Array of execution results
 */
async function processPending(tickTimestamp) {
  const pending = getPendingTasks(tickTimestamp);
  const results = [];

  for (const task of pending) {
    const result = await executeTask(task, tickTimestamp);
    results.push(result);
  }

  return results;
}

/**
 * Get the execution log for this session.
 *
 * @param {number} [limit] - Maximum entries to return
 * @returns {Array} Recent execution log entries
 */
function getExecutionLog(limit) {
  if (limit) {
    return executionLog.slice(-limit);
  }
  return [...executionLog];
}

/**
 * Clear the execution log (for testing).
 */
function clearExecutionLog() {
  executionLog.length = 0;
}

/**
 * Cancel a deferred task (mark it consumed without executing).
 *
 * @param {number} taskId - Task ID
 * @returns {boolean} True if task was found and cancelled
 */
function cancel(taskId) {
  const task = getTask(taskId);
  if (!task || task.consumed_at !== null) {
    return false;
  }
  markConsumed(taskId);
  return true;
}

/**
 * Get count of pending tasks by type.
 *
 * @returns {object} Map of task_type to count
 */
function getPendingCounts() {
  const rows = db.query(
    `SELECT task_type, COUNT(*) as count
     FROM deferred_tasks
     WHERE consumed_at IS NULL
     GROUP BY task_type`
  );

  const counts = {};
  for (const row of rows) {
    counts[row.task_type] = row.count;
  }
  return counts;
}

/**
 * Clean up old consumed tasks.
 *
 * @param {number} olderThanMs - Remove tasks consumed more than this many ms ago
 * @returns {number} Number of tasks removed
 */
function cleanup(olderThanMs) {
  const cutoff = clock.now() - olderThanMs;
  const result = db.run(
    'DELETE FROM deferred_tasks WHERE consumed_at IS NOT NULL AND consumed_at < ?',
    [cutoff]
  );
  return result.changes;
}

module.exports = {
  registerHandler,
  getRegisteredHandlers,
  clearHandlers,
  schedule,
  scheduleAfter,
  getPendingTasks,
  getAllPending,
  getTask,
  markConsumed,
  executeTask,
  processPending,
  getExecutionLog,
  clearExecutionLog,
  cancel,
  getPendingCounts,
  cleanup
};
