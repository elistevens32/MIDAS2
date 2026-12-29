'use strict';

/**
 * config/scheduled-tasks.yaml -> scheduled_tasks (src/scheduler/task-config.js).
 *
 * The YAML is the only switch: a task runs only with `enabled: true`. New or
 * newly enabled tasks start from now (no catch-up). Session-relative tasks
 * get a next run strictly in the future, also after they run (they used to
 * re-run on every tick for the rest of the day).
 */

const { describe, it, before, after } = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const db = require('../../src/core/db');
const migrations = require('../../src/core/migrations');
const bell = require('../../src/scheduler/bell');
const recurringTasks = require('../../src/scheduler/recurring-tasks');
const taskConfig = require('../../src/scheduler/task-config');

const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
// Tuesday 2026-12-22, 18:00 New York (after the close)
const NOW = Date.UTC(2026, 11, 22, 23, 0);

// Weekday sessions 09:30-16:00 New York (EST = UTC-5), no sessions at weekends.
function provider() {
  return {
    getSession: (symbol, ts) => {
      const d = new Date(ts);
      const day = d.getUTCDay();
      if (day === 0 || day === 6) return { isHoliday: false, open: null, close: null };
      const base = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
      return { open: base + (14 * 60 + 30) * MIN, close: base + 21 * 60 * MIN, isHoliday: false, isHalfDay: false };
    },
    getHolidays: () => []
  };
}

// Approved 2026-12-22. Change this list together with the YAML.
// H4 tasks approved by Eli 2026-12-22: cold_restart_pending, connection_health,
// escalation_check, gateway_restart_verify, healthcheck_ping.
// daily_summary approved by Eli 2026-12-23 (Telegram Daily Summary topic).
// daily_report: Eli asked for a daily report email, 2026-12-24.
// end_of_day_flatten: Eli, 2026-12-29. preopen_check: on since 2026-12-29 for
// unattended running (project coordinator's call, not yet confirmed by Eli).
const EXPECTED_ON = [
  'backup_verify',
  'cold_restart_pending',
  'connection_daily_reset',
  'connection_health',
  'daily_report',
  'daily_summary',
  'database_backup_daily',
  'end_of_day_flatten',
  'escalation_check',
  'gateway_restart_verify',
  'healthcheck_ping',
  'heartbeat',
  'preopen_check',
  'session_close',
  'session_open'
];

