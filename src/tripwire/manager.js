'use strict';

/**
 * Tripwire manager - Hookup Plan V2, H3.1 / H3.2
 *
 * Keeps src/tripwire/registry in step with MIDAS's positions and runs
 * src/tripwire/watcher on every bar.
 *
 * sync(accountId): for every open MIDAS position
 *   - no armed tripwires     -> arm stop and target (from the working
 *                              protective orders) and elapsed time
 *                              (registry.armDefaultsForPosition)
 *   - stop quantity differs  -> registry.adjustStopQuantity (partial fills,
 *                              the one permitted mutation)
 *   - protective order gone  -> disarm and re-arm from what is working now
 *   and for every armed tripwire whose position is flat: disarm (a stop or
 *   target whose broker order filled is recorded as fired first).
 *   sync is driven by execDetails (next tick, after the order manager has
 *   applied the fill) and before each bar evaluation, so a missed event
 *   heals itself.
 *
 * onBar(): sync, then watcher.evaluate(). Elapsed time is MIDAS-enforced.
 *   Stop and target are broker-enforced (bracket legs at IBKR); MIDAS fires
 *   them only as a backup when the price has crossed AND the broker order is
 *   no longer working (cancelled, rejected, missing), so a live broker leg
 *   and MIDAS never both exit.
 *
 * A fired tripwire submits a market exit for the whole position through the
 * order manager (isExit). If the order manager cannot send it yet (an order
 * in flight, protective legs being cancelled first) it is retried on the
 * next bar until the position is flat.
 * With H2.2 (hookup/h1-h2 3a54f74) submit() queues through orders/pacer:
 * isExit groups get exit priority, and a queued exit returns
 * {submitted: true, queued: true} with its rows saved as 'pending', so the
 * retry on the next bar sees order_in_flight and never sends a second exit.
 * Re-run test/phase-h3/tripwires.test.js after the H2 merge.
 *
 * Switch: hookup.h3_tripwires in config/system.yaml.
 */

const db = require('../core/db');
const clock = require('../core/clock');
const hookup = require('../core/hookup');
const registry = require('./registry');
const watcher = require('./watcher');

const WORKING = ['pending', 'submitted', 'presubmitted', 'chasing', 'unknown'];
const SYNC_MIN_INTERVAL_MS = 1000;

let orderManager = null;
let initialized = false;
const pendingExits = new Map(); // positionId -> { tripwireId, type, reason, attempts, lastResult, firstAt }
const lastSyncAt = new Map();   // accountId -> ms

function getOrderManager() {
  if (!orderManager) orderManager = require('../orders/order-manager');
  return orderManager;
}

function enabled() {
  return hookup.isEnabled('h3_tripwires');
}

function init(options = {}) {
  if (options.orderManager) orderManager = options.orderManager;
  if (!registry.isTypeRegistered('stop')) registry.init();
  watcher.reset();
  watcher.init();
  watcher.registerEvaluator('stop', evaluateStopBackup);
  watcher.registerEvaluator('target', evaluateTargetBackup);
  watcher.setFireCallback(onFire);
  initialized = true;
}

function ensureInit() {
  if (!initialized) init();
}

// ─── Lookups ──────────────────────────────────────────────────────────────

function openPositions(accountId) {
  const where = ['quantity != 0'];
  const params = [];
  if (accountId) { where.push('account_id = ?'); params.push(accountId); }
  return db.query(`SELECT * FROM positions WHERE ${where.join(' AND ')}`, params);
}

function getOrder(clientOrderId) {
  if (!clientOrderId) return null;
  return db.queryOne('SELECT * FROM orders WHERE client_order_id = ?', [clientOrderId]);
}

function isLive(clientOrderId) {
  const o = getOrder(clientOrderId);
  return !!(o && WORKING.includes(o.status));
}

/**
 * Working protective orders (bracket legs) for a position.
 */
