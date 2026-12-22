'use strict';

/**
 * Recurring tasks module - task registry with catch-up policies.
 *
 * Standing Constraints applied:
 * - #7: All times UTC via clock.js
 * - #22: No bare setInterval/setTimeout - works with the tick loop
 *
 * Catch-up policies (from §20 Data Model):
 * - skip: Task is not run if missed (default for most tasks)
 * - run_late: Task runs as soon as possible after missed time
 * - reduce_only: Missed task escalates system to reduce_only mode
 *
 * Task scheduling:
 * - Cron expressions (5-field): "30 9 * * 1-5" (9:30 AM UTC, weekdays)
 * - Session-relative: "open+30m", "close-30m" (requires symbol context)
 */

const db = require('../core/db');
const clock = require('../core/clock');
const expressionResolver = require('./expression-resolver');

const CATCH_UP_POLICIES = {
  SKIP: 'skip',
  RUN_LATE: 'run_late',
  REDUCE_ONLY: 'reduce_only'
};

// Task handlers registered at runtime
const taskHandlers = new Map();

// Execution log for the current session
const executionLog = [];

// Mode escalation callback (set by system initialization)
let modeEscalationCallback = null;

/**
 * Register a task handler.
 *
 * @param {string} taskType - The task type identifier
 * @param {Function} handler - Async function to execute the task
 */
function registerHandler(taskType, handler) {
  if (typeof handler !== 'function') {
    throw new Error(`Handler for ${taskType} must be a function`);
  }
  taskHandlers.set(taskType, handler);
}

/**
 * Set the mode escalation callback (called when reduce_only policy triggers).
 *
 * @param {Function} callback - Async function(cause) to escalate to reduce_only mode
 */
function setModeEscalationCallback(callback) {
  if (typeof callback !== 'function') {
    throw new Error('Mode escalation callback must be a function');
  }
  modeEscalationCallback = callback;
}

/**
 * Load tasks from database.
 *
 * @returns {Array} Array of task records
 */
function loadTasks() {
  return db.query(
    'SELECT * FROM scheduled_tasks WHERE enabled = 1 ORDER BY id'
  );
}

/**
 * Get a single task by ID.
 *
 * @param {string} taskId - Task identifier
 * @returns {object|undefined} Task record or undefined
 */
function getTask(taskId) {
  return db.queryOne(
    'SELECT * FROM scheduled_tasks WHERE id = ?',
    [taskId]
  );
}

/**
 * Upsert a task into the database.
 *
 * @param {object} task - Task definition
 * @returns {object} The inserted/updated task
 */
