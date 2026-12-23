'use strict';

/**
 * H6.4 Control harness verification on a simulated harness session.
 *
 * /controls/harness/start starts a leak-detector session for the run;
 * /controls/harness/stop runs the end-of-run verification (leaks, flat,
 * MIDAS vs IBKR positions through SessionCloseVerifier). Orders go through
 * the real order manager with a fake gateway; the broker position source is
 * a fake (nothing talks to IBKR).
 *
 * Exposure reservations are made with the real exposure ledger the way the
 * H2 pacer/fill-handler will; tripwire rows are written directly the way H3
 * will. Today's order path makes neither, so those two checks only become
 * meaningful once H2 and H3 are merged.
 */

const { describe, it, before, after } = require('node:test');
const assert = require('assert');
const express = require('express');

const fx = require('../helpers/h6-harness-fixture');
const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const orderManager = require('../../src/orders/order-manager');
const exposureLedger = require('../../src/risk/exposure-ledger');
const accountRegistry = require('../../src/core/account-registry');
const harnessCli = require('../../src/control/harness-cli');
const leakDetector = require('../../src/control/leak-detector');

let server;
let base;
let brokerPositions = [];
let seq = 0;

async function call(method, url, body) {
  const res = await fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, body: await res.json() };
}

function tick(ms = 1000) { fx.setTime(fx.getTime() + ms); }

/**
 * One harness cycle with a bracket: entry + stop + target, a reservation,
 * a tripwire row per child. Exit: cancel the children (IBKR confirms), then
 * a market exit. `leak` leaves pieces behind.
 */
function bracketCycle({ direction, entry, exit, leak = {} }) {
  tick();
  const n = ++seq;
  const entryAction = direction === 'long' ? 'BUY' : 'SELL';
  const exitAction = direction === 'long' ? 'SELL' : 'BUY';
  const parentId = `MIDAS-entry-${fx.getTime()}-hv${n}`;
  const stopPx = direction === 'long' ? Math.round(entry * 100) - 50 : Math.round(entry * 100) + 50;
  const tgtPx = direction === 'long' ? Math.round(entry * 100) + 50 : Math.round(entry * 100) - 50;
  const r = orderManager.submit([
    { clientOrderId: parentId, symbol: 'SPY', conId: fx.CON_IDS.SPY, action: entryAction, quantity: 100,
      orderType: 'MKT', tif: 'DAY', isEntry: true, decisionPriceCents: Math.round(entry * 100), decisionTime: fx.getTime() },
    { clientOrderId: `MIDAS-stop-${fx.getTime()}-hv${n}`, parentId, symbol: 'SPY', conId: fx.CON_IDS.SPY, action: exitAction,
      quantity: 100, orderType: 'STP', stopPriceCents: stopPx, tif: 'GTC', isEntry: true, isProtective: true },
    { clientOrderId: `MIDAS-target-${fx.getTime()}-hv${n}`, parentId, symbol: 'SPY', conId: fx.CON_IDS.SPY, action: exitAction,
      quantity: 100, orderType: 'LMT', limitPriceCents: tgtPx, tif: 'GTC', isEntry: true, isProtective: true }
  ], { accountId: fx.ACCOUNT, instanceId: fx.INSTANCE });
  assert.ok(r.submitted, JSON.stringify(r));

  // Reservation for the entry (as H2's pacer will make), released on fill
  const resId = exposureLedger.reserve({
    accountId: fx.ACCOUNT, instanceId: fx.INSTANCE, symbol: 'SPY',
    signedQuantity: direction === 'long' ? 100 : -100, notionalCents: Math.round(entry * 100) * 100, clientOrderId: parentId
  });
  leakDetector.recordReservationCreated();

  fx.fill(db.queryOne('SELECT * FROM orders WHERE id = ?', [parentId]), 100, entry);
  if (!leak.reservation) {
    exposureLedger.release(resId, 'filled', fx.ACCOUNT);
    leakDetector.recordReservationReleased();
  }

  // Tripwires for stop and target (as H3 will record them)
  const children = db.query('SELECT * FROM orders WHERE parent_id = ? ORDER BY id', [parentId]);
  for (const c of children) {
    db.run(`INSERT INTO tripwires (account_id, position_id, instance_id, symbol, type, enforced_by, params, broker_order_id, armed_at)
            VALUES (?, ?, ?, 'SPY', ?, 'broker', '{}', ?, ?)`,
    [fx.ACCOUNT, `pos-${n}`, fx.INSTANCE, c.bracket_role, String(c.broker_order_id), clock.now()]);
  }

  // Exit: first submit cancels the protective children
  tick(30000);
  const exitId = `MIDAS-exit-${fx.getTime()}-hv${n}`;
  const exitOrder = { clientOrderId: exitId, symbol: 'SPY', conId: fx.CON_IDS.SPY, action: exitAction, quantity: 100,
    orderType: 'MKT', tif: 'DAY', isExit: true, decisionPriceCents: Math.round(exit * 100), decisionTime: fx.getTime() };
  const first = orderManager.submit([exitOrder], { accountId: fx.ACCOUNT, instanceId: fx.INSTANCE });
  assert.strictEqual(first.reason, 'cancelling_protective');
  for (const c of children) {
    orderManager.handleOrderStatus(fx.ACCOUNT, { orderId: c.broker_order_id, status: 'Cancelled' });
    if (!leak.tripwire) {
      db.run('UPDATE tripwires SET disarmed_at = ? WHERE broker_order_id = ?', [clock.now(), String(c.broker_order_id)]);
    }
  }
  const second = orderManager.submit([exitOrder], { accountId: fx.ACCOUNT, instanceId: fx.INSTANCE });
  assert.ok(second.submitted, JSON.stringify(second));
  fx.fill(db.queryOne('SELECT * FROM orders WHERE id = ?', [exitId]), 100, exit);
  if (leak.protective) {
    // The target was never really cancelled at IBKR: still working after the exit
    db.run("UPDATE orders SET status = 'submitted' WHERE parent_id = ? AND bracket_role = 'target'", [parentId]);
  }
}