function protectiveOrders(pos) {
  const rows = db.query(`
    SELECT * FROM orders
    WHERE account_id = ? AND instance_id = ? AND con_id = ? AND is_protective = 1
      AND status IN (${WORKING.map(() => '?').join(',')})
    ORDER BY created_at DESC
  `, [pos.account_id, pos.instance_id, pos.con_id, ...WORKING]);
  const closing = pos.quantity > 0 ? 'SELL' : 'BUY';
  const legs = rows.filter(o => o.action === closing);
  const stop = legs.find(o => o.bracket_role === 'stop' || o.order_type === 'STP');
  const target = legs.find(o => o !== stop && (o.bracket_role === 'target' || o.order_type === 'LMT'));
  return { stop, target };
}

// ─── Sync ─────────────────────────────────────────────────────────────────

function armForPosition(pos) {
  const { stop, target } = protectiveOrders(pos);
  const qty = Math.abs(pos.quantity);
  const legs = [];
  if (stop && stop.stop_price_cents > 0) {
    legs.push({ tripwireType: 'stop', stopPriceCents: stop.stop_price_cents, quantity: qty, clientOrderId: stop.client_order_id });
  }
  if (target && target.limit_price_cents > 0) {
    legs.push({ tripwireType: 'target', limitPriceCents: target.limit_price_cents, quantity: qty, clientOrderId: target.client_order_id });
  }
  const armed = registry.armDefaultsForPosition({
    id: String(pos.id),
    instanceId: pos.instance_id,
    symbol: pos.symbol,
    conId: pos.con_id
  }, legs);
  if (!stop) {
    logEvent('tripwire_position_without_stop', {
      accountId: pos.account_id, instanceId: pos.instance_id, symbol: pos.symbol, positionId: pos.id, quantity: pos.quantity
    });
  }
  return armed;
}

/**
 * Bring the registry in line with the positions.
 *
 * @param {string} [accountId] - one account, or all
 * @returns {Object} { armed, adjusted, rearmed, disarmed }
 */
function sync(accountId) {
  ensureInit();
  const out = { armed: 0, adjusted: 0, rearmed: 0, disarmed: 0 };
  const open = openPositions(accountId);
  const openIds = new Set(open.map(p => String(p.id)));

  for (const pos of open) {
    const positionId = String(pos.id);
    if (pendingExits.has(positionId)) continue; // being closed by a tripwire
    const active = registry.getActiveForPosition(positionId);
    if (active.length === 0) {
      out.armed += armForPosition(pos).length;
      continue;
    }
    const qty = Math.abs(pos.quantity);
    const closing = pos.quantity > 0 ? 'SELL' : 'BUY';
    const { stop: liveStop } = protectiveOrders(pos);
    const stopTw = active.find(t => t.type === 'stop');
    // A broker tripwire whose order closes the other side: the position flipped.
    const flipped = active.some(t => {
      if (t.enforcedBy !== 'broker') return false;
      const o = getOrder(t.brokerOrderId);
      return o && o.action !== closing;
    });
    // A different working stop than the one armed: the leg was replaced.
    const replaced = liveStop && (!stopTw || stopTw.brokerOrderId !== liveStop.client_order_id);
    if (flipped || replaced) {
      registry.disarmForPosition(positionId);
      armForPosition(pos);
      out.rearmed++;
      continue;
    }
    // A broker leg whose price IBKR confirmed a change to (H2.8
    // modifyWorkingOrder: same order, new price in orders.*): tripwires are
    // immutable, so that one tripwire is disarmed and armed again at the new
    // price. The other tripwires (elapsed time) keep their clock.
    const { target: liveTarget } = protectiveOrders(pos);
    for (const [t, leg, field, param] of [
      [stopTw, liveStop, 'stop_price_cents', 'stopPriceCents'],
      [active.find(x => x.type === 'target'), liveTarget, 'limit_price_cents', 'targetPriceCents']
    ]) {
      if (!t || !leg || t.brokerOrderId !== leg.client_order_id) continue;
      if (!(leg[field] > 0) || t.params[param] === leg[field]) continue;
      registry.disarm(t.id);
      registry.arm({
        positionId, instanceId: pos.instance_id, symbol: pos.symbol, conId: pos.con_id,
        type: t.type, enforcedBy: 'broker', brokerOrderId: leg.client_order_id,
        params: { [param]: leg[field], quantity: qty }
      });
      logEvent('tripwire_price_moved', { positionId, type: t.type, from: t.params[param], to: leg[field], brokerOrderId: leg.client_order_id });
      out.repriced = (out.repriced || 0) + 1;
    }
    // A leg that is merely no longer working (cancelled before an exit,
    // rejected) stays armed: its backup evaluator now watches the price.
    for (const t of registry.getActiveForPosition(positionId)) {
      if (t.type === 'stop' && t.params.quantity !== qty) {
        registry.adjustStopQuantity(t.id, qty);
        out.adjusted++;
      }
    }
  }

  // Armed tripwires whose position is flat
  for (const t of registry.getAllActive()) {
    if (openIds.has(String(t.positionId))) continue;
    const pos = db.queryOne('SELECT account_id, quantity FROM positions WHERE id = ?', [t.positionId]);
    if (accountId && pos && pos.account_id !== accountId) continue;
    if (t.enforcedBy === 'broker') {
      const o = getOrder(t.brokerOrderId);
      if (o && o.status === 'filled') registry.fire(t.id, `broker ${t.type} order filled`);
    }
    registry.disarm(t.id);
    out.disarmed++;
  }
  for (const positionId of [...pendingExits.keys()]) {
    if (!openIds.has(positionId)) pendingExits.delete(positionId);
  }
  return out;
}

