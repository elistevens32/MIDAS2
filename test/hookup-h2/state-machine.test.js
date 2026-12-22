'use strict';

/**
 * H2.1: the order manager changes order status only through the order state
 * machine. A full bracket lifecycle, partial fills, a rejection and cancels
 * produce zero violations; an illegal change is refused and logged.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('assert');

const db = require('../../src/core/db');
const orderManager = require('../../src/orders/order-manager');
const { startHarness, stopHarness } = require('../mocks/hookup-harness');

function violations() {
  return db.query("SELECT type, detail FROM events WHERE type IN ('illegal_state_transition', 'terminal_state_violation')");
}
function transitions(clientOrderId) {
  return db.query("SELECT detail FROM events WHERE type = 'order_state_transition' ORDER BY id")
    .map(r => JSON.parse(r.detail)).filter(d => d.clientOrderId === clientOrderId).map(d => `${d.from}>${d.to}`);
}

describe('H2.1 order state machine', () => {
  let h;
  beforeEach(async () => { h = await startHarness(); });
  afterEach(() => {
    delete process.env.MIDAS_HOOKUP_H2_STATE_MACHINE;
    stopHarness(h);
  });

  it('bracket lifecycle: entry fills, stop fills, target cancelled - every change through the state machine, zero violations', () => {
    const ids = h.submitBracket({ qty: 10, stop: 585 });
    h.bar(584);
    assert.strictEqual(h.order(ids.entry).status, 'filled');
    assert.strictEqual(h.order(ids.stop).status, 'filled');
    assert.strictEqual(h.order(ids.target).status, 'cancelled');
    assert.deepStrictEqual(violations(), []);
    assert.deepStrictEqual(transitions(ids.entry), ['pending>submitted', 'submitted>filled']);
    assert.deepStrictEqual(transitions(ids.stop), ['pending>presubmitted', 'presubmitted>submitted', 'submitted>filled']);
    assert.deepStrictEqual(transitions(ids.target), ['pending>presubmitted', 'presubmitted>submitted', 'submitted>cancelled']);
  });

  it('partial fills, a rejection and a cancel: zero violations', () => {
    h.mock.setFillMode('partial');
    const a = h.submitSingle({ qty: 4, action: 'BUY', orderType: 'MKT', isEntry: true });
    assert.strictEqual(h.order(a).status, 'filled');
    h.mock.setFillMode('immediate');
    h.mock.setRejectNext(201);
    const b = h.submitSingle({ qty: 1, action: 'SELL', orderType: 'MKT' });
    assert.strictEqual(h.order(b).status, 'rejected');
    const c = h.submitSingle({ qty: 1, action: 'SELL', orderType: 'LMT', limit: 999 });
    orderManager.requestCancel(h.order(c).account_id, [h.order(c)], 'test');
    assert.strictEqual(h.order(c).status, 'cancelled');
    assert.deepStrictEqual(violations(), []);
  });

  it('an illegal change is refused and logged; the order keeps its status', () => {
    const id = h.submitSingle({ qty: 1, action: 'BUY', orderType: 'LMT', limit: 500, isEntry: true });
    const order = h.order(id);
    assert.strictEqual(order.status, 'submitted');
    const r = orderManager.setStatus(order, 'pending', 'test');
    assert.strictEqual(r.success, false);
    assert.strictEqual(h.order(id).status, 'submitted');
    assert.strictEqual(violations().length, 1);
    assert.ok(db.queryOne("SELECT 1 FROM events WHERE type = 'order_status_refused'"));
  });

  it('a fill after MIDAS recorded a cancel: position still booked, status refused and alerted', () => {
    const id = h.submitSingle({ qty: 2, action: 'BUY', orderType: 'LMT', limit: 500, isEntry: true });
    const order = h.order(id);
    orderManager.setStatus(order, 'cancelled', 'test');
    orderManager.handleExecDetails(order.account_id, { execution: {
      execId: 'late-1', orderId: order.broker_order_id, orderRef: id, shares: 2, price: 500, side: 'BOT' } });
    assert.strictEqual(h.position(), 2, 'the fill is real and is booked');
    assert.strictEqual(h.order(id).status, 'cancelled');
    assert.ok(violations().some(v => v.type === 'terminal_state_violation'));
  });

  it('switch off: direct writes, nothing in the transition log', () => {
    process.env.MIDAS_HOOKUP_H2_STATE_MACHINE = 'false';
    const id = h.submitSingle({ qty: 1, action: 'BUY', orderType: 'MKT', isEntry: true });
    assert.strictEqual(h.order(id).status, 'filled');
    assert.deepStrictEqual(transitions(id), []);
  });
});
