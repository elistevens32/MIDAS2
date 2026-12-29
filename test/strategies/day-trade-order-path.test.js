'use strict';

/**
 * Both day trading strategies through the real session open, bar feed,
 * pipeline and order manager. Only IBKR is a mock. Prices are made up so that
 * each strategy has one trade; nothing here says they make money.
 */

const { describe, it, before, after } = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const migrations = require('../../src/core/migrations');
const accountRegistry = require('../../src/core/account-registry');
const adapterRegistry = require('../../src/broker/adapter-registry');
const { dispatcher } = require('../../src/broker/event-dispatcher');
const orderManager = require('../../src/orders/order-manager');
const tracker = require('../../src/positions/tracker');
const attribution = require('../../src/logging/attribution');
const session = require('../../src/scheduler/handlers/session');
const accountSummary = require('../../src/broker/account-summary');
const { MockIBGateway } = require('../mocks/mock-ib-gateway');

const ACCOUNT = 'DU0000001';
const MIN = 60000;
const OPEN = Date.UTC(2026, 11, 29, 14, 30);
const FADE = 'value-edge-fade';
const BREAK = 'thin-air-breakout';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'midas-day-'));
const realGetAdapter = adapterRegistry.getAdapter;
let mock;
let feedReq;
let price = 702;

const emitBar = (event, t, o, h, l, c, v) => mock.emit(event, feedReq, String(t / 1000), o, h, l, c, v, 10, c);

/** One minute: twelve 5-second bars, with the 1-minute bar growing as IBKR sends it. */
function minute(i, target) {
  const t = OPEN + i * MIN;
  const open = price;
  let high = open;
  let low = open;
  for (let k = 0; k < 12; k++) {
    const p = Math.round((open + ((target - open) * (k + 1)) / 12) * 100) / 100;
    high = Math.max(high, p);
    low = Math.min(low, p);
    clock.setTestTime(t + k * 5000 + 5000);
    emitBar('historicalDataUpdate', t, open, high, low, p, 1000 * (k + 1));
    mock.pushBar((t + k * 5000) / 1000, p);
  }
  price = target;
  accountSummary.refresh(ACCOUNT); // its own timer runs on real time
}
const qty = id => (tracker.getPosition(756733, id) || { quantity: 0 }).quantity;

