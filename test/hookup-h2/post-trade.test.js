'use strict';

/**
 * H2.5: post-trade checks after each fill. A fill far from the decision price
 * raises an alert; a position left without a working stop (or exit, or armed
 * stop tripwire) puts the account in reduce_only through the policy
 * (naked_position). A normal bracket raises nothing.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('assert');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const orderManager = require('../../src/orders/order-manager');
const postTrade = require('../../src/risk/post-trade');
const { startHarness, stopHarness } = require('../mocks/hookup-harness');

const ACCOUNT = 'DU0000003';
const SPY = 756733;

function nakedCauses() {
  return db.query("SELECT * FROM mode_causes WHERE cause_key = 'naked_position' AND cleared_at IS NULL");
}
function priceAlerts() {
  return db.query("SELECT * FROM outbox WHERE alert_key LIKE 'post_trade_price:%'");
}

describe('H2.5 post-trade checks', () => {
  let h;
  beforeEach(async () => { h = await startHarness(); });
  afterEach(() => {
    delete process.env.MIDAS_HOOKUP_H2_POST_TRADE;
    stopHarness(h);
  });

  it('a normal bracket: entry, stop fill - no alert, no cause', () => {
    h.submitBracket({ qty: 10, decision: 590 });
    h.bar(584);
    assert.strictEqual(h.position(), 0);
    assert.deepStrictEqual(nakedCauses(), []);
    assert.deepStrictEqual(priceAlerts(), [], 'the stop fills away from the entry decision price by design');
  });

  it('an entry fill whose bracket stop is gone puts the account in reduce_only (naked_position)', () => {
    h.mock.setFillMode('delayed');
    h.mock.delayBars = 1;
    const ids = h.submitBracket({ qty: 5 });
    // IBKR refused the stop child; the entry still fills.
    db.run("UPDATE orders SET status = 'rejected' WHERE client_order_id = ?", [ids.stop]);
    h.bar(590);
    assert.strictEqual(h.order(ids.entry).status, 'filled');
    assert.strictEqual(h.position(), 5);
    const causes = nakedCauses();
    assert.strictEqual(causes.length, 1);
    assert.strictEqual(causes[0].resource, ACCOUNT);
    assert.ok(db.queryOne("SELECT 1 FROM events WHERE type = 'post_trade_protective_stop'"));
  });

  it('an entry sent without a bracket is left to the watchdog (it may get a MIDAS tripwire)', () => {
    h.submitSingle({ qty: 5, action: 'BUY', orderType: 'MKT', isEntry: true });
    assert.strictEqual(h.position(), 5);
    assert.deepStrictEqual(nakedCauses(), []);
    assert.ok(db.queryOne("SELECT 1 FROM events WHERE type = 'post_trade_no_bracket'"));
  });

  it('a fill far from the decision price raises a price alert (once per order)', () => {
    const id = `pt-far-${Date.now()}`;
    const order = { clientOrderId: id, symbol: 'SPY', conId: SPY, action: 'BUY', quantity: 2, orderType: 'MKT', tif: 'DAY',
      isEntry: true, decisionPriceCents: 50000, decisionTime: clock.now() }; // mock fills at 590
    orderManager.submit([order], { accountId: ACCOUNT, instanceId: h.instance });
    assert.strictEqual(h.order(id).status, 'filled');
    const alerts = priceAlerts();
    assert.strictEqual(alerts.length, 1);
    assert.match(alerts[0].message, /differs/);
  });

  it('protection: an armed stop tripwire or a working exit counts; an entry STP does not', () => {
    const pos = { id: 4242, accountId: ACCOUNT, instanceId: h.instance, symbol: 'SPY', conId: SPY, quantity: 5 };
    assert.strictEqual(postTrade.checkProtectiveOrder(pos), false);

    const now = clock.now();
    const saveRow = (id, extra) => db.run(`INSERT INTO orders (id, account_id, client_order_id, instance_id, symbol, con_id, action,
      quantity, order_type, tif, status, last_updated, is_protective, is_exit) VALUES (?, ?, ?, ?, 'SPY', ?, 'SELL', 5, ?, 'DAY', 'submitted', ?, ?, ?)`,
    [id, ACCOUNT, id, h.instance, SPY, extra.type, now, extra.protective ? 1 : 0, extra.exit ? 1 : 0]);

    saveRow('pt-stp-entry', { type: 'STP' });
    assert.strictEqual(postTrade.checkProtectiveOrder(pos), false, 'a stop entry is not protection');

    saveRow('pt-exit', { type: 'LMT', exit: true });
    assert.strictEqual(postTrade.checkProtectiveOrder(pos), true);
    db.run("UPDATE orders SET status = 'cancelled' WHERE id = 'pt-exit'");
    assert.strictEqual(postTrade.checkProtectiveOrder(pos), false);

    const cols = db.query('PRAGMA table_info(tripwires)').map(c => c.name);
    const values = {
      account_id: ACCOUNT, position_id: '4242', instance_id: h.instance, type: 'stop', enforced_by: 'midas',
      armed_at: now, created_at: now, symbol: 'SPY', con_id: SPY, quantity: 5, side: 'SELL',
      trigger_price_cents: 58000, params: '{}', direction: 'below', price_cents: 58000
    };
    const required = db.query('PRAGMA table_info(tripwires)').filter(c => c.notnull && c.dflt_value == null && !c.pk).map(c => c.name);
    const use = cols.filter(c => values[c] !== undefined || required.includes(c));
    db.run(`INSERT INTO tripwires (${use.join(', ')}) VALUES (${use.map(() => '?').join(', ')})`,
      use.map(c => (values[c] !== undefined ? values[c] : 0)));
    assert.strictEqual(postTrade.checkProtectiveOrder(pos), true, 'armed stop tripwire');
  });

  it('hookup switch off: no post-trade checks', () => {
    process.env.MIDAS_HOOKUP_H2_POST_TRADE = 'false';
    h.submitSingle({ qty: 5, action: 'BUY', orderType: 'MKT', isEntry: true });
    assert.strictEqual(db.queryOne("SELECT COUNT(*) AS n FROM events WHERE type LIKE 'post_trade%'").n, 0);
  });
});
