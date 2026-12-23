#!/usr/bin/env node
'use strict';
/**
 * Paper round trips through MIDAS's real order path (paper only).
 *
 * Added 2026-12-23 for the first paper trades. Same setup as
 * scripts/place-test-bracket.js (order builder -> order manager -> order
 * gateway -> IBKR, fills booked by the fill handler into data/midas.db),
 * but the orders FILL:
 *   long     BUY 1 MKT, then SELL 1 MKT
 *   bracket  BUY 1 LMT (marketable, with stop and target), then cancel the
 *            legs and SELL 1 MKT
 *   short    SELL 1 MKT, then BUY 1 MKT
 * Every test must end flat. Uses client id 206 so it runs next to MIDAS.
 *
 * USAGE (IB Gateway PAPER on port 4002, regular trading hours):
 *   MIDAS_NO_TRADE=false node scripts/paper-round-trip.js --price 728.20 --test long
 *   ... --test bracket | --test short | --test all
 * --price is the current SPY price in dollars (delayed is fine): it is the
 * decision price, and the bracket's limit is placed 0.3% through it.
 *
 * EXIT CODES: 0 pass, 1 refused/setup error, 2 a step failed (check the log;
 *             the script tries to leave the account flat either way)
 */
const path = require('path');

const SPY_CON_ID = 756733;
const CLIENT_ID = 206;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function waitFor(pred, timeoutMs, pollMs = 250) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await pred()) return true;
    await sleep(pollMs);
  }
  return pred();
}

