'use strict';

/**
 * Load config/scheduled-tasks.yaml into the scheduled_tasks table.
 *
 * Until 2026-12-22 nothing loaded the YAML: the table was empty and no
 * scheduled task had ever run. Now, at every startup:
 *
 *   - the YAML is the single source of truth (validated against
 *     config/schemas/scheduled-tasks.schema.json);
 *   - a task runs only if it says `enabled: true`. Everything is off by
 *     default and is switched on as its use case arrives (Eli, 2026-12-22);
 *   - a task in the table but no longer in the YAML is disabled;
 *   - a task that is new, newly enabled, or whose schedule changed gets its
 *     next run computed from now, so it never "catches up" a run from before
 *     it was switched on;
 *   - an invalid file is logged as an error and the table is left unchanged.
 *
 * `only: [ids]` limits a call to those tasks (other tasks are left as they
 * are); `enabled` in the YAML still decides whether each one runs.
 */

const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');
const db = require('../core/db');
const clock = require('../core/clock');
const recurringTasks = require('./recurring-tasks');

const ROOT = path.join(__dirname, '..', '..');
const DEFAULT_FILE = path.join(ROOT, 'config', 'scheduled-tasks.yaml');
const DEFAULT_SCHEMA = path.join(ROOT, 'config', 'schemas', 'scheduled-tasks.schema.json');

/**
 * Read and validate the tasks file.
 * @returns {Array<Object>} tasks
 * @throws {Error} if the file is missing, not YAML, fails the schema, or repeats an id
 */
function readTasks(file = DEFAULT_FILE, schemaFile = DEFAULT_SCHEMA) {
  const doc = yaml.load(fs.readFileSync(file, 'utf8'));
  const Ajv2020 = require('ajv/dist/2020');
  const validate = new Ajv2020({ allErrors: true }).compile(JSON.parse(fs.readFileSync(schemaFile, 'utf8')));
  if (!validate(doc)) {
    throw new Error(validate.errors.map(e => `${e.instancePath || '/'} ${e.message}`).join('; '));
  }
  const ids = doc.tasks.map(t => t.id);
  const dup = ids.find((id, i) => ids.indexOf(id) !== i);
  if (dup) throw new Error(`duplicate task id: ${dup}`);
  return doc.tasks;
}

/**
 * Sync the YAML into scheduled_tasks.
 *
 * @param {Object} [options]
 * @param {string} [options.file]
 * @param {string} [options.schemaFile]
 * @param {Object} [options.handlers] - name -> fn, to warn about enabled tasks without one
 * @param {string[]} [options.only] - limit to these task ids
 * @param {number} [options.now]
 * @returns {{ ok: boolean, error?: string, loaded: string[], enabled: string[], disabled: string[],
 *             removed: string[], noHandler: string[], skipped: Array<{id: string, reason: string}> }}
 */
function loadFromConfig({ file = DEFAULT_FILE, schemaFile = DEFAULT_SCHEMA, handlers = null, only, now = clock.now() } = {}) {
  let tasks;
  try {
    tasks = readTasks(file, schemaFile);
  } catch (err) {
    console.error(`[SCHEDULER] ERROR: ${path.basename(file)} not loaded, scheduled tasks unchanged: ${err.message}`);
    return { ok: false, error: err.message, loaded: [], enabled: [], disabled: [], removed: [], noHandler: [], skipped: [] };
  }
  const allIds = new Set(tasks.map(t => t.id));
  if (Array.isArray(only)) tasks = tasks.filter(t => only.includes(t.id));

  const enabled = [];
  const disabled = [];
  db.transaction(() => {
    for (const t of tasks) {
      const on = t.enabled === true ? 1 : 0;
      const policy = t.catch_up_policy || recurringTasks.CATCH_UP_POLICIES.SKIP;
      const failurePolicy = t.failure_policy ? JSON.stringify(t.failure_policy) : null;
      const row = recurringTasks.getTask(t.id);
      const restart = !row || row.schedule !== t.schedule || (on && !row.enabled) || (on && row.next_run_at === null);
      const nextRun = !on ? null
        : restart ? recurringTasks.calculateNextRun({ schedule: t.schedule }, now)
          : row.next_run_at;
      if (row) {
        db.run(
          `UPDATE scheduled_tasks SET name = ?, schedule = ?, catch_up_policy = ?, failure_policy = ?,
             enabled = ?, next_run_at = ? WHERE id = ?`,
          [t.name, t.schedule, policy, failurePolicy, on, nextRun, t.id]
        );
      } else {
        db.run(
          `INSERT INTO scheduled_tasks (id, name, schedule, catch_up_policy, failure_policy, enabled, next_run_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [t.id, t.name, t.schedule, policy, failurePolicy, on, nextRun]
        );
      }
      (on ? enabled : disabled).push(t.id);
    }
  });

  const removed = Array.isArray(only) ? [] : db.query('SELECT id FROM scheduled_tasks WHERE enabled = 1')
    .map(r => r.id).filter(id => !allIds.has(id));
  for (const id of removed) db.run('UPDATE scheduled_tasks SET enabled = 0 WHERE id = ?', [id]);

  const noHandler = handlers
    ? tasks.filter(t => t.enabled === true && typeof handlers[t.name] !== 'function').map(t => t.id)
    : [];

  console.log(`[SCHEDULER] ${path.basename(file)}: ${enabled.length} task(s) enabled` +
    (enabled.length ? ` (${enabled.join(', ')})` : '') + `, ${disabled.length} disabled`);
  if (removed.length) console.warn(`[SCHEDULER] Disabled, no longer in the YAML: ${removed.join(', ')}`);
  if (noHandler.length) console.warn(`[SCHEDULER] Enabled but no handler: ${noHandler.join(', ')}`);
  return {
    ok: true,
    loaded: tasks.map(t => t.id),
    enabled,
    disabled,
    removed,
    noHandler,
    skipped: noHandler.map(id => ({ id, reason: 'enabled but no handler' }))
  };
}

module.exports = { loadFromConfig, readTasks, DEFAULT_FILE };
