'use strict';

/**
 * H2.2: orders go to IBKR through the pacer. A burst of 100 orders is sent
 * at the configured rate (10 messages per second), exits submitted during the
 * burst overtake queued entries, a bracket stays one unit, broker ids reach
 * IBKR in increasing order, and a queued order can still be cancelled or
 * refused before it is sent.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('assert');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const orderManager = require('../../src/orders/order-manager');
const orderGateway = require('../../src/broker/order-gateway');
const pacer = require('../../src/orders/pacer');
const { startHarness, stopHarness } = require('../mocks/hookup-harness');

const ACCOUNT = 'DU0000003';
const SPY = 756733;

let seq = 0;
let harnessInstance = null;
function ensureInstance(id) {
  db.run(`INSERT OR IGNORE INTO strategy_instances
            (id, strategy_name, version, category, account_id, symbols, timeframes, params, enabled, promotable, circuit_state, warmup_ready, created_at)
          SELECT ?, strategy_name, version, category, account_id, symbols, timeframes, params, 1, 0, 'closed', 1, created_at
          FROM strategy_instances WHERE id = ?`, [id, harnessInstance]);
}
function single({ action = 'BUY', isExit = false, limit = 100, instanceId }) {
  const id = `p-${isExit ? 'exit' : 'entry'}-${++seq}`;
  const order = {
    clientOrderId: id, symbol: 'SPY', conId: SPY, action, quantity: 1, orderType: 'LMT',
    limitPriceCents: limit * 100, tif: 'DAY', isEntry: !isExit, isExit,
    decisionPriceCents: 59000, decisionTime: clock.now()
  };
  ensureInstance(instanceId);
  // Distinct instance ids: the one-working-order-per-instance rule would
  // otherwise refuse the burst before it reaches the pacer.
  const r = orderManager.submit([order], { accountId: ACCOUNT, instanceId });
  return { id, r };
}

function placedRefs(h) {
  return h.mock.callsOf('placeOrder').map(c => ({ id: c.args[0], ref: c.args[2].orderRef }));
}

describe('H2.2 pacer', () => {
  let h;
  beforeEach(async () => { h = await startHarness(); harnessInstance = h.instance; });
  afterEach(() => {
    delete process.env.MIDAS_HOOKUP_H2_PACER;
    orderGateway.removeEntryBlocker('test');
    stopHarness(h);
  });

  it('a burst of 100 orders is paced at 10/s and exits submitted mid-burst go first', () => {
    const entries = [];
    for (let i = 0; i < 100; i++) entries.push(single({ instanceId: `burst-${i}` }));
    // First window: 10 sent at once, the rest queued (submit still reports success).
    assert.strictEqual(placedRefs(h).length, 10);
    assert.strictEqual(entries.filter(e => e.r.queued).length, 90);
    assert.ok(entries.every(e => e.r.submitted));
    const queued = entries.find(e => e.r.queued);
    assert.strictEqual(h.order(queued.id).status, 'pending');
    assert.strictEqual(h.order(queued.id).broker_order_id, null);

    // Exits arrive while 90 entries wait.
    const exits = [];
    for (let i = 0; i < 5; i++) exits.push(single({ action: 'SELL', isExit: true, limit: 900, instanceId: `exit-${i}` }));
    assert.ok(exits.every(e => e.r.queued));
    assert.strictEqual(placedRefs(h).length, 10, 'window full: nothing more yet');

    // Next second: the 5 exits first, then 5 entries.
    h.advance(1);
    pacer.dispatchReady();
    const second = placedRefs(h).slice(10).map(p => p.ref);
    assert.strictEqual(second.length, 10);
    assert.deepStrictEqual(second.slice(0, 5), exits.map(e => e.id));
    assert.ok(second.slice(5).every(ref => ref.startsWith('p-entry-')));

    // Drain the rest, one window at a time: never more than 10 per second.
    let windows = 2;
    while (pacer.getQueueDepth() > 0) {
      h.advance(1);
      const before = placedRefs(h).length;
      pacer.dispatchReady();
      assert.ok(placedRefs(h).length - before <= 10);
      windows++;
      assert.ok(windows < 50, 'queue does not drain');
    }
    assert.strictEqual(windows, 11);
    const all = placedRefs(h);
    assert.strictEqual(all.length, 105);
    assert.strictEqual(new Set(all.map(p => p.ref)).size, 105, 'nothing sent twice');
    // Broker ids are allocated at send time: strictly increasing in send order.
    for (let i = 1; i < all.length; i++) assert.ok(all[i].id > all[i - 1].id);
    for (const e of [...entries, ...exits]) assert.notStrictEqual(h.order(e.id).broker_order_id, null);
  });

  it('a bracket is one queue item: parent and children go out together', () => {
    for (let i = 0; i < 9; i++) single({ instanceId: `fill-${i}` });
    assert.strictEqual(placedRefs(h).length, 9);
    const ids = h.submitBracket({ qty: 10 });
    assert.strictEqual(h.lastResult.queued, true, '3 messages do not fit in the 1 left');
    assert.strictEqual(placedRefs(h).length, 9);
    h.advance(1);
    pacer.dispatchReady();
    assert.deepStrictEqual(placedRefs(h).slice(9).map(p => p.ref), [ids.entry, ids.stop, ids.target]);
    assert.strictEqual(h.order(ids.entry).status, 'filled');
    assert.strictEqual(h.position(), 10);
  });

  it('a queued order cancelled before it is sent never reaches IBKR', () => {
    for (let i = 0; i < 10; i++) single({ instanceId: `fill-${i}` });
    const late = single({ instanceId: 'late' });
    assert.strictEqual(late.r.queued, true);
    orderManager.requestCancel(ACCOUNT, [h.order(late.id)], 'test');
    assert.strictEqual(h.order(late.id).status, 'cancelled');
    h.advance(1);
    pacer.dispatchReady();
    assert.ok(!placedRefs(h).some(p => p.ref === late.id));
    assert.strictEqual(pacer.getQueueDepth(), 0);
    assert.strictEqual(h.journal(late.id).in_flight, 0);
  });

  it('a queued entry is re-checked when sent: refused if entries were blocked meanwhile, exits still go', () => {
    for (let i = 0; i < 10; i++) single({ instanceId: `fill-${i}` });
    const entry = single({ instanceId: 'late-entry' });
    const exit = single({ action: 'SELL', isExit: true, limit: 900, instanceId: 'late-exit' });
    orderGateway.addEntryBlocker('test', () => 'blocked by test');
    h.advance(1);
    pacer.dispatchReady();
    assert.strictEqual(h.order(entry.id).status, 'rejected');
    assert.match(h.order(entry.id).reject_reason, /blocked by test/);
    assert.ok(!placedRefs(h).some(p => p.ref === entry.id));
    assert.ok(placedRefs(h).some(p => p.ref === exit.id));
    assert.strictEqual(h.journal(entry.id).in_flight, 0);
  });

  it('hookup switch off: the burst goes out at once, as before H2.2', () => {
    process.env.MIDAS_HOOKUP_H2_PACER = 'false';
    for (let i = 0; i < 30; i++) single({ instanceId: `burst-${i}` });
    assert.strictEqual(placedRefs(h).length, 30);
    assert.strictEqual(pacer.getQueueDepth(), 0);
  });
});
