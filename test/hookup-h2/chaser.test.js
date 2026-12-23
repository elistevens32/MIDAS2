'use strict';

/**
 * H2.9: the chase_orders task reprices unfilled entry limits toward the
 * market within the slippage cap (through the replace tracker), abandons
 * them when the market ran past the cap or attempts are used up, and leaves
 * stops, targets and exits alone.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('assert');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const orderManager = require('../../src/orders/order-manager');
const chaser = require('../../src/orders/chaser');
const safety = require('../../src/scheduler/handlers/safety');
const { startHarness, stopHarness } = require('../mocks/hookup-harness');

const ACCOUNT = 'DU0000003';
const SPY = 756733;

function setMarket(cents) {
  db.run(`INSERT INTO bars (symbol, con_id, timeframe, open_time, open_cents, high_cents, low_cents, close_cents, volume, source, created_at)
          VALUES ('SPY', ?, '1m', ?, ?, ?, ?, ?, 100, 'live', ?)`, [SPY, clock.now() - 1000, cents, cents, cents, cents, clock.now()]);
}
function entryLimit(h, { limit, decision }) {
  const id = `ch-${Math.random().toString(36).slice(2, 8)}`;
  orderManager.submit([{ clientOrderId: id, symbol: 'SPY', conId: SPY, action: 'BUY', quantity: 3, orderType: 'LMT',
    limitPriceCents: limit, tif: 'DAY', isEntry: true, decisionPriceCents: decision, decisionTime: clock.now() }],
  { accountId: ACCOUNT, instanceId: h.instance });
  return id;
}

describe('H2.9 chaser', () => {
  let h;
  beforeEach(async () => { h = await startHarness(); chaser.reset(); });
  afterEach(() => {
    delete process.env.MIDAS_HOOKUP_H2_CHASER;
    chaser.reset();
    stopHarness(h);
  });

  it('an unfilled entry limit is repriced toward the market after a minute, within the cap', async () => {
    const id = entryLimit(h, { limit: 58950, decision: 59000 });
    setMarket(59020);
    let r = await safety.chaseOrders();
    assert.strictEqual(r.repriced, 0, 'not due before a minute');

    h.advance(61);
    setMarket(59020);
    r = await safety.chaseOrders();
    assert.strictEqual(r.repriced, 1);
    const o = h.order(id);
    assert.strictEqual(o.limit_price_cents, 59020, 'confirmed by IBKR through the replace tracker');
    assert.strictEqual(o.chase_count, 1);
    assert.strictEqual(o.status, 'submitted');
    assert.ok(db.queryOne('SELECT 1 FROM order_modifications WHERE order_id = ? AND confirmed_at IS NOT NULL', [id]));
  });

  it('market moved past the slippage cap: the entry is cancelled and abandoned (info alert)', async () => {
    const id = entryLimit(h, { limit: 58950, decision: 59000 });
    h.advance(61);
    setMarket(59500); // 5.00 away; cap is max(0.50, 0.5% = 2.95)
    const r = await safety.chaseOrders();
    assert.strictEqual(r.abandoned, 1);
    assert.strictEqual(h.order(id).status, 'cancelled');
    const a = db.queryOne('SELECT * FROM outbox WHERE alert_key = ?', [`order_abandoned:${id}`]);
    assert.strictEqual(a.severity, 'info');
  });

  it('attempts used up: abandoned', async () => {
    const id = entryLimit(h, { limit: 58900, decision: 59000 });
    for (const price of [58910, 58920, 58930]) {
      h.advance(61);
      setMarket(price);
      assert.strictEqual((await safety.chaseOrders()).repriced, 1);
    }
    h.advance(61);
    setMarket(58940);
    const r = await safety.chaseOrders();
    assert.strictEqual(r.abandoned, 1);
    assert.match(r.results[0].reason, /max_attempts/);
    assert.strictEqual(h.order(id).status, 'cancelled');
  });

  it('stops, targets and exits are never chased', async () => {
    h.mock.setFillMode('delayed');
    h.submitBracket({ qty: 5 }); // MKT entry waits, STP + LMT target children
    h.submitSingle({ qty: 1, action: 'SELL', orderType: 'LMT', limit: 600, isEntry: false });
    h.advance(61);
    setMarket(59000);
    assert.deepStrictEqual(chaser.getEntryOrdersDueForChase(), []);
  });

  it('no repricing while the account may not open positions (reduce_only)', async () => {
    const id = entryLimit(h, { limit: 58950, decision: 59000 });
    require('../../src/triage/enforcer').raiseModeCause('stale_account_data', { resource: ACCOUNT, detail: 'test' });
    h.advance(61);
    setMarket(59020);
    const r = await safety.chaseOrders();
    assert.strictEqual(r.repriced, 0);
    assert.strictEqual(r.results[0].reason, 'entries_not_allowed');
    assert.strictEqual(h.order(id).limit_price_cents, 58950);
  });

  it('hookup switch off: the task does nothing', async () => {
    process.env.MIDAS_HOOKUP_H2_CHASER = 'false';
    entryLimit(h, { limit: 58950, decision: 59000 });
    h.advance(61);
    setMarket(59020);
    assert.strictEqual((await safety.chaseOrders()).skipped, true);
  });
});
