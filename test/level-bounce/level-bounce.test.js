'use strict';

/**
 * Level-bounce strategy: the signal maths, the state machine, and one full
 * day through the real pipeline and order manager against the mock IB Gateway with SPY
 * shares. Nothing here can reach IBKR.
 */

const { describe, it, before, after } = require('node:test');
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const os = require('os');

const L = require('../../src/strategies/lib/level-signal');
const strategy = require('../../src/strategies/level-bounce');

const MIN = 60000;
const OPEN = Date.UTC(2026, 11, 29, 14, 30); // Tuesday 2026-12-29, 09:30 New York
const PREV_OPEN = Date.UTC(2026, 11, 28, 14, 30);
const LEVEL = 70400;

function daily() {
  // A swing high at LEVEL twelve days back; everything else stays below 702
  return Array.from({ length: 30 }, (_, i) => {
    const high = i === 18 ? LEVEL : 70100 + (i % 2) * 20;
    return { openTime: Date.UTC(2026, 10, 28 + i), open: 69900, high, low: 69700 - (i % 2) * 20, close: 70000, volume: 1000 };
  });
}

/** 1-minute bars along a path of [minute, price] points (cents). */
function minutes(open, points) {
  const out = [];
  for (let m = 0; m < points[points.length - 1][0]; m++) {
    const k = points.findIndex(p => p[0] > m) - 1;
    const at = x => points[k][1] + (points[k + 1][1] - points[k][1]) * (x - points[k][0]) / (points[k + 1][0] - points[k][0]);
    const a = Math.round(at(m));
    const b = Math.round(at(m + 1));
    out.push({ openTime: open + m * MIN, open: a, high: Math.max(a, b) + 2, low: Math.min(a, b) - 2, close: b, volume: 1000 });
  }
  return out;
}

const previous = minutes(PREV_OPEN, [[0, 69800], [200, 70050], [390, 70000]]);
// Up through the level, back down to touch it, then a strong up bar at minute 90-95
const UP_DAY = [[0, 70100], [80, 70700], [90, 70405], [95, 70690], [390, 70690]];
const mirror = points => points.map(([m, p]) => [m, 2 * 70000 - p]);

function contextAt(minuteBars, now, state = {}, position = 0, params = {}) {
  const min = (now - OPEN) / MIN;
  return {
    timestamp: now,
    bars: { '1m': minuteBars.filter(b => b.openTime + MIN <= now).reverse(), '1d': params.daily || daily().reverse() },
    position: { quantity: position }, pendingQuantity: 0, state, params,
    session: { phase: min < 390 ? 'regularHours' : 'afterhours', minutesFromOpen: min, minutesToClose: 390 - min }
  };
}

describe('level signal', () => {
  it('ema, atr and vwap match hand-worked values', () => {
    assert.strictEqual(L.ema([1, 2, 3], 3), 2);
    assert.strictEqual(L.ema([1, 2, 3, 6], 3), 4);
    assert.strictEqual(L.ema([1], 3), null);
    const bars = [{ high: 10, low: 8, close: 9, volume: 1 }, { high: 12, low: 10, close: 11, volume: 3 }];
    assert.strictEqual(L.atr(bars, 1), 3); // 12 - 9: the gap counts
    assert.strictEqual(L.vwap(bars), (9 + 3 * 11) / 4);
  });

  it('finds the busiest price, daily swings, and merges close levels', () => {
    const p = L.volumeProfile([{ high: 110, low: 100, volume: 10 }, { high: 105, low: 104, volume: 1000 }]);
    assert.ok(p.poc >= 104 && p.poc <= 105.2, `poc ${p.poc}`);
    assert.ok(L.dailyPivots(daily()).includes(LEVEL));
    const d = [1, 2, 3].map(() => ({ high: 1000, low: 999.5 }));
    assert.strictEqual(L.sessionLevels(d, []).length, 1);
  });
});

