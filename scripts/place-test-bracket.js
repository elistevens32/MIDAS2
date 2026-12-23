#!/usr/bin/env node
'use strict';

/**
 * One bracketed test order through MIDAS's real order path (paper only).
 *
 * Added 2026-12-21 (overnight run) for docs/GATEWAY_CHECKLIST.md step 6.
 *
 * Places ONE bracket for 1 share of SPY through the same code a strategy
 * uses (order builder -> order manager -> order gateway -> IBKR):
 *   parent  BUY 1 LMT at 90% of the price you give   (rests, does not fill)
 *   stop    SELL 1 STP below the parent               (held until the parent fills)
 *   target  SELL 1 LMT above the parent               (transmits the group)
 * It waits until IBKR acknowledges all three, cancels them, waits until all
 * three are cancelled, and exits. Nothing should fill.
 *
 * USAGE (on the machine running IB Gateway PAPER on port 4002):
 *   node scripts/place-test-bracket.js --price 590.25            # dry run: prints the plan, connects to nothing
 *   MIDAS_NO_TRADE=false node scripts/place-test-bracket.js --price 590.25 --send
 *
 * --price is roughly where SPY trades now (dollars). The parent sits 10%
 * below it so it cannot fill.
 *
 * SAFETY: refuses unless MIDAS_NO_TRADE=false is set for this command, the
 * account passes the paper-only guard (DU id, port 4002/7497, type paper),
 * and IBKR's managedAccounts on this connection lists only paper accounts.
 * Uses client id 205 (probe band), so it can run next to MIDAS.
 *
 * EXIT CODES: 0 pass, 1 refused/setup error, 2 IBKR did not acknowledge,
 *             3 cancel not confirmed, 4 something filled (check the account)
 */

const path = require('path');

const SPY_CON_ID = 756733;
const CLIENT_ID = 205;
const ACK_STATUSES = new Set(['submitted', 'pending_submit', 'acknowledged', 'working', 'presubmitted']);

function parseArgs(argv) {
  const out = { send: false, price: null, account: null, timeoutMs: 20000 };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--send') out.send = true;
    else if (argv[i] === '--price') out.price = Number(argv[++i]);
    else if (argv[i] === '--account') out.account = argv[++i];
    else if (argv[i] === '--instance') out.instance = argv[++i];
    else if (argv[i] === '--timeout-ms') out.timeoutMs = Number(argv[++i]);
  }
  return out;
}

function planBracket(priceDollars) {
  const orderBuilder = require('../src/orders/order-builder');
  const parentCents = Math.round(priceDollars * 100 * 0.90);
  orderBuilder.configure({ entryOrderType: 'LMT' });
  const orders = orderBuilder.build(
    { symbol: 'SPY', conId: SPY_CON_ID, lastPriceCents: parentCents,
      params: { stopOffsetPercent: 0.02, targetOffsetPercent: 0.02 } },
    { action: 'BUY', quantity: 1, isEntry: true },
    { normalizedTarget: 1 }
  );
  orderBuilder.configure({ entryOrderType: 'MKT' });
  return orders;
}

function describe(o) {
  const px = o.limitPriceCents ?? o.stopPriceCents ?? o.auxPriceCents;
  return `${o.action} ${o.quantity} ${o.symbol} ${o.orderType}${px != null ? ' @ ' + (px / 100).toFixed(2) : ''} (${o.clientOrderId})`;
}

function pickAccount(db, paperGuard, requested) {
  const rows = requested
    ? db.query('SELECT * FROM accounts WHERE id = ?', [requested])
    : db.query("SELECT * FROM accounts WHERE type = 'paper' AND enabled = 1").filter(a => paperGuard.isPaperAccountId(a.id));
  if (rows.length !== 1) {
    throw new Error(requested ? 'account not found in the accounts table' :
      `expected one enabled paper (DU) account, found ${rows.length}; pass --account`);
  }
  return rows[0];
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function waitFor(pred, timeoutMs, pollMs = 250) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (pred()) return true;
    await sleep(pollMs);
  }
  return pred();
}

/**
 * Run the test. `connectApi(account)` returns a connected-or-connecting
 * IBApi-like client (real IBApi from the CLI, the mock in tests).
 */
