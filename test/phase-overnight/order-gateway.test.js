'use strict';

/**
 * Order gateway, paper-only guard and order manager against the mock Gateway.
 *
 * Covers the MODULE_HOOKUP Phase 4.5 exit checks (MIDAS_NO_TRADE rejects at
 * the adapter boundary, journal not left in flight, nothing reaches the
 * broker) and the failure paths a real session will hit: IBKR rejections,
 * partial and delayed fills, Gateway restarts, duplicate executions, and
 * exits while a bracket is working.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const os = require('os');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const migrations = require('../../src/core/migrations');
const accountRegistry = require('../../src/core/account-registry');
const { dispatcher } = require('../../src/broker/event-dispatcher');
const orderGateway = require('../../src/broker/order-gateway');
const paperGuard = require('../../src/broker/paper-guard');
const orderManager = require('../../src/orders/order-manager');
const orderBuilder = require('../../src/orders/order-builder');
const positionTracker = require('../../src/positions/tracker');
const { MockIBGateway } = require('../mocks/mock-ib-gateway');

const PAPER = 'DU0000002';
const INSTANCE = 'test-harness-SPY-paper';
const SPY = 756733;

let tmp;
let mock;

function setup({ account = {}, managed = [PAPER], noTrade = 'false' } = {}) {
  process.env.MIDAS_NO_TRADE = noTrade;
  delete process.env.IBKR_LIVE_ENABLED;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'midas-gw-'));
  clock.setTestTime(Date.UTC(2026, 11, 21, 15, 0, 0));
  db.initDb({ path: path.join(tmp, 'gw.db') });
  migrations.migrateUp(path.join(__dirname, '../../migrations'));
  const acct = { id: PAPER, type: 'paper', gatewayHost: '127.0.0.1', gatewayPort: 4002, clientId: 88,
    enabled: true, displayName: 'P', accentColour: '#000', ...account };
  accountRegistry.createAccount(acct);
  accountRegistry.invalidateCache();
  db.run('UPDATE strategy_instances SET account_id = ? WHERE id = ?', [acct.id, INSTANCE]);

  mock = new MockIBGateway({ managedAccounts: managed, startOrderId: 100, price: 500 });
  dispatcher.registerIBKRListeners(acct.id, mock);
  orderGateway.getGateway(acct.id, { getApi: () => (mock.connected ? mock : null) });
  orderManager.wireAccount(acct.id);
  mock.connect();
  return acct.id;
}

function teardown() {
  orderManager.reset();
  orderGateway.reset();
  paperGuard.reset();
  dispatcher.unregisterIBKRListeners(mock);
  db.closeDb();
  clock.resetToLive();
  process.env.MIDAS_NO_TRADE = 'true';
  fs.rmSync(tmp, { recursive: true, force: true });
}

function bracket(action = 'BUY', qty = 10, priceCents = 50000) {
  const ctx = { symbol: 'SPY', conId: SPY, lastPriceCents: priceCents, params: { stopOffsetPercent: 0.02, targetOffsetPercent: 0.04 } };
  return orderBuilder.build(ctx, { action, quantity: qty, isEntry: true }, { normalizedTarget: action === 'BUY' ? 1 : -1 });
}

function exitOrder(action, qty, priceCents = 50000) {
  const ctx = { symbol: 'SPY', conId: SPY, lastPriceCents: priceCents };
  return orderBuilder.build(ctx, { action, quantity: qty, isExit: true }, { normalizedTarget: 0 });
}

const ctx = (accountId) => ({ accountId, instanceId: INSTANCE });

describe('MIDAS_NO_TRADE at the adapter boundary (Phase 4.5 exit checks)', () => {
  afterEach(teardown);

  it('rejects with the MIDAS_NO_TRADE reason, settles the journal, sends nothing', () => {
    const acct = setup({ noTrade: 'true' });
    const result = orderManager.submit(bracket(), ctx(acct));
    assert.strictEqual(result.submitted, false);
    assert.strictEqual(result.reason, 'rejected_at_adapter');
    assert.strictEqual(result.code, 'MIDAS_NO_TRADE_ACTIVE');
    assert.strictEqual(mock.callsOf('placeOrder').length, 0, 'an order reached the broker');

    const rows = db.query('SELECT status, reject_reason, broker_order_id FROM orders');
    assert.strictEqual(rows.length, 3);
    for (const r of rows) {
      assert.strictEqual(r.status, 'rejected');
      assert.match(r.reject_reason, /MIDAS_NO_TRADE/);
      assert.strictEqual(r.broker_order_id, null);
    }
    assert.strictEqual(db.queryOne('SELECT COUNT(*) n FROM order_journal WHERE in_flight = 1').n, 0, 'journal left in flight');
    assert.strictEqual(db.queryOne('SELECT COUNT(*) n FROM exposure_reservations WHERE released_at IS NULL').n, 0, 'orphaned reservation');
  });
});

describe('Paper-only guard', () => {
  afterEach(teardown);

  for (const [name, opts, pattern] of [
    ['live account type', { account: { type: 'live' } }, /not 'paper'/],
    ['live port 4001', { account: { gatewayPort: 4001 } }, /not a paper port/],
    ['account id not DU', { account: { id: 'U0000002' }, managed: ['U0000002'] }, /does not start with DU/],
    ['IBKR reports a live account on the connection', { managed: [PAPER, 'U9999999'] }, /non-paper account/],
    ['IBKR does not report the configured account', { managed: ['DU7777777'] }, /did not report/]
  ]) {
    it(`blocks orders: ${name}`, () => {
      const acct = setup(opts);
      const result = orderManager.submit(bracket(), ctx(acct));
      assert.strictEqual(result.submitted, false);
      assert.strictEqual(result.code, 'PAPER_GUARD_BLOCKED', result.error);
      assert.match(result.error, pattern);
      assert.strictEqual(mock.callsOf('placeOrder').length, 0);
      assert.strictEqual(orderGateway.getGateway(acct).readiness().ready, false);
    });
  }

  it('blocks everything when IBKR_LIVE_ENABLED=true, even on paper', () => {
    const acct = setup();
    process.env.IBKR_LIVE_ENABLED = 'true';
    const result = orderManager.submit(bracket(), ctx(acct));
    delete process.env.IBKR_LIVE_ENABLED;
    assert.strictEqual(result.code, 'PAPER_GUARD_BLOCKED');
    assert.strictEqual(mock.callsOf('placeOrder').length, 0);
  });

  it('masks account ids in messages', () => {
    assert.strictEqual(paperGuard.maskAccountId('DU1234567'), 'DU*****67');
  });
});

describe('Order lifecycle against the mock Gateway', () => {
  afterEach(teardown);

  it('bracket: ids are consecutive, children reference the parent, position opens', () => {
    const acct = setup();
    const result = orderManager.submit(bracket(), ctx(acct));
    assert.strictEqual(result.submitted, true, result.error);
    const placed = mock.callsOf('placeOrder');
    assert.deepStrictEqual(placed.map(c => c.args[0]), [100, 101, 102]);
    assert.strictEqual(placed[1].args[2].parentId, 100);
    assert.strictEqual(placed[2].args[2].parentId, 100);
    assert.deepStrictEqual(placed.map(c => c.args[2].transmit), [false, false, true]);
    assert.strictEqual(positionTracker.getPosition(SPY, INSTANCE).quantity, 10);
    const parent = orderManager.getOrderByBrokerId(acct, 100);
    assert.strictEqual(parent.status, 'filled');
    assert.ok(parent.perm_id, 'permId recorded');
    const kids = db.query("SELECT status FROM orders WHERE parent_id IS NOT NULL");
    assert.deepStrictEqual(kids.map(k => k.status), ['submitted', 'submitted']);
  });

  it('one working order at a time: a second entry while one works is refused', () => {
    const acct = setup();
    mock.setFillMode('delayed');
    assert.strictEqual(orderManager.submit(bracket(), ctx(acct)).submitted, true);
    const second = orderManager.submit(bracket(), ctx(acct));
    assert.strictEqual(second.submitted, false);
    assert.strictEqual(second.reason, 'order_in_flight');
    // pendingQuantity reflects the working entry (CONTROL gaps Bug 3)
    assert.strictEqual(orderManager.getPendingQuantity(INSTANCE, SPY), 10);
    mock.pushBar(1, 500); // still working (mock fills delayed orders after 2 bars)
    assert.strictEqual(orderManager.getPendingQuantity(INSTANCE, SPY), 10);
    mock.pushBar(2, 500);
    assert.strictEqual(orderManager.getPendingQuantity(INSTANCE, SPY), 0);
    assert.strictEqual(positionTracker.getPosition(SPY, INSTANCE).quantity, 10);
  });

  it('exit while the bracket works: cancels stop and target first, then closes', () => {
    const acct = setup();
    orderManager.submit(bracket(), ctx(acct));
    const first = orderManager.submit(exitOrder('SELL', 10), ctx(acct));
    assert.strictEqual(first.submitted, false);
    assert.strictEqual(first.reason, 'cancelling_protective');
    assert.strictEqual(mock.callsOf('cancelOrder').length, 2);
    assert.strictEqual(orderManager.getWorkingOrders({ accountId: acct }).length, 0, 'children not cancelled');
    const second = orderManager.submit(exitOrder('SELL', 10), ctx(acct));
    assert.strictEqual(second.submitted, true, second.error);
    assert.strictEqual(positionTracker.getPosition(SPY, INSTANCE).quantity, 0);
    // Only one closing order ever reached the broker
    const sells = mock.callsOf('placeOrder').filter(c => c.args[2].action === 'SELL' && c.args[2].parentId === undefined);
    assert.strictEqual(sells.length, 1);
  });

  it('stop fires: sibling target cancelled, position flat, nothing working', () => {
    const acct = setup();
    orderManager.submit(bracket('BUY', 10, 50000), ctx(acct));
    mock.pushBar(1, 489); // below the 2% stop (490.00)
    assert.strictEqual(positionTracker.getPosition(SPY, INSTANCE).quantity, 0);
    assert.strictEqual(orderManager.getWorkingOrders({ accountId: acct }).length, 0);
    const stop = db.queryOne("SELECT * FROM orders WHERE bracket_role = 'stop'");
    assert.strictEqual(stop.status, 'filled');
  });

  it('short entry gets a bracket with the stop above and target below', () => {
    const acct = setup();
    orderManager.submit(bracket('SELL', 10, 50000), ctx(acct));
    const placed = mock.callsOf('placeOrder').map(c => c.args[2]);
    assert.strictEqual(placed[1].action, 'BUY');
    assert.strictEqual(placed[1].auxPrice, 510);
    assert.strictEqual(placed[2].lmtPrice, 480);
    assert.strictEqual(positionTracker.getPosition(SPY, INSTANCE).quantity, -10);
  });

  it('IBKR rejection (error 201) rejects the parent and its children; journal settles', () => {
    const acct = setup();
    mock.setFillMode('reject');
    const r = orderManager.submit(bracket(), ctx(acct));
    assert.strictEqual(r.submitted, true, JSON.stringify(r)); // sent; IBKR then rejects
    const rows = db.query('SELECT status FROM orders');
    assert.ok(rows.every(o => o.status === 'rejected'), JSON.stringify(rows));
    assert.strictEqual(db.queryOne('SELECT COUNT(*) n FROM order_journal WHERE in_flight = 1').n, 0);
    assert.strictEqual(orderManager.getPendingQuantity(INSTANCE, SPY), 0);
  });

  it('partial fills accumulate; the order is filled only when complete', () => {
    const acct = setup();
    mock.setFillMode('partial');
    orderManager.submit(bracket('BUY', 10), ctx(acct));
    assert.strictEqual(db.queryOne("SELECT COUNT(*) n FROM fills").n, 2);
    const parent = orderManager.getOrderByBrokerId(acct, 100);
    assert.strictEqual(parent.filled_quantity, 10);
    assert.strictEqual(parent.status, 'filled');
    assert.strictEqual(positionTracker.getPosition(SPY, INSTANCE).quantity, 10);
  });

  it('duplicate execDetails (IBKR re-sends after reconnect) are ignored', () => {
    const acct = setup();
    orderManager.submit(bracket(), ctx(acct));
    const exec = db.queryOne('SELECT execution_id FROM fills').execution_id;
    mock.emit('execDetails', -1, { conId: SPY }, { execId: exec, orderId: 100, shares: 10, price: 500, orderRef: 'x' });
    assert.strictEqual(db.queryOne('SELECT COUNT(*) n FROM fills').n, 1);
    assert.strictEqual(positionTracker.getPosition(SPY, INSTANCE).quantity, 10);
  });

  it('Gateway restart: not ready while down, new ids after reconnect, no id reuse', () => {
    const acct = setup();
    orderManager.submit(bracket(), ctx(acct));
    mock.disconnect();
    assert.strictEqual(orderGateway.getGateway(acct).readiness().ready, false);
    const whileDown = orderManager.submit(exitOrder('SELL', 10), ctx(acct));
    assert.strictEqual(whileDown.submitted, false);
    mock.restart({ nextOrderIdJump: 50 });
    assert.strictEqual(orderGateway.getGateway(acct).readiness().ready, true);
    const ids = mock.callsOf('placeOrder').map(c => c.args[0]);
    assert.strictEqual(new Set(ids).size, ids.length, 'order id reused');
  });

  it('flattenAccount cancels everything and closes the position', async () => {
    const acct = setup();
    orderManager.submit(bracket(), ctx(acct));
    const r = await orderManager.flattenAccount(acct, { pollMs: 1, cancelWaitMs: 100, fillWaitMs: 100 });
    assert.strictEqual(r.success, true, r.error);
    assert.strictEqual(positionTracker.getAllPositions({ accountId: acct }).length, 0);
    assert.strictEqual(mock.workingOrders().length, 0);
  });

  it('flattenAccount reports failure instead of success when the close cannot go out', async () => {
    const acct = setup();
    orderManager.submit(bracket(), ctx(acct));
    process.env.MIDAS_NO_TRADE = 'true'; // close will be blocked
    const r = await orderManager.flattenAccount(acct, { pollMs: 1, cancelWaitMs: 100, fillWaitMs: 100 });
    assert.strictEqual(r.success, false);
    assert.match(r.error, /not sent/);
  });
});

describe('Kill switch wired to the order path', () => {
  const killSwitch = require('../../src/safety/kill-switch');
  const wiring = require('../../src/safety/kill-switch-wiring');

  afterEach(() => { killSwitch.reset(); teardown(); });

  it('cancels working orders, closes positions, confirms flat', async () => {
    const acct = setup();
    orderManager.submit(bracket(), ctx(acct));
    wiring.wire();
    killSwitch.init({ pollIntervalMs: 1, cancelConfirmTimeoutMs: 200, flatConfirmTimeoutMs: 200 });
    clock.resetToLive(); // confirmation timeouts run on real time
    killSwitch.trigger({ triggeredBy: 'test', reason: 'test' });
    const r = await killSwitch.runToCompletion({ wait: true });
    assert.strictEqual(r.success, true, JSON.stringify(r.stepResults));
    assert.strictEqual(positionTracker.getAllPositions({ accountId: acct }).length, 0);
    assert.strictEqual(mock.workingOrders().length, 0);
  });

  it('reports FAILED when the closing order cannot be sent', async () => {
    const acct = setup();
    orderManager.submit(bracket(), ctx(acct));
    process.env.MIDAS_NO_TRADE = 'true';
    wiring.wire();
    killSwitch.init({ pollIntervalMs: 1, cancelConfirmTimeoutMs: 50, flatConfirmTimeoutMs: 50 });
    clock.resetToLive(); // confirmation timeouts run on real time
    killSwitch.trigger({ triggeredBy: 'test', reason: 'test' });
    const r = await killSwitch.runToCompletion({ wait: true });
    assert.strictEqual(r.success, false);
    assert.strictEqual(killSwitch.getState(), killSwitch.KILL_SWITCH_STATE.FAILED);
    assert.strictEqual(positionTracker.getPosition(SPY, INSTANCE).quantity, 10);
  });
});
