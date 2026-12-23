'use strict';

/**
 * H2.10: the order builder takes time in force from orders/tif (stops and
 * targets GTC even if configured otherwise; entries and exits DAY), and after
 * every fill the position's stops as IBKR reports them must be GTC, or a
 * critical alert goes out.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('assert');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const orderBuilder = require('../../src/orders/order-builder');
const orderManager = require('../../src/orders/order-manager');
const { startHarness, stopHarness } = require('../mocks/hookup-harness');

const ACCOUNT = 'DU0000003';
const SPY = 756733;
const CTX = { symbol: 'SPY', conId: SPY, lastPriceCents: 59000, params: { stopOffsetPercent: 0.01, targetOffsetPercent: 0.02 } };

function notGtcAlerts() {
  return db.query("SELECT * FROM outbox WHERE alert_key LIKE 'protective_not_gtc:%'");
}

describe('H2.10 time in force', () => {
  let h;
  beforeEach(async () => { h = await startHarness(); orderBuilder.reset(); });
  afterEach(() => {
    delete process.env.MIDAS_HOOKUP_H2_TIF;
    orderBuilder.reset();
    stopHarness(h);
  });

  it('builder: entry DAY, stop and target GTC - even when protectiveTif is misconfigured as DAY', () => {
    orderBuilder.configure({ protectiveTif: 'DAY' });
    const [entry, stop, target] = orderBuilder.build(CTX, { action: 'BUY', quantity: 5, isEntry: true }, { normalizedTarget: 1 });
    assert.deepStrictEqual([entry.tif, stop.tif, target.tif], ['DAY', 'GTC', 'GTC']);
    const [exit] = orderBuilder.build(CTX, { action: 'SELL', quantity: 5, isExit: true }, { normalizedTarget: 0 });
    assert.strictEqual(exit.tif, 'DAY');
  });

  it('switch off: the builder keeps its configured values', () => {
    process.env.MIDAS_HOOKUP_H2_TIF = 'false';
    orderBuilder.configure({ protectiveTif: 'DAY' });
    const [, stop] = orderBuilder.build(CTX, { action: 'BUY', quantity: 5, isEntry: true }, { normalizedTarget: 1 });
    assert.strictEqual(stop.tif, 'DAY');
  });

  it('a normal bracket fills: the stop is GTC at IBKR, no alert', () => {
    h.submitBracket({ qty: 5 });
    assert.strictEqual(h.position(), 5);
    assert.deepStrictEqual(notGtcAlerts(), []);
    const ev = db.query("SELECT detail FROM events WHERE type = 'protective_orders_verified'").map(r => JSON.parse(r.detail));
    assert.ok(ev.length >= 1);
    assert.strictEqual(ev[ev.length - 1].issueCount, 0);
  });

  it('a stop that IBKR holds as DAY is a critical alert after the fill', () => {
    const n = Date.now();
    const base = { symbol: 'SPY', conId: SPY, decisionPriceCents: 59000, decisionTime: clock.now() };
    const ids = { entry: `tif-e-${n}`, stop: `tif-s-${n}` };
    orderManager.submit([
      { ...base, clientOrderId: ids.entry, action: 'BUY', quantity: 5, orderType: 'MKT', tif: 'DAY', isEntry: true },
      { ...base, clientOrderId: ids.stop, action: 'SELL', quantity: 5, orderType: 'STP', stopPriceCents: 58500,
        tif: 'DAY', parentId: ids.entry, isProtective: true, bracketRole: 'stop' } // built outside the builder
    ], { accountId: ACCOUNT, instanceId: h.instance });
    assert.strictEqual(h.position(), 5);
    const alerts = notGtcAlerts();
    assert.strictEqual(alerts.length, 1);
    assert.strictEqual(alerts[0].severity, 'critical');
    assert.match(alerts[0].message, /expires at the close/);
  });
});
