'use strict';

/**
 * Hookup H3.1 / H3.2: tripwires armed from real fills and evaluated on bars.
 *
 * Real: order-manager (wired to the event dispatcher), order-builder,
 * position tracker, tripwire registry / watcher / manager, temp database
 * with all migrations. Fake: the IBKR side, i.e. the order gateway (records
 * what would be sent) and the execDetails / orderStatus events, which are
 * dispatched through the real event dispatcher.
 */

const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const migrations = require('../../src/core/migrations');
const hookup = require('../../src/core/hookup');
const { dispatcher, EventType } = require('../../src/broker/event-dispatcher');
const orderManager = require('../../src/orders/order-manager');
const orderBuilder = require('../../src/orders/order-builder');
const registry = require('../../src/tripwire/registry');
const manager = require('../../src/tripwire/manager');

const ROOT = path.join(__dirname, '..', '..');
const { SEEDED_ACCOUNT: ACCOUNT } = require('../helpers/seeded-account');
const INSTANCE = 'h3-trip-test';
const SPY = 756733;
const T0 = Date.UTC(2026, 11, 22, 16, 0);

let placed = [];
let nextId = 1000;
let execSeq = 0;

const fakeGateway = {
  _assertCanPlace() {},
  allocateIds(n) { const ids = []; for (let i = 0; i < n; i++) ids.push(nextId++); return ids; },
  placeGroup(group) { placed.push(group); return group.map(o => ({ brokerOrderId: o.brokerOrderId })); },
  cancelOrder() {},
  globalCancel() {}
};

function order(clientOrderId) {
  return db.queryOne('SELECT * FROM orders WHERE client_order_id = ?', [clientOrderId]);
}

function exec(clientOrderId, shares, price) {
  const o = order(clientOrderId);
  dispatcher.dispatch(ACCOUNT, EventType.EXEC_DETAILS, {
    contract: { conId: SPY, symbol: 'SPY' },
    execution: { execId: `x-${++execSeq}`, orderId: o.broker_order_id, shares, price, side: o.action === 'BUY' ? 'BOT' : 'SLD', time: '' }
  });
}

function status(clientOrderId, ibStatus) {
  const o = order(clientOrderId);
  dispatcher.dispatch(ACCOUNT, EventType.ORDER_STATUS, { orderId: o.broker_order_id, status: ibStatus });
}

function openBracket() {
  const orders = orderBuilder.build(
    { instanceId: INSTANCE, accountId: ACCOUNT, symbol: 'SPY', conId: SPY, lastPriceCents: 50000,
      params: { stopOffsetPercent: 0.02, targetOffsetPercent: 0.04 } },
    { action: 'BUY', quantity: 10, isEntry: true },
    { normalizedTarget: 1 }
  );
  const r = orderManager.submit(orders, { accountId: ACCOUNT, instanceId: INSTANCE });
  assert.strictEqual(r.submitted, true, JSON.stringify(r));
  const [entry, stop, target] = orders;
  for (const o of orders) status(o.clientOrderId, 'Submitted');
  return { entry: entry.clientOrderId, stop: stop.clientOrderId, target: target.clientOrderId };
}

function active() {
  return registry.getAllActive();
}

function bar(lowDollars, highDollars, closeDollars) {
  return manager.onBar({ accountId: ACCOUNT, symbol: 'SPY', conId: SPY, close: closeDollars, high: highDollars, low: lowDollars, barTimestamp: clock.now() - 5000 });
}

function lastPlaced() {
  return placed[placed.length - 1];
}

