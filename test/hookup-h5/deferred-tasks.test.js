'use strict';

/**
 * H5.7 Deferred tasks (docs/HOOKUP_PLAN_V2.md).
 *
 * One-shot tasks ("re-check this at 10:05") are run on the scheduler tick,
 * once, and survive a restart (they live in deferred_tasks). Data quality
 * uses them to retry a gap repair that could not reach IBKR.
 */

const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const migrations = require('../../src/core/migrations');
const bell = require('../../src/scheduler/bell');
const { createIBKRProvider } = require('../../src/broker/ibkr-session-provider');
const { dispatcher, EventType } = require('../../src/broker/event-dispatcher');
const deferredTasks = require('../../src/scheduler/deferred-tasks');
const barStore = require('../../src/data/bar-store');
const dataQuality = require('../../src/data/data-quality');

const { SEEDED_ACCOUNT: ACCOUNT } = require('../helpers/seeded-account');
const SPY = 756733;
const MIN = 60 * 1000;
const T0 = Date.UTC(2026, 11, 22, 14, 15); // Tue 09:15 New York

function gapCauses() {
  return db.query("SELECT resource FROM mode_causes WHERE cause_key = 'market_data_gap' AND cleared_at IS NULL");
}

describe('H5.7 deferred tasks', () => {
  let dbPath;

  before(() => {
    dbPath = path.join(os.tmpdir(), `midas-h5-deferred-${Date.now()}-${process.pid}.db`);
    db.initDb({ path: dbPath });
    migrations.migrateUp(path.join(__dirname, '../../migrations'));
    bell.injectProvider(createIBKRProvider());
  });

  after(() => {
    dataQuality.reset();
    clock.resetToLive();
    bell.clearProvider();
    try { db.closeDb && db.closeDb(); } catch (e) { /* ignore */ }
    try { fs.unlinkSync(dbPath); } catch (e) { /* ignore */ }
  });

  beforeEach(() => {
    delete process.env.MIDAS_HOOKUP_H5_DEFERRED;
    dataQuality.reset();
    deferredTasks.clearHandlers();
    db.run('DELETE FROM deferred_tasks');
    db.run('DELETE FROM mode_causes');
    clock.setTestTime(T0);
    dataQuality.wire({ getIbkr: () => null, sendAlert: () => {} });
  });

  it('a task runs once, when due', async () => {
    const seen = [];
    deferredTasks.registerHandler('test.recheck_order', ({ payload }) => { seen.push(payload.orderId); });
    deferredTasks.scheduleAfter('test.recheck_order', { orderId: 42 }, 5 * MIN);

    assert.deepStrictEqual(await dataQuality.processDeferred(clock.now()), []);
    clock.advanceTestTime(5 * MIN);
    const r = await dataQuality.processDeferred(clock.now());
    assert.strictEqual(r.length, 1);
    assert.strictEqual(r[0].outcome, 'success');
    await dataQuality.processDeferred(clock.now() + MIN);
    assert.deepStrictEqual(seen, [42]);
    assert.ok(db.queryOne("SELECT 1 FROM events WHERE type = 'deferred_task_run'"));
  });

  it('survives a restart: the task is in the database, the handler is registered again at startup', async () => {
    deferredTasks.registerHandler('test.recheck_order', () => {});
    deferredTasks.scheduleAfter('test.recheck_order', { orderId: 7 }, 2 * MIN);

    // restart: in-memory state gone
    deferredTasks.clearHandlers();
    dataQuality.reset();
    clock.advanceTestTime(30 * MIN); // MIDAS was down past the due time

    const seen = [];
    deferredTasks.registerHandler('test.recheck_order', ({ payload, scheduledTime, actualTime }) => {
      seen.push({ id: payload.orderId, late: actualTime - scheduledTime });
    });
    dataQuality.wire({ getIbkr: () => null });
    await dataQuality.processDeferred(clock.now());
    assert.deepStrictEqual(seen, [{ id: 7, late: 28 * MIN }]);
  });

  it('runs from the real scheduler tick (start-scheduler)', async () => {
    const startScheduler = require('../../src/startup/start-scheduler');
    const seen = [];
    deferredTasks.registerHandler('test.tick', () => { seen.push(clock.now()); });
    deferredTasks.scheduleAfter('test.tick', {}, 0);
    await startScheduler.startScheduler({ defaultSymbol: 'SPY' });
    try {
      for (let i = 0; i < 30 && seen.length === 0; i++) await new Promise(r => setTimeout(r, 100));
    } finally {
      startScheduler.stopScheduler();
    }
    assert.strictEqual(seen.length, 1);
  });

  it('a gap repair without IBKR is retried in 5 minutes and then succeeds', async () => {
    db.run('DELETE FROM bars');
    barStore.reset();
    db.run('DELETE FROM watchlist');
    db.run("INSERT INTO watchlist (account_id, symbol, con_id, mode, enabled, created_at) VALUES (?, 'SPY', ?, 'trade', 1, 0)", [ACCOUNT, SPY]);

    const first = await dataQuality.repairGaps({ reason: 'preopen' });
    assert.strictEqual(first.retry.scheduled, true);
    assert.strictEqual(gapCauses().length, 1);

    // a second failure does not stack a second retry
    const again = await dataQuality.repairGaps({ reason: 'preopen' });
    assert.strictEqual(again.retry.reason, 'already_pending');

    // IBKR comes back
    const ib = {
      reqHistoricalData(reqId, contract, end, duration) {
        setImmediate(() => {
          const m = /^(\d{4})(\d{2})(\d{2})-(\d{2}):(\d{2})/.exec(end);
          const endMs = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
          for (let t = endMs - parseInt(duration, 10) * 1000; t < endMs; t += MIN) {
            dispatcher.dispatch(ACCOUNT, EventType.HISTORICAL_DATA, { reqId, bar: { time: t / 1000, open: 500, high: 501, low: 499, close: 500, volume: 10 } });
          }
          dispatcher.dispatch(ACCOUNT, EventType.HISTORICAL_DATA_END, { reqId });
        });
      },
      cancelHistoricalData() {}
    };
    dataQuality.wire({ getIbkr: () => ({ accountId: ACCOUNT, ib }), sleep: async ms => clock.advanceTestTime(ms) });

    clock.advanceTestTime(5 * MIN);
    const runs = await dataQuality.processDeferred(clock.now());
    assert.strictEqual(runs.length, 1);
    assert.strictEqual(runs[0].taskType, dataQuality.DEFERRED_GAP_REPAIR);
    assert.strictEqual(runs[0].outcome, 'success');
    assert.strictEqual(gapCauses().length, 0);
    assert.strictEqual(deferredTasks.getAllPending().length, 0);
  });

  it('a repair that keeps failing is tried until it works: every 5 minutes for an hour, then every 30', async () => {
    db.run('DELETE FROM bars');
    barStore.reset();
    db.run('DELETE FROM watchlist');
    db.run("INSERT INTO watchlist (account_id, symbol, con_id, mode, enabled, created_at) VALUES (?, 'SPY', ?, 'trade', 1, 0)", [ACCOUNT, SPY]);
    let online = false;
    let requests = 0;
    const alerts = [];
    const ib = {
      reqHistoricalData(reqId) {
        requests++;
        setImmediate(() => {
          if (online) dispatcher.dispatch(ACCOUNT, EventType.HISTORICAL_DATA_END, { reqId });
          else dispatcher.dispatch(ACCOUNT, EventType.ERROR, { reqId, code: 10197, error: new Error('No market data during competing live session') });
        });
      },
      cancelHistoricalData() {}
    };
    dataQuality.wire({ getIbkr: () => ({ accountId: ACCOUNT, ib }), sleep: async ms => clock.advanceTestTime(ms), sendAlert: a => alerts.push(a) });

    await dataQuality.repairGaps({ reason: 'startup' });
    const waits = [];
    const next = async () => {
      const pending = deferredTasks.getAllPending();
      assert.strictEqual(pending.length, 1, `one retry waits after ${waits.length} retries`);
      waits.push(Math.round((pending[0].run_after - clock.now()) / MIN));
      clock.setTestTime(pending[0].run_after);
      const before = requests;
      const [run] = await dataQuality.processDeferred(clock.now());
      assert.strictEqual(run.outcome, 'success');
      assert.ok(requests > before, 'IBKR was asked again');
    };
    for (let i = 0; i < 15; i++) await next();
    assert.deepStrictEqual(waits, [...Array(12).fill(5), 30, 30, 30]);
    assert.strictEqual(gapCauses().length, 1);
    assert.strictEqual(alerts.filter(a => a.alertKey === 'gap:unrepaired:SPY').length, 2, 'not one alert per retry');

    online = true;
    await next();
    assert.strictEqual(gapCauses().length, 0);
    assert.strictEqual(deferredTasks.getAllPending().length, 0);
  });

  it('h5_deferred switched off: nothing runs', async () => {
    process.env.MIDAS_HOOKUP_H5_DEFERRED = 'false';
    let ran = false;
    deferredTasks.registerHandler('test.off', () => { ran = true; });
    deferredTasks.scheduleAfter('test.off', {}, 0);
    assert.deepStrictEqual(await dataQuality.processDeferred(clock.now()), []);
    assert.strictEqual(ran, false);
    delete process.env.MIDAS_HOOKUP_H5_DEFERRED;
  });
});
