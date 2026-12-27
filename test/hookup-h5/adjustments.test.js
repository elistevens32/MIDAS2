'use strict';

/**
 * H5.3 Adjustments (docs/HOOKUP_PLAN_V2.md).
 *
 * Re-fetched bars that already exist in the store are compared before they
 * may replace the stored ones:
 *   - subscription backfill (5 days on subscribe / reconnect) through the
 *     real subscription-manager path
 *   - bars around a repaired gap (fake IBKR client)
 * A split alerts and invalidates the warm-up of instances trading the symbol.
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
const subscriptionManager = require('../../src/data/subscription-manager');
const barStore = require('../../src/data/bar-store');
const dataQuality = require('../../src/data/data-quality');

const { SEEDED_ACCOUNT: ACCOUNT } = require('../helpers/seeded-account');
const SPY = 756733;
const MIN = 60 * 1000;
const NOW = Date.UTC(2026, 11, 22, 14, 15); // Tue 09:15 New York
const MON_OPEN = Date.UTC(2026, 11, 21, 14, 30);
const T1 = Date.UTC(2026, 11, 21, 15, 0); // Mon 10:00 New York

function stored(t) {
  return db.queryOne("SELECT close_cents, source FROM bars WHERE symbol = 'SPY' AND timeframe = '1m' AND open_time = ?", [t]);
}

function storeLive(t, dollars) {
  const c = Math.round(dollars * 100);
  barStore.storeBar({ symbol: 'SPY', conId: SPY, timeframe: '1m', openTime: t, open: c, high: c + 5, low: c - 5, close: c, volume: 1000, source: 'live' });
}

function ibBar(t, dollars, volume = 1000) {
  return { time: t / 1000, open: dollars, high: dollars + 0.05, low: dollars - 0.05, close: dollars, volume };
}

function causes(key) {
  return db.query('SELECT resource FROM mode_causes WHERE cause_key = ? AND cleared_at IS NULL', [key]).map(r => r.resource);
}

describe('H5.3 adjustments', () => {
  let dbPath;
  let alerts;
  let reqId;

  before(() => {
    dbPath = path.join(os.tmpdir(), `midas-h5-adj-${Date.now()}-${process.pid}.db`);
    db.initDb({ path: dbPath });
    migrations.migrateUp(path.join(__dirname, '../../migrations'));
    bell.injectProvider(createIBKRProvider());
  });

  after(() => {
    dataQuality.reset();
    subscriptionManager.reset();
    clock.resetToLive();
    bell.clearProvider();
    try { db.closeDb && db.closeDb(); } catch (e) { /* ignore */ }
    try { fs.unlinkSync(dbPath); } catch (e) { /* ignore */ }
  });

  beforeEach(() => {
    dataQuality.reset();
    subscriptionManager.reset();
    barStore.reset();
    db.run('DELETE FROM bars');
    db.run('DELETE FROM mode_causes');
    db.run('DELETE FROM events');
    db.run(`INSERT OR REPLACE INTO strategy_instances (id, strategy_name, category, account_id, symbols, timeframes, params, enabled, warmup_ready, created_at)
            VALUES ('h5-adj', 'control', 'dayTrade', ?, '["SPY"]', '["1m"]', '{}', 0, 1, 0)`, [ACCOUNT]);
    clock.setTestTime(NOW);
    alerts = [];
    dataQuality.wire({ sendAlert: a => alerts.push(a) });
    subscriptionManager.init({ requestHistoricalData: () => {}, cancelHistoricalData: () => {} });
    reqId = subscriptionManager.subscribe({ symbol: 'SPY', conId: SPY, instanceId: 'test' }).requestId;
    for (let i = 0; i < 10; i++) storeLive(T1 + i * MIN, 500 + i / 10);
  });

  it('backfill that matches the store: stored as usual, nothing raised', () => {
    for (let i = 0; i < 10; i++) subscriptionManager.handleBar({ reqId, bar: ibBar(T1 + i * MIN, 500 + i / 10) });
    assert.strictEqual(stored(T1).source, 'backfill');
    assert.strictEqual(alerts.length, 0);
    assert.deepStrictEqual(causes('bar_correction'), []);
    assert.deepStrictEqual(causes('adjustment_divergence'), []);
  });

  it('a corrected bar never used by a strategy is corrected, no cause', () => {
    subscriptionManager.handleBar({ reqId, bar: ibBar(T1, 530) }); // +6%
    assert.strictEqual(stored(T1).close_cents, 53000);
    assert.deepStrictEqual(causes('bar_correction'), []);
    const ev = db.queryOne("SELECT detail FROM events WHERE type = 'adjustment' ORDER BY id DESC LIMIT 1");
    assert.match(ev.detail, /bar_correction_accepted/);
  });

  it('a corrected bar a strategy already used: kept, bar_correction raised, alert', () => {
    barStore.markConsumed('SPY', '1m', T1);
    subscriptionManager.handleBar({ reqId, bar: ibBar(T1, 530) });
    assert.strictEqual(stored(T1).close_cents, 50000, 'the stored bar is not silently replaced');
    assert.deepStrictEqual(causes('bar_correction'), ['SPY']);
    assert.ok(alerts.some(a => a.alertKey === 'adjustment:post_eval:SPY'));
  });

  it('a 2:1 split: adjustment_divergence, one critical alert, warm-up invalidated', () => {
    for (let i = 0; i < 10; i++) subscriptionManager.handleBar({ reqId, bar: ibBar(T1 + i * MIN, (500 + i / 10) / 2, 2000) });

    assert.deepStrictEqual(causes('adjustment_divergence'), ['SPY']);
    const splitAlerts = alerts.filter(a => a.alertKey === 'adjustment:split:SPY');
    assert.strictEqual(splitAlerts.length, 1, 'one alert, not one per bar');
    assert.strictEqual(splitAlerts[0].severity, 'critical');
    assert.strictEqual(db.queryOne("SELECT warmup_ready FROM strategy_instances WHERE id = 'h5-adj'").warmup_ready, 0);
    assert.ok(db.queryOne("SELECT 1 FROM events WHERE type = 'indicator_state_invalidated'"));
    assert.strictEqual(dataQuality.getAdjustmentState('SPY').diverged, 10);
    // history now adjusted (bars were never used)
    assert.strictEqual(stored(T1).close_cents, 25000);
  });

  it('bars around a repaired gap are compared, not overwritten', async () => {
    // Mon session full except 2 minutes; IBKR answers 5 minutes (the minimum)
    db.run('DELETE FROM bars');
    barStore.reset();
    const hole = Date.UTC(2026, 11, 21, 18, 0);
    for (let t = MON_OPEN; t < MON_OPEN + 390 * MIN; t += MIN) {
      if (t === hole || t === hole + MIN) continue;
      storeLive(t, 500);
    }
    const fri = Date.UTC(2026, 11, 18, 14, 30);
    for (let t = fri; t < fri + 390 * MIN; t += MIN) storeLive(t, 500);

    const ib = {
      reqHistoricalData(id, contract, end, duration) {
        setImmediate(() => {
          const m = /^(\d{4})(\d{2})(\d{2})-(\d{2}):(\d{2})/.exec(end);
          const endMs = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
          for (let t = endMs - parseInt(duration, 10) * 1000; t < endMs; t += MIN) {
            dispatcher.dispatch(ACCOUNT, EventType.HISTORICAL_DATA, { reqId: id, bar: ibBar(t, 250) }); // split-like
          }
          dispatcher.dispatch(ACCOUNT, EventType.HISTORICAL_DATA_END, { reqId: id });
        });
      },
      cancelHistoricalData() {}
    };
    dataQuality.wire({ getIbkr: () => ({ accountId: ACCOUNT, ib }), sleep: async ms => clock.advanceTestTime(ms) });
    const s = await dataQuality.repairGaps({ reason: 'test' });
    assert.strictEqual(s.symbols.SPY.stored, 2);
    assert.deepStrictEqual(causes('adjustment_divergence'), ['SPY']);
  });
});
