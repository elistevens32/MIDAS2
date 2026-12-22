'use strict';

/**
 * H2.6: an order, fill or position can never be attributed to the wrong
 * account. Orders are checked against the gateway's account and the
 * instance's owner; executions and open orders reported by IBKR for another
 * account are refused; a violation raises routing_violation.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('assert');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const orderManager = require('../../src/orders/order-manager');
const orderGateway = require('../../src/broker/order-gateway');
const { dispatcher, EventType } = require('../../src/broker/event-dispatcher');
const { startHarness, stopHarness } = require('../mocks/hookup-harness');

const ACCOUNT = 'DU0000003';
const OTHER = 'DU0000777';
const SPY = 756733;

function violations() {
  return db.query("SELECT * FROM mode_causes WHERE cause_key = 'routing_violation' AND cleared_at IS NULL");
}
function failedEvents() {
  return db.query("SELECT detail FROM events WHERE type = 'routing_assertion_failed'").map(r => JSON.parse(r.detail));
}
function addOtherAccount() {
  const accountRegistry = require('../../src/core/account-registry');
  accountRegistry.createAccount({ id: OTHER, type: 'paper', gatewayHost: '127.0.0.1', gatewayPort: 4002,
    clientId: 77, enabled: false, displayName: 'Other', accentColour: '#111' });
  accountRegistry.invalidateCache();
}

describe('H2.6 routing assertions', () => {
  let h;
  beforeEach(async () => { h = await startHarness(); });
  afterEach(() => {
    delete process.env.MIDAS_HOOKUP_H2_ROUTING;
    stopHarness(h);
  });

  it('a normal bracket passes the check for every order; no violation', () => {
    const ids = h.submitBracket({ qty: 10 });
    assert.strictEqual(h.order(ids.entry).status, 'filled');
    const passed = db.query("SELECT detail FROM events WHERE type = 'routing_assertion_passed'").map(r => JSON.parse(r.detail));
    assert.deepStrictEqual(passed.map(p => p.orderId), [ids.entry, ids.stop, ids.target]);
    assert.ok(passed.every(p => p.accountId === ACCOUNT && p.adapterAccountId === ACCOUNT));
    assert.deepStrictEqual(failedEvents(), []);
    assert.deepStrictEqual(violations(), []);
  });

  it('orders of an instance that belongs to another account are refused before anything is saved or sent', () => {
    addOtherAccount();
    db.run('UPDATE strategy_instances SET account_id = ? WHERE id = ?', [OTHER, h.instance]);
    const before = h.mock.callsOf('placeOrder').length;
    const id = h.submitSingle({ qty: 1, action: 'BUY', orderType: 'MKT', isEntry: true });
    assert.strictEqual(h.lastResult.submitted, false);
    assert.strictEqual(h.lastResult.reason, 'routing_violation');
    assert.strictEqual(h.order(id), undefined);
    assert.strictEqual(h.mock.callsOf('placeOrder').length, before);
    assert.strictEqual(violations().length, 1);
    assert.strictEqual(failedEvents()[0].orderAccountId, OTHER);
  });

  it('the gateway refuses an order for another account', () => {
    const gw = orderGateway.getGateway(ACCOUNT);
    const order = { clientOrderId: 'rt-direct', accountId: OTHER, brokerOrderId: 99999, symbol: 'SPY', conId: SPY,
      action: 'BUY', quantity: 1, orderType: 'MKT', tif: 'DAY', isEntry: true };
    assert.throws(() => gw.placeGroup([order]), /ROUTING VIOLATION/);
    assert.throws(() => gw.placeGroup([{ ...order, accountId: undefined }]), /has no accountId/);
    assert.ok(!h.mock.callsOf('placeOrder').some(c => c.args[0] === 99999));
  });

  it('an execution IBKR reports for another account is not booked', () => {
    const id = h.submitSingle({ qty: 2, action: 'BUY', orderType: 'LMT', limit: 500, isEntry: true });
    const order = h.order(id);
    const r = orderManager.handleExecDetails(ACCOUNT, {
      execution: { execId: 'rt-x-1', orderId: order.broker_order_id, orderRef: id, shares: 2, price: 500,
        side: 'BOT', time: '20261221-15:00:00', acctNumber: OTHER }
    });
    assert.strictEqual(r.matched, false);
    assert.strictEqual(r.reason, 'routing_violation');
    assert.strictEqual(db.queryOne("SELECT COUNT(*) AS n FROM fills WHERE execution_id = 'rt-x-1'").n, 0);
    assert.strictEqual(h.position(), 0);
    assert.strictEqual(h.order(id).filled_quantity || 0, 0);
    assert.strictEqual(violations().length, 1);

    // The same execution for our account is booked.
    const ok = orderManager.handleExecDetails(ACCOUNT, {
      execution: { execId: 'rt-x-2', orderId: order.broker_order_id, orderRef: id, shares: 2, price: 500,
        side: 'BOT', time: '20261221-15:00:00', acctNumber: ACCOUNT }
    });
    assert.strictEqual(ok.matched, true);
    assert.strictEqual(h.position(), 2);
  });

  it('an open order reported for another account is ignored', () => {
    const id = h.submitSingle({ qty: 1, action: 'BUY', orderType: 'LMT', limit: 500, isEntry: true });
    const order = h.order(id);
    dispatcher.dispatch(ACCOUNT, EventType.OPEN_ORDER, {
      orderId: order.broker_order_id, contract: { conId: SPY },
      order: { orderRef: id, account: OTHER }, orderState: { status: 'Cancelled' }
    });
    assert.notStrictEqual(h.order(id).status, 'cancelled');
    assert.strictEqual(violations().length, 1);
  });

  it('hookup switch off: no routing checks (behaviour before H2.6)', () => {
    process.env.MIDAS_HOOKUP_H2_ROUTING = 'false';
    addOtherAccount();
    db.run('UPDATE strategy_instances SET account_id = ? WHERE id = ?', [OTHER, h.instance]);
    h.submitSingle({ qty: 1, action: 'BUY', orderType: 'MKT', isEntry: true });
    assert.strictEqual(h.lastResult.submitted, true);
    assert.deepStrictEqual(violations(), []);
    assert.strictEqual(db.queryOne("SELECT COUNT(*) AS n FROM events WHERE type LIKE 'routing_assertion%'").n, 0);
    void clock;
  });
});
