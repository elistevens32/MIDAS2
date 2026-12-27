'use strict';

/**
 * Historical data through the real @stoqey/ib event shape.
 *
 * @stoqey/ib 1.6.x emits historicalData(reqId, time, open, high, low, close,
 * volume, count, WAP, hasGaps) once per bar, then ends the answer with one
 * more historicalData call whose time is "finished-<start>-<end>" and whose
 * values are -1. It never emits historicalDataEnd. historicalDataUpdate is
 * positional as well. The other H5 tests dispatch shaped events straight
 * into the dispatcher; this one goes through registerIBKRListeners on a
 * plain EventEmitter, the way the live client does.
 *
 * Regression: on the real Gateway the startup gap repair stored 0 bars,
 * each request timed out after 60 s and the cancel drew IBKR error 366.
 */

const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('assert');
const EventEmitter = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventName } = require('@stoqey/ib');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const migrations = require('../../src/core/migrations');
const bell = require('../../src/scheduler/bell');
const { createIBKRProvider } = require('../../src/broker/ibkr-session-provider');
const { dispatcher, EventType } = require('../../src/broker/event-dispatcher');
const barStore = require('../../src/data/bar-store');
const dataQuality = require('../../src/data/data-quality');
const { normalizeTimestamp } = require('../../src/data/subscription-manager');

const { SEEDED_ACCOUNT: ACCOUNT } = require('../helpers/seeded-account');
const SPY = 756733;
const MIN = 60 * 1000;

const MON_OPEN = Date.UTC(2026, 11, 21, 14, 30);
const FRI_OPEN = Date.UTC(2026, 11, 18, 14, 30);
const PREOPEN = Date.UTC(2026, 11, 22, 14, 15); // Tue 09:15 New York

function parseEnd(s) {
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2}):(\d{2}):(\d{2})$/.exec(s);
  assert.ok(m, `bad endDateTime ${s}`);
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
}

/** reqId plus the named payload fields (the dispatcher adds an envelope). */
function pick(e, ...keys) {
  const out = { reqId: e.reqId };
  for (const k of keys) out[k] = e[k];
  return out;
}

/** An EventEmitter that answers like @stoqey/ib 1.6.7's decoder. */
function stoqeyLikeIb() {
  const ib = new EventEmitter();
  ib.requests = [];
  ib.cancels = [];
  ib.reqHistoricalData = (reqId, contract, endDateTime, durationStr) => {
    ib.requests.push({ reqId, endDateTime, durationStr });
    setImmediate(() => {
      const end = parseEnd(endDateTime);
      const seconds = parseInt(durationStr, 10);
      for (let t = end - seconds * 1000; t < end; t += MIN) {
        // formatDate 2: epoch seconds, as a string
        ib.emit(EventName.historicalData, reqId, String(t / 1000), 500.1, 500.2, 500.0, 500.15, 1200, 34, 500.12, undefined);
      }
      ib.emit(EventName.historicalData, reqId,
        'finished-20261218 09:30:00 US/Eastern-20261221 16:01:00 US/Eastern',
        -1, -1, -1, -1, -1, -1, -1, false);
    });
  };
  ib.cancelHistoricalData = (reqId) => { ib.cancels.push(reqId); };
  return ib;
}

