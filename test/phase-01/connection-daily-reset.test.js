'use strict';

/**
 * connection_daily_reset scheduled task (Hookup Plan V2, H0.4).
 *
 * Migration 336 adds the task; it resolves to session open minus 60 minutes
 * through Bell; when due, the real scheduler path (recurring-tasks +
 * handler registry) calls resetDailyCounters() on every supervisor.
 */

const { describe, it, before, after } = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const yaml = require('js-yaml');

const db = require('../../src/core/db');
const migrations = require('../../src/core/migrations');
const bell = require('../../src/scheduler/bell');
const recurringTasks = require('../../src/scheduler/recurring-tasks');
const { handlers } = require('../../src/scheduler/handlers');
const adapterRegistry = require('../../src/broker/adapter-registry');

const OPEN = Date.UTC(2026, 11, 23, 14, 30);  // 09:30 New York
const CLOSE = Date.UTC(2026, 11, 23, 21, 0);  // 16:00 New York
const MIN = 60 * 1000;

describe('connection_daily_reset task', () => {
  let dbPath;
  let realGetAll;
  const supervisors = new Map();

  before(() => {
    dbPath = path.join(os.tmpdir(), `midas-daily-reset-${Date.now()}-${process.pid}.db`);
    db.initDb({ path: dbPath });
    migrations.migrateUp(path.join(__dirname, '../../migrations'));
    bell.injectProvider({
      // Same times every weekday (OPEN/CLOSE are on Wednesday 2026-12-23).
      getSession: (symbol, ts) => {
        const d = new Date(ts);
        if (d.getUTCDay() === 0 || d.getUTCDay() === 6) return { isHoliday: false, open: null, close: null };
        const shift = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(2026, 11, 23);
        return { open: OPEN + shift, close: CLOSE + shift, isHoliday: false, isHalfDay: false };
      },
      getHolidays: () => []
    });
    for (const id of ['DUTEST1', 'DUTEST2']) {
      supervisors.set(id, {
        disconnectsToday: 4,
        error326Count: 2,
        resetDailyCounters() { this.disconnectsToday = 0; this.error326Count = 0; }
      });
    }
    realGetAll = adapterRegistry.getAllSupervisors;
    adapterRegistry.getAllSupervisors = () => new Map(supervisors);
  });

  after(() => {
    adapterRegistry.getAllSupervisors = realGetAll;
    bell.clearProvider();
    try { db.closeDb && db.closeDb(); } catch (e) { /* ignore */ }
    try { fs.unlinkSync(dbPath); } catch (e) { /* ignore */ }
  });

  it('migration 336 adds the task, matching config/scheduled-tasks.yaml', () => {
    const row = recurringTasks.getTask('connection_daily_reset');
    assert.ok(row, 'task row exists');
    assert.strictEqual(row.schedule, 'open-60m');
    assert.strictEqual(row.enabled, 1);
    const cfg = yaml.load(fs.readFileSync(path.join(__dirname, '../../config/scheduled-tasks.yaml'), 'utf8'));
    const entry = cfg.tasks.find(t => t.id === 'connection_daily_reset');
    assert.ok(entry, 'YAML entry exists');
    assert.strictEqual(entry.schedule, row.schedule);
    assert.strictEqual(entry.catch_up_policy, row.catch_up_policy);
  });

  it('has a registered handler', () => {
    assert.strictEqual(typeof handlers.connection_daily_reset, 'function');
  });

  it('resolves to session open minus 60 minutes', () => {
    const row = recurringTasks.getTask('connection_daily_reset');
    const next = recurringTasks.calculateNextRun(row, OPEN - 5 * 60 * MIN);
    assert.strictEqual(next, OPEN - 60 * MIN);
  });

  it('runs through the scheduler and resets every supervisor', async () => {
    recurringTasks.registerHandler('connection_daily_reset', handlers.connection_daily_reset);
    db.run('UPDATE scheduled_tasks SET enabled = 0 WHERE id != ?', ['connection_daily_reset']);
    db.run('UPDATE scheduled_tasks SET next_run_at = ? WHERE id = ?', [OPEN - 60 * MIN, 'connection_daily_reset']);

    const results = await recurringTasks.evaluateTick(OPEN - 59 * MIN);
    assert.strictEqual(results.length, 1);
    for (const s of supervisors.values()) {
      assert.strictEqual(s.disconnectsToday, 0);
      assert.strictEqual(s.error326Count, 0);
    }
    const ev = db.queryOne("SELECT detail FROM events WHERE type = 'connection_daily_counters_reset' ORDER BY id DESC LIMIT 1");
    assert.strictEqual(JSON.parse(ev.detail).accounts, 2);
  });

  it('runs once per day, not on every later tick (2026-12-22 regression)', async () => {
    const count = () => db.queryOne(
      "SELECT COUNT(*) AS n FROM events WHERE type = 'connection_daily_counters_reset'").n;
    const before = count();
    await recurringTasks.evaluateTick(OPEN - 58 * MIN);
    await recurringTasks.evaluateTick(OPEN + 60 * MIN);
    assert.strictEqual(count(), before, 'no re-run the same day');
    assert.ok(recurringTasks.getTask('connection_daily_reset').next_run_at > OPEN,
      'next run is the next session');
  });
});
