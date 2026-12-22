'use strict';

/**
 * scripts/place-test-bracket.js against the mock gateway: the bracket goes
 * out through the real order path, IBKR acknowledges it, it is cancelled,
 * nothing fills. Also: it refuses while MIDAS_NO_TRADE is on.
 */

const { test, afterEach } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const os = require('os');

const db = require('../../src/core/db');
const migrations = require('../../src/core/migrations');
const accountRegistry = require('../../src/core/account-registry');
const { dispatcher } = require('../../src/broker/event-dispatcher');
const orderGateway = require('../../src/broker/order-gateway');
const paperGuard = require('../../src/broker/paper-guard');
const orderManager = require('../../src/orders/order-manager');
const { MockIBGateway } = require('../mocks/mock-ib-gateway');
const script = require('../../scripts/place-test-bracket');

const PAPER = 'DU0000044';
let mock;

function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'midas-tb-'));
  db.initDb({ path: path.join(tmp, 't.db') });
  migrations.migrateUp(path.join(__dirname, '../../migrations'));
  db.run("UPDATE accounts SET enabled = 0 WHERE type = 'paper'");
  accountRegistry.createAccount({ id: PAPER, type: 'paper', gatewayHost: '127.0.0.1', gatewayPort: 4002,
    clientId: 91, enabled: true, displayName: 'P', accentColour: '#000' });
  accountRegistry.invalidateCache();
  // The harness instance lives on the paper account (as in data/midas.db).
  db.run("UPDATE strategy_instances SET account_id = ? WHERE id IN ('harness-SPY', 'test-harness-SPY-paper')", [PAPER]);
  mock = new MockIBGateway({ managedAccounts: [PAPER], startOrderId: 700, price: 590 });
}

afterEach(() => {
  orderManager.reset();
  orderGateway.reset();
  paperGuard.reset();
  if (mock) dispatcher.unregisterIBKRListeners(mock);
  db.closeDb();
  process.env.MIDAS_NO_TRADE = 'true';
});

test('dry-run plan: parent 10% below, only the last order transmits', () => {
  const orders = script.planBracket(590);
  assert.strictEqual(orders.length, 3);
  assert.strictEqual(orders[0].orderType, 'LMT');
  assert.strictEqual(orders[0].limitPriceCents, 53100);
  assert.deepStrictEqual(orders.map(o => o.transmit), [false, false, true]);
});

test('places the bracket through the order path, IBKR acks it, cancel confirmed, nothing fills', async () => {
  setup();
  process.env.MIDAS_NO_TRADE = 'false';
  const res = await script.run({ priceDollars: 590, connectApi: () => mock, timeoutMs: 3000, log: () => {} });
  assert.strictEqual(res.code, 0, res.error);
  const placed = mock.callsOf('placeOrder');
  assert.strictEqual(placed.length, 3);
  assert.strictEqual(mock.workingOrders().length, 0);
  const filled = db.queryOne('SELECT COUNT(*) n FROM fills').n;
  assert.strictEqual(filled, 0);
});

test('refuses while MIDAS_NO_TRADE is on', async () => {
  setup();
  process.env.MIDAS_NO_TRADE = 'true';
  const res = await script.run({ priceDollars: 590, connectApi: () => mock, timeoutMs: 1000, log: () => {} });
  assert.strictEqual(res.code, 1);
  assert.match(res.error, /MIDAS_NO_TRADE/);
  assert.strictEqual(mock.callsOf('placeOrder').length, 0);
});
