'use strict';

/**
 * Past bars for the dashboard charts: asked from a fake IBKR client through
 * the real event dispatcher and backfill pacing, kept out of the bars table.
 */

const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert');
const { freshDb } = require('../helpers/h4-db');
const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const barStore = require('../../src/data/bar-store');
const backfill = require('../../src/data/backfill');
const chartHistory = require('../../src/data/chart-history');
const { dispatcher, EventType } = require('../../src/broker/event-dispatcher');

const ACCOUNT = 'DU0000003';
const MIN = 60000;
const NOW = Date.UTC(2026, 11, 22, 17, 2); // Tue 12:02 New York
let requests, open, answer, connected;

function fakeIb() {
  return {
    cancelHistoricalData() {},
    reqHistoricalData(reqId, contract, end, duration, barSize, what, rth, format, keep) {
      requests.push({ contract, duration, barSize, keep });
      setImmediate(() => {
        if (answer.error) return dispatcher.dispatch(ACCOUNT, EventType.ERROR, { reqId, code: answer.error, error: new Error(answer.message) });
        for (const time of answer.times) {
          dispatcher.dispatch(ACCOUNT, EventType.HISTORICAL_DATA, { reqId, bar: { time, open: 500, high: 501, low: 499, close: 500.5, volume: 10, wap: 500, count: 1 } });
        }
        dispatcher.dispatch(ACCOUNT, EventType.HISTORICAL_DATA_END, { reqId });
      });
    }
  };
}

const range = (from, n, stepMs) => Array.from({ length: n }, (_, i) => (from + i * stepMs) / 1000);
const get = (timeframe = '5m', count = 300) => chartHistory.getBars({ symbol: 'SPY', timeframe, count });

beforeEach(() => {
  freshDb();
  barStore.reset(); backfill.reset();
  clock.setTestTime(NOW);
  requests = []; open = false; connected = true;
  answer = { times: range(NOW - 100 * 5 * MIN - 2 * MIN, 101, 5 * MIN) };
  const ib = fakeIb();
  chartHistory._reset({ getIbkr: () => (connected ? { accountId: ACCOUNT, ib } : null), isOpen: () => open });
});

after(() => { chartHistory._reset(); clock.resetToLive(); db.closeDb(); });

test('an empty chart asks IBKR once, then draws the closed bars', async () => {
  let r = get();
  assert.deepStrictEqual([r.bars.length, r.history.status], [0, 'loading']);
  assert.strictEqual(get().history.status, 'loading');
  await chartHistory._settle();
  r = get();
  assert.strictEqual(r.history.status, 'loaded');
  assert.strictEqual(r.bars.length, 100, 'the bar still forming is left out');
  assert.ok(r.bars[0].openTime < r.bars[99].openTime, 'oldest first');
  assert.deepStrictEqual(requests, [{ contract: { conId: 756733, symbol: 'SPY', secType: 'STK', exchange: 'SMART', currency: 'USD' }, duration: '2 D', barSize: '5 mins', keep: false }]);
  assert.strictEqual(db.queryOne('SELECT COUNT(*) AS n FROM bars').n, 0, 'nothing enters the bars that strategies read');
});

test("MIDAS's own bars win, and history fills around them", async () => {
  const t = NOW - 2 * MIN - 50 * 5 * MIN;
  barStore.storeBar({ symbol: 'SPY', conId: 756733, timeframe: '5m', openTime: t, open: 1, high: 1, low: 1, close: 1, volume: 1, source: 'live' });
  get();
  await chartHistory._settle();
  const { bars } = get();
  assert.strictEqual(bars.length, 100);
  assert.strictEqual(bars.find(b => b.openTime === t).close, 1);
  assert.strictEqual(new Set(bars.map(b => b.openTime)).size, 100);
});

test('a refusal is reported and not repeated for 15 minutes', async () => {
  answer = { error: 162, message: 'No market data permissions' };
  get();
  await chartHistory._settle();
  const r = get();
  assert.strictEqual(r.history.status, 'failed');
  assert.match(r.history.error, /No market data permissions/);
  assert.strictEqual(requests.length, 1);
  clock.advanceTestTime(16 * MIN);
  answer = { times: range(NOW - 100 * MIN, 10, 5 * MIN) };
  assert.strictEqual(get().history.status, 'loading');
  await chartHistory._settle();
  assert.strictEqual(get().bars.length, 10);
});

test('no connection: says so and tries again a minute later', async () => {
  connected = false;
  get();
  await chartHistory._settle();
  assert.match(get().history.error, /not connected/);
  connected = true;
  clock.advanceTestTime(MIN + 1);
  get();
  await chartHistory._settle();
  assert.strictEqual(get().history.status, 'loaded');
});

test('refreshes while the market is open, and daily when closed', async () => {
  get();
  await chartHistory._settle();
  clock.advanceTestTime(20 * MIN);
  assert.strictEqual(get().history.status, 'loaded', 'closed: no new request');
  open = true;
  assert.strictEqual(get().history.status, 'loading');
  await chartHistory._settle();
  assert.strictEqual(get().history.status, 'loaded', 'at most once per bar');
  assert.strictEqual(requests.length, 2);
  open = false;
  clock.advanceTestTime(7 * 60 * MIN);
  assert.strictEqual(get().history.status, 'loading');
  await chartHistory._settle();
});

test('daily bars carry dates', async () => {
  answer = { times: ['20261218', '20261221'] };
  get('1d');
  await chartHistory._settle();
  assert.deepStrictEqual(get('1d').bars.map(b => new Date(b.openTime).toISOString().slice(0, 10)), ['2026-12-18', '2026-12-21']);
});

test('unknown symbol and the switch', () => {
  assert.strictEqual(chartHistory.getBars({ symbol: 'NOPE', timeframe: '5m', count: 10 }).history.status, 'unknown_symbol');
  process.env.MIDAS_HOOKUP_CHART_HISTORY = 'false';
  try { assert.strictEqual(get().history.status, 'off'); } finally { delete process.env.MIDAS_HOOKUP_CHART_HISTORY; }
  assert.strictEqual(requests.length, 0);
});
