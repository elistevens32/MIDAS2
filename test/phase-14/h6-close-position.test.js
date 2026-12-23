'use strict';

/**
 * H6.5 strategies page close-position button:
 * POST /strategies/api/:type/:instance/flatten pauses the instance, cancels
 * its working orders (the bracket's stop and target), waits for IBKR to
 * confirm, closes the position at market, and waits until flat.
 *
 * Real order manager; a fake gateway answers like IBKR (cancel confirmations
 * and fills arrive asynchronously). Nothing talks to IBKR.
 */

const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('assert');
const express = require('express');

const fx = require('../helpers/h6-harness-fixture');
const db = require('../../src/core/db');
const orderManager = require('../../src/orders/order-manager');
const attribution = require('../../src/logging/attribution');

let server;
let base;
let router;
let n = 0;

async function flatten(type = 'paper') {
  const res = await fetch(`${base}/strategies/api/${type}/${fx.INSTANCE}/flatten`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason: 'test' })
  });
  return { status: res.status, body: await res.json() };
}

/** Open a long bracket position of 100 SPY with stop and target working. */
function openBracket(price = 450.00) {
  const id = `MIDAS-entry-${fx.getTime()}-cp${++n}`;
  const r = orderManager.submit([
    { clientOrderId: id, symbol: 'SPY', conId: fx.CON_IDS.SPY, action: 'BUY', quantity: 100, orderType: 'MKT',
      tif: 'DAY', isEntry: true, decisionPriceCents: Math.round(price * 100) },
    { clientOrderId: `MIDAS-stop-${fx.getTime()}-cp${n}`, parentId: id, symbol: 'SPY', conId: fx.CON_IDS.SPY, action: 'SELL',
      quantity: 100, orderType: 'STP', stopPriceCents: Math.round(price * 100) - 100, tif: 'GTC', isEntry: true, isProtective: true },
    { clientOrderId: `MIDAS-target-${fx.getTime()}-cp${n}`, parentId: id, symbol: 'SPY', conId: fx.CON_IDS.SPY, action: 'SELL',
      quantity: 100, orderType: 'LMT', limitPriceCents: Math.round(price * 100) + 100, tif: 'GTC', isEntry: true, isProtective: true }
  ], { accountId: fx.ACCOUNT, instanceId: fx.INSTANCE });
  assert.ok(r.submitted);
  fx.fill(db.queryOne('SELECT * FROM orders WHERE id = ?', [id]), 100, price);
}

function ibkrAnswers({ confirmCancel = true, fillAt = 450.25 } = {}) {
  fx.setGatewayHooks({
    onCancel(brokerOrderId) {
      if (!confirmCancel) return;
      setImmediate(() => orderManager.handleOrderStatus(fx.ACCOUNT, { orderId: brokerOrderId, status: 'Cancelled' }));
    },
    onPlace(group) {
      for (const o of group) {
        setImmediate(() => fx.fill(db.queryOne('SELECT * FROM orders WHERE client_order_id = ?', [o.clientOrderId]), o.quantity, fillAt));
      }
    }
  });
}

const position = () => db.queryOne('SELECT quantity FROM positions WHERE instance_id = ?', [fx.INSTANCE]);
const enabled = () => db.queryOne('SELECT enabled FROM strategy_instances WHERE id = ?', [fx.INSTANCE]).enabled;