describe('H3.1/H3.2 tripwires from real fills', () => {
  let dbPath;
  const saved = { log: console.log, warn: console.warn, error: console.error };

  before(() => {
    dbPath = path.join(os.tmpdir(), `midas-h3-trip-${Date.now()}-${process.pid}.db`);
    db.initDb({ path: dbPath });
    migrations.migrateUp(path.join(ROOT, 'migrations'));
    db.run(`INSERT INTO strategy_instances (id, strategy_name, category, account_id, symbols, timeframes, params, enabled, created_at)
            VALUES (?, 'test-strategy', 'dayTrade', ?, '["SPY"]', '["1m"]', '{}', 1, 0)`, [INSTANCE, ACCOUNT]);
    orderManager.setGatewayProvider(() => fakeGateway);
    orderManager.wireAccount(ACCOUNT);
    console.log = () => {}; console.warn = () => {};
  });

  after(() => {
    console.log = saved.log; console.warn = saved.warn; console.error = saved.error;
    delete process.env.MIDAS_HOOKUP_H3_TRIPWIRES;
    hookup._reset();
    orderManager.unwireAccount(ACCOUNT);
    manager.reset();
    clock.resetToLive();
    try { db.closeDb && db.closeDb(); } catch (e) { /* ignore */ }
    try { fs.unlinkSync(dbPath); } catch (e) { /* ignore */ }
  });

  beforeEach(() => {
    delete process.env.MIDAS_HOOKUP_H3_TRIPWIRES;
    hookup._reset();
    clock.setTestTime(T0);
    db.exec('PRAGMA foreign_keys = OFF');
    for (const t of ['tripwires', 'fills', 'position_history', 'positions', 'orders', 'order_journal']) {
      try { db.run(`DELETE FROM ${t}`); } catch (e) { /* table may not exist */ }
    }
    db.exec('PRAGMA foreign_keys = ON');
    placed = [];
    manager.reset();
    manager.init();
  });

  it('arms stop, target and elapsed time on the first entry fill; resizes the stop on partial fills; a filled stop leg is recorded as fired', () => {
    const b = openBracket();
    exec(b.entry, 4, 500);
    manager.sync(ACCOUNT);
    let tw = active();
    assert.deepStrictEqual(tw.map(t => t.type).sort(), ['elapsed_time', 'stop', 'target']);
    const stop = tw.find(t => t.type === 'stop');
    assert.strictEqual(stop.params.quantity, 4);
    assert.strictEqual(stop.params.stopPriceCents, 49000);
    assert.strictEqual(stop.brokerOrderId, b.stop);
    assert.strictEqual(tw.find(t => t.type === 'target').params.targetPriceCents, 52000);

    exec(b.entry, 6, 500);
    manager.sync(ACCOUNT);
    tw = active();
    assert.strictEqual(tw.length, 3, 'still one set');
    assert.strictEqual(tw.find(t => t.type === 'stop').params.quantity, 10);

    // IBKR fills the stop leg: flat, stop fired, the rest disarmed
    exec(b.stop, 10, 489.9);
    status(b.stop, 'Filled');
    manager.sync(ACCOUNT);
    assert.strictEqual(active().length, 0);
    const fired = db.queryOne("SELECT * FROM tripwires WHERE type = 'stop'");
    assert.ok(fired.fired_at);
    assert.match(fired.fire_reason, /broker stop order filled/);
    assert.ok(db.queryOne("SELECT disarmed_at FROM tripwires WHERE type = 'elapsed_time'").disarmed_at);
  });

  it('execDetails syncs on the next tick (no explicit sync call)', async () => {
    const b = openBracket();
    exec(b.entry, 10, 500);
    manager.onExecution(ACCOUNT);
    await new Promise(r => setImmediate(r));
    assert.strictEqual(active().length, 3);
  });

  it('a stop tripwire fires on a bar when the price crosses it and the broker stop is gone; the exit goes out once the other leg is cancelled', () => {
    const b = openBracket();
    exec(b.entry, 10, 500);
    manager.sync(ACCOUNT);

    // Broker stop still working: crossing the stop is IBKR's job, MIDAS does nothing
    let r = bar(488, 491, 489);
    assert.strictEqual(r.fired, 0);

    // The broker stop is cancelled (e.g. by IBKR); the price crosses the stop
    status(b.stop, 'Cancelled');
    clock.setTestTime(T0 + 2000);
    r = bar(488, 491, 489);
    assert.strictEqual(r.fired, 1);
    assert.strictEqual(r.details[0].type, 'stop');
    // The target leg is still working: the order manager cancels it first
    assert.strictEqual(placed.length, 1, 'only the bracket so far');
    assert.strictEqual(manager.getStatus().pendingExits[0].lastResult.reason, 'cancelling_protective');

    status(b.target, 'Cancelled');
    clock.setTestTime(T0 + 4000);
    bar(488, 490, 489);
    const exit = lastPlaced();
    assert.strictEqual(exit.length, 1);
    assert.strictEqual(exit[0].action, 'SELL');
    assert.strictEqual(exit[0].quantity, 10);
    assert.strictEqual(exit[0].orderType, 'MKT');
    assert.strictEqual(exit[0].isExit, true);

    // No second exit while the first is working
    clock.setTestTime(T0 + 6000);
    bar(487, 489, 488);
    assert.strictEqual(placed.length, 2);

    // Exit fills: flat, nothing pending, nothing armed
    exec(exit[0].clientOrderId, 10, 488.5);
    clock.setTestTime(T0 + 8000);
    bar(487, 489, 488);
    assert.strictEqual(active().length, 0);
    assert.strictEqual(manager.getStatus().pendingExits.length, 0);
    assert.strictEqual(db.queryOne('SELECT quantity FROM positions WHERE instance_id = ?', [INSTANCE]).quantity, 0);
  });

  it('an elapsed-time tripwire exits a position held too long', () => {
    const b = openBracket();
    exec(b.entry, 10, 500);
    manager.sync(ACCOUNT);

    clock.setTestTime(T0 + 3 * 24 * 3600 * 1000 + 1000);
    const r = bar(499, 501, 500);
    assert.strictEqual(r.fired, 1);
    assert.strictEqual(r.details[0].type, 'elapsed_time');
    assert.match(r.details[0].reason, /3\.00 days/);

    // Protective legs are cancelled first, then the market exit goes out
    status(b.stop, 'Cancelled');
    status(b.target, 'Cancelled');
    clock.setTestTime(clock.now() + 2000);
    bar(499, 501, 500);
    const exit = lastPlaced();
    assert.strictEqual(exit[0].orderType, 'MKT');
    assert.strictEqual(exit[0].action, 'SELL');
    assert.strictEqual(exit[0].quantity, 10);
  });

  it('a short position: the stop backup watches the high', () => {
    const orders = orderBuilder.build(
      { instanceId: INSTANCE, accountId: ACCOUNT, symbol: 'SPY', conId: SPY, lastPriceCents: 50000,
        params: { stopOffsetPercent: 0.02, targetOffsetPercent: 0.04 } },
      { action: 'SELL', quantity: 10, isEntry: true },
      { normalizedTarget: -1 }
    );
    orderManager.submit(orders, { accountId: ACCOUNT, instanceId: INSTANCE });
    for (const o of orders) status(o.clientOrderId, 'Submitted');
    exec(orders[0].clientOrderId, 10, 500);
    manager.sync(ACCOUNT);
    assert.strictEqual(active().find(t => t.type === 'stop').params.stopPriceCents, 51000);
    status(orders[1].clientOrderId, 'Cancelled');
    assert.strictEqual(bar(495, 505, 500).fired, 0);
    assert.strictEqual(bar(500, 511, 510).fired, 1);
  });

  it('a stop price IBKR confirmed a change to (same order) re-arms only the stop tripwire', () => {
    const b = openBracket();
    exec(b.entry, 10, 500);
    manager.sync(ACCOUNT);
    const elapsedBefore = active().find(t => t.type === 'elapsed_time');
    db.run('UPDATE orders SET stop_price_cents = 49500 WHERE client_order_id = ?', [b.stop]); // e.g. breakeven move
    const r = manager.sync(ACCOUNT);
    assert.strictEqual(r.repriced, 1);
    const tw = active();
    assert.strictEqual(tw.length, 3);
    const stop = tw.find(t => t.type === 'stop');
    assert.strictEqual(stop.params.stopPriceCents, 49500);
    assert.strictEqual(stop.params.quantity, 10);
    assert.strictEqual(stop.brokerOrderId, b.stop);
    assert.strictEqual(tw.find(t => t.type === 'elapsed_time').id, elapsedBefore.id, 'time limit keeps its clock');
    assert.strictEqual(manager.sync(ACCOUNT).repriced, undefined, 'nothing more to do');
  });

  it('hookup.h3_tripwires=false: nothing is armed or evaluated', () => {
    process.env.MIDAS_HOOKUP_H3_TRIPWIRES = 'false';
    hookup._reset();
    const b = openBracket();
    exec(b.entry, 10, 500);
    assert.strictEqual(bar(480, 501, 485), null);
    assert.strictEqual(active().length, 0);
  });
});
