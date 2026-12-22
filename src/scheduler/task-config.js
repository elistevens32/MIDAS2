'use strict';

/**
 * Load recurring tasks from config/scheduled-tasks.yaml into scheduled_tasks.
 *
 * Found during Hookup Plan H1 (2026-12-22): nothing ever loaded the YAML, so
 * the scheduled_tasks table was empty and no recurring task had ever run in
 * production (not end_of_day_flatten, not reconciliation, not backups).
 *
 * Loading every task at once would also start session_open (strategies
 * trading on their own schedule), backups, reports and Gateway restart
 * handling - a change of behaviour that needs Eli's go-ahead. So by default
 * only the SAFETY tasks are loaded: they only ever reduce risk (watchdog,
 * wind-down, end-of-day flatten, read-only reconciliation).
 *
 * Switches (config/system.yaml hookup section, or MIDAS_HOOKUP_<KEY>):
 *   h1_scheduled_tasks: true   load SAFETY_TASKS
 *   scheduler_all_tasks: false load every task in the YAML (decision for Eli)
 * A task in the table whose id is not loaded is left as it is.
 */

const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');
const clock = require('../core/clock');
const hookup = require('../core/hookup');
const recurringTasks = require('./recurring-tasks');

const DEFAULT_FILE = path.join(__dirname, '..', '..', 'config', 'scheduled-tasks.yaml');

const SAFETY_TASKS = Object.freeze([
  'watchdog_check',          // H1.3
  'wind_down_start',         // H1.4
  'wind_down_tick',          // H1.4
  'end_of_day_flatten',      // H1.4 (existing handler)
  'reconcile_positions_1',   // H1.7
  'reconcile_positions_2',
  'reconcile_positions_3',
  'reconcile_orders',
  'post_session_reconcile'
]);

function readTasks(file = DEFAULT_FILE) {
  const doc = yaml.load(fs.readFileSync(file, 'utf8')) || {};
  return Array.isArray(doc.tasks) ? doc.tasks : [];
}

/**
 * Which task ids to load under the current switches.
 * @returns {string[]|null} null = all
 */
function selectedIds() {
  if (hookup.isEnabled('scheduler_all_tasks') && explicitlyOn('scheduler_all_tasks')) return null;
  if (hookup.isEnabled('h1') && hookup.isEnabled('h1_scheduled_tasks')) return [...SAFETY_TASKS];
  return [];
}

// hookup.isEnabled treats a missing key as on; "all tasks" must be opted into.
function explicitlyOn(key) {
  const env = process.env[`MIDAS_HOOKUP_${key.toUpperCase()}`];
  if (env !== undefined && env !== '') return String(env).toLowerCase() === 'true';
  try {
    const doc = yaml.load(fs.readFileSync(path.join(__dirname, '..', '..', 'config', 'system.yaml'), 'utf8')) || {};
    return Boolean(doc.hookup && String(doc.hookup[key]).toLowerCase() === 'true');
  } catch (err) {
    return false;
  }
}

/**
 * Upsert the selected tasks and give each a next run time.
 *
 * @param {Object} [options]
 * @param {string} [options.file]
 * @param {Object} [options.handlers] - name -> fn; tasks without one are skipped
 * @param {string[]|null} [options.only] - override the switch selection
 * @param {number} [options.now]
 * @returns {{loaded: string[], skipped: Array<{id, reason}>}}
 */
function loadFromConfig({ file = DEFAULT_FILE, handlers = null, only, now = clock.now() } = {}) {
  const ids = only !== undefined ? only : selectedIds();
  const loaded = [];
  const skipped = [];
  for (const task of readTasks(file)) {
    if (ids && !ids.includes(task.id)) continue;
    if (handlers && !handlers[task.name]) {
      skipped.push({ id: task.id, reason: `no handler '${task.name}'` });
      continue;
    }
    recurringTasks.upsertTask({
      id: task.id,
      name: task.name,
      schedule: task.schedule,
      catch_up_policy: task.catch_up_policy || 'skip',
      failure_policy: task.failure_policy ? JSON.stringify(task.failure_policy) : null,
      enabled: task.enabled === false ? 0 : 1
    });
    loaded.push(task.id);
  }
  // Without a next run time a new task looks overdue since "yesterday" and
  // its catch-up policy would fire at once.
  recurringTasks.initializeNextRuns(now);
  return { loaded, skipped };
}

module.exports = { loadFromConfig, readTasks, selectedIds, SAFETY_TASKS, DEFAULT_FILE };
