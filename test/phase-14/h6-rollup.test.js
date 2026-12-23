'use strict';

/**
 * H6.2 nightly decision-log rollup, through the real scheduler path:
 * config/scheduled-tasks.yaml declares the task (disabled until Eli switches
 * it on), scheduler/task-config loads it, the handler registry supplies the
 * handler, recurringTasks.evaluateTick runs it.
 *
 * Two runs a month apart must produce non-overlapping rollup windows whose
 * sums equal attribution over the whole history (no double counting), and
 * leave recent decision rows in detail.
 */

const { describe, it, before, after } = require('node:test');
const assert = require('assert');

const fx = require('../helpers/h6-harness-fixture');
const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const attribution = require('../../src/logging/attribution');
const recurringTasks = require('../../src/scheduler/recurring-tasks');
const { handlers } = require('../../src/scheduler/handlers');
const taskConfig = require('../../src/scheduler/task-config');
const fs = require('fs');
const os = require('os');
const path = require('path');
const yaml = require('js-yaml');

const DAY = 86400000;
let evalSeq = 0;

function decisionRows(n, at) {
  for (let i = 0; i < n; i++) {
    db.run(`
      INSERT INTO decision_log (tick_timestamp, instance_id, con_id, outcome, created_at, evaluation_id, account_id)
      VALUES (?, ?, ?, 'no_signal', ?, ?, ?)
    `, [at + i, fx.INSTANCE, fx.CON_IDS.SPY, at + i, `h6-eval-${++evalSeq}`, fx.ACCOUNT]);
  }
}

async function tickAt(ms) {
  clock.setTestTime(ms);
  await recurringTasks.evaluateTick(ms);
}

describe('H6.2 decision-log rollup', () => {
  before(() => {
    fx.setup();
    // Only the rollup task: others seeded by migrations (336
    // connection_daily_reset) need a market-session provider.
    db.run('DELETE FROM scheduled_tasks');
    recurringTasks.clearHandlers();
    for (const [name, h] of Object.entries(handlers)) recurringTasks.registerHandler(name, h);
  });
  after(() => {
    recurringTasks.clearHandlers();
    fx.teardown();
  });

  it('the YAML declares the task, disabled (new tasks start off); a handler exists', () => {
    const t = taskConfig.readTasks().find(x => x.id === 'decision_log_rollup');
    assert.ok(t);
    assert.strictEqual(t.schedule, '20 6 * * *');
    assert.strictEqual(t.enabled, false);
    assert.strictEqual(typeof handlers[t.name], 'function');
  });

  it('switched on in the YAML, the loader schedules it', () => {
    // Same file with only this task, enabled: what Eli's switch-on will look like
    const doc = yaml.load(fs.readFileSync(taskConfig.DEFAULT_FILE, 'utf8'));
    doc.tasks = doc.tasks.filter(x => x.id === 'decision_log_rollup').map(x => ({ ...x, enabled: true }));
    const file = path.join(os.tmpdir(), `h6-tasks-${process.pid}.yaml`);
    fs.writeFileSync(file, yaml.dump(doc));
    try {
      const r = taskConfig.loadFromConfig({ file, handlers, now: Date.UTC(2026, 9, 5, 6, 0) });
      assert.deepStrictEqual(r.enabled, ['decision_log_rollup']);
      assert.deepStrictEqual(r.noHandler, []);
    } finally {
      fs.unlinkSync(file);
    }
    const row = db.queryOne("SELECT * FROM scheduled_tasks WHERE id = 'decision_log_rollup'");
    assert.strictEqual(row.next_run_at, Date.UTC(2026, 9, 5, 6, 20));
  });

  it('two nightly runs a month apart: chained windows, no double counting', async () => {
    // September: two cycles and 50 decisions
    fx.setTime(Date.UTC(2026, 8, 1, 14, 0));
    decisionRows(50, Date.UTC(2026, 8, 1, 14, 0));
    fx.cycle({ direction: 'long', qty: 100, entry: 450.00, exit: 451.00 });
    fx.cycle({ direction: 'short', qty: 100, entry: 451.00, exit: 451.25 });

    // Run on Oct 5: cutoff Sep 5 -> September rows roll up
    await tickAt(Date.UTC(2026, 9, 5, 6, 21));
    let rolls = db.query('SELECT * FROM attribution_rollup ORDER BY id');
    assert.strictEqual(rolls.length, 1);
    assert.strictEqual(rolls[0].trade_count, 2);
    assert.strictEqual(db.queryOne('SELECT COUNT(*) c FROM decision_log WHERE rolled_up_at IS NULL').c, 0);

    // October: one more cycle, exits on Oct 6, plus decisions
    fx.setTime(Date.UTC(2026, 9, 6, 14, 0));
    decisionRows(20, Date.UTC(2026, 9, 6, 14, 0));
    fx.cycle({ direction: 'long', qty: 50, entry: 452.00, exit: 451.50 });
    // and a recent decision that must stay in detail
    decisionRows(5, Date.UTC(2026, 10, 5, 14, 0));

    // Run on Nov 10: cutoff Oct 11
    await tickAt(Date.UTC(2026, 10, 10, 6, 21));
    rolls = db.query('SELECT * FROM attribution_rollup ORDER BY id');
    assert.strictEqual(rolls.length, 2);
    assert.strictEqual(rolls[1].period_start, rolls[0].period_end, 'windows are chained');
    assert.strictEqual(rolls[1].trade_count, 1);

    const all = attribution.getForInstance(fx.INSTANCE);
    const sum = (k) => rolls.reduce((s, r) => s + r[k], 0);
    assert.strictEqual(sum('trade_count'), all.tradeCount);
    assert.strictEqual(sum('net_pnl_cents'), all.netPnLCents);
    assert.strictEqual(sum('commission_cents'), all.commissionCents);

    assert.strictEqual(db.queryOne('SELECT COUNT(*) c FROM decision_log WHERE rolled_up_at IS NULL').c, 5,
      'recent rows stay in detail');
    assert.strictEqual(db.queryOne('SELECT COUNT(*) c FROM decision_log').c, 75, 'rows are marked, not deleted');
    const ev = db.query("SELECT * FROM events WHERE type = 'decision_log_rollup'");
    assert.strictEqual(ev.length, 2);
  });

  it('hookup.h6 off: the handler does nothing', async () => {
    process.env.MIDAS_HOOKUP_H6 = 'false';
    try {
      decisionRows(3, Date.UTC(2026, 9, 20, 14, 0));
      const r = await handlers.decision_log_rollup({ timestamp: Date.UTC(2026, 11, 20, 6, 21) });
      assert.deepStrictEqual(r, { skipped: 'hookup_off' });
      assert.strictEqual(db.queryOne('SELECT COUNT(*) c FROM attribution_rollup').c, 2);
    } finally {
      delete process.env.MIDAS_HOOKUP_H6;
    }
  });
});
