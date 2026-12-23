'use strict';

/**
 * H2.7: IBKR 'Inactive' is classified, not treated as one outcome, and every
 * rejected order is alerted.
 *   - error 201 then Inactive: rejected (children too), alert;
 *   - Inactive with whyHeld 'locate': held, still working, info alert;
 *   - Inactive after a broker-termination message: cancelled; a protective
 *     order terminated is a critical alert;
 *   - Inactive with nothing to go on: fail closed (inactive) + alert.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('assert');

const db = require('../../src/core/db');
const { startHarness, stopHarness } = require('../mocks/hookup-harness');

/** IBKR events through the real dispatcher path (mock is the IBKR client). */
function ibStatus(h, clientOrderId, status, whyHeld = '') {
  const o = h.order(clientOrderId);
  h.mock.emit('orderStatus', o.broker_order_id, status, 0, o.quantity, 0, 1, 0, 0, 1, whyHeld, 0);
}
function ibError(h, clientOrderId, code, message) {
  h.mock.emit('error', new Error(message), code, h.order(clientOrderId).broker_order_id);
}
function alert(key) {
  return db.queryOne('SELECT * FROM outbox WHERE alert_key = ?', [key]);
}
function classified(clientOrderId) {
  return db.query("SELECT detail FROM events WHERE type = 'inactive_classified'")
    .map(r => JSON.parse(r.detail)).filter(d => d.clientOrderId === clientOrderId);
}

describe('H2.7 inactive and rejected orders', () => {
  let h;
  beforeEach(async () => { h = await startHarness(); });
  afterEach(() => {
    delete process.env.MIDAS_HOOKUP_H2_INACTIVE;
    stopHarness(h);
  });

  it('IBKR rejection (error 201): rejected, classified, alerted', () => {
    h.mock.setRejectNext(201);
    const id = h.submitSingle({ qty: 1, action: 'BUY', orderType: 'MKT', isEntry: true });
    assert.strictEqual(h.order(id).status, 'rejected');
    assert.match(h.order(id).reject_reason, /IBKR 201/);
    assert.strictEqual(classified(id)[0].classification, 'rejected');
    const a = alert(`order_rejected:${id}`);
    assert.ok(a, 'rejection alerted');
    assert.strictEqual(a.severity, 'warning');
    assert.strictEqual(h.journal(id).in_flight, 0);
  });

  it('a working order that goes Inactive after a rejection message: rejected with its children, critical alert for a stop', () => {
    h.mock.setFillMode('delayed');
    const ids = h.submitBracket({ qty: 5 });
    assert.strictEqual(h.order(ids.stop).status, 'presubmitted');
    // IBKR refuses the stop leg: a warning-class error, then Inactive.
    ibError(h, ids.stop, 10148, 'Invalid order: contract is halted - rejected');
    ibStatus(h, ids.stop, 'Inactive');
    assert.strictEqual(h.order(ids.stop).status, 'rejected');
    const a = alert(`order_rejected:${ids.stop}`);
    assert.ok(a);
    assert.strictEqual(a.severity, 'critical');
    assert.match(a.message, /PROTECTIVE ORDER REJECTED/);
  });

  it('Inactive with whyHeld locate: held, stays working, info alert; Submitted later is accepted', () => {
    const id = h.submitSingle({ qty: 3, action: 'SELL', orderType: 'LMT', limit: 999, isEntry: true });
    assert.strictEqual(h.order(id).status, 'submitted');
    ibStatus(h, id, 'Inactive', 'locate');
    const o = h.order(id);
    assert.strictEqual(o.status, 'submitted', 'a held order is still working');
    assert.strictEqual(o.why_held, 'locate');
    assert.strictEqual(alert(`order_held:${id}`).severity, 'info');
    assert.strictEqual(classified(id)[0].classification, 'temporarily_inactive');
    ibStatus(h, id, 'Submitted');
    assert.strictEqual(h.order(id).status, 'submitted');
  });

  it('Inactive after a broker termination message: cancelled; a terminated stop is a critical alert', () => {
    h.mock.setFillMode('delayed');
    const ids = h.submitBracket({ qty: 5 });
    ibError(h, ids.stop, 10149, 'Order terminated by broker');
    ibStatus(h, ids.stop, 'Inactive');
    assert.strictEqual(h.order(ids.stop).status, 'cancelled');
    assert.strictEqual(alert(`protective_terminated:${ids.stop}`).severity, 'critical');
  });

  it('Inactive with nothing to classify: fail closed (inactive) and alert', () => {
    const id = h.submitSingle({ qty: 3, action: 'BUY', orderType: 'LMT', limit: 400, isEntry: true });
    ibStatus(h, id, 'Inactive');
    assert.strictEqual(h.order(id).status, 'inactive');
    assert.ok(alert(`unclassifiable_inactive:${id}`));
    assert.strictEqual(h.journal(id).in_flight, 0);
  });

  it('hookup switch off: Inactive is terminal as before, no classification', () => {
    process.env.MIDAS_HOOKUP_H2_INACTIVE = 'false';
    const id = h.submitSingle({ qty: 3, action: 'SELL', orderType: 'LMT', limit: 999, isEntry: true });
    ibStatus(h, id, 'Inactive', 'locate');
    assert.strictEqual(h.order(id).status, 'inactive');
    assert.deepStrictEqual(classified(id), []);
  });
});