describe('day trading strategies through the order path (mock IB Gateway)', () => {
  before(async () => {
    process.env.MIDAS_NO_TRADE = 'false';
    delete process.env.IBKR_LIVE_ENABLED;
    clock.setTestTime(OPEN);
    db.initDb({ path: path.join(tmp, 'day.db') });
    migrations.migrateUp(path.join(__dirname, '../../migrations'));
    db.run('UPDATE accounts SET enabled = 0');
    accountRegistry.createAccount({ id: ACCOUNT, type: 'paper', gatewayHost: '127.0.0.1', gatewayPort: 4002,
      clientId: 77, enabled: true, displayName: 'Paper (mock)', accentColour: '#4CAF50' });
    accountRegistry.invalidateCache();
    db.run("INSERT INTO watchlist (account_id, symbol, con_id, mode, enabled, created_at) VALUES (?, 'SPY', 756733, 'trade', 1, ?)", [ACCOUNT, OPEN]);
    assert.deepStrictEqual(db.query('SELECT id, enabled FROM strategy_instances WHERE id IN (?, ?) ORDER BY id', [FADE, BREAK]).map(r => [r.id, r.enabled]),
      [[BREAK, 0], [FADE, 0]], 'migration 380 adds both, switched off');
    db.run('UPDATE strategy_instances SET enabled = CASE WHEN id IN (?, ?) THEN 1 ELSE 0 END, account_id = ?', [FADE, BREAK, ACCOUNT]);

    mock = new MockIBGateway({ managedAccounts: [ACCOUNT], startOrderId: 5000, price });
    dispatcher.registerIBKRListeners(ACCOUNT, mock);
    adapterRegistry.getAdapter = (accountId) => ({ accountId, isConnected: () => true, getApi: () => mock });
    require('../../src/broker/order-gateway').getGateway(ACCOUNT, { getApi: () => mock });
    orderManager.wireAccount(ACCOUNT);
    mock.connect();
    await session.sessionOpen({ timestamp: OPEN });

    const calls = mock.callsOf('reqHistoricalData');
    assert.strictEqual(calls.length, 1, 'the open starts the 1-minute bar feed');
    feedReq = calls[0].args[0];
    assert.strictEqual(calls[0].args[8], true, 'and keeps it up to date');

    // Two earlier sessions between 700 and 704, busiest near 702
    for (const d of [4, 1]) {
      for (let i = 0; i < 390; i++) {
        const mid = Math.round((702 + 2 * Math.sin(i / 20)) * 100) / 100;
        emitBar('historicalData', OPEN - d * 1440 * MIN + i * MIN, mid, mid + 0.1, mid - 0.1, mid, Math.abs(mid - 702) < 0.8 ? 4000 : 1000);
      }
    }
    mock.emit('historicalData', feedReq, 'finished-a-b', -1, -1, -1, -1, -1, -1, -1);
  });

  after(() => {
    adapterRegistry.getAdapter = realGetAdapter;
    dispatcher.unregisterIBKRListeners(mock);
    db.closeDb();
    clock.resetToLive();
    process.env.MIDAS_NO_TRADE = 'true';
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('value-edge-fade shorts the failed push and takes its target', () => {
    let i = 0;
    for (; i < 15; i++) minute(i, 703.2);
    for (const p of [703.4, 703.6, 703.8, 703.9, 704, 703.95, 703.9, 703.8, 703.65, 703.5]) minute(i++, p);
    minute(i++, 703.5);
    assert.strictEqual(qty(FADE), -30, JSON.stringify(db.query("SELECT detail FROM events WHERE type = 'risk_gate_rejection'")));
    assert.strictEqual(qty(BREAK), 0);
    const legs = orderManager.getWorkingOrders({ instanceId: FADE, protective: true });
    assert.strictEqual(legs.length, 2, 'stop and target work at IBKR');
    assert.ok(legs.find(o => o.order_type === 'STP').stop_price_cents > 70400, 'stop above the push');
    while (i < 40 && qty(FADE)) minute(i++, Math.round((price - 0.3) * 100) / 100);
    assert.strictEqual(qty(FADE), 0);
    const [t] = attribution.getTrades(FADE);
    assert.ok(t.grossPnLCents > 0);
    while (i < 45) minute(i++, 702.5);
  });

  it('thin-air-breakout buys the break with its own bracket, holds one size, and closes at its time limit', () => {
    let i = 45;
    for (const p of [703, 703.8, 704.4, 704.7, 704.9]) minute(i++, p);
    minute(i++, 704.9);
    assert.strictEqual(qty(BREAK), 30);
    assert.strictEqual(qty(FADE), 0);
    // The position has to be protected for as long as it is open
    for (; i < 383 && qty(BREAK); i++) {
      minute(i, i < 60 ? 704.9 + (i % 2) * 0.1 : 704.95);
      if (qty(BREAK)) assert.strictEqual(orderManager.getWorkingOrders({ instanceId: BREAK, protective: true }).length, 2);
      assert.ok(qty(BREAK) === 30 || qty(BREAK) === 0);
    }
    assert.strictEqual(qty(BREAK), 0, 'time limit closed it');
    assert.strictEqual(i - 1, 230, 'the minute that starts 180 minutes after the signal bar (minute 50)');
    assert.strictEqual(attribution.getTrades(BREAK).length, 1);
    assert.strictEqual(mock.workingOrders().length, 0, 'no stop left behind');
    const orders = db.query('SELECT DISTINCT instance_id FROM orders ORDER BY instance_id').map(r => r.instance_id);
    assert.deepStrictEqual(orders, [BREAK, FADE]);
  });

  it('does not fill the events table with look-back warnings', () => {
    assert.ok(db.queryOne("SELECT COUNT(*) AS n FROM events WHERE type = 'bar_store_fallback'").n < 100);
  });
});