describe('H6.5 close-position button', () => {
  before(async () => {
    fx.setup();
    fx.setTime(Date.UTC(2026, 8, 1, 17, 0));
    const app = express();
    app.use(express.json());
    router = require('../../routes/strategies');
    router._setFlattenTimings({ cancelWaitMs: 500, fillWaitMs: 500, pollMs: 5 });
    app.use('/strategies', router);
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    router._setFlattenTimings(null);
    await new Promise(resolve => server.close(resolve));
    fx.teardown();
  });

  beforeEach(() => {
    db.run('UPDATE strategy_instances SET enabled = 1 WHERE id = ?', [fx.INSTANCE]);
    fx.setGatewayHooks({});
  });

  it('cancels the stop and target, closes at market, pauses; the round trip is attributed', async () => {
    openBracket(450.00);
    db.run(`INSERT INTO bars (symbol, con_id, timeframe, open_time, open_cents, high_cents, low_cents, close_cents, volume, source, created_at)
            VALUES ('SPY', ?, '1m', ?, 45010, 45030, 45000, 45020, 1000, 'live', ?)`,
    [fx.CON_IDS.SPY, fx.getTime() - 60000, fx.getTime()]);
    ibkrAnswers({ fillAt: 450.25 });
    const r = await flatten();
    assert.strictEqual(r.body.success, true, JSON.stringify(r.body));
    assert.strictEqual(r.body.positionClosed, true);
    assert.strictEqual(r.body.close.cancelled.length, 2, 'stop and target');
    assert.strictEqual(r.body.close.closeOrders[0].submitted, true);
    assert.strictEqual(position().quantity, 0);
    assert.strictEqual(enabled(), 0);
    const close = db.queryOne("SELECT * FROM orders WHERE client_order_id LIKE 'MIDAS-flat-%'");
    assert.strictEqual(close.decision_price_cents, 45020, 'newest bar close, not the average entry');
    assert.strictEqual(close.action, 'SELL');
    assert.strictEqual(close.order_type, 'MKT');
    assert.strictEqual(close.status, 'filled');
    const trades = attribution.getTrades(fx.INSTANCE);
    assert.strictEqual(trades[trades.length - 1].grossPnLCents, 25 * 100);
    // the close's decision price is the average entry: no artificial slippage
    assert.strictEqual(trades[trades.length - 1].forcedExit, true);
    assert.strictEqual(trades[trades.length - 1].slippageCents, 0);
    const action = db.queryOne("SELECT * FROM control_actions WHERE action = 'flatten_and_pause' ORDER BY rowid DESC LIMIT 1");
    assert.strictEqual(action.new_state, 'paused:flat');
  });

  it('flat already: pauses, sends nothing', async () => {
    const before = db.queryOne('SELECT COUNT(*) c FROM orders').c;
    const r = await flatten();
    assert.strictEqual(r.body.success, true);
    assert.strictEqual(r.body.message, 'Instance paused (no position to close)');
    assert.strictEqual(db.queryOne('SELECT COUNT(*) c FROM orders').c, before);
    assert.strictEqual(enabled(), 0);
  });

  it('IBKR never confirms the cancels: no close is sent, reported as not flat', async () => {
    openBracket(451.00);
    ibkrAnswers({ confirmCancel: false });
    const r = await flatten();
    assert.strictEqual(r.body.success, false);
    assert.match(r.body.error, /Instance paused, but not flat: 2 order\(s\) still working/);
    assert.strictEqual(r.body.close.closeOrders.length, 0);
    assert.strictEqual(position().quantity, 100);
    assert.strictEqual(enabled(), 0);
    // let IBKR catch up and finish the job with a second press
    ibkrAnswers({ fillAt: 451.10 });
    for (const o of orderManager.getWorkingOrders({ accountId: fx.ACCOUNT, instanceId: fx.INSTANCE })) {
      orderManager.handleOrderStatus(fx.ACCOUNT, { orderId: o.broker_order_id, status: 'Cancelled' });
    }
    const again = await flatten();
    assert.strictEqual(again.body.success, true, JSON.stringify(again.body));
    assert.strictEqual(position().quantity, 0);
  });

  it('guard refuses the close (paper guard / MIDAS_NO_TRADE): reported, position still open', async () => {
    openBracket(452.00);
    fx.setGatewayHooks({
      onCancel: (id) => setImmediate(() => orderManager.handleOrderStatus(fx.ACCOUNT, { orderId: id, status: 'Cancelled' })),
      assertCanPlace(o) { if (o.isExit) throw new Error('MIDAS_NO_TRADE is set'); }
    });
    const r = await flatten();
    assert.strictEqual(r.body.success, false);
    assert.match(r.body.error, /close for SPY not sent: rejected_at_adapter \(MIDAS_NO_TRADE is set\)/);
    assert.strictEqual(position().quantity, 100);
    // clean up for the next test
    ibkrAnswers({ fillAt: 452.00 });
    assert.strictEqual((await flatten()).body.success, true);
  });

  it('hookup.h6 off: pauses and leaves the position open, says so', async () => {
    openBracket(453.00);
    process.env.MIDAS_HOOKUP_H6 = 'false';
    try {
      const r = await flatten();
      assert.strictEqual(r.body.success, true);
      assert.match(r.body.message, /position of 100 left open \(hookup.h6 is off\)/);
      assert.strictEqual(position().quantity, 100);
      assert.strictEqual(enabled(), 0);
    } finally {
      delete process.env.MIDAS_HOOKUP_H6;
    }
  });
});
