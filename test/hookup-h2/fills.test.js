'use strict';

/**
 * H2.3: the order manager receives every execution and commission report and
 * delegates: a partial entry fill resizes the protective stop and target at
 * IBKR to the filled quantity (fillHandler.adjustProtectiveStop); commission
 * and realized P&L land on the fill through orders/commission, once.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('assert');

const db = require('../../src/core/db');
const { dispatcher, EventType } = require('../../src/broker/event-dispatcher');
const { startHarness, stopHarness } = require('../mocks/hookup-harness');

const ACCOUNT = 'DU0000003';

function ibOrder(h, clientOrderId) {
  const id = h.order(clientOrderId).broker_order_id;
  return h.mock.orders.get(id).order;
}
function modifications(h, clientOrderId) {
  const id = h.order(clientOrderId).broker_order_id;
  return h.mock.callsOf('placeOrder').filter(c => c.args[0] === id).length - 1;
}

describe('H2.3 fills and commissions', () => {
  let h;
  beforeEach(async () => { h = await startHarness(); });
  afterEach(() => {
    delete process.env.MIDAS_HOOKUP_H2_FILLS;
    stopHarness(h);
  });

  it('partial entry fill: stop and target are resized at IBKR to the filled quantity, then back up when the rest fills', () => {
    h.mock.setFillMode('half');
    const ids = h.submitBracket({ qty: 10, stop: 585, target: 600 });
    assert.strictEqual(h.order(ids.entry).filled_quantity, 5);
    assert.strictEqual(h.order(ids.entry).status, 'submitted');
    assert.strictEqual(h.position(), 5);

    for (const child of [ids.stop, ids.target]) {
      assert.strictEqual(h.order(child).quantity, 5, `${child} row`);
      assert.strictEqual(ibOrder(h, child).totalQuantity, 5, `${child} at IBKR`);
      assert.strictEqual(modifications(h, child), 1);
    }
    // The modification keeps the bracket link and prices.
    assert.strictEqual(ibOrder(h, ids.stop).parentId, h.order(ids.entry).broker_order_id);
    assert.strictEqual(ibOrder(h, ids.stop).auxPrice, 585);
    assert.strictEqual(ibOrder(h, ids.target).lmtPrice, 600);
    const ev = db.query("SELECT detail FROM events WHERE type = 'protective_stop_adjusted'").map(r => JSON.parse(r.detail));
    assert.strictEqual(ev.length, 2);
    assert.ok(ev.every(d => d.previousQuantity === 10 && d.newQuantity === 5 && d.accountId === ACCOUNT));

    h.mock.fillRest(h.order(ids.entry).broker_order_id);
    assert.strictEqual(h.order(ids.entry).status, 'filled');
    assert.strictEqual(h.position(), 10);
    assert.strictEqual(h.order(ids.stop).quantity, 10);
    assert.strictEqual(ibOrder(h, ids.stop).totalQuantity, 10);

    // The stop fires for the whole position: flat, target cancelled.
    h.bar(584);
    assert.strictEqual(h.position(), 0);
    assert.strictEqual(h.order(ids.stop).status, 'filled');
    assert.strictEqual(h.order(ids.target).status, 'cancelled');
  });

  it('entry cancelled after a partial fill: the stop stays at the filled quantity', () => {
    h.mock.setFillMode('half');
    const ids = h.submitBracket({ qty: 8 });
    h.mock.cancelOrder(h.order(ids.entry).broker_order_id);
    assert.strictEqual(h.order(ids.entry).status, 'cancelled');
    assert.strictEqual(h.position(), 4);
    assert.strictEqual(h.order(ids.stop).quantity, 4);
    assert.strictEqual(ibOrder(h, ids.stop).totalQuantity, 4);
  });

  it('commission: booked on the fill once; IBKR "not set" realized P&L is null; P&L no longer provisional', () => {
    const ids = h.submitBracket({ qty: 10 });
    const fill = db.queryOne('SELECT f.* FROM fills f JOIN orders o ON o.id = f.order_id WHERE o.client_order_id = ?', [ids.entry]);
    assert.strictEqual(fill.commission_cents, 100);
    assert.strictEqual(fill.realized_pnl_cents, null, 'Double.MAX_VALUE is not an amount');
    assert.strictEqual(fill.pnl_cents_provisional, 0);

    // Replayed report (reconnect): no change, no second booking.
    dispatcher.dispatch(ACCOUNT, EventType.COMMISSION_REPORT,
      { commissionReport: { execId: fill.execution_id, commission: 1.0, currency: 'USD' } });
    assert.strictEqual(db.queryOne('SELECT commission_cents FROM fills WHERE id = ?', [fill.id]).commission_cents, 100);
    assert.strictEqual(db.queryOne("SELECT COUNT(*) AS n FROM events WHERE type = 'commission_received'").n,
      db.queryOne('SELECT COUNT(*) AS n FROM fills').n);
  });

  it('commission with a realized P&L (closing fill) is stored; another account cannot claim the fill', () => {
    const ids = h.submitBracket({ qty: 10 });
    const fill = db.queryOne('SELECT f.* FROM fills f JOIN orders o ON o.id = f.order_id WHERE o.client_order_id = ?', [ids.entry]);
    db.run('UPDATE fills SET commission_cents = NULL, pnl_cents_provisional = 1 WHERE id = ?', [fill.id]);

    dispatcher.dispatch('DU9999999', EventType.COMMISSION_REPORT,
      { commissionReport: { execId: fill.execution_id, commission: 9.99, currency: 'USD', realizedPNL: 1 } });
    assert.strictEqual(db.queryOne('SELECT commission_cents FROM fills WHERE id = ?', [fill.id]).commission_cents, null);

    dispatcher.dispatch(ACCOUNT, EventType.COMMISSION_REPORT,
      { commissionReport: { execId: fill.execution_id, commission: 1.25, currency: 'USD', realizedPNL: 42.5 } });
    const after = db.queryOne('SELECT * FROM fills WHERE id = ?', [fill.id]);
    assert.strictEqual(after.commission_cents, 125);
    assert.strictEqual(after.realized_pnl_cents, 4250);
    assert.strictEqual(after.pnl_cents_provisional, 0);
  });

  it('hookup switch off: no resize at IBKR', () => {
    process.env.MIDAS_HOOKUP_H2_FILLS = 'false';
    h.mock.setFillMode('half');
    const ids = h.submitBracket({ qty: 10 });
    assert.strictEqual(h.order(ids.stop).quantity, 10);
    assert.strictEqual(modifications(h, ids.stop), 0);
  });
});