async function run({ priceDollars, accountId, connectApi, timeoutMs = 20000, log = console.log, instanceId = null }) {
  const db = require('../src/core/db');
  const paperGuard = require('../src/broker/paper-guard');
  const accountRegistry = require('../src/core/account-registry');
  const { dispatcher } = require('../src/broker/event-dispatcher');
  const orderGateway = require('../src/broker/order-gateway');
  const orderManager = require('../src/orders/order-manager');

  if (String(process.env.MIDAS_NO_TRADE).toLowerCase() !== 'false') {
    return { code: 1, error: 'MIDAS_NO_TRADE is not false; set MIDAS_NO_TRADE=false for this one command' };
  }

  const row = pickAccount(db, paperGuard, accountId);
  const account = { id: row.id, type: row.type, gatewayHost: row.gateway_host, gatewayPort: row.gateway_port };
  const check = paperGuard.checkAccount(account);
  if (!check.ok) return { code: 1, error: `paper-only guard: ${check.reasons.join('; ')}` };
  accountRegistry.invalidateCache();

  // Orders reference strategy_instances (FK) and the instance must belong to
  // this account (routing check, Hookup H2.6). Default: harness-SPY (canonical
  // name since migration 337) if it is on this account, else any instance on
  // this account; --instance picks another.
  if (!instanceId) {
    const inst = db.queryOne(
      "SELECT id FROM strategy_instances WHERE account_id = ? AND id = 'harness-SPY'", [row.id]
    ) || db.queryOne('SELECT id FROM strategy_instances WHERE account_id = ? ORDER BY enabled DESC, id LIMIT 1', [row.id]);
    if (!inst) return { code: 1, error: `no strategy instance on account ${row.id} to attach the test orders to; pass --instance` };
    instanceId = inst.id;
  } else {
    const inst = db.queryOne('SELECT id, account_id FROM strategy_instances WHERE id = ?', [instanceId]);
    if (!inst) return { code: 1, error: `strategy instance not found: ${instanceId} (run migrations, or pass --instance)` };
    if (inst.account_id !== row.id) {
      return { code: 1, error: `strategy instance ${instanceId} belongs to account ${inst.account_id}, not ${row.id}` };
    }
  }
  log(`Account ${row.id}, instance ${instanceId}`);

  const masked = paperGuard.maskAccountId(account.id);
  log(`Account ${masked} on ${account.gatewayHost}:${account.gatewayPort}`);

  const api = connectApi(account);
  // What IBKR itself says about each order id (not MIDAS's own rows).
  const { EventName } = require('@stoqey/ib');
  const ibStatus = new Map();
  api.on(EventName.orderStatus, (orderId, status) => ibStatus.set(Number(orderId), String(status)));
  dispatcher.registerIBKRListeners(account.id, api);
  const gw = orderGateway.getGateway(account.id, { getApi: () => api });
  orderManager.wireAccount(account.id);
  if (typeof api.connect === 'function' && !api.connected) api.connect();

  const ready = await waitFor(() => { gw.refresh && gw.refresh(); return gw.readiness().ready; }, 15000, 1000);
  if (!ready) {
    return { code: 1, error: `order path not ready: ${gw.readiness().reason}`, api };
  }
  log('Order path ready: IBKR confirmed a paper-only account and sent an order id.');

  const orders = planBracket(priceDollars);
  orders.forEach(o => log(`  sending ${describe(o)}`));
  const result = orderManager.submit(orders, { accountId: account.id, instanceId });
  if (!result.submitted) {
    return { code: 2, error: `not sent: ${result.reason}${result.error ? ' (' + result.error + ')' : ''}`, api };
  }

  const ids = orders.map(o => o.clientOrderId);
  const rows = () => db.query(
    `SELECT client_order_id, broker_order_id, status, filled_quantity FROM orders WHERE client_order_id IN (${ids.map(() => '?').join(',')})`, ids);
  const acked = await waitFor(() => {
    const r = rows();
    return r.length === 3 && r.every(o => o.broker_order_id != null &&
      ACK_STATUSES.has(String(ibStatus.get(Number(o.broker_order_id)) || '').toLowerCase()));
  }, timeoutMs);
  rows().forEach(o => log(`  ${o.client_order_id}: IBKR id ${o.broker_order_id}, IBKR status ${ibStatus.get(Number(o.broker_order_id)) || 'none received'}`));
  const filledEarly = rows().some(o => (o.filled_quantity || 0) > 0);

  log('Cancelling the test bracket...');
  orderManager.cancelAllWorking(account.id, 'test_bracket_done');
  const isDone = (o) => ['cancelled', 'apicancelled', 'filled', 'inactive'].includes(String(ibStatus.get(Number(o.broker_order_id)) || '').toLowerCase());
  const cancelled = await waitFor(() => rows().every(isDone), timeoutMs);
  rows().forEach(o => log(`  ${o.client_order_id}: IBKR status ${ibStatus.get(Number(o.broker_order_id)) || 'none received'}, MIDAS status ${o.status}`));

  const filled = filledEarly || rows().some(o => (o.filled_quantity || 0) > 0);
  if (filled) return { code: 4, error: 'an order filled; check the paper account and flatten SPY by hand', api };
  if (!acked) return { code: 2, error: 'IBKR did not acknowledge all three orders in time', api };
  if (!cancelled) return { code: 3, error: 'cancel not confirmed for all three orders; check open orders in Gateway/TWS', api };
  return { code: 0, api };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!Number.isFinite(args.price) || args.price <= 0) {
    console.error('Usage: node scripts/place-test-bracket.js --price <SPY price in dollars> [--send] [--account <id>]');
    process.exit(1);
  }

  if (!args.send) {
    console.log('DRY RUN (add --send to place it). Planned bracket:');
    planBracket(args.price).forEach(o => console.log(`  ${describe(o)}  transmit=${o.transmit}`));
    console.log('Only the last order transmits; IBKR releases the whole group then.');
    process.exit(0);
  }

  require('dotenv').config();
  const db = require('../src/core/db');
  db.initDb({ path: process.env.MIDAS_DB_PATH || path.join(__dirname, '..', 'data', 'midas.db') });

  const { IBApi } = require('@stoqey/ib');
  let api;
  const res = await run({
    priceDollars: args.price,
    accountId: args.account,
    instanceId: args.instance || null,
    timeoutMs: args.timeoutMs,
    connectApi: (account) => {
      api = new IBApi({ host: account.gatewayHost || '127.0.0.1', port: account.gatewayPort, clientId: CLIENT_ID });
      return api;
    }
  });

  try { api && api.disconnect(); } catch (_) { /* closing anyway */ }
  console.log(res.code === 0 ? '\nPASS: bracket accepted by IBKR and cancelled; nothing filled.' : `\nFAIL (${res.code}): ${res.error}`);
  process.exit(res.code);
}

if (require.main === module) {
  main().catch(err => { console.error(`FAIL: ${err.message}`); process.exit(1); });
}

module.exports = { run, planBracket, parseArgs };
