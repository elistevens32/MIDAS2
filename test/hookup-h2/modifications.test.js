'use strict';

/**
 * H2.8: order changes go through the replace tracker. One modification in
 * flight per order; the row keeps what IBKR confirmed; a second change while
 * one is in flight is refused (a protective resize is deferred and re-run on
 * confirmation); a fill supersedes a modification; an IBKR error refuses the
 * modification, not the order; unconfirmed modifications time out; at
 * startup, unresolved ones are alerted and closed.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('assert');

const db = require('../../src/core/db');
const orderManager = require('../../src/orders/order-manager');
const replaceTracker = require('../../src/orders/replace-tracker');
const accountReadiness = require('../../src/startup/account-readiness');
const breakClassifier = require('../../src/safety/break-classifier');
const { startHarness, stopHarness } = require('../mocks/hookup-harness');

const ACCOUNT = 'DU0000003';

function mods(clientOrderId) {
  return db.query('SELECT * FROM order_modifications WHERE order_id = ? ORDER BY requested_at, id', [clientOrderId]);
}
function ibOrder(h, clientOrderId) {
  return h.mock.orders.get(h.order(clientOrderId).broker_order_id).order;
}

describe('H2.8 modifications through the replace tracker', () => {
  let h;
  beforeEach(async () => { h = await startHarness(); });
  afterEach(() => {
    delete process.env.MIDAS_HOOKUP_H2_MODIFICATIONS;
    stopHarness(h);
  });

  it('a reprice is in flight until IBKR confirms it; a second one meanwhile is refused', () => {
    const id = h.submitSingle({ qty: 2, action: 'BUY', orderType: 'LMT', limit: 500, isEntry: true });
    h.mock.holdModifications = true;
    const r = orderManager.modifyWorkingOrder(id, { limitPriceCents: 50100 }, 'chase');
    assert.strictEqual(r.success, true);
    assert.strictEqual(h.order(id).limit_price_cents, 50000, 'row keeps the confirmed price');
    assert.ok(h.order(id).pending_replace_id);

    const second = orderManager.modifyWorkingOrder(id, { limitPriceCents: 50200 }, 'chase');
    assert.deepStrictEqual(second, { success: false, reason: 'modification_in_flight' });

    h.mock.releaseModifications();
    const o = h.order(id);
    assert.strictEqual(o.limit_price_cents, 50100);
    assert.strictEqual(o.pending_replace_id, null);
    const m = mods(id);
    assert.strictEqual(m.length, 1);
    assert.ok(m[0].confirmed_at);
    assert.strictEqual(m[0].values_match, 1);
    assert.strictEqual(ibOrder(h, id).lmtPrice, 501);
  });

  it('modify racing a fill: partial fill resize in flight, the rest fills, the deferred resize runs on confirmation', () => {
    h.mock.setFillMode('half');
    h.mock.holdModifications = true;
    const ids = h.submitBracket({ qty: 10 });
    assert.strictEqual(h.position(), 5);
    assert.strictEqual(ibOrder(h, ids.stop).totalQuantity, 10, 'resize to 5 not yet applied at IBKR');
    assert.ok(h.order(ids.stop).pending_replace_id);

    // The rest of the entry fills while the resize to 5 is in flight.
    h.mock.fillRest(h.order(ids.entry).broker_order_id);
    assert.strictEqual(h.position(), 10);
    assert.ok(db.queryOne("SELECT 1 FROM events WHERE type = 'protective_resize_deferred'"));

    // IBKR confirms 5; MIDAS then sends 10 (not held any more).
    h.mock.releaseModifications();
    assert.strictEqual(ibOrder(h, ids.stop).totalQuantity, 10);
    assert.strictEqual(ibOrder(h, ids.target).totalQuantity, 10);
    assert.strictEqual(h.order(ids.stop).quantity, 10);
    assert.strictEqual(h.order(ids.stop).pending_replace_id, null);
    assert.deepStrictEqual(mods(ids.stop).map(m => [m.requested_quantity, !!m.confirmed_at]), [[5, true], [10, true]]);

    // And the stop protects all 10.
    h.bar(584);
    assert.strictEqual(h.position(), 0);
  });

  it('a fill while a reprice is in flight supersedes it; the late answer changes nothing', () => {
    const id = h.submitSingle({ qty: 2, action: 'BUY', orderType: 'LMT', limit: 500, isEntry: true });
    h.mock.holdModifications = true;
    orderManager.modifyWorkingOrder(id, { limitPriceCents: 50100 }, 'chase');
    h.mock.fillRest(h.order(id).broker_order_id, 500);
    assert.strictEqual(h.order(id).status, 'filled');
    assert.strictEqual(h.order(id).pending_replace_id, null);
    assert.strictEqual(mods(id)[0].superseded_by, 'fill');
    assert.strictEqual(h.mock.releaseModifications(), 1);
    assert.strictEqual(h.order(id).limit_price_cents, 50000);
    assert.strictEqual(h.position(), 2);
  });

  it('IBKR refuses a modification: the order keeps working with its old values, alert', () => {
    const id = h.submitSingle({ qty: 2, action: 'BUY', orderType: 'LMT', limit: 500, isEntry: true });
    h.mock.rejectNextModify = { code: 105, message: 'Order being modified does not match original order' };
    const r = orderManager.modifyWorkingOrder(id, { limitPriceCents: 50100 }, 'chase');
    assert.strictEqual(r.success, true, 'sent; IBKR answers with an error');
    const o = h.order(id);
    assert.strictEqual(o.status, 'submitted', 'not rejected');
    assert.strictEqual(o.limit_price_cents, 50000);
    assert.strictEqual(o.pending_replace_id, null);
    assert.strictEqual(mods(id)[0].superseded_by, 'rejected');
    assert.match(mods(id)[0].failed_reason, /IBKR 105/);
    assert.ok(db.queryOne('SELECT 1 FROM outbox WHERE alert_key = ?', [`modification_rejected:${mods(id)[0].id}`]));
  });

  it('an unconfirmed modification times out (watchdog task): alert, order unblocked', async () => {
    const id = h.submitSingle({ qty: 2, action: 'BUY', orderType: 'LMT', limit: 500, isEntry: true });
    h.mock.holdModifications = true;
    orderManager.modifyWorkingOrder(id, { limitPriceCents: 50100 }, 'chase');
    h.advance(11);
    const safety = require('../../src/scheduler/handlers/safety');
    const r = await safety.watchdogCheck({ repeat: false });
    assert.strictEqual(r.modificationTimeouts, 1);
    assert.strictEqual(h.order(id).pending_replace_id, null);
    assert.ok(db.queryOne("SELECT 1 FROM outbox WHERE alert_key LIKE 'modification_timeout:%'"));
    assert.strictEqual(orderManager.modifyWorkingOrder(id, { limitPriceCents: 50200 }, 'chase').success, true);
  });

  it('MIDAS restarts with a modification in flight: IBKR\'s open-order replay settles it with the real values', async () => {
    breakClassifier.clearClassifiers();
    const id = h.submitSingle({ qty: 2, action: 'BUY', orderType: 'LMT', limit: 500, isEntry: true });
    h.mock.holdModifications = true;
    orderManager.modifyWorkingOrder(id, { limitPriceCents: 50100 }, 'chase');
    h.kill();
    h.mock.heldModifications = []; // never reached IBKR
    h.mock.holdModifications = false;
    h.restartMidas();
    const r = await accountReadiness.prepareAccount(ACCOUNT, h.mock, { trigger: 'startup', timeoutMs: 500 });
    assert.strictEqual(r.passed, true);
    const o = h.order(id);
    assert.strictEqual(o.pending_replace_id, null);
    assert.strictEqual(o.limit_price_cents, 50000, 'what IBKR has');
    assert.strictEqual(mods(id)[0].values_match, 0);
  });

  it('an order cancelled at IBKR while MIDAS was down with a modification in flight: the startup check alerts and closes it', async () => {
    breakClassifier.clearClassifiers();
    const id = h.submitSingle({ qty: 2, action: 'BUY', orderType: 'LMT', limit: 500, isEntry: true });
    h.mock.holdModifications = true;
    orderManager.modifyWorkingOrder(id, { limitPriceCents: 50100 }, 'chase');
    h.kill();
    h.mock.heldModifications = [];
    h.mock.holdModifications = false;
    h.mock.orders.get(h.order(id).broker_order_id).status = 'Cancelled'; // cancelled at IBKR while down
    h.restartMidas();
    const r = await accountReadiness.prepareAccount(ACCOUNT, h.mock, { trigger: 'startup', timeoutMs: 500 });
    assert.strictEqual(r.modifications, 1);
    assert.ok(db.queryOne("SELECT 1 FROM outbox WHERE alert_key LIKE 'unresolved_modification:%'"));
    assert.strictEqual(h.order(id).pending_replace_id, null);
    assert.ok(mods(id)[0].timed_out_at);
    assert.notStrictEqual(h.order(id).status, 'submitted');
    void replaceTracker;
  });

  it('hookup switch off: changes are sent and written at once (H2.3 behaviour)', () => {
    process.env.MIDAS_HOOKUP_H2_MODIFICATIONS = 'false';
    const id = h.submitSingle({ qty: 2, action: 'BUY', orderType: 'LMT', limit: 500, isEntry: true });
    h.mock.holdModifications = true;
    orderManager.modifyWorkingOrder(id, { limitPriceCents: 50100 }, 'chase');
    assert.strictEqual(h.order(id).limit_price_cents, 50100);
    assert.deepStrictEqual(mods(id), []);
  });
});
