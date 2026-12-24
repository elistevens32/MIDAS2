'use strict';

/**
 * H5.2 Gaps and backfill (docs/HOOKUP_PLAN_V2.md).
 *
 * Exit criterion: a missing hour of bars is repaired before trading.
 *
 * Temp database with all migrations; Bell with the real IBKR session
 * provider; a fake IBKR client answers reqHistoricalData through the real
 * event dispatcher. The clock is fixed at 09:15 New York on 2026-12-22,
 * before the open, as in the pre-open task.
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
const barStore = require('../../src/data/bar-store');
const tradingModes = require('../../src/safety/trading-modes');
const dataQuality = require('../../src/data/data-quality');
const session = require('../../src/scheduler/handlers/session');

const { SEEDED_ACCOUNT: ACCOUNT } = require('../helpers/seeded-account');
const SPY = 756733;
const MIN = 60 * 1000;

// Regular sessions (EST): 14:30-21:00 UTC
const MON_OPEN = Date.UTC(2026, 11, 21, 14, 30);
const FRI_OPEN = Date.UTC(2026, 11, 18, 14, 30);
const PREOPEN = Date.UTC(2026, 11, 22, 14, 15); // Tue 09:15 New York
const HOLE_START = Date.UTC(2026, 11, 21, 16, 0); // Mon 11:00 New York
const SMALL_HOLE = Date.UTC(2026, 11, 18, 18, 0); // Fri 13:00 New York, 5 minutes

function price(t) {
  return 500 + ((t / MIN) % 17) / 10;
}

function storeMinute(t) {
  const p = Math.round(price(t) * 100);
  barStore.storeBar({
    symbol: 'SPY', conId: SPY, timeframe: '1m', openTime: t,
    open: p, high: p + 5, low: p - 5, close: p, volume: 1000, source: 'live'
  });
}

function fillSession(open, skip) {
  for (let t = open; t < open + 390 * MIN; t += MIN) {
    if (skip(t)) continue;
    storeMinute(t);
  }
}

function parseEnd(s) {
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2}):(\d{2}):(\d{2})$/.exec(s);
  assert.ok(m, `bad endDateTime ${s}`);
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
}

function fakeIb({ failWith = null } = {}) {
  const requests = [];
  return {
    requests,
    reqHistoricalData(reqId, contract, endDateTime, durationStr, barSize, whatToShow, useRTH, formatDate, keepUpToDate) {
      requests.push({ reqId, contract, endDateTime, durationStr, barSize, keepUpToDate, at: clock.now() });
      setImmediate(() => {
        if (failWith) {
          dispatcher.dispatch(ACCOUNT, EventType.ERROR, { reqId, code: failWith, error: new Error('pacing violation') });
          return;
        }
        const end = parseEnd(endDateTime);
        const seconds = parseInt(durationStr, 10);
        for (let t = end - seconds * 1000; t < end; t += MIN) {
          const p = price(t);
          dispatcher.dispatch(ACCOUNT, EventType.HISTORICAL_DATA, {
            reqId, bar: { time: t / 1000, open: p, high: p + 0.05, low: p - 0.05, close: p, volume: 1000, wap: p, count: 10 }
          });
        }
        dispatcher.dispatch(ACCOUNT, EventType.HISTORICAL_DATA_END, { reqId });
      });
    },
    cancelHistoricalData() {}
  };
}

function countBars(timeframe, from, to) {
  return db.queryOne(
    "SELECT COUNT(*) AS n FROM bars WHERE symbol = 'SPY' AND timeframe = ? AND open_time >= ? AND open_time < ?",
    [timeframe, from, to]
  ).n;
}

function gapCauses() {
  return db.query("SELECT resource FROM mode_causes WHERE cause_key = 'market_data_gap' AND cleared_at IS NULL");
}

describe('H5.2 gap repair', () => {
  let dbPath;
  let ib;
  let alerts;

  before(() => {
    dbPath = path.join(os.tmpdir(), `midas-h5-gaps-${Date.now()}-${process.pid}.db`);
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
    delete process.env.MIDAS_HOOKUP_H5_GAPS;
    dataQuality.reset();
    barStore.reset();
    db.run('DELETE FROM bars');
    db.run('DELETE FROM mode_causes');
    db.run('DELETE FROM watchlist');
    db.run("INSERT INTO watchlist (account_id, symbol, con_id, mode, enabled, created_at) VALUES (?, 'SPY', ?, 'trade', 1, 0)", [ACCOUNT, SPY]);
    clock.setTestTime(PREOPEN);
    ib = fakeIb();
    alerts = [];
    dataQuality.wire({
      getIbkr: () => ({ accountId: ACCOUNT, ib }),
      sleep: async (ms) => clock.advanceTestTime(ms),
      sendAlert: (a) => alerts.push(a)
    });

    fillSession(FRI_OPEN, t => t >= SMALL_HOLE && t < SMALL_HOLE + 5 * MIN);
    fillSession(MON_OPEN, t => t >= HOLE_START && t < HOLE_START + 60 * MIN);
  });

  it('checks the two sessions before today, not nights or the weekend', () => {
    const w = dataQuality.recentSessionWindows(PREOPEN);
    assert.deepStrictEqual(w.map(x => [x.start, x.end]), [
      [MON_OPEN, MON_OPEN + 390 * MIN],
      [FRI_OPEN, FRI_OPEN + 390 * MIN]
    ]);
    const gaps = dataQuality.findGaps('SPY', w[0]);
    assert.strictEqual(gaps.length, 1);
    assert.strictEqual(gaps[0].startTime, HOLE_START);
    assert.strictEqual(gaps[0].missingBars, 60);
  });

  it('a missing hour is repaired before trading; the symbol is blocked until then', async () => {
    assert.strictEqual(countBars('1m', MON_OPEN, MON_OPEN + 390 * MIN), 330);

    const running = dataQuality.repairGaps({ reason: 'preopen' });
    // blocked at once, before any IBKR answer
    assert.deepStrictEqual(gapCauses().map(c => c.resource), ['SPY']);
    assert.strictEqual(tradingModes.isActionAllowed('open').allowed, false);

    const summary = await running;
    assert.strictEqual(summary.symbols.SPY.gaps, 2);
    assert.strictEqual(summary.symbols.SPY.missingBars, 65);
    assert.strictEqual(summary.symbols.SPY.stored, 65);
    assert.strictEqual(summary.symbols.SPY.unresolved, 0);

    assert.strictEqual(countBars('1m', MON_OPEN, MON_OPEN + 390 * MIN), 390);
    assert.strictEqual(countBars('1m', FRI_OPEN, FRI_OPEN + 390 * MIN), 390);
    // higher timeframes rebuilt for the repaired hour
    assert.strictEqual(countBars('5m', HOLE_START, HOLE_START + 60 * MIN), 12);
    assert.strictEqual(countBars('1h', HOLE_START, HOLE_START + 60 * MIN), 1);

    assert.strictEqual(gapCauses().length, 0);
    assert.strictEqual(tradingModes.getCurrentMode(), 'normal');
    assert.ok(clock.now() < MON_OPEN + 24 * 60 * MIN, 'repaired before the open');

    // IBKR requests: 1-minute bars, no streaming, within pacing
    assert.strictEqual(ib.requests.length, 2);
    for (const r of ib.requests) {
      assert.strictEqual(r.barSize, '1 min');
      assert.strictEqual(r.keepUpToDate, false);
      assert.ok(r.reqId >= 900000000);
      assert.ok(parseInt(r.durationStr, 10) <= 86400);
    }
    assert.strictEqual(ib.requests[0].endDateTime, '20261221-17:00:00');
    assert.strictEqual(ib.requests[0].durationStr, '3600 S');
    assert.ok(ib.requests[1].at - ib.requests[0].at >= 10000, 'at least 10s between historical requests');

    // a second run finds nothing to do
    const again = await dataQuality.repairGaps({ reason: 'preopen' });
    assert.strictEqual(again.symbols.SPY.gaps, 0);
    assert.strictEqual(ib.requests.length, 2);
  });

  it('runs from the real pre-open task', async () => {
    await session.preopenCheck({ timestamp: clock.now() });
    assert.strictEqual(gapCauses().length, 1); // blocked while repair runs
    await dataQuality.repairGaps(); // joins the run in progress
    assert.strictEqual(countBars('1m', MON_OPEN, MON_OPEN + 390 * MIN), 390);
    assert.strictEqual(gapCauses().length, 0);
  });

  it('IBKR refuses: the symbol stays blocked and an alert is sent', async () => {
    ib = fakeIb({ failWith: 162 });
    const summary = await dataQuality.repairGaps({ reason: 'preopen' });
    assert.strictEqual(summary.symbols.SPY.unresolved, 2);
    assert.deepStrictEqual(gapCauses().map(c => c.resource), ['SPY']);
    assert.strictEqual(tradingModes.isActionAllowed('open').allowed, false);
    assert.ok(alerts.some(a => a.alertKey === 'gap:unrepaired:SPY'));
  });

  it('no IBKR connection: blocked, repaired by a later run', async () => {
    dataQuality.wire({ getIbkr: () => null });
    const s = await dataQuality.repairGaps({ reason: 'startup' });
    assert.strictEqual(s.symbols.SPY.error, 'no IBKR connection');
    assert.strictEqual(gapCauses().length, 1);
    dataQuality.wire({ getIbkr: () => ({ accountId: ACCOUNT, ib }) });
    await dataQuality.repairGaps({ reason: 'preopen' });
    assert.strictEqual(gapCauses().length, 0);
  });

  it('h5_gaps switched off: nothing is checked or requested', async () => {
    process.env.MIDAS_HOOKUP_H5_GAPS = 'false';
    const s = await dataQuality.repairGapsBeforeOpen({ timestamp: clock.now() });
    assert.strictEqual(s.ran, false);
    assert.strictEqual(gapCauses().length, 0);
    assert.strictEqual(ib.requests.length, 0);
    delete process.env.MIDAS_HOOKUP_H5_GAPS;
  });
});