describe('historical data in the @stoqey/ib event shape', () => {
  let dbPath;
  let ib;

  before(() => {
    dbPath = path.join(os.tmpdir(), `midas-h5-stoqey-${Date.now()}-${process.pid}.db`);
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
    ib = stoqeyLikeIb();
    dispatcher.registerIBKRListeners(ACCOUNT, ib);
    dataQuality.wire({
      getIbkr: () => ({ accountId: ACCOUNT, ib }),
      sleep: async (ms) => clock.advanceTestTime(ms),
      sendAlert: () => {}
    });
  });

  afterEach(() => {
    dispatcher.unregisterIBKRListeners(ib);
  });

  it('positional bars become {reqId, bar}; the "finished" marker becomes HISTORICAL_DATA_END', () => {
    const seen = [];
    const onData = (e) => seen.push(['data', pick(e, 'bar')]);
    const onEnd = (e) => seen.push(['end', pick(e, 'start', 'end')]);
    dispatcher.on(ACCOUNT, EventType.HISTORICAL_DATA, onData);
    dispatcher.on(ACCOUNT, EventType.HISTORICAL_DATA_END, onEnd);
    try {
      ib.emit(EventName.historicalData, 7, '1766327400', 500.1, 500.2, 500.0, 500.15, 1200, 34, 500.12, undefined);
      ib.emit(EventName.historicalData, 7, 'finished-20261221 09:30:00 US/Eastern-20261221 09:31:00 US/Eastern', -1, -1, -1, -1, -1, -1, -1, false);
    } finally {
      dispatcher.off(ACCOUNT, EventType.HISTORICAL_DATA, onData);
      dispatcher.off(ACCOUNT, EventType.HISTORICAL_DATA_END, onEnd);
    }
    assert.strictEqual(seen.length, 2);
    assert.deepStrictEqual(seen[0], ['data', {
      reqId: 7,
      bar: { time: '1766327400', open: 500.1, high: 500.2, low: 500.0, close: 500.15, volume: 1200, count: 34, wap: 500.12 }
    }]);
    assert.strictEqual(normalizeTimestamp(seen[0][1].bar.time), 1766327400 * 1000);
    assert.deepStrictEqual(seen[1], ['end', {
      reqId: 7, start: '20261221 09:30:00 US/Eastern', end: '20261221 09:31:00 US/Eastern'
    }]);
  });

  it('positional historicalDataUpdate becomes {reqId, bar}', () => {
    const seen = [];
    const onUpdate = (e) => seen.push(pick(e, 'bar'));
    dispatcher.on(ACCOUNT, EventType.HISTORICAL_DATA_UPDATE, onUpdate);
    try {
      // decoder: emit(historicalDataUpdate, reqId, date, open, high, low, close, volume, barCount, WAP)
      ib.emit(EventName.historicalDataUpdate, 8, '1766327460', 501.0, 501.5, 500.5, 501.25, 900, 12, 501.1);
    } finally {
      dispatcher.off(ACCOUNT, EventType.HISTORICAL_DATA_UPDATE, onUpdate);
    }
    assert.deepStrictEqual(seen, [{
      reqId: 8,
      bar: { time: '1766327460', open: 501.0, high: 501.5, low: 500.5, close: 501.25, volume: 900, count: 12, wap: 501.1 }
    }]);
  });

  it('startup gap repair stores two empty sessions (780 bars) with no timeout or cancel', async () => {
    const summary = await dataQuality.repairGaps({ reason: 'startup' });
    assert.strictEqual(summary.symbols.SPY.missingBars, 780);
    assert.strictEqual(summary.symbols.SPY.stored, 780);
    assert.strictEqual(summary.symbols.SPY.unresolved, 0);
    assert.strictEqual(ib.requests.length, 2);
    assert.deepStrictEqual(ib.cancels, [], 'no cancelHistoricalData (would draw IBKR 366)');

    const n = (from) => db.queryOne(
      "SELECT COUNT(*) AS n FROM bars WHERE symbol = 'SPY' AND timeframe = '1m' AND open_time >= ? AND open_time < ?",
      [from, from + 390 * MIN]
    ).n;
    assert.strictEqual(n(MON_OPEN), 390);
    assert.strictEqual(n(FRI_OPEN), 390);
    const bar = db.queryOne("SELECT * FROM bars WHERE symbol = 'SPY' AND timeframe = '1m' AND open_time = ?", [MON_OPEN]);
    assert.strictEqual(bar.open_cents, 50010);
    assert.strictEqual(bar.close_cents, 50015);
  });
});
