'use strict';

/**
 * H6 test fixture: a temp database with all migrations, the Control harness
 * instance assigned to the paper account, and a fake order gateway so orders
 * go through the real order manager (submit -> execDetails -> commissionReport)
 * without IBKR.
 *
 * Commission follows the IBKR fixed schedule ($0.005/share, $1.00 minimum)
 * with sub-cent amounts, the way IBKR reports them, so rounding is exercised.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const db = require('../../src/core/db');
const migrations = require('../../src/core/migrations');
const orderManager = require('../../src/orders/order-manager');
const clock = require('../../src/core/clock');

const { SEEDED_ACCOUNT: ACCOUNT } = require('./seeded-account');
const INSTANCE = 'harness-SPY';
const CON_IDS = { SPY: 756733, QQQ: 320227571, IWM: 9579970, TLT: 15547841 };

let dbPath = null;
let nextBrokerId = 1000;
let execSeq = 0;
let t0 = Date.UTC(2026, 8, 1, 16, 39, 0); // 2026-09-01, like the September harness run

function setup() {
  dbPath = path.join(os.tmpdir(), `midas-h6-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2)}.db`);
  db.initDb({ path: dbPath });
  const log = console.log;
  console.log = () => {};
  try { migrations.migrateUp(path.join(__dirname, '../../migrations')); } finally { console.log = log; }
  db.run('UPDATE strategy_instances SET account_id = ? WHERE id = ?', [ACCOUNT, INSTANCE]);

  orderManager.reset();
  orderManager.setGatewayProvider(() => fakeGateway());
  return { dbPath, ACCOUNT, INSTANCE };
}

function teardown() {
  gatewayHooks = {};
  clock.resetToLive();
  try { db.closeDb && db.closeDb(); } catch (e) { /* ignore */ }
  try { db.resetDb && db.resetDb(); } catch (e) { /* ignore */ }
  if (dbPath) {
    for (const f of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
      try { fs.unlinkSync(f); } catch (e) { /* ignore */ }
    }
  }
  dbPath = null;
}

let gatewayHooks = {};

/** Simulate IBKR's answers: { onPlace(group), onCancel(brokerOrderId), assertCanPlace(order) }. */
function setGatewayHooks(hooks) { gatewayHooks = hooks || {}; }

function fakeGateway() {
  return {
    _assertCanPlace(o) { if (gatewayHooks.assertCanPlace) gatewayHooks.assertCanPlace(o); },
    allocateIds(n) { return Array.from({ length: n }, () => nextBrokerId++); },
    placeGroup(group) {
      if (gatewayHooks.onPlace) gatewayHooks.onPlace(group);
      return group.map(o => ({ clientOrderId: o.clientOrderId, brokerOrderId: o.brokerOrderId }));
    },
    cancelOrder(id) { if (gatewayHooks.onCancel) gatewayHooks.onCancel(id); },
    reqGlobalCancel() {}
  };
}

/** IBKR fixed-rate commission in dollars (may have sub-cent digits). */
function ibkrCommission(shares) {
  return Math.max(1.0, shares * 0.005) + shares * 0.000119; // + reg fee-ish sub-cent part
}

/**
 * Submit one MKT order for the instance and return its row.
 */
function submitOrder({ symbol = 'SPY', action, quantity, decisionPriceCents, isEntry = true, instanceId = INSTANCE }) {
  // Same id shape as order-builder (the cycle verifier looks for MIDAS-entry-*)
  const clientOrderId = `MIDAS-${isEntry ? 'entry' : 'exit'}-${t0}-h6${++execSeq}`;
  t0 += 1;
  clock.setTestTime(t0);
  const r = orderManager.submit([{
    clientOrderId,
    symbol,
    conId: CON_IDS[symbol],
    action,
    quantity,
    orderType: 'MKT',
    tif: 'DAY',
    isEntry,
    isExit: !isEntry,
    decisionPriceCents,
    decisionTime: t0
  }], { accountId: ACCOUNT, instanceId });
  if (!r.submitted) throw new Error(`fixture submit failed: ${r.reason} ${r.error || ''}`);
  return db.queryOne('SELECT * FROM orders WHERE client_order_id = ?', [clientOrderId]);
}

/**
 * Deliver an execution and its commission report for an order.
 * @returns {{ execId, commission }} commission in dollars as IBKR sent it
 */
function fill(order, shares, price) {
  const execId = `0000e0d5.${(++execSeq).toString(16)}.01.01`;
  t0 += 1000;
  clock.setTestTime(t0);
  orderManager.handleExecDetails(ACCOUNT, {
    contract: { conId: order.con_id, symbol: order.symbol },
    execution: {
      execId, orderId: order.broker_order_id, shares, price,
      side: order.action === 'BUY' ? 'BOT' : 'SLD', orderRef: order.client_order_id
    }
  });
  const commission = ibkrCommission(shares);
  orderManager.handleCommissionReport(ACCOUNT, { commissionReport: { execId, commission, currency: 'USD' } });
  return { execId, commission };
}

/** One full harness-style cycle: entry order filled (possibly in parts), then exit. */
function cycle({ symbol = 'SPY', direction, qty, entry, exit, entryParts = [qty], exitParts = [qty] }) {
  const entryAction = direction === 'long' ? 'BUY' : 'SELL';
  const exitAction = direction === 'long' ? 'SELL' : 'BUY';
  const e = submitOrder({ symbol, action: entryAction, quantity: qty, decisionPriceCents: Math.round(entry * 100) });
  const fills = [];
  for (const p of entryParts) fills.push(fill(db.queryOne('SELECT * FROM orders WHERE id = ?', [e.id]), p, entry));
  const x = submitOrder({ symbol, action: exitAction, quantity: qty, decisionPriceCents: Math.round(exit * 100), isEntry: false });
  for (const p of exitParts) fills.push(fill(db.queryOne('SELECT * FROM orders WHERE id = ?', [x.id]), p, exit));
  return fills;
}

/** Move the fixture clock (fills are stamped with clock.now()). */
function setTime(ms) { t0 = ms; clock.setTestTime(ms); }
function getTime() { return t0; }

module.exports = { setGatewayHooks, setTime, getTime, setup, teardown, submitOrder, fill, cycle, ibkrCommission, ACCOUNT, INSTANCE, CON_IDS };
