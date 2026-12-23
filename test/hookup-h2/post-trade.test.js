'use strict';

/**
 * H2.5: post-trade checks after each fill. A fill far from the decision price
 * raises an alert; a position left without a working stop at IBKR (or a
 * working exit) puts the account in reduce_only through the policy
 * (naked_position). An armed MIDAS stop tripwire is a backup only and does
 * not count. A normal bracket raises nothing.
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

/** Insert an armed 'stop' tripwire the way H3's registry does. */
function armStopTripwire({ positionId, instanceId, brokerOrderId = null }) {
  db.run(`INSERT INTO tripwires (account_id, position_id, instance_id, symbol, type, enforced_by, params, broker_order_id, armed_at)
          VALUES (?, ?, ?, 'SPY', 'stop', 'broker', ?, ?, ?)`,
  [ACCOUNT, String(positionId), instanceId, JSON.stringify({ stopPriceCents: 58500, quantity: 5 }), brokerOrderId, clock.now()]);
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

  it('protection: a working exit counts; an entry STP and a bare tripwire do not', () => {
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

    armStopTripwire({ positionId: 4242, instanceId: h.instance });
    assert.strictEqual(postTrade.checkProtectiveOrder(pos), false, 'a tripwire alone is a MIDAS backup, not protection');
    assert.deepStrictEqual(postTrade.getProtection(pos), { broker: false, midasBackup: true });
  });

  it('stop child rejected while H3 keeps its stop tripwire armed: naked_position is still raised', () => {
    h.mock.setFillMode('delayed');
    h.mock.delayBars = 1;
    const ids = h.submitBracket({ qty: 5 });
    db.run("UPDATE orders SET status = 'rejected' WHERE client_order_id = ?", [ids.stop]);
    // H3 armed the stop tripwire against the (now dead) stop child.
    const posId = db.queryOne("SELECT seq FROM sqlite_sequence WHERE name = 'positions'");
    armStopTripwire({ positionId: posId ? posId.seq + 1 : 1, instanceId: h.instance, brokerOrderId: ids.stop });
    h.bar(590);
    assert.strictEqual(h.position(), 5);
    const pos = db.queryOne('SELECT id FROM positions WHERE account_id = ? AND closed_at IS NULL', [ACCOUNT]);
    assert.ok(db.queryOne("SELECT 1 FROM tripwires WHERE position_id = ? AND type = 'stop'", [String(pos.id)]),
      'the tripwire points at this position');
    assert.strictEqual(nakedCauses().length, 1);
    const ev = JSON.parse(db.queryOne("SELECT detail FROM events WHERE type = 'post_trade_protective_stop'").detail);
    assert.strictEqual(ev.midasBackupOnly, true);
  });

  it('flatten closes: decision price is the last bar close; a price miss is one info alert per symbol', () => {
    h.submitSingle({ qty: 5, action: 'BUY', orderType: 'MKT', isEntry: true });
    db.run(`INSERT INTO bars (symbol, con_id, timeframe, open_time, open_cents, high_cents, low_cents, close_cents, volume, source, created_at)
            VALUES ('SPY', ?, '1m', ?, 60000, 60000, 60000, 60000, 100, 'live', ?)`, [SPY, clock.now() - 60000, clock.now()]);
    const [r] = orderManager.closeAllPositions(ACCOUNT, 'kill_switch');
    assert.strictEqual(r.submitted, true, JSON.stringify(r));
    assert.strictEqual(h.position(), 0);
    assert.strictEqual(h.order(r.clientOrderId).decision_price_cents, 60000);
    const a = db.queryOne("SELECT * FROM outbox WHERE alert_key = 'price_tolerance:flatten:SPY'");
    assert.ok(a, 'mock fills at 590, 1.7% from 600');
    assert.strictEqual(a.severity, 'info');
    assert.strictEqual(db.queryOne(`SELECT COUNT(*) AS n FROM outbox WHERE alert_key = 'post_trade_price:${r.clientOrderId}'`).n, 0);
  });

  it('hookup switch off: no post-trade checks', () => {
    process.env.MIDAS_HOOKUP_H2_POST_TRADE = 'false';
    h.submitSingle({ qty: 5, action: 'BUY', orderType: 'MKT', isEntry: true });
    assert.strictEqual(db.queryOne("SELECT COUNT(*) AS n FROM events WHERE type LIKE 'post_trade%'").n, 0);
  });
});