function parseArgs(argv) {
  const out = { price: null, test: 'long', instance: 'harness-SPY', timeoutMs: 30000 };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--price') out.price = Number(argv[++i]);
    else if (argv[i] === '--test') out.test = argv[++i];
    else if (argv[i] === '--instance') out.instance = argv[++i];
    else if (argv[i] === '--timeout-ms') out.timeoutMs = Number(argv[++i]);
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!(args.price > 0)) { console.error('Usage: --price <SPY dollars> [--test long|bracket|short|all]'); process.exit(1); }
  if (String(process.env.MIDAS_NO_TRADE).toLowerCase() !== 'false') {
    console.error('Refused: set MIDAS_NO_TRADE=false for this one command'); process.exit(1);
  }

  require('dotenv').config();
  const db = require('../src/core/db');
  db.initDb({ path: process.env.MIDAS_DB_PATH || path.join(__dirname, '..', 'data', 'midas.db') });
  const paperGuard = require('../src/broker/paper-guard');
  const { dispatcher } = require('../src/broker/event-dispatcher');
  const orderGateway = require('../src/broker/order-gateway');
  const orderManager = require('../src/orders/order-manager');
  const orderBuilder = require('../src/orders/order-builder');
  const { IBApi, EventName } = require('@stoqey/ib');

  const inst = db.queryOne('SELECT id, account_id FROM strategy_instances WHERE id = ?', [args.instance]);
  if (!inst) { console.error(`instance ${args.instance} not found`); process.exit(1); }
  const row = db.queryOne('SELECT * FROM accounts WHERE id = ?', [inst.account_id]);
  const account = { id: row.id, type: row.type, gatewayHost: row.gateway_host, gatewayPort: row.gateway_port };
  const check = paperGuard.checkAccount(account);
  if (!check.ok) { console.error(`paper-only guard: ${check.reasons.join('; ')}`); process.exit(1); }

  const api = new IBApi({ host: account.gatewayHost || '127.0.0.1', port: account.gatewayPort, clientId: CLIENT_ID });
  const ib = new Map();          // IBKR order id -> {status, filled, avgFillPrice}
  const execs = [];              // {orderId, execId, side, shares, price}
  const commissions = new Map(); // execId -> {commission, realizedPNL}
  let ibkrPositions = null;
  api.on(EventName.orderStatus, (orderId, status, filled, remaining, avgFillPrice) =>
    ib.set(Number(orderId), { status: String(status), filled: Number(filled), avgFillPrice: Number(avgFillPrice) }));
  api.on(EventName.execDetails, (reqId, contract, e) =>
    execs.push({ orderId: e.orderId, execId: e.execId, side: e.side, shares: e.shares, price: e.price }));
  api.on(EventName.commissionReport, (r) => commissions.set(r.execId, { commission: r.commission, realizedPNL: r.realizedPNL }));
  dispatcher.registerIBKRListeners(account.id, api);
  const gw = orderGateway.getGateway(account.id, { getApi: () => api });
  orderManager.wireAccount(account.id);
  api.connect();

  const ready = await waitFor(() => { gw.refresh && gw.refresh(); return gw.readiness().ready; }, 15000, 1000);
  if (!ready) { console.error(`order path not ready: ${gw.readiness().reason}`); process.exit(1); }
  console.log(`Order path ready on ${paperGuard.maskAccountId(account.id)} (instance ${inst.id}).`);

  const priceCents = Math.round(args.price * 100);
  const ibOf = (clientOrderId) => {
    const o = db.queryOne('SELECT broker_order_id FROM orders WHERE client_order_id = ?', [clientOrderId]);
    return o && o.broker_order_id != null ? (ib.get(Number(o.broker_order_id)) || {}) : {};
  };

  async function ibkrSpyPosition() {
    ibkrPositions = new Map();
    const done = new Promise(res => {
      const onPos = (acct, contract, pos) => { if (acct === account.id) ibkrPositions.set(contract.conId, Number(pos)); };
      const onEnd = () => { api.off(EventName.position, onPos); api.off(EventName.positionEnd, onEnd); res(); };
      api.on(EventName.position, onPos); api.on(EventName.positionEnd, onEnd);
    });
    api.reqPositions();
    await Promise.race([done, sleep(5000)]);
    try { api.cancelPositions(); } catch (_) { /* fine */ }
    return ibkrPositions.get(SPY_CON_ID) || 0;
  }

  function single(action, isExit) {
    orderBuilder.configure({ entryOrderType: 'MKT' });
    const [o] = orderBuilder.build({ symbol: 'SPY', conId: SPY_CON_ID, lastPriceCents: priceCents, params: {} },
      { action, quantity: 1, isEntry: false }, { normalizedTarget: action === 'BUY' ? 1 : -1 });
    o.isExit = isExit;
    return o;
  }

  async function sendAndFill(orders, label) {
    const r = orderManager.submit(orders, { accountId: account.id, instanceId: inst.id });
    if (!r.submitted) throw new Error(`${label}: not sent (${r.reason}${r.error ? ', ' + r.error : ''})`);
    const first = orders[0].clientOrderId;
    const ok = await waitFor(() => ibOf(first).status === 'Filled', args.timeoutMs);
    const s = ibOf(first);
    console.log(`  ${label}: ${orders[0].action} ${orders[0].quantity} SPY ${orders[0].orderType}` +
      `${orders[0].limitPriceCents ? ' @' + (orders[0].limitPriceCents / 100).toFixed(2) : ''} -> IBKR ${s.status || 'no status'}` +
      `${s.avgFillPrice ? ' at ' + s.avgFillPrice.toFixed(2) : ''}`);
    if (!ok) throw new Error(`${label}: not filled within ${args.timeoutMs} ms`);
    await sleep(2500); // let the commission report and the fill booking land
    return s;
  }

  async function flatten() {
    orderManager.cancelAllWorking(account.id, 'paper_round_trip_cleanup', { instanceId: inst.id });
    await sleep(2000);
    const q = await ibkrSpyPosition();
    if (q !== 0) {
      console.log(`  cleanup: IBKR shows SPY ${q}; closing it`);
      await sendAndFill([single(q > 0 ? 'SELL' : 'BUY', true)].map(o => ({ ...o, quantity: Math.abs(q) })), 'cleanup');
    }
  }

  const tests = args.test === 'all' ? ['long', 'bracket', 'short'] : [args.test];
  let failed = false;
  const startPos = await ibkrSpyPosition();
  console.log(`IBKR SPY position before: ${startPos}`);
  if (startPos !== 0) { console.error('Refused: SPY is not flat at IBKR before the test'); process.exit(1); }

  for (const t of tests) {
    console.log(`\n== ${t} ==`);
    try {
      if (t === 'long') {
        await sendAndFill([single('BUY', false)], 'open long');
        console.log(`  IBKR SPY position: ${await ibkrSpyPosition()}`);
        await sendAndFill([single('SELL', true)], 'close long');
      } else if (t === 'short') {
        await sendAndFill([single('SELL', false)], 'open short');
        console.log(`  IBKR SPY position: ${await ibkrSpyPosition()}`);
        await sendAndFill([single('BUY', true)], 'close short');
      } else if (t === 'bracket') {
        const limit = Math.round(priceCents * 1.003);
        orderBuilder.configure({ entryOrderType: 'LMT' });
        const orders = orderBuilder.build({ symbol: 'SPY', conId: SPY_CON_ID, lastPriceCents: limit,
          params: { stopOffsetPercent: 0.01, targetOffsetPercent: 0.01 } },
          { action: 'BUY', quantity: 1, isEntry: true }, { normalizedTarget: 1 });
        orderBuilder.configure({ entryOrderType: 'MKT' });
        await sendAndFill(orders, 'bracket entry');
        for (const leg of orders.slice(1)) {
          const s = ibOf(leg.clientOrderId);
          console.log(`  ${leg.clientOrderId.split('-')[1]} leg ${leg.orderType} ${((leg.stopPriceCents || leg.limitPriceCents) / 100).toFixed(2)}` +
            ` ${leg.tif}: IBKR ${s.status || 'no status'}`);
          if (!['Submitted', 'PreSubmitted'].includes(s.status)) throw new Error(`bracket: ${leg.clientOrderId} is not working at IBKR`);
        }
        const tw = db.query("SELECT type, params FROM tripwires WHERE account_id = ? AND fired_at IS NULL AND disarmed_at IS NULL", [account.id]);
        console.log(`  armed tripwires in the DB: ${tw.length ? tw.map(x => x.type).join(', ') : 'none (armed by the running MIDAS only)'}`);
        console.log(`  IBKR SPY position: ${await ibkrSpyPosition()}`);
        orderManager.cancelAllWorking(account.id, 'paper_round_trip_bracket_close', { instanceId: inst.id });
        await waitFor(() => orders.slice(1).every(l => /Cancelled/.test(ibOf(l.clientOrderId).status || '')), args.timeoutMs);
        orders.slice(1).forEach(l => console.log(`  ${l.clientOrderId.split('-')[1]} leg after cancel: IBKR ${ibOf(l.clientOrderId).status}`));
        await sendAndFill([single('SELL', true)], 'close bracket position');
      }
      const end = await ibkrSpyPosition();
      console.log(`  IBKR SPY position after: ${end}`);
      if (end !== 0) throw new Error(`${t}: not flat afterwards`);
    } catch (err) {
      failed = true;
      console.error(`  FAIL: ${err.message}`);
      await flatten();
    }
  }

  console.log('\n== executions (IBKR) ==');
  for (const e of execs) {
    const c = commissions.get(e.execId) || {};
    const pnl = c.realizedPNL != null && Math.abs(c.realizedPNL) < 1e9 ? c.realizedPNL.toFixed(2) : '-';
    console.log(`  order ${e.orderId} ${e.side} ${e.shares} @ ${e.price}  commission ${c.commission != null ? c.commission.toFixed(2) : '?'}  realized ${pnl}`);
  }
  const finalPos = await ibkrSpyPosition();
  console.log(`\nIBKR SPY position at the end: ${finalPos}`);
  try { api.disconnect(); } catch (_) { /* closing anyway */ }
  const pass = !failed && finalPos === 0;
  console.log(pass ? 'PASS' : 'FAIL');
  process.exit(pass ? 0 : 2);
}

main().catch(err => { console.error(`FAIL: ${err.message}`); process.exit(1); });