describe('scheduled tasks from config/scheduled-tasks.yaml', () => {
  let dbPath;
  let tmpDir;

  before(() => {
    dbPath = path.join(os.tmpdir(), `midas-taskcfg-${Date.now()}-${process.pid}.db`);
    db.initDb({ path: dbPath });
    migrations.migrateUp(path.join(__dirname, '../../migrations'));
    bell.injectProvider(provider());
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'midas-taskcfg-'));
  });

  after(() => {
    bell.clearProvider();
    try { db.closeDb && db.closeDb(); } catch (e) { /* ignore */ }
    for (const s of ['', '-wal', '-shm']) { try { fs.unlinkSync(dbPath + s); } catch (e) { /* ignore */ } }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('the repo YAML is valid and switches on exactly the approved tasks', () => {
    const tasks = taskConfig.readTasks();
    const on = tasks.filter(t => t.enabled === true).map(t => t.id).sort();
    assert.deepStrictEqual(on, EXPECTED_ON);
    const flatten = tasks.find(t => t.id === 'end_of_day_flatten');
    assert.strictEqual(flatten.enabled, true, 'end-of-day flatten is on while all strategies are day strategies (Eli, 2026-12-29)');
    assert.strictEqual(tasks.find(t => t.id === 'session_open').catch_up_policy, 'skip');
  });

  it('loads every task; only enabled ones are enabled, each with a future next run', () => {
    const { handlers } = require('../../src/scheduler/handlers');
    const r = taskConfig.loadFromConfig({ handlers, now: NOW });
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual([...r.enabled].sort(), EXPECTED_ON);
    assert.deepStrictEqual(r.noHandler, []);

    const rows = db.query('SELECT id, enabled, next_run_at FROM scheduled_tasks');
    assert.strictEqual(rows.length, taskConfig.readTasks().length);
    for (const row of rows) {
      if (EXPECTED_ON.includes(row.id)) {
        assert.strictEqual(row.enabled, 1, row.id);
        assert.ok(row.next_run_at > NOW, `${row.id} next run is in the future`);
      } else {
        assert.strictEqual(row.enabled, 0, row.id);
      }
    }
    // Loaded at 18:00 Tuesday: the next open is Wednesday 09:30, not today's.
    const open = recurringTasks.getTask('session_open');
    assert.strictEqual(open.next_run_at, Date.UTC(2026, 11, 23, 14, 30));
  });

  it('nothing runs straight after loading in the evening (no catch-up of past runs)', async () => {
    recurringTasks.clearExecutionLog();
    const ran = [];
    recurringTasks.clearHandlers();
    for (const id of EXPECTED_ON) {
      recurringTasks.registerHandler(recurringTasks.getTask(id).name, async () => { ran.push(id); });
    }
    await recurringTasks.evaluateTick(NOW + 1000);
    assert.deepStrictEqual(ran, []);
  });

  it('a session-relative task runs once, then its next run is the next session', async () => {
    const ran = [];
    recurringTasks.clearHandlers();
    recurringTasks.registerHandler('session_open', async (ctx) => { ran.push(ctx.timestamp); });
    const open = Date.UTC(2026, 11, 23, 14, 30);
    await recurringTasks.evaluateTick(open + 1000);
    await recurringTasks.evaluateTick(open + 2000);
    await recurringTasks.evaluateTick(open + 60 * MIN);
    assert.strictEqual(ran.length, 1, 'ran once, not on every tick');
    assert.strictEqual(ran[0], open + 1000, 'handler gets context.timestamp');
    assert.strictEqual(recurringTasks.getTask('session_open').next_run_at, open + DAY);
  });

  it('Friday after the open: the next open is Monday', () => {
    const fri = Date.UTC(2026, 11, 25, 15, 0); // Friday 10:00 New York
    const next = recurringTasks.calculateNextRun({ schedule: 'open+0m' }, fri);
    assert.strictEqual(next, Date.UTC(2026, 11, 28, 14, 30));
  });

  it('reloading keeps next run times; a task removed from the YAML is disabled', () => {
    const before = recurringTasks.getTask('database_backup_daily').next_run_at;
    taskConfig.loadFromConfig({ now: NOW + 5 * MIN });
    assert.strictEqual(recurringTasks.getTask('database_backup_daily').next_run_at, before);

    db.run(`INSERT INTO scheduled_tasks (id, name, schedule, catch_up_policy, enabled)
            VALUES ('old_task', 'heartbeat', '*/1 * * * *', 'skip', 1)`);
    const r = taskConfig.loadFromConfig({ now: NOW });
    assert.deepStrictEqual(r.removed, ['old_task']);
    assert.strictEqual(recurringTasks.getTask('old_task').enabled, 0);
  });

  it('only: [...] limits the call to those tasks; enabled still decides', () => {
    db.run("UPDATE scheduled_tasks SET enabled = 1 WHERE id = 'journal_cleanup'"); // simulate drift
    const r = taskConfig.loadFromConfig({ only: ['heartbeat', 'bar_retention_cleanup'], now: NOW });
    assert.deepStrictEqual(r.loaded.sort(), ['bar_retention_cleanup', 'heartbeat']);
    assert.deepStrictEqual(r.enabled, ['heartbeat']);
    assert.strictEqual(recurringTasks.getTask('bar_retention_cleanup').enabled, 0);
    assert.strictEqual(recurringTasks.getTask('journal_cleanup').enabled, 1, 'untouched by an only-call');
    taskConfig.loadFromConfig({ now: NOW });
    assert.strictEqual(recurringTasks.getTask('journal_cleanup').enabled, 0, 'a full load restores the YAML');
  });

  it('an invalid file is reported and leaves the table unchanged', () => {
    const before = db.query('SELECT id, enabled, next_run_at FROM scheduled_tasks ORDER BY id');
    const bad = path.join(tmpDir, 'bad.yaml');
    fs.writeFileSync(bad, 'tasks:\n  - id: x\n    name: x\n    schedule: "open+0m"\n    catch_up_policy: sometimes\n');
    const r = taskConfig.loadFromConfig({ file: bad, now: NOW });
    assert.strictEqual(r.ok, false);
    assert.deepStrictEqual(db.query('SELECT id, enabled, next_run_at FROM scheduled_tasks ORDER BY id'), before);
  });
});