describe('H6.4 harness run verification', () => {
  before(async () => {
    fx.setup();
    fx.setTime(Date.UTC(2026, 8, 1, 17, 0));
    accountRegistry.invalidateCache();
    harnessCli.setBrokerPositionsProvider(async () => brokerPositions);
    const app = express();
    app.use(express.json());
    app.use('/control', require('../../routes/controls'));
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    harnessCli.setBrokerPositionsProvider(null);
    leakDetector.reset();
    await new Promise(resolve => server.close(resolve));
    fx.teardown();
  });

  it('clean simulated session: zero leaks, flat, broker agrees', async () => {
    const start = await call('POST', '/control/harness/start', { instanceId: fx.INSTANCE });
    assert.strictEqual(start.status, 200, JSON.stringify(start.body));
    assert.strictEqual(start.body.leakDetection.instanceId, fx.INSTANCE);
    assert.ok(leakDetector.isActive(fx.INSTANCE));

    bracketCycle({ direction: 'long', entry: 450.10, exit: 450.40 });
    bracketCycle({ direction: 'short', entry: 450.40, exit: 450.20 });
    bracketCycle({ direction: 'long', entry: 450.20, exit: 450.05 });

    // Mid-run check: nothing open between cycles
    const mid = leakDetector.checkForLeaks();
    assert.strictEqual(mid.reservationLeak, 0);
    assert.strictEqual(mid.tripwireLeak, 0);

    brokerPositions = [{ conId: fx.CON_IDS.SPY, symbol: 'SPY', quantity: 0 }];
    const stop = await call('POST', '/control/harness/stop', { instanceId: fx.INSTANCE });
    assert.strictEqual(stop.status, 200, JSON.stringify(stop.body));
    const v = stop.body.verification;
    assert.strictEqual(v.totalLeaks, 0, JSON.stringify(v.leaks));
    assert.strictEqual(v.leaks.protectiveOrderLeak, 0);
    assert.strictEqual(v.flat, true);
    assert.strictEqual(v.broker.available, true);
    assert.strictEqual(v.broker.allMatch, true);
    assert.strictEqual(v.passed, true);
    assert.ok(!leakDetector.isActive(fx.INSTANCE));

    const ev = db.query("SELECT detail FROM events WHERE type = 'harness_run_verified'");
    assert.strictEqual(ev.length, 1);
    assert.strictEqual(JSON.parse(ev[0].detail).passed, true);
  });

  it('leaky session: each leak is reported, and a broker mismatch fails the run', async () => {
    const start = await call('POST', '/control/harness/start', { instanceId: fx.INSTANCE });
    assert.strictEqual(start.status, 200, JSON.stringify(start.body));

    bracketCycle({ direction: 'long', entry: 451.00, exit: 451.10, leak: { reservation: true } });
    bracketCycle({ direction: 'short', entry: 451.10, exit: 451.00, leak: { tripwire: true } });
    bracketCycle({ direction: 'long', entry: 451.00, exit: 451.30, leak: { protective: true } });

    brokerPositions = [{ conId: fx.CON_IDS.SPY, symbol: 'SPY', quantity: 100 }];
    const stop = await call('POST', '/control/harness/stop', { instanceId: fx.INSTANCE });
    const v = stop.body.verification;
    assert.strictEqual(v.leaks.reservationLeak, 1);
    assert.strictEqual(v.leaks.tripwireLeak, 2, 'stop and target of the second cycle');
    assert.strictEqual(v.leaks.protectiveOrderLeak, 1);
    assert.strictEqual(v.totalLeaks, 4);
    assert.strictEqual(v.flat, true);
    assert.strictEqual(v.broker.allMatch, false);
    assert.strictEqual(v.broker.mismatches[0].symbol, 'SPY');
    assert.strictEqual(v.passed, false);
  });

  it('reservations and tripwires are checked for this run only; stale protective orders always', async () => {
    // The leaks above are still in the database
    await call('POST', '/control/harness/start', { instanceId: fx.INSTANCE });
    tick();
    brokerPositions = [];
    const stop = await call('POST', '/control/harness/stop', { instanceId: fx.INSTANCE });
    const v = stop.body.verification;
    assert.strictEqual(v.leaks.reservationLeak, 0);
    assert.strictEqual(v.leaks.tripwireLeak, 0);
    // ...but a protective order from an earlier run still working is a stale order at the broker
    assert.strictEqual(v.leaks.protectiveOrderLeak, 1);
  });

  it('stop without a session in memory (restart mid-run) checks the whole instance', async () => {
    leakDetector.reset();
    const v = await harnessCli.endRunVerification(fx.INSTANCE);
    assert.strictEqual(v.leaks.scope.note, 'no session in memory');
    assert.strictEqual(v.leaks.protectiveOrderLeak, 1);
    assert.strictEqual(v.passed, false);
  });

  it('hookup.h6 off: start and stop work as before, no verification', async () => {
    process.env.MIDAS_HOOKUP_H6 = 'false';
    try {
      const start = await call('POST', '/control/harness/start', { instanceId: fx.INSTANCE });
      assert.strictEqual(start.body.leakDetection, null);
      const stop = await call('POST', '/control/harness/stop', { instanceId: fx.INSTANCE });
      assert.strictEqual(stop.status, 200);
      assert.strictEqual(stop.body.verification, null);
    } finally {
      delete process.env.MIDAS_HOOKUP_H6;
    }
  });
});