// ─── Evaluation ───────────────────────────────────────────────────────────

function positionOf(tripwire) {
  return db.queryOne('SELECT * FROM positions WHERE id = ?', [tripwire.positionId]);
}

function priceRange(context) {
  const lo = context.lowCents ?? context.priceCents;
  const hi = context.highCents ?? context.priceCents;
  return { lo, hi };
}

/**
 * Backup for a broker-enforced stop: fires only when the stop price was
 * crossed on this symbol's bar and the broker stop is no longer working.
 */
function evaluateStopBackup(tripwire, context) {
  if (context.symbol !== tripwire.symbol || !Number.isFinite(context.priceCents)) return { shouldFire: false };
  const pos = positionOf(tripwire);
  if (!pos || pos.quantity === 0) return { shouldFire: false };
  const stopPx = tripwire.params.stopPriceCents;
  const { lo, hi } = priceRange(context);
  const crossed = pos.quantity > 0 ? lo <= stopPx : hi >= stopPx;
  if (!crossed) return { shouldFire: false };
  if (isLive(tripwire.brokerOrderId)) return { shouldFire: false }; // IBKR handles it
  return {
    shouldFire: true,
    reason: `stop ${(stopPx / 100).toFixed(2)} crossed (bar ${(lo / 100).toFixed(2)}-${(hi / 100).toFixed(2)}) and the broker stop is not working`
  };
}

/**
 * Backup for a broker-enforced target, same conditions.
 */
function evaluateTargetBackup(tripwire, context) {
  if (context.symbol !== tripwire.symbol || !Number.isFinite(context.priceCents)) return { shouldFire: false };
  const pos = positionOf(tripwire);
  if (!pos || pos.quantity === 0) return { shouldFire: false };
  const px = tripwire.params.targetPriceCents;
  const { lo, hi } = priceRange(context);
  const reached = pos.quantity > 0 ? hi >= px : lo <= px;
  if (!reached) return { shouldFire: false };
  if (isLive(tripwire.brokerOrderId)) return { shouldFire: false };
  return {
    shouldFire: true,
    reason: `target ${(px / 100).toFixed(2)} reached and the broker target is not working`
  };
}

function onFire(tripwire, reason) {
  const positionId = String(tripwire.positionId);
  logEvent('tripwire_fired', { tripwireId: tripwire.id, type: tripwire.type, positionId, instanceId: tripwire.instanceId, symbol: tripwire.symbol, reason });
  console.warn(`[Tripwire] ${tripwire.type} fired for ${tripwire.instanceId} ${tripwire.symbol}: ${reason}`);
  if (!pendingExits.has(positionId)) {
    pendingExits.set(positionId, { tripwireId: tripwire.id, type: tripwire.type, reason, attempts: 0, lastResult: null, firstAt: clock.now() });
  }
  // The other tripwires of this position are no longer needed.
  registry.disarmForPosition(positionId);
  trySubmitExit(positionId);
}