describe('strategy decisions', () => {
  function firstTrade(minuteBars, params, from = 60) {
    let state = {};
    for (let m = from; m < 380; m++) {
      const r = strategy.evaluate(contextAt(minuteBars, OPEN + m * MIN, state, 0, params));
      state = r.nextState;
      if (r.targetPosition !== 0) return { m, target: r.targetPosition, state };
    }
    return null;
  }
  const mirroredDaily = daily().map(b => ({ ...b, high: 140000 - b.low, low: 140000 - b.high, close: 140000 - b.close })).reverse();
  const flip = bars => bars.map(b => ({ ...b, open: 140000 - b.open, high: 140000 - b.low, low: 140000 - b.high, close: 140000 - b.close }));

  it('goes long when price holds support, and short on the exact mirror', () => {
    const bars = previous.concat(minutes(OPEN, UP_DAY));
    const up = firstTrade(bars, {});
    assert.ok(up, 'no long');
    assert.strictEqual(up.target, 1);
    assert.strictEqual(up.m, 95);
    assert.strictEqual(up.state.side, 'long');
    assert.ok(up.state.stop < LEVEL && up.state.goal > 70690);
    // $500 at risk, $1,000 to make
    const risk = 70690 - up.state.stop;
    assert.strictEqual(up.state.shares, Math.floor(50000 / risk));
    assert.strictEqual(up.state.goal, 70690 + 2 * risk);

    const down = firstTrade(flip(bars), { daily: mirroredDaily });
    assert.ok(down, 'no short');
    assert.strictEqual(down.target, -1);
    assert.strictEqual(down.m, 95);
  });

  it('does not look ahead: later bars do not change the decision', () => {
    const a = firstTrade(previous.concat(minutes(OPEN, UP_DAY)));
    const b = firstTrade(previous.concat(minutes(OPEN, UP_DAY.slice(0, 4).concat([[390, 69000]]))));
    assert.deepStrictEqual(a, b);
  });

  it('stays out without daily bars', () => {
    assert.strictEqual(firstTrade(previous.concat(minutes(OPEN, UP_DAY)), { daily: [] }), null);
  });

  const holding = { phase: 'HOLDING', day: '2026-12-29', direction: 1, stop: 70300, goal: 71000, enteredAt: OPEN + 95 * MIN, tradesToday: 1, lastBar: 0 };
  const flatBars = price => previous.concat(minutes(OPEN, [[0, price], [390, price]]));

  it('exits at the chart stop, at the target, and before the close', () => {
    const at = (price, m) => strategy.evaluate(contextAt(flatBars(price), OPEN + m * MIN, holding, 6));
    assert.strictEqual(at(70600, 120).targetPosition, 1);
    assert.strictEqual(at(70290, 120).nextState.exitReason, 'stop');
    assert.strictEqual(at(71010, 120).nextState.exitReason, 'target');
    const close = at(70600, 375);
    assert.strictEqual(close.targetPosition, 0);
    assert.strictEqual(close.nextState.exitReason, 'end_of_day');
  });

  it('closes a position it does not know about, and counts closed trades', () => {
    const lost = strategy.evaluate(contextAt(flatBars(70600), OPEN + 120 * MIN, {}, 6));
    assert.strictEqual(lost.targetPosition, 0);
    assert.strictEqual(lost.nextState.phase, 'EXITING');
    const done = strategy.evaluate(contextAt(flatBars(70600), OPEN + 120 * MIN, holding, 0));
    assert.strictEqual(done.nextState.phase, 'FLAT');
    assert.strictEqual(done.nextState.tradesToday, 1);
  });
});