function upsertTask(task) {
  const {
    id,
    name,
    schedule,
    catch_up_policy = CATCH_UP_POLICIES.SKIP,
    failure_policy = null,
    enabled = 1
  } = task;

  const existing = getTask(id);
  const now = clock.now();

  if (existing) {
    db.run(
      `UPDATE scheduled_tasks
       SET name = ?, schedule = ?, catch_up_policy = ?, failure_policy = ?, enabled = ?
       WHERE id = ?`,
      [name, schedule, catch_up_policy, failure_policy, enabled, id]
    );
  } else {
    db.run(
      `INSERT INTO scheduled_tasks (id, name, schedule, catch_up_policy, failure_policy, enabled)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [id, name, schedule, catch_up_policy, failure_policy, enabled]
    );
  }

  return getTask(id);
}

/**
 * Calculate next run time for a task.
 *
 * @param {object} task - Task record
 * @param {number} [afterTimestamp] - Calculate next run after this time
 * @param {object} [options] - Resolution options (symbol for session-relative)
 * @returns {number|null} Next run timestamp in UTC ms, or null if cannot resolve
 */
function calculateNextRun(task, afterTimestamp, options = {}) {
  const after = afterTimestamp ?? clock.now();

  if (expressionResolver.isSessionRelative(task.schedule)) {
    // The first session time strictly AFTER `after`, looking up to 10 days
    // ahead (weekends, holidays). Before Hookup H1.4 this returned the same
    // day's time even when it had passed, so a task re-ran on every tick
    // after its time, and a task loaded late was overdue at once.
    const DAY_MS = 86400000;
    for (let day = 0; day <= 10; day++) {
      const result = expressionResolver.resolveSessionRelative(
        task.schedule,
        options.symbol || 'SPY',
        after + day * DAY_MS
      );
      if (result.resolved != null && result.resolved > after) return result.resolved;
    }
    return null;
  }

  const result = expressionResolver.getNextCronTime(task.schedule, after);
  return result.next;
}

/**
 * Update task's last_run_at and next_run_at.
 *
 * @param {string} taskId - Task identifier
 * @param {number} runAt - When the task was run
 * @param {number|null} nextRunAt - When to run next
 */
function updateTaskRun(taskId, runAt, nextRunAt) {
  db.run(
    'UPDATE scheduled_tasks SET last_run_at = ?, next_run_at = ? WHERE id = ?',
    [runAt, nextRunAt, taskId]
  );
}

/**
 * Check if a task is due.
 *
 * @param {object} task - Task record
 * @param {number} currentTime - Current timestamp
 * @returns {object} { isDue: boolean, scheduledTime: number|null, missedBy: number }
 */
function isTaskDue(task, currentTime) {
  const { last_run_at, next_run_at, schedule } = task;

  // If next_run_at is set and we've passed it
  if (next_run_at !== null && currentTime >= next_run_at) {
    return {
      isDue: true,
      scheduledTime: next_run_at,
      missedBy: currentTime - next_run_at
    };
  }

  // If no next_run_at, calculate from schedule
  if (next_run_at === null) {
    // First run - calculate from last_run_at or now
    const referenceTime = last_run_at ?? (currentTime - 86400000); // Default to yesterday
    const nextTime = calculateNextRun(task, referenceTime);

    if (nextTime !== null && currentTime >= nextTime) {
      return {
        isDue: true,
        scheduledTime: nextTime,
        missedBy: currentTime - nextTime
      };
    }
  }

  return {
    isDue: false,
    scheduledTime: next_run_at,
    missedBy: 0
  };
}

/**
 * Process a due task according to its catch-up policy.
 *
 * @param {object} task - Task record
 * @param {number} scheduledTime - When the task was scheduled
 * @param {number} missedBy - How many ms the task is late
 * @param {number} currentTime - Current timestamp
 * @returns {object} Execution result
 */
async function processTask(task, scheduledTime, missedBy, currentTime) {
  const { id, name, catch_up_policy } = task;
  const handler = taskHandlers.get(task.name);

  const logEntry = {
    taskId: id,
    taskName: name,
    scheduledTime,
    actualTime: currentTime,
    missedBy,
    policy: catch_up_policy,
    outcome: null,
    reason: null,
    error: null
  };

  // Determine if this is a "late" run (missed by more than 1 tick interval)
  const LATE_THRESHOLD_MS = 5000; // 5 seconds
  const isLate = missedBy > LATE_THRESHOLD_MS;

  if (isLate) {
    switch (catch_up_policy) {
      case CATCH_UP_POLICIES.SKIP:
        logEntry.outcome = 'skipped';
        logEntry.reason = `Task missed by ${missedBy}ms, policy is skip`;
        executionLog.push(logEntry);

        // Calculate and set next run time
        const nextRun = calculateNextRun(task, currentTime);
        updateTaskRun(id, null, nextRun);

        return logEntry;

      case CATCH_UP_POLICIES.REDUCE_ONLY:
        logEntry.outcome = 'escalated';
        logEntry.reason = `Task missed by ${missedBy}ms, escalating to reduce_only mode`;

        if (modeEscalationCallback) {
          try {
            await modeEscalationCallback({
              cause: 'missed_critical_task',
              taskId: id,
              taskName: name,
              missedBy,
              scheduledTime
            });
          } catch (err) {
            logEntry.error = `Failed to escalate: ${err.message}`;
          }
        }

        executionLog.push(logEntry);

        // Still update the run time
        const nextRunAfterEscalation = calculateNextRun(task, currentTime);
        updateTaskRun(id, currentTime, nextRunAfterEscalation);

        return logEntry;

      case CATCH_UP_POLICIES.RUN_LATE:
        // Fall through to execution
        logEntry.reason = `Task missed by ${missedBy}ms, running late per policy`;
        break;

      default:
        logEntry.outcome = 'skipped';
        logEntry.reason = `Unknown catch-up policy: ${catch_up_policy}`;
        executionLog.push(logEntry);
        return logEntry;
    }
  }

  // Execute the task
  if (!handler) {
    logEntry.outcome = 'no_handler';
    logEntry.reason = `No handler registered for task type: ${name}`;
    executionLog.push(logEntry);

    // Still update the run time
    const nextRunNoHandler = calculateNextRun(task, currentTime);
    updateTaskRun(id, currentTime, nextRunNoHandler);

    return logEntry;
  }

  try {
    const startTime = clock.monotonicMs();
    await handler({
      taskId: id,
      taskName: name,
      timestamp: currentTime, // handlers read context.timestamp (heartbeat, backup, ...)
      scheduledTime,
      actualTime: currentTime,
      missedBy,
      isLate
    });
    const duration = clock.monotonicMs() - startTime;

    logEntry.outcome = 'success';
    logEntry.durationMs = duration;
    if (isLate) {
      logEntry.reason = logEntry.reason || 'Executed late';
    }
  } catch (err) {
    logEntry.outcome = 'error';
    logEntry.error = err.message;
  }

  executionLog.push(logEntry);

  // Update run times
  const nextRun = calculateNextRun(task, currentTime);
  updateTaskRun(id, currentTime, nextRun);

  return logEntry;
}

/**
 * Evaluate all tasks on a tick and execute due ones.
 * Called by the scheduler tick loop.
 *
 * @param {number} tickTimestamp - Current tick timestamp
 * @returns {Array} Array of execution results
 */
async function evaluateTick(tickTimestamp) {
  const tasks = loadTasks();
  const results = [];

  for (const task of tasks) {
    const { isDue, scheduledTime, missedBy } = isTaskDue(task, tickTimestamp);

    if (isDue) {
      const result = await processTask(task, scheduledTime, missedBy, tickTimestamp);
      results.push(result);
    }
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
 * Initialize next_run_at for all tasks that don't have one.
 *
 * @param {number} [currentTime] - Current timestamp (defaults to clock.now())
 */
function initializeNextRuns(currentTime) {
  const now = currentTime ?? clock.now();
  const tasks = loadTasks();

  for (const task of tasks) {
    if (task.next_run_at === null) {
      const nextRun = calculateNextRun(task, now);
      if (nextRun !== null) {
        db.run(
          'UPDATE scheduled_tasks SET next_run_at = ? WHERE id = ?',
          [nextRun, task.id]
        );
      }
    }
  }
}

/**
 * Get tasks that are pending (due soon).
 *
 * @param {number} withinMs - Look ahead this many ms
 * @param {number} [currentTime] - Current timestamp
 * @returns {Array} Tasks due within the window
 */
function getPendingTasks(withinMs, currentTime) {
  const now = currentTime ?? clock.now();
  const horizon = now + withinMs;

  return db.query(
    `SELECT * FROM scheduled_tasks
     WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?
     ORDER BY next_run_at`,
    [horizon]
  );
}

/**
 * Disable a task.
 *
 * @param {string} taskId - Task identifier
 */
function disableTask(taskId) {
  db.run('UPDATE scheduled_tasks SET enabled = 0 WHERE id = ?', [taskId]);
}

/**
 * Enable a task.
 *
 * @param {string} taskId - Task identifier
 */
function enableTask(taskId) {
  db.run('UPDATE scheduled_tasks SET enabled = 1 WHERE id = ?', [taskId]);
}

/**
 * Get all registered task handlers.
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

module.exports = {
  CATCH_UP_POLICIES,
  registerHandler,
  clearHandlers,
  setModeEscalationCallback,
  loadTasks,
  getTask,
  upsertTask,
  calculateNextRun,
  updateTaskRun,
  isTaskDue,
  processTask,
  evaluateTick,
  getExecutionLog,
  clearExecutionLog,
  initializeNextRuns,
  getPendingTasks,
  disableTask,
  enableTask,
  getRegisteredHandlers
};