/**
 * Send (or retry) the market exit for a position with a fired tripwire.
 */
function trySubmitExit(positionId) {
  const pending = pendingExits.get(positionId);
  if (!pending) return null;
  const pos = db.queryOne('SELECT * FROM positions WHERE id = ?', [positionId]);
  if (!pos || pos.quantity === 0) {
    pendingExits.delete(positionId);
    return { done: true };
  }
  const orderBuilder = require('../orders/order-builder');
  const exit = {
    clientOrderId: orderBuilder.generateClientOrderId('trip'),
    symbol: pos.symbol,
    conId: pos.con_id,
    action: pos.quantity > 0 ? 'SELL' : 'BUY',
    quantity: Math.abs(pos.quantity),
    orderType: 'MKT',
    tif: 'DAY',
    isExit: true,
    decisionPriceCents: pos.avg_entry_cents,
    decisionTime: clock.now()
  };
  let result;
  try {
    result = getOrderManager().submit([exit], { accountId: pos.account_id, instanceId: pos.instance_id });
  } catch (err) {
    result = { submitted: false, reason: 'error', error: err.message };
  }
  pending.attempts++;
  const changed = !pending.lastResult || pending.lastResult.reason !== result.reason || result.submitted;
  pending.lastResult = { submitted: !!result.submitted, reason: result.reason || null, clientOrderId: result.submitted ? exit.clientOrderId : null, at: clock.now() };
  if (changed) {
    logEvent('tripwire_exit', { positionId, instanceId: pos.instance_id, symbol: pos.symbol, attempt: pending.attempts, ...pending.lastResult, error: result.error || null });
  }
  return result;
}

/**
 * Called for every bar (session runner), before the strategy pipeline.
 *
 * @param {Object} bar - { accountId, symbol, conId, close, high, low, barTimestamp }
 * @returns {Object|null} watcher result, or null when switched off
 */
function onBar(bar) {
  if (!enabled()) return null;
  ensureInit();
  const now = clock.now();
  const last = lastSyncAt.get(bar.accountId) || 0;
  if (now - last >= SYNC_MIN_INTERVAL_MS) {
    sync(bar.accountId);
    lastSyncAt.set(bar.accountId, now);
  }
  // Retry exits that could not be sent yet
  for (const positionId of [...pendingExits.keys()]) trySubmitExit(positionId);

  const cents = v => (v === undefined || v === null || !Number.isFinite(Number(v)) ? undefined : Math.round(Number(v) * 100));
  return watcher.evaluate({
    accountId: bar.accountId,
    symbol: bar.symbol,
    conId: bar.conId,
    priceCents: cents(bar.close),
    highCents: cents(bar.high),
    lowCents: cents(bar.low),
    barTimestamp: bar.barTimestamp
  });
}

/**
 * Called for every execDetails (session runner). Syncs on the next tick,
 * after the order manager has applied the fill.
 */
function onExecution(accountId) {
  if (!enabled()) return;
  setImmediate(() => {
    try {
      sync(accountId);
      lastSyncAt.set(accountId, clock.now());
    } catch (err) {
      console.error(`[Tripwire] sync after execution failed: ${err.message}`);
    }
  });
}

function getStatus() {
  return {
    enabled: enabled(),
    initialized,
    active: initialized ? registry.getAllActive().length : 0,
    pendingExits: [...pendingExits.entries()].map(([positionId, p]) => ({ positionId, ...p })),
    watcher: initialized ? watcher.getStatus() : null
  };
}

function logEvent(type, detail) {
  try {
    db.run('INSERT INTO events (type, source, detail, created_at) VALUES (?, ?, ?, ?)',
      [type, 'tripwire', JSON.stringify(detail), clock.now()]);
  } catch (err) { /* events table missing (old test DB) */ }
}

function reset() {
  initialized = false;
  orderManager = null;
  pendingExits.clear();
  lastSyncAt.clear();
  watcher.reset();
  registry.reset();
}

module.exports = {
  init,
  sync,
  onBar,
  onExecution,
  trySubmitExit,
  getStatus,
  reset,
  evaluateStopBackup,
  evaluateTargetBackup
};