describe('position sizer with a strategy-sized trade', () => {
  const sizer = require('../../src/risk/position-sizer');
  const size = (target, shares, held, params = {}) => sizer.calculate({
    account: { isValid: true, equityCents: 10000000 }, lastPriceCents: 70000, maxShares: 34, params, position: { quantity: held }
  }, { normalizedTarget: target, shares }).deltaShares;

  it('uses the strategy size, inside the equity limit and the share cap', () => {
    assert.strictEqual(size(1, 10, 0), 10);
    assert.strictEqual(size(-1, 10, 0), -10);
    assert.strictEqual(size(1, 500, 0), 14); // 10% of $100,000 at $700
    assert.strictEqual(size(1, 500, 0, { maxPositionPercent: 0.25 }), 34); // the cap
  });

  it('holds without resizing, and closes in full', () => {
    assert.strictEqual(size(1, 10, 7, { noAdds: true }), 0);
    assert.strictEqual(size(0, null, 7), -7);
  });

  it('leaves strategies that send no size as they were', () => {
    assert.strictEqual(size(1, null, 0), 14);
    assert.strictEqual(size(1, null, 7), 7);
  });
});

describe('a day on paper (mock IB Gateway, SPY shares)', () => {
  const db = require('../../src/core/db');
  const clock = require('../../src/core/clock');
  const migrations = require('../../src/core/migrations');
  const accountRegistry = require('../../src/core/account-registry');
  const { dispatcher } = require('../../src/broker/event-dispatcher');
  const orderGateway = require('../../src/broker/order-gateway');
  const paperGuard = require('../../src/broker/paper-guard');
  const accountSummary = require('../../src/broker/account-summary');
  const orderManager = require('../../src/orders/order-manager');
  const pipelineFactory = require('../../src/startup/pipeline-factory');
  const assayEngine = require('../../src/assay/engine');
  const stateManager = require('../../src/assay/state-manager');
  const barStore = require('../../src/data/bar-store');
  const chartHistory = require('../../src/data/chart-history');
  const { SessionRunner } = require('../../src/trading/session-runner');
  const { MockIBGateway } = require('../mocks/mock-ib-gateway');

  const ACCOUNT = 'DU0000001';
  const INSTANCE = 'level-bounce-SPY';
  const SPY = 756733;
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'midas-lb-'));
  let mock;
  let runner;

  before(async () => {
    process.env.MIDAS_NO_TRADE = 'false';
    clock.setTestTime(OPEN);
    db.initDb({ path: path.join(TMP, 'lb.db') });
    migrations.migrateUp(path.join(__dirname, '../../migrations'));
    accountRegistry.createAccount({
      id: ACCOUNT, type: 'paper', gatewayHost: '127.0.0.1', gatewayPort: 4002, clientId: 77,
      enabled: true, displayName: 'Paper (mock)', accentColour: '#4CAF50'
    });
    accountRegistry.invalidateCache();
    const row = db.queryOne('SELECT enabled FROM strategy_instances WHERE id = ?', [INSTANCE]);
    assert.strictEqual(row.enabled, 0, 'the migration must leave it switched off');
    db.run('UPDATE strategy_instances SET account_id = ?, enabled = 1 WHERE id = ?', [ACCOUNT, INSTANCE]);

    chartHistory._reset({
      getIbkr: () => ({ accountId: ACCOUNT, ib: null }),
      paced: async (symbol, conId, fn) => { await fn(); return { success: true }; },
      fetchBars: async () => daily()
    });
    chartHistory.getBars({ symbol: 'SPY', timeframe: '1d', count: 260 });
    await chartHistory._settle();

    mock = new MockIBGateway({ managedAccounts: [ACCOUNT], startOrderId: 5000, price: 701 });
    dispatcher.registerIBKRListeners(ACCOUNT, mock);
    orderGateway.getGateway(ACCOUNT, { getApi: () => mock });
    orderManager.wireAccount(ACCOUNT);
    mock.connect();
    accountSummary.start(ACCOUNT, () => mock, { refreshMs: 3600000 });
    runner = new SessionRunner({ accountId: ACCOUNT, symbols: [{ symbol: 'SPY', conId: SPY }], barSizeSeconds: 5 });
    runner.init({ pipeline: pipelineFactory.createPipeline(INSTANCE), orderManager });
    await runner.start({
      requestRealTimeBars: (id, contract, end, size, what, rth) => mock.reqRealTimeBars(id, contract, size, what, rth, []),
      requestMktData: (id, contract) => mock.reqMktData(id, contract),
      requestMarketDataType: t => mock.reqMarketDataType(t)
    });
  });

  after(() => {
    try { runner.stop({}); } catch (e) { /* ignore */ }
    accountSummary.reset();
    orderManager.reset();
    orderGateway.reset();
    paperGuard.reset();
    pipelineFactory.reset();
    assayEngine.reset();
    stateManager.reset();
    barStore.reset();
    chartHistory._reset();
    dispatcher.unregisterIBKRListeners(mock);
    db.closeDb();
    clock.resetToLive();
    process.env.MIDAS_NO_TRADE = 'true';
    fs.rmSync(TMP, { recursive: true, force: true });
  });

  it('buys risk-sized shares with a bracket on a long signal, exits at the target, ends flat', () => {
    const store = b => barStore.storeBar({ ...b, symbol: 'SPY', conId: SPY, timeframe: '1m', vwap: null, barCount: 1, source: 'live' });
    previous.forEach(store);
    const today = minutes(OPEN, [[0, 70100], [80, 70700], [90, 70405], [95, 70690], [150, 71600], [390, 71600]]);
    for (const bar of today) {
      for (let sec = 0; sec < 60; sec += 5) {
        const t = bar.openTime + sec * 1000;
        clock.setTestTime(t + 5000);
        mock.pushBar(t / 1000, (bar.open + (bar.close - bar.open) * (sec + 5) / 60) / 100);
      }
      store(bar);
      accountSummary.refresh(ACCOUNT);
    }

    const errors = db.query("SELECT DISTINCT error FROM decision_log WHERE outcome = 'error'");
    assert.deepStrictEqual(errors, []);
    const orders = db.query('SELECT action, quantity, order_type, bracket_role, is_exit, status FROM orders WHERE instance_id = ? ORDER BY created_at, rowid', [INSTANCE]);
    const filled = orders.filter(o => o.status === 'filled');
    assert.ok(filled.length >= 2, JSON.stringify(orders));
    assert.strictEqual(filled[0].action, 'BUY');
    const size = orders[0].quantity;
    assert.ok(size >= 1 && size <= 130, `size ${size}`);
    assert.ok(orders.every(o => o.quantity === size || o.quantity <= 130));
    const bought = filled.filter(o => o.action === 'BUY').reduce((n, o) => n + o.quantity, 0);
    const sold = filled.filter(o => o.action === 'SELL').reduce((n, o) => n + o.quantity, 0);
    assert.strictEqual(bought, sold);
    assert.ok(filled.length <= 6, `${filled.length} fills: the position was adjusted while held`);
    const legs = db.query("SELECT order_type, stop_price_cents AS stop, limit_price_cents AS goal FROM orders WHERE instance_id = ? AND bracket_role IN ('stop', 'target') ORDER BY created_at, rowid", [INSTANCE]);
    const stop = legs.find(o => o.order_type === 'STP').stop;
    const goal = legs.find(o => o.order_type === 'LMT').goal;
    // The strategy's own prices, not the 1.5% / 3% fallback (about 69,600 and 72,800)
    assert.ok(stop > 69800 && stop < LEVEL, `stop ${stop}`);
    assert.ok(goal > 70690 && goal < 72500, `target ${goal}`);
    const held = db.queryOne('SELECT COALESCE(SUM(quantity), 0) AS q FROM positions WHERE instance_id = ?', [INSTANCE]).q;
    assert.strictEqual(held, 0, 'still holding at the close');
    assert.strictEqual(mock.workingOrders().length, 0, 'orders left working');
    const state = stateManager.getState(INSTANCE);
    assert.strictEqual(state.phase, 'FLAT');
    assert.ok(state.tradesToday >= 1 && state.tradesToday <= 3);
  });
});
