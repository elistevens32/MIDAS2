'use strict';

/**
 * Order Manager — pipeline stage 7 and the owner of order state.
 *
 * Responsibilities:
 *   - submit(): journal, persist and send orders (single or bracket) through
 *     the account's OrderGateway (the adapter boundary, where MIDAS_NO_TRADE
 *     and the paper-only guard are enforced).
 *   - Map IBKR events back to MIDAS orders. IBKR keys orderStatus/openOrder/
 *     execDetails/error on its numeric orderId; we store it in
 *     orders.broker_order_id and also send our client order id as orderRef.
 *   - Apply executions to positions (positions/tracker) and record fills,
 *     commissions and slippage.
 *   - Answer "what is working?" for the strategy context (pendingQuantity)
 *     and the pipeline (one working order at a time per instance+contract).
 *   - Cancel / flatten for the end-of-day flatten and the kill switch.
 *
 * Exit sequencing: an exit while bracket children (stop/target) are working
 * first CANCELS the children and sends nothing else. Only once IBKR has
 * confirmed the cancels does a later evaluation send the closing order. If a
 * child fills in the meantime the position is already flat and no exit is
 * sent. This avoids the race where a stop and a market exit both fill and
 * leave an unintended opposite position.
 *
 * Rewritten 2026-12-21 (overnight run). The previous version never sent
 * anything to IBKR, wrote no account_id, and matched IBKR events by the
 * wrong id.
 */

const db = require('../core/db');
const clock = require('../core/clock');
const journal = require('./journal');
const slippage = require('../analytics/slippage');
const positionTracker = require('../positions/tracker');
const { accountForInstance } = require('../core/account-resolver');
const orderGateway = require('../broker/order-gateway');
const { dispatcher, EventType } = require('../broker/event-dispatcher');
const hookup = require('../core/hookup');
const expectations = require('../safety/expectations');
const stateMachine = require('./state-machine');
const pacer = require('./pacer');
const commission = require('./commission');
const fillHandler = require('./fill-handler');
const postTrade = require('../risk/post-trade');
const routingAssertion = require('./routing-assertion');
const accountRouter = require('./account-router');
const money = require('../core/money');
const inactiveClassifier = require('./inactive-classifier');
const replaceTracker = require('./replace-tracker');

// IBKR status -> orders.status (CHECK constraint values)
const STATUS_MAP = Object.freeze({
  ApiPending: 'pending',
  PendingSubmit: 'pending',
  PendingCancel: 'submitted',
  PreSubmitted: 'presubmitted',
  Submitted: 'submitted',
  ApiCancelled: 'cancelled',
  Cancelled: 'cancelled',
  Filled: 'filled',
  Inactive: 'inactive'
});

const WORKING_STATUSES = Object.freeze(['pending', 'submitted', 'presubmitted', 'chasing', 'unknown']);
const TERMINAL_STATUSES = Object.freeze(['filled', 'cancelled', 'rejected', 'inactive']);

// IBKR error codes that are informational for an order, not a rejection
const ORDER_WARNING_CODES = new Set([399, 404, 434, 2109, 2148, 10147, 10148, 10149]);
const ORDER_CANCELLED_CODES = new Set([202]);

let gatewayProvider = (accountId) => orderGateway.getGateway(accountId);
const wiredAccounts = new Map(); // accountId -> handlers
let legacyClient = null;

// ═══════════════════════════════════════════════════════════════════════════
// Configuration
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Override how gateways are found (tests inject a mock-backed gateway).
 * @param {Function} provider - accountId -> OrderGateway
 */
function setGatewayProvider(provider) {
  gatewayProvider = provider;
}

/** Kept for interface compatibility; orders go through OrderGateway. */
function setIBKRClient(client) {
  legacyClient = client;
}

function reset() {
  for (const accountId of Array.from(wiredAccounts.keys())) unwireAccount(accountId);
  gatewayProvider = (accountId) => orderGateway.getGateway(accountId);
  legacyClient = null;
  pacer.reset();
  lastOrderError.clear();
  brokerOrderView.clear();
}

// ═══════════════════════════════════════════════════════════════════════════
// Queries
// ═══════════════════════════════════════════════════════════════════════════

function getOrder(clientOrderId) {
  return db.queryOne('SELECT * FROM orders WHERE client_order_id = ?', [clientOrderId]);
}

function getOrderByBrokerId(accountId, brokerOrderId) {
  return db.queryOne(
    'SELECT * FROM orders WHERE account_id = ? AND broker_order_id = ? ORDER BY last_updated DESC LIMIT 1',
    [accountId, brokerOrderId]
  );
}

function getOrdersByStatus(status) {
  return db.query('SELECT * FROM orders WHERE status = ? ORDER BY last_updated DESC', [status]);
}

function getOpenOrders(accountId) {
  const placeholders = WORKING_STATUSES.map(() => '?').join(', ');
  return db.query(
    `SELECT * FROM orders WHERE status IN (${placeholders}) ${accountId ? 'AND account_id = ?' : ''}
     ORDER BY last_updated DESC`,
    accountId ? [...WORKING_STATUSES, accountId] : [...WORKING_STATUSES]
  );
}

/**
 * Working orders for an instance in one contract.
 * @param {Object} filter - { accountId, instanceId, conId, protective }
 *   protective: true = only stops/targets, false = only non-protective
 */
function getWorkingOrders({ accountId, instanceId, conId, protective } = {}) {
  const where = [`status IN (${WORKING_STATUSES.map(() => '?').join(', ')})`];
  const params = [...WORKING_STATUSES];
  if (accountId) { where.push('account_id = ?'); params.push(accountId); }
  if (instanceId) { where.push('instance_id = ?'); params.push(instanceId); }
  if (conId) { where.push('con_id = ?'); params.push(conId); }
  if (protective === true) where.push('COALESCE(is_protective, 0) = 1');
  if (protective === false) where.push('COALESCE(is_protective, 0) = 0');
  return db.query(`SELECT * FROM orders WHERE ${where.join(' AND ')} ORDER BY last_updated`, params);
}

/**
 * Signed quantity still to fill on working non-protective orders.
 * Used as context.pendingQuantity (CONTROL_STRATEGY_GAPS Bug 3).
 */
function getPendingQuantity(instanceId, conId) {
  const rows = getWorkingOrders({ instanceId, conId, protective: false });
  let pending = 0;
  for (const o of rows) {
    const remaining = Math.max(0, o.quantity - (o.filled_quantity || 0));
    pending += o.action === 'BUY' ? remaining : -remaining;
  }
  return pending;
}

// ═══════════════════════════════════════════════════════════════════════════
// Submission
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Submit orders built by the order builder.
 *
 * @param {Object[]} orders - From orderBuilder.build (entry first, then children)
 * @param {Object} context - Pipeline context ({ instanceId, accountId, conId, symbol })
 * @returns {Object} Submission result
 *   submitted: true  -> orders sent to IBKR (outcome 'orders_submitted')
 *   submitted: false -> reason is one of:
 *     'no_orders' | 'order_in_flight' | 'cancelling_protective' |
 *     'rejected_at_adapter' (MIDAS_NO_TRADE, paper guard, no connection)
 */
function submit(orders, context) {
  if (!orders || orders.length === 0) {
    return { submitted: false, reason: 'no_orders' };
  }

  const accountId = context.accountId || accountForInstance(context.instanceId);
  if (!accountId) {
    throw new Error(`orderManager.submit: no account for instance ${context.instanceId}`);
  }
  const instanceId = context.instanceId;
  const conId = orders[0].conId;

  // Routing (Hookup H2.6): the instance's own account must be the account
  // the orders are sent to. Entries are refused. Exits and protective orders
  // still go (they close or protect a position held on THIS account: an
  // emergency flatten must never be refused) but the mismatch is alerted.
  if (routingOn()) {
    const owner = accountForInstance(instanceId);
    if (owner && owner !== accountId) {
      if (orders.some(o => o.isEntry)) {
        try {
          routingAssertion.assertOrderRouting(
            { ...orders[0], accountId: owner, instanceId }, { accountId });
        } catch (err) {
          return { submitted: false, reason: 'routing_violation', error: err.message, clientOrderId: primaryId(orders) };
        }
      } else {
        logEvent('routing_attribution_mismatch', {
          accountId, instanceId, instanceAccountId: owner, clientOrderIds: orders.map(o => o.clientOrderId)
        });
        db.run(`INSERT INTO outbox (channel, severity, message, alert_key, created_at) VALUES (?, ?, ?, ?, ?)`, [
          'telegram', 'warning',
          `Exit on ${accountId} for instance ${instanceId}, which belongs to ${owner}. Sent; check the instance's account.`,
          `routing_attribution:${instanceId}:${accountId}`, clock.now()
        ]);
      }
    }
  }

  // Router (Hookup H7.2): an entry must go to the account its instance was
  // tied to at the open. Exits are never refused.
  if (hookup.isEnabled('h7') && hookup.isEnabled('h7_routing') &&
      orders.some(o => o.isEntry) && accountRouter.hasRouting(instanceId)) {
    const route = accountRouter.validateOrderRouting({ instanceId }, accountId);
    if (!route.valid) {
      logEvent('entry_refused_by_router', { accountId, instanceId, reason: route.reason });
      return { submitted: false, reason: 'routing_violation', error: route.reason, clientOrderId: primaryId(orders) };
    }
  }

  // One working order at a time per instance+contract. The pipeline re-evaluates
  // every bar; without this it would stack duplicate entries/exits.
  const working = getWorkingOrders({ accountId, instanceId, conId, protective: false });
  if (working.length > 0) {
    return {
      submitted: false,
      reason: 'order_in_flight',
      working: working.map(o => o.client_order_id)
    };
  }

  // Exits and reductions: cancel protective children first, send nothing else.
  const isEntryGroup = orders.some(o => o.isEntry);
  if (!isEntryGroup) {
    const protective = getWorkingOrders({ accountId, instanceId, conId, protective: true });
    if (protective.length > 0) {
      const cancelRequested = requestCancel(accountId, protective, 'exit_requested');
      return { submitted: false, reason: 'cancelling_protective', cancelRequested };
    }
  }

  const now = clock.now();
  const gw = gatewayProvider(accountId);

  // Journal and persist BEFORE anything reaches the broker (crash safety).
  for (const order of orders) {
    journal.journalBeforeSubmit({
      accountId,
      clientOrderId: order.clientOrderId,
      intent: { ...order, instanceId, accountId, evaluatedAt: now }
    });
    slippage.recordDecision({
      clientOrderId: order.clientOrderId,
      decisionPriceCents: order.decisionPriceCents,
      decisionTime: order.decisionTime
    });
  }

  if (pacerOn()) {
    return submitPaced(orders, { accountId, instanceId, gw, now, isEntryGroup });
  }

  let ids = null;
  let placed = null;
  let adapterError = null;

  try {
    if (!gw) throw new Error('no order gateway for account');
    // Guards first (throws NoTradeError / PaperGuardError) so nothing is
    // allocated or persisted as "sent" when trading is not allowed.
    for (const o of orders) gw._assertCanPlace(o);
    ids = gw.allocateIds(orders.length);
  } catch (err) {
    adapterError = err;
  }

  db.transaction(() => {
    orders.forEach((order, i) => saveOrder(order, {
      accountId,
      instanceId,
      brokerOrderId: ids ? ids[i] : null,
      status: adapterError ? 'rejected' : 'pending',
      rejectReason: adapterError ? adapterError.message : null
    }));
  });

  if (!adapterError) {
    const group = orders.map((o, i) => ({
      ...o,
      accountId,
      instanceId,
      brokerOrderId: ids[i],
      parentClientOrderId: o.parentId || null
    }));
    try {
      placed = gw.placeGroup(group);
      for (const o of orders) {
        slippage.recordSubmission({
          clientOrderId: o.clientOrderId,
          submissionPriceCents: getSubmissionPrice(o),
          submissionTime: clock.now()
        });
      }
    } catch (err) {
      adapterError = err;
      // Anything not yet transmitted is dead; cancel anything that was sent.
      markRejected(orders.map(o => o.clientOrderId), err.message);
      safeGlobalCancelOfGroup(gw, ids);
    }
  } else {
    markRejected(orders.map(o => o.clientOrderId), adapterError.message, { alreadySaved: true });
  }

  if (adapterError) {
    logEvent('order_rejected_at_adapter', {
      accountId,
      instanceId,
      clientOrderIds: orders.map(o => o.clientOrderId),
      code: adapterError.code || null,
      error: adapterError.message
    });
    return {
      submitted: false,
      reason: 'rejected_at_adapter',
      error: adapterError.message,
      code: adapterError.code || null,
      clientOrderId: primaryId(orders)
    };
  }

  return {
    submitted: true,
    clientOrderId: primaryId(orders),
    orders: placed,
    timestamp: now
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// Paced submission (Hookup H2.2). The group is saved as 'pending' without
// broker ids and queued in the pacer as one item; exits jump ahead of entries.
// Broker ids are allocated when the group is actually sent, so ids reach IBKR
// in increasing order even when an exit overtakes a queued entry. When the
// rate window has room the group goes out before submit() returns (same
// result as unpaced). Switch hookup.h2_pacer off = direct placement.
// ═══════════════════════════════════════════════════════════════════════════

function routingOn() {
  return hookup.isEnabled('h2') && hookup.isEnabled('h2_routing');
}

function pacerOn() {
  return hookup.isEnabled('h2') && hookup.isEnabled('h2_pacer');
}

function rejectedResult(orders, err) {
  return {
    submitted: false,
    reason: 'rejected_at_adapter',
    error: err.message,
    code: err.code || null,
    clientOrderId: primaryId(orders)
  };
}

function logAdapterReject(accountId, instanceId, orders, err) {
  logEvent('order_rejected_at_adapter', {
    accountId,
    instanceId,
    clientOrderIds: orders.map(o => o.clientOrderId),
    code: err.code || null,
    error: err.message
  });
}

function submitPaced(orders, { accountId, instanceId, gw, now, isEntryGroup }) {
  // Guards now, so a blocked order is refused at once and never queued.
  try {
    if (!gw) throw new Error('no order gateway for account');
    for (const o of orders) gw._assertCanPlace(o);
  } catch (err) {
    db.transaction(() => {
      orders.forEach(order => saveOrder(order, {
        accountId, instanceId, brokerOrderId: null, status: 'rejected', rejectReason: err.message
      }));
    });
    markRejected(orders.map(o => o.clientOrderId), err.message, { alreadySaved: true });
    logAdapterReject(accountId, instanceId, orders, err);
    return rejectedResult(orders, err);
  }

  db.transaction(() => {
    orders.forEach(order => saveOrder(order, {
      accountId, instanceId, brokerOrderId: null, status: 'pending', rejectReason: null
    }));
  });

  const clientOrderId = primaryId(orders);
  const outcome = { sent: false, placed: null, error: null };
  pacer.enqueue({
    clientOrderId,
    isExit: !isEntryGroup || orders.some(o => o.isExit),
    isProtective: orders.every(o => o.isProtective),
    messageCount: orders.length,
    dispatch: () => sendQueuedGroup(orders, { accountId, instanceId }, outcome)
  });
  pacer.dispatchReady();

  if (outcome.error) return rejectedResult(orders, outcome.error);
  if (outcome.sent) {
    return { submitted: true, clientOrderId, orders: outcome.placed, timestamp: now };
  }
  pacer.startDrain();
  logEvent('order_paced', { accountId, instanceId, clientOrderId, queueDepth: pacer.getQueueDepth() });
  return { submitted: true, queued: true, clientOrderId, orders: [], timestamp: now };
}

/** Pacer dispatch: send a queued group, unless it was cancelled meanwhile. */
function sendQueuedGroup(orders, { accountId, instanceId }, outcome) {
  const ids = orders.map(o => o.clientOrderId);
  const rows = ids.map(id => db.queryOne(
    'SELECT * FROM orders WHERE account_id = ? AND client_order_id = ?', [accountId, id]));
  if (rows.some(r => !r || r.status !== 'pending')) {
    // Cancelled (or otherwise resolved) while queued: drop what is left.
    for (const r of rows) {
      if (r && r.status === 'pending') {
        setStatus(r, 'cancelled', 'local_cancel');
        journal.confirmOutcome({ clientOrderId: r.client_order_id, outcome: 'cancelled' });
      }
    }
    logEvent('paced_group_dropped', { accountId, instanceId, clientOrderIds: ids });
    return;
  }

  const gw = gatewayProvider(accountId);
  let brokerIds = null;
  try {
    if (!gw) throw new Error('no order gateway for account');
    // Re-check: shutdown, entry gate or trading mode may have changed while queued.
    for (const o of orders) gw._assertCanPlace(o);
    brokerIds = gw.allocateIds(orders.length);
    db.transaction(() => {
      rows.forEach((r, i) => db.run(
        'UPDATE orders SET broker_order_id = ?, last_updated = ? WHERE id = ?',
        [brokerIds[i], clock.now(), r.id]));
    });
    const group = orders.map((o, i) => ({
      ...o,
      accountId,
      instanceId,
      brokerOrderId: brokerIds[i],
      parentClientOrderId: o.parentId || null
    }));
    outcome.placed = gw.placeGroup(group);
    outcome.sent = true;
    for (const o of orders) {
      slippage.recordSubmission({
        clientOrderId: o.clientOrderId,
        submissionPriceCents: getSubmissionPrice(o),
        submissionTime: clock.now()
      });
    }
  } catch (err) {
    outcome.error = err;
    markRejected(ids, err.message);
    if (brokerIds) safeGlobalCancelOfGroup(gw, brokerIds);
    logAdapterReject(accountId, instanceId, orders, err);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// Status changes (Hookup H2.1): only through the order state machine.
// An illegal change is logged by the state machine and refused; the order
// keeps its status. Switch hookup.h2_state_machine off = direct writes.
// ═══════════════════════════════════════════════════════════════════════════

function stateMachineOn() {
  return hookup.isEnabled('h2') && hookup.isEnabled('h2_state_machine');
}

/**
 * Change an order's status.
 * @returns {{ success: boolean, status: string }} status = what the row holds now
 */
function setStatus(order, newStatus, trigger) {
  if (order.status === newStatus) return { success: true, status: newStatus, idempotent: true };
  if (!stateMachineOn()) {
    db.run('UPDATE orders SET status = ?, last_updated = ? WHERE id = ?', [newStatus, clock.now(), order.id]);
    return { success: true, status: newStatus };
  }
  const r = stateMachine.transition(order.client_order_id, newStatus, { trigger });
  if (!r.success) {
    logEvent('order_status_refused', {
      accountId: order.account_id, clientOrderId: order.client_order_id,
      from: order.status, to: newStatus, trigger, reason: r.reason
    });
    return { success: false, status: order.status, reason: r.reason };
  }
  return { success: true, status: newStatus };
}

function primaryId(orders) {
  const primary = orders.find(o => !o.parentId) || orders[0];
  return primary.clientOrderId;
}

function saveOrder(order, { accountId, instanceId, brokerOrderId, status, rejectReason }) {
  const now = clock.now();
  db.run(`
    INSERT INTO orders (
      id, account_id, client_order_id, instance_id, symbol, con_id, action,
      quantity, order_type, limit_price_cents, stop_price_cents,
      tif, parent_id, status, filled_quantity, last_updated,
      broker_order_id, order_ref, oca_group, bracket_role, is_protective, is_exit,
      decision_price_cents, reject_reason, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [
    order.clientOrderId,
    accountId,
    order.clientOrderId,
    instanceId,
    order.symbol,
    order.conId,
    order.action,
    order.quantity,
    order.orderType,
    order.limitPriceCents ?? null,
    order.stopPriceCents ?? null,
    order.tif,
    order.parentId || null,
    status,
    now,
    brokerOrderId,
    order.clientOrderId,
    order.ocaGroup || null,
    order.bracketRole || (order.parentId ? (order.orderType === 'STP' ? 'stop' : 'target') : 'parent'),
    order.isProtective ? 1 : 0,
    order.isExit ? 1 : 0,
    order.decisionPriceCents ?? null,
    rejectReason,
    now
  ]);
}

function getSubmissionPrice(order) {
  if (order.orderType === 'LMT' && order.limitPriceCents) return order.limitPriceCents;
  if (order.orderType === 'STP' && order.stopPriceCents) return order.stopPriceCents;
  return order.decisionPriceCents;
}

function markRejected(clientOrderIds, reason) {
  const now = clock.now();
  for (const id of clientOrderIds) {
    const order = getOrder(id);
    if (order && order.status !== 'filled' && order.status !== 'cancelled') {
      const r = setStatus(order, 'rejected', 'rejected');
      if (r.success) db.run('UPDATE orders SET reject_reason = ?, last_updated = ? WHERE id = ?', [reason, now, order.id]);
    }
    try {
      journal.confirmOutcome({ clientOrderId: id, outcome: 'rejected' });
    } catch (err) {
      console.error(`[OrderManager] journal confirm failed for ${id}: ${err.message}`);
    }
  }
}

function safeGlobalCancelOfGroup(gw, ids) {
  if (!gw || !ids) return;
  for (const id of ids) {
    try { gw.cancelOrder(id); } catch (err) { /* best effort */ }
  }
}

/**
 * Ask IBKR to cancel orders. Records pending_cancel_at; the status update
 * from IBKR moves them to 'cancelled'.
 *
 * @returns {string[]} client order ids for which a cancel was sent
 */
function requestCancel(accountId, orderRows, reason) {
  const gw = gatewayProvider(accountId);
  const now = clock.now();
  const sent = [];
  for (const o of orderRows) {
    if (o.pending_cancel_at) {
      sent.push(o.client_order_id); // already asked
      continue;
    }
    if (o.broker_order_id == null) {
      // Never reached IBKR: cancel locally.
      setStatus(o, 'cancelled', 'local_cancel');
      journal.confirmOutcome({ clientOrderId: o.client_order_id, outcome: 'cancelled' });
      continue;
    }
    try {
      gw.cancelOrder(o.broker_order_id);
      db.run('UPDATE orders SET pending_cancel_at = ?, last_updated = ? WHERE id = ?', [now, now, o.id]);
      sent.push(o.client_order_id);
    } catch (err) {
      console.error(`[OrderManager] cancel failed for ${o.client_order_id}: ${err.message}`);
    }
  }
  logEvent('cancel_requested', { accountId, reason, clientOrderIds: sent });
  return sent;
}

// ═══════════════════════════════════════════════════════════════════════════
// IBKR event handling (account-aware)
// ═══════════════════════════════════════════════════════════════════════════

function findOrderForEvent(accountId, brokerOrderId, orderRef) {
  let order = null;
  if (brokerOrderId != null && brokerOrderId !== 0) {
    order = getOrderByBrokerId(accountId, brokerOrderId);
  }
  if (!order && orderRef) {
    order = db.queryOne('SELECT * FROM orders WHERE account_id = ? AND client_order_id = ?', [accountId, orderRef]);
    if (order && order.broker_order_id == null && brokerOrderId != null) {
      db.run('UPDATE orders SET broker_order_id = ? WHERE id = ?', [brokerOrderId, order.id]);
    }
  }
  return order;
}

/**
 * IBKR orderStatus.
 * @param {string} accountId
 * @param {Object} e - { orderId, status, filled, remaining, avgFillPrice, permId, whyHeld }
 */
function handleOrderStatus(accountId, e) {
  const order = findOrderForEvent(accountId, e.orderId, null);
  if (!order) {
    logEvent('order_status_unmatched', { accountId, brokerOrderId: e.orderId, status: e.status });
    return { matched: false };
  }

  if (e.status === 'Inactive' && inactiveOn() && !TERMINAL_STATUSES.includes(order.status)) {
    return handleInactive(accountId, order, e);
  }

  const mapped = STATUS_MAP[e.status] || 'unknown';
  const now = clock.now();

  // Never move a terminal order back to working.
  if (TERMINAL_STATUSES.includes(order.status) && !TERMINAL_STATUSES.includes(mapped)) {
    return { matched: true, ignored: true, status: order.status };
  }
  // 'filled' is decided by executions; a Filled status before the last
  // execDetails would make the order look done while the position lags.
  let newStatus = mapped;
  if (mapped === 'filled' && (order.filled_quantity || 0) < order.quantity) {
    newStatus = order.status === 'pending' ? 'submitted' : order.status;
  }

  const changed = setStatus(order, newStatus, `ibkr:${e.status}`);
  if (!changed.success) return { matched: true, refused: true, status: order.status, reason: changed.reason };
  db.run(`
    UPDATE orders
    SET perm_id = COALESCE(?, perm_id), why_held = ?,
        submitted_at = COALESCE(submitted_at, ?), last_updated = ?
    WHERE id = ?
  `, [e.permId || null, e.whyHeld || null, now, now, order.id]);

  if (order.status === 'pending' && newStatus !== 'pending') {
    slippage.recordAck({ clientOrderId: order.client_order_id, ackTime: now });
    journal.confirmOutcome({ clientOrderId: order.client_order_id, outcome: 'submitted' });
  }
  if (newStatus === 'cancelled' || newStatus === 'inactive') {
    journal.confirmOutcome({ clientOrderId: order.client_order_id, outcome: newStatus === 'cancelled' ? 'cancelled' : 'rejected' });
    logEvent('order_cancelled', { accountId, clientOrderId: order.client_order_id, ibStatus: e.status });
  }

  return { matched: true, clientOrderId: order.client_order_id, status: newStatus };
}

/**
 * IBKR openOrder: records the broker id mapping if we did not have it.
 */
// ═══════════════════════════════════════════════════════════════════════════
// Inactive and rejected orders (Hookup H2.7). IBKR 'Inactive' is not one
// outcome: inactiveClassifier.classify() (whyHeld, then the last error code
// and message for the order) decides between rejected, held (temporarily
// inactive: still alive at IBKR, stays working), broker-terminated and
// unclassifiable (fail closed: terminal 'inactive' plus an alert).
// ═══════════════════════════════════════════════════════════════════════════

const lastOrderError = new Map(); // `${accountId}:${brokerOrderId}` -> { code, message }

function inactiveOn() {
  return hookup.isEnabled('h2') && hookup.isEnabled('h2_inactive');
}

function outboxAlert(severity, message, alertKey) {
  db.run(`INSERT INTO outbox (channel, severity, message, alert_key, created_at) VALUES (?, ?, ?, ?, ?)`,
    ['telegram', severity, message, alertKey, clock.now()]);
}

/** A rejected order is always alerted; a rejected stop or target is critical. */
function alertRejected(accountId, order, reason, classification) {
  const protective = !!order.is_protective;
  outboxAlert(
    protective ? 'critical' : 'warning',
    `${protective ? 'PROTECTIVE ORDER REJECTED' : 'Order rejected'}: ${order.symbol} ${order.action} ` +
      `${order.quantity} ${order.order_type} (${order.client_order_id}) on ${accountId}. ${reason}` +
      (classification ? ` [${classification}]` : ''),
    `order_rejected:${order.client_order_id}`
  );
}

function handleInactive(accountId, order, e) {
  const err = lastOrderError.get(`${accountId}:${order.broker_order_id}`) || {};
  const c = inactiveClassifier.classify({
    clientOrderId: order.client_order_id,
    whyHeld: e.whyHeld || null,
    errorCode: err.code || null,
    errorMessage: err.message || null
  });
  const now = clock.now();
  const C = inactiveClassifier.CLASSIFICATION;

  switch (c.classification) {
    case C.REJECTED: {
      const reason = `IBKR Inactive: ${c.reason}${err.message ? ` (${err.message})` : ''}`;
      markRejected([order.client_order_id], reason);
      const children = db.query(
        'SELECT client_order_id FROM orders WHERE parent_id = ? AND account_id = ?',
        [order.client_order_id, accountId]);
      markRejected(children.map(ch => ch.client_order_id), `parent rejected (${reason})`);
      alertRejected(accountId, order, reason, c.classification);
      return { matched: true, clientOrderId: order.client_order_id, status: 'rejected', classification: c.classification };
    }

    case C.TEMPORARILY_INACTIVE: {
      // Still alive at IBKR (locate, margin, halt): keep it working, record why.
      if (order.status === 'pending') {
        setStatus(order, 'submitted', 'ibkr:Inactive_held');
        journal.confirmOutcome({ clientOrderId: order.client_order_id, outcome: 'submitted' });
      }
      db.run('UPDATE orders SET why_held = ?, last_updated = ? WHERE id = ?',
        [e.whyHeld || c.reason, now, order.id]);
      outboxAlert('info',
        `Order held by IBKR: ${order.symbol} ${order.client_order_id} on ${accountId}. ${c.reason}`,
        `order_held:${order.client_order_id}`);
      return { matched: true, clientOrderId: order.client_order_id, status: getOrder(order.client_order_id).status, held: true, classification: c.classification };
    }

    case C.BROKER_TERMINATED: {
      if (setStatus(order, 'cancelled', 'ibkr:Inactive_terminated').success) {
        journal.confirmOutcome({ clientOrderId: order.client_order_id, outcome: 'cancelled' });
      }
      if (order.is_protective) {
        outboxAlert('critical',
          `PROTECTIVE ORDER TERMINATED by IBKR: ${order.symbol} ${order.client_order_id} on ${accountId}. ${c.reason}`,
          `protective_terminated:${order.client_order_id}`);
      }
      return { matched: true, clientOrderId: order.client_order_id, status: 'cancelled', classification: c.classification };
    }

    default: {
      // Unclassifiable: fail closed (terminal, as before H2.7). The classifier alerted.
      if (setStatus(order, 'inactive', 'ibkr:Inactive_unclassified').success) {
        journal.confirmOutcome({ clientOrderId: order.client_order_id, outcome: 'rejected' });
      }
      db.run('UPDATE orders SET why_held = ?, last_updated = ? WHERE id = ?', [e.whyHeld || null, now, order.id]);
      return { matched: true, clientOrderId: order.client_order_id, status: 'inactive', classification: c.classification };
    }
  }
}

function handleOpenOrder(accountId, e) {
  const orderRef = e.order && e.order.orderRef;
  // Routing (Hookup H2.6): an open order reported for another account is not ours.
  if (routingOn() && e.order && e.order.account && e.order.account !== accountId) {
    try {
      routingAssertion.assertOrderRouting(
        { clientOrderId: orderRef || null, accountId: e.order.account }, { accountId });
    } catch (err) {
      return { matched: false, reason: 'routing_violation' };
    }
  }
  const order = findOrderForEvent(accountId, e.orderId, orderRef);
  if (!order) {
    logEvent('open_order_unmatched', { accountId, brokerOrderId: e.orderId, orderRef: orderRef || null });
    return { matched: false };
  }
  if (e.order) {
    brokerOrderView.set(`${accountId}:${order.broker_order_id ?? e.orderId}`, {
      clientOrderId: order.client_order_id,
      permId: e.order.permId || order.perm_id || null,
      tif: e.order.tif || null
    });
  }
  const confirmed = confirmFromOpenOrder(accountId, order, e.order);
  if (e.orderState && e.orderState.status) {
    handleOrderStatus(accountId, { orderId: order.broker_order_id ?? e.orderId, status: e.orderState.status });
  }
  return { matched: true, clientOrderId: order.client_order_id, modificationConfirmed: !!(confirmed && confirmed.success) };
}

/**
 * IBKR execDetails: the source of truth for fills and positions.
 * @param {string} accountId
 * @param {Object} e - { contract, execution: { execId, orderId, shares, price, side, time, orderRef, permId } }
 */
function handleExecDetails(accountId, e) {
  const x = e.execution;
  if (!x || !x.execId) return { matched: false, reason: 'no_execution' };

  if (db.queryOne('SELECT 1 FROM fills WHERE execution_id = ?', [x.execId])) {
    return { matched: true, duplicate: true };
  }

  // Routing (Hookup H2.6): IBKR's account on the execution must be ours.
  if (routingOn() && x.acctNumber) {
    try {
      routingAssertion.assertFillRouting(
        { accountId: x.acctNumber, orderId: x.orderId, executionId: x.execId }, accountId);
    } catch (err) {
      return { matched: false, reason: 'routing_violation', error: err.message };
    }
  }

  const order = findOrderForEvent(accountId, x.orderId, x.orderRef);
  if (!order) {
    logEvent('execution_unmatched', {
      accountId,
      brokerOrderId: x.orderId,
      orderRef: x.orderRef || null,
      execId: x.execId,
      shares: x.shares
    });
    return { matched: false, reason: 'order_not_found' };
  }

  const now = clock.now();
  const shares = Math.round(Number(x.shares));
  const priceCents = money.toCents(Number(x.price)); // throws on a missing price
  const action = order.action;

  let result;
  try {
    result = bookFill();
  } catch (err) {
    if (err.name === 'RoutingAssertionError') {
      return { matched: false, reason: 'routing_violation', error: err.message };
    }
    throw err;
  }

  function bookFill() { return db.transaction(() => {
    db.run(`
      INSERT INTO fills (
        account_id, order_id, execution_id, instance_id, symbol, con_id, direction,
        quantity, price_cents, fill_price_cents, side, filled_at, timestamp,
        is_entry, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [
      accountId, order.id, x.execId, order.instance_id, order.symbol, order.con_id,
      action === 'BUY' ? 'long' : 'short',
      shares, priceCents, priceCents, x.side || action, now, parseIbTime(x.time) || now,
      order.is_protective || order.is_exit ? 0 : 1,
      now
    ]);

    const filled = (order.filled_quantity || 0) + shares;
    const prevValue = (order.avg_fill_price_cents || 0) * (order.filled_quantity || 0);
    const avg = Math.round((prevValue + priceCents * shares) / filled);
    const wanted = filled >= order.quantity ? 'filled' : (order.status === 'pending' ? 'submitted' : order.status);
    // The fill is booked whatever the status says; a refused status change
    // (e.g. a fill after MIDAS recorded a cancel) is logged by setStatus.
    const status = setStatus(order, wanted, 'execution').status;
    db.run(`
      UPDATE orders SET filled_quantity = ?, avg_fill_price_cents = ?, last_fill_at = ?, last_updated = ?
      WHERE id = ?
    `, [filled, avg, now, now, order.id]);

    const pos = positionTracker.applyFill({
      accountId,
      instanceId: order.instance_id,
      symbol: order.symbol,
      conId: order.con_id,
      action,
      quantity: shares,
      priceCents,
      orderId: order.id
    });
    // A position booked to another account rolls the whole fill back.
    if (routingOn()) routingAssertion.assertPositionRouting(pos.position, accountId);

    return { filled, status, position: pos.position, event: pos.event };
  }); }

  // Reconciliation must not report a position change MIDAS caused as a break
  // (Hookup H1.6): the expected classifier consumes this within 30 s.
  if (hookup.isEnabled('h1') && hookup.isEnabled('h1_expectations')) {
    try {
      expectations.registerFillExpectation({
        accountId, instanceId: order.instance_id, symbol: order.symbol, conId: order.con_id,
        action, quantity: shares, priceCents
      });
    } catch (err) {
      console.error(`[OrderManager] fill expectation not registered for ${x.execId}: ${err.message}`);
    }
  }

  // A fill while a modification is in flight supersedes it (H2.8).
  if (modificationsOn() && order.pending_replace_id) {
    replaceTracker.reconcileFillDuringModification(order.client_order_id, {
      execId: x.execId, shares, priceCents, filledQuantity: result.filled
    });
  }

  // Partial fills (Hookup H2.3): protective children cover exactly what is filled.
  if (!order.is_protective && !order.is_exit && fillsOn()) {
    resizeProtection(accountId, order, result.filled);
  }

  // Time in force (Hookup H2.10): the position's stops at IBKR must be GTC.
  if (tifOn()) checkProtectiveTif(accountId, order);

  // Post-trade checks (Hookup H2.5): fill price vs decision, position protected.
  if (postTradeOn()) {
    runPostTrade(accountId, order, priceCents, result.position);
  }

  if (result.status === 'filled') {
    journal.confirmOutcome({ clientOrderId: order.client_order_id, outcome: 'filled' });
    slippage.recordFill({
      clientOrderId: order.client_order_id,
      fillPriceCents: order.avg_fill_price_cents && order.filled_quantity
        ? Math.round(((order.avg_fill_price_cents * order.filled_quantity) + priceCents * shares) / result.filled)
        : priceCents,
      fillTime: now,
      quantity: result.filled
    });
    try { slippage.calculateAndSave(order.client_order_id); } catch (err) { /* reported in slippage */ }
  }

  return {
    matched: true,
    clientOrderId: order.client_order_id,
    status: result.status,
    positionQuantity: result.position.quantity,
    positionEvent: result.event
  };
}

function fillsOn() {
  return hookup.isEnabled('h2') && hookup.isEnabled('h2_fills');
}

function rowToOrder(row) {
  return {
    clientOrderId: row.client_order_id,
    accountId: row.account_id,
    instanceId: row.instance_id,
    brokerOrderId: row.broker_order_id,
    symbol: row.symbol,
    conId: row.con_id,
    action: row.action,
    quantity: row.quantity,
    orderType: row.order_type,
    limitPriceCents: row.limit_price_cents,
    stopPriceCents: row.stop_price_cents,
    tif: row.tif,
    ocaGroup: row.oca_group,
    isProtective: !!row.is_protective,
    isExit: !!row.is_exit
  };
}

/**
 * Resize the entry's working stop/target to the filled quantity
 * (fillHandler.adjustProtectiveStop) and send the change to IBKR.
 */
function resizeProtection(accountId, entry, cumQty) {
  let adjusted = [];
  try {
    adjusted = fillHandler.adjustProtectiveStop(entry, cumQty);
  } catch (err) {
    console.error(`[OrderManager] protective resize failed for ${entry.client_order_id}: ${err.message}`);
    return [];
  }
  for (const child of adjusted) {
    if (child.broker_order_id == null) continue; // not sent yet: goes out with the new quantity
    const r = modifyWorkingOrder(child.client_order_id, { quantity: child.quantity }, 'partial_fill_resize',
      { alreadyRecorded: true });
    if (!r.success) {
      // modification_in_flight: re-run when that one is confirmed (handleOpenOrder).
      logEvent(r.reason === 'modification_in_flight' ? 'protective_resize_deferred' : 'protective_resize_failed', {
        accountId,
        entryOrderId: entry.client_order_id,
        clientOrderId: child.client_order_id,
        quantity: child.quantity,
        reason: r.reason,
        error: r.error || null
      });
    }
  }
  return adjusted;
}

// ═══════════════════════════════════════════════════════════════════════════
// Modifications (Hookup H2.8): one in flight per order (orders/replace-tracker).
// The orders row keeps the values IBKR confirmed; the request is in
// order_modifications until IBKR's openOrder confirms it, an error refuses
// it, a fill supersedes it or it times out. Switch hookup.h2_modifications
// off = send and write the new values at once (H2.3 behaviour).
// ═══════════════════════════════════════════════════════════════════════════

function modificationsOn() {
  return hookup.isEnabled('h2') && hookup.isEnabled('h2_modifications');
}

/**
 * Change quantity / limit price / stop price of a working order at IBKR.
 *
 * @param {string} clientOrderId
 * @param {{quantity?: number, limitPriceCents?: number, stopPriceCents?: number}} changes
 * @param {string} reason
 * @param {Object} [opts]
 * @param {boolean} [opts.alreadyRecorded] - the caller already wrote the new
 *   value to the row (fill-handler resize); send it as requested anyway
 * @returns {{success: boolean, reason?: string, modificationId?: string}}
 */
function modifyWorkingOrder(clientOrderId, changes = {}, reason = 'modify', opts = {}) {
  const row = getOrder(clientOrderId);
  if (!row) return { success: false, reason: 'order_not_found' };
  if (!WORKING_STATUSES.includes(row.status)) return { success: false, reason: 'not_working', status: row.status };
  if (row.broker_order_id == null) return { success: false, reason: 'not_sent' };

  const target = {
    ...rowToOrder(row),
    quantity: changes.quantity != null ? changes.quantity : row.quantity,
    limitPriceCents: changes.limitPriceCents != null ? changes.limitPriceCents : row.limit_price_cents,
    stopPriceCents: changes.stopPriceCents != null ? changes.stopPriceCents : row.stop_price_cents
  };

  let modificationId = null;
  if (modificationsOn()) {
    const r = replaceTracker.requestModification({
      clientOrderId,
      newQuantity: changes.quantity,
      newLimitPriceCents: changes.limitPriceCents,
      newStopPriceCents: changes.stopPriceCents,
      reason
    });
    if (!r.success) return { success: false, reason: r.reason };
    modificationId = r.modificationId;
  }

  const parent = row.parent_id ? getOrder(row.parent_id) : null;
  const gw = gatewayProvider(row.account_id);
  try {
    if (!gw) throw new Error('no order gateway for account');
    gw.modifyOrder(target, { parentBrokerOrderId: parent ? parent.broker_order_id : undefined });
  } catch (err) {
    if (modificationId) replaceTracker.failModification(clientOrderId, `not sent: ${err.message}`);
    return { success: false, reason: 'send_failed', error: err.message };
  }

  if (!modificationsOn() && !opts.alreadyRecorded) {
    db.run(`UPDATE orders SET quantity = ?, limit_price_cents = ?, stop_price_cents = ?, last_updated = ? WHERE id = ?`,
      [target.quantity, target.limitPriceCents, target.stopPriceCents, clock.now(), row.id]);
  }
  return { success: true, modificationId };
}

/** IBKR price (dollars) -> cents, or null for IBKR's 0 / Double.MAX "unset". */
function ibPriceCents(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0 || n >= 1e9) return null;
  return money.toCents(n);
}

/** openOrder after a modification: confirm it; then re-run a deferred resize. */
function confirmFromOpenOrder(accountId, order, ibOrder) {
  if (!modificationsOn() || !order.pending_replace_id || !ibOrder) return null;
  const type = order.order_type;
  const r = replaceTracker.confirmModification({
    clientOrderId: order.client_order_id,
    confirmedQuantity: ibOrder.totalQuantity != null ? Number(ibOrder.totalQuantity) : null,
    confirmedLimitPriceCents: (type === 'LMT' || type === 'STP LMT') ? ibPriceCents(ibOrder.lmtPrice) : null,
    confirmedStopPriceCents: (type === 'STP' || type === 'STP LMT') ? ibPriceCents(ibOrder.auxPrice) : null
  });
  // A protective child confirmed: if its entry filled further meanwhile, resize again.
  if (r.success && order.is_protective && order.parent_id) {
    const entry = getOrder(order.parent_id);
    if (entry && (entry.filled_quantity || 0) > 0 && fillsOn()) {
      resizeProtection(accountId, entry, entry.filled_quantity);
    }
  }
  return r;
}


// IBKR's view of each order from openOrder (tif, permId), for H2.10.
const brokerOrderView = new Map(); // `${accountId}:${brokerOrderId}` -> { clientOrderId, permId, tif }

function tifOn() {
  return hookup.isEnabled('h2') && hookup.isEnabled('h2_tif');
}

/**
 * After a fill: every working stop of this account+contract that IBKR has
 * reported must be GTC there (a DAY stop expires at the close and leaves an
 * overnight position naked). Stops not reported yet are skipped (H2.5 and the
 * watchdog cover a missing stop).
 */
function checkProtectiveTif(accountId, order) {
  try {
    const prefix = `${accountId}:`;
    const brokerOrders = [];
    for (const [key, v] of brokerOrderView) if (key.startsWith(prefix)) brokerOrders.push(v);
    const r = require('./tif').verifyProtectiveOrders(brokerOrders, {
      accountId, conId: order.con_id, missing: 'ignore'
    });
    for (const issue of r.issues.filter(i => i.issue === 'protective_not_gtc')) {
      db.run(`INSERT INTO outbox (channel, severity, message, alert_key, created_at) VALUES (?, ?, ?, ?, ?)`, [
        'telegram', 'critical',
        `PROTECTIVE STOP NOT GTC at IBKR: ${order.symbol} ${issue.clientOrderId} on ${accountId} is ${issue.brokerTif}; ` +
          'it expires at the close',
        `protective_not_gtc:${issue.clientOrderId}`, clock.now()
      ]);
    }
    return r;
  } catch (err) {
    console.error(`[OrderManager] TIF check failed after fill of ${order.client_order_id}: ${err.message}`);
    return null;
  }
}

function postTradeOn() {
  return hookup.isEnabled('h2') && hookup.isEnabled('h2_post_trade');
}

/**
 * Post-trade checks after one fill. Fill price tolerance only for orders
 * priced at decision time (a stop or target fills away from the entry's
 * decision price by design). A position left without a working stop or exit
 * after its bracket stop died raises naked_position through the policy
 * (reduce_only for the account; the watchdog clears it once a stop is back).
 * An entry sent without a bracket is left to the watchdog (grace period).
 */
function runPostTrade(accountId, order, priceCents, position) {
  const only = ['protective_stop'];
  if (!order.is_protective) only.push('fill_price_tolerance');
  let r;
  try {
    r = postTrade.check({
      fill: { priceCents, decisionPriceCents: order.decision_price_cents },
      instance: { id: order.instance_id },
      position,
      only
    });
  } catch (err) {
    console.error(`[OrderManager] post-trade check failed for ${order.client_order_id}: ${err.message}`);
    return null;
  }
  for (const issue of r.issues) {
    if (issue.check === 'protective_stop') {
      // An entry sent without broker children may be protected by a MIDAS
      // tripwire armed right after this fill (H3): the watchdog, with its
      // grace period, decides. An entry whose bracket stop is gone is naked now.
      const isEntryFill = !order.is_protective && !order.is_exit;
      const children = isEntryFill
        ? db.queryOne('SELECT COUNT(*) AS n FROM orders WHERE parent_id = ? AND COALESCE(is_protective, 0) = 1',
          [order.client_order_id]).n
        : 0;
      if (isEntryFill && children === 0) {
        logEvent('post_trade_no_bracket', {
          accountId, clientOrderId: order.client_order_id, symbol: order.symbol, quantity: position.quantity
        });
        continue;
      }
      require('../safety/trading-mode-policy').applyPolicy({
        detectorId: 'naked_position',
        resource: accountId,
        sourceModule: 'post-trade',
        detail: `${order.symbol} position ${position.quantity} (instance ${order.instance_id}) has no working stop ` +
          `after fill of ${order.client_order_id}`,
        clearCondition: 'Every open position has a working stop (watchdog clears it)'
      });
    } else if (issue.check === 'fill_price_tolerance') {
      // Flatten closes (kill switch, flatten, end of day) fill at whatever the
      // market gives: info, one key per symbol, so a burst is one message.
      const flatten = String(order.client_order_id).startsWith('MIDAS-flat-');
      db.run(`
        INSERT INTO outbox (channel, severity, message, alert_key, created_at)
        VALUES (?, ?, ?, ?, ?)
      `, [
        'telegram', flatten ? 'info' : 'warning',
        `${accountId} ${order.symbol}: ${issue.message} (order ${order.client_order_id})`,
        flatten ? `price_tolerance:flatten:${order.symbol}` : `post_trade_price:${order.client_order_id}`,
        clock.now()
      ]);
    }
  }
  return r;
}

/**
 * IBKR commissionReport: commission and realized P&L go onto the fill
 * (Hookup H2.3: owned by orders/commission).
 */
function handleCommissionReport(accountId, e) {
  const r = e.commissionReport || e;
  if (!r || !r.execId) return { matched: false };
  const res = commission.handleCommissionReport({ ...r, accountId });
  // Trade Log message: once per execution, now that commission and realized
  // P&L are on the fill. Never throws; silent when notifications are off.
  if (res.success && !res.duplicate) require('../notifications/trade-messages').notifyFill(r.execId);
  return { matched: !!res.success, duplicate: !!res.duplicate };
}

/**
 * IBKR error event. When reqId is one of our order ids, decide whether the
 * order was rejected or cancelled.
 */
function handleOrderError(accountId, e) {
  const code = Number(e.code);
  const reqId = e.reqId;
  if (reqId == null || reqId < 0) return { matched: false };
  const order = getOrderByBrokerId(accountId, reqId);
  if (!order) return { matched: false };

  const message = e.error && e.error.message ? e.error.message : String(e.error || '');
  // Kept for classifying an Inactive status that follows (Hookup H2.7).
  lastOrderError.set(`${accountId}:${reqId}`, { code, message });
  if (ORDER_WARNING_CODES.has(code)) {
    logEvent('order_warning', { accountId, clientOrderId: order.client_order_id, code, message });
    return { matched: true, warning: true };
  }

  // An error while a modification is in flight refuses the modification,
  // not the order: it keeps working with its previous values (H2.8).
  if (modificationsOn() && order.pending_replace_id && !ORDER_CANCELLED_CODES.has(code)
      && !TERMINAL_STATUSES.includes(order.status)) {
    replaceTracker.failModification(order.client_order_id, `IBKR ${code}: ${message}`);
    logEvent('modification_refused_by_ibkr', { accountId, clientOrderId: order.client_order_id, code, message });
    return { matched: true, modificationRejected: true, status: order.status };
  }

  const now = clock.now();
  if (ORDER_CANCELLED_CODES.has(code)) {
    if (!TERMINAL_STATUSES.includes(order.status)) {
      if (setStatus(order, 'cancelled', `ibkr:error_${code}`).success) {
        journal.confirmOutcome({ clientOrderId: order.client_order_id, outcome: 'cancelled' });
      }
    }
    return { matched: true, status: 'cancelled' };
  }

  if (!TERMINAL_STATUSES.includes(order.status)) {
    const reason = `IBKR ${code}: ${message}`;
    markRejected([order.client_order_id], reason);
    // A rejected parent takes its untransmitted children with it.
    const children = db.query(
      'SELECT client_order_id FROM orders WHERE parent_id = ? AND account_id = ?',
      [order.client_order_id, accountId]
    );
    markRejected(children.map(c => c.client_order_id), `parent rejected (${reason})`);
    logEvent('order_rejected', { accountId, clientOrderId: order.client_order_id, code, message });
    if (inactiveOn()) {
      const c = inactiveClassifier.classify({
        clientOrderId: order.client_order_id, errorCode: code, errorMessage: message
      });
      alertRejected(accountId, order, reason, c.classification);
    }
  }
  return { matched: true, status: 'rejected' };
}

/**
 * Subscribe the order manager to an account's IBKR order events.
 * Idempotent. Call once per account at startup.
 */
function wireAccount(accountId) {
  if (wiredAccounts.has(accountId)) return false;
  const safe = (fn) => (event) => {
    try { fn(accountId, event); } catch (err) {
      console.error(`[OrderManager:${accountId}] handler error: ${err.message}`);
      logEvent('order_handler_error', { accountId, error: err.message });
    }
  };
  const handlers = {
    [EventType.ORDER_STATUS]: safe(handleOrderStatus),
    [EventType.OPEN_ORDER]: safe(handleOpenOrder),
    [EventType.EXEC_DETAILS]: safe(handleExecDetails),
    [EventType.COMMISSION_REPORT]: safe(handleCommissionReport),
    [EventType.ERROR]: safe(handleOrderError)
  };
  for (const [type, fn] of Object.entries(handlers)) dispatcher.on(accountId, type, fn);
  wiredAccounts.set(accountId, handlers);
  return true;
}

function unwireAccount(accountId) {
  const handlers = wiredAccounts.get(accountId);
  if (!handlers) return;
  for (const [type, fn] of Object.entries(handlers)) dispatcher.off(accountId, type, fn);
  wiredAccounts.delete(accountId);
}

function isWired(accountId) {
  return wiredAccounts.has(accountId);
}

// ═══════════════════════════════════════════════════════════════════════════
// Cancel-all and flatten (end-of-day, kill switch)
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Cancel every working order on an account.
 * @returns {Object} { requested: string[] }
 */
function cancelAllWorking(accountId, reason, { instanceId } = {}) {
  const working = getWorkingOrders({ accountId, instanceId });
  const requested = requestCancel(accountId, working, reason);
  return { requested, workingBefore: working.length };
}

/**
 * Flatten an account: cancel all working orders, wait for IBKR to confirm,
 * then send market orders closing every non-zero MIDAS position.
 *
 * Goes through the same gateway as every order, so it obeys MIDAS_NO_TRADE
 * and the paper guard. Returns success:false (never pretends) when anything
 * is left working or open.
 *
 * @param {string} accountId
 * @param {Object} [options]
 * @param {string} [options.reason='flatten']
 * @param {number} [options.cancelWaitMs=10000]
 * @param {number} [options.fillWaitMs=15000]
 * @param {number} [options.pollMs=250]
 * @returns {Promise<Object>} { success, cancelled, closeOrders, remainingWorking, remainingPositions, error }
 */
async function flattenAccount(accountId, options = {}) {
  // instanceId: flatten only that instance's orders and positions on the account
  const { reason = 'flatten', cancelWaitMs = 10000, fillWaitMs = 15000, pollMs = 250, instanceId } = options;
  const summary = { accountId, instanceId: instanceId || null, reason, success: false, cancelled: [], closeOrders: [], error: null };
  const openPositions = () => positionTracker.getAllPositions({ accountId })
    .filter(p => !instanceId || p.instanceId === instanceId);

  try {
    summary.cancelled = cancelAllWorking(accountId, reason, { instanceId }).requested;
    await waitFor(() => getWorkingOrders({ accountId, instanceId }).length === 0, cancelWaitMs, pollMs);

    const stillWorking = getWorkingOrders({ accountId, instanceId });
    if (stillWorking.length > 0) {
      summary.remainingWorking = stillWorking.map(o => o.client_order_id);
      summary.error = `${stillWorking.length} order(s) still working after cancel wait`;
      logEvent('flatten_incomplete', summary);
      return summary;
    }

    summary.closeOrders = closeAllPositions(accountId, reason, { instanceId });
    for (const r of summary.closeOrders) {
      if (!r.submitted) {
        summary.error = `close for ${r.symbol} not sent: ${r.reason}${r.error ? ' (' + r.error + ')' : ''}`;
      }
    }
    if (summary.error) {
      logEvent('flatten_incomplete', summary);
      return summary;
    }

    await waitFor(() => openPositions().length === 0, fillWaitMs, pollMs);
    const remaining = openPositions();
    if (remaining.length > 0) {
      summary.remainingPositions = remaining.map(p => ({ symbol: p.symbol, quantity: p.quantity, instanceId: p.instanceId }));
      summary.error = `${remaining.length} position(s) still open after close wait`;
      logEvent('flatten_incomplete', summary);
      return summary;
    }

    summary.success = true;
    logEvent('flatten_complete', summary);
    return summary;
  } catch (err) {
    summary.error = err.message;
    logEvent('flatten_incomplete', summary);
    return summary;
  }
}

/**
 * Send a market order closing every non-zero MIDAS position on the account.
 * Does not wait. Call only when nothing is working (see flattenAccount).
 *
 * @returns {Object[]} one result per position: { symbol, clientOrderId, submitted, reason, error }
 */
/** Close of the newest bar for a contract within the last 15 minutes, or null. */
function lastPriceCents(conId) {
  const row = db.queryOne(
    'SELECT close_cents, open_time FROM bars WHERE con_id = ? ORDER BY open_time DESC LIMIT 1', [conId]);
  if (!row || !(row.close_cents > 0)) return null;
  const openMs = row.open_time < 1e12 ? row.open_time * 1000 : row.open_time;
  return clock.now() - openMs <= 15 * 60 * 1000 ? row.close_cents : null;
}

function closeAllPositions(accountId, reason = 'close_all', { instanceId } = {}) {
  const orderBuilder = require('./order-builder');
  const results = [];
  for (const pos of positionTracker.getAllPositions({ accountId })) {
    if (instanceId && pos.instanceId !== instanceId) continue;
    const close = {
      clientOrderId: orderBuilder.generateClientOrderId('flat'),
      symbol: pos.symbol,
      conId: pos.conId,
      action: pos.quantity > 0 ? 'SELL' : 'BUY',
      quantity: Math.abs(pos.quantity),
      orderType: 'MKT',
      tif: 'DAY',
      isExit: true,
      // Decision price = the market now (last bar close), not the entry price,
      // so slippage and the post-trade price check mean something.
      decisionPriceCents: lastPriceCents(pos.conId) || pos.avgEntryCents,
      decisionTime: clock.now()
    };
    const result = submit([close], { accountId, instanceId: pos.instanceId });
    results.push({ symbol: pos.symbol, clientOrderId: close.clientOrderId, ...result });
  }
  logEvent('close_all_positions', { accountId, reason, results: results.map(r => ({ symbol: r.symbol, submitted: r.submitted, reason: r.reason || null })) });
  return results;
}

function waitFor(predicate, timeoutMs, pollMs) {
  return new Promise((resolve) => {
    const started = Date.now();
    const tick = () => {
      let ok = false;
      try { ok = predicate(); } catch (err) { ok = false; }
      if (ok || Date.now() - started >= timeoutMs) return resolve(ok);
      setTimeout(tick, pollMs);
    };
    tick();
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// Legacy client-id API (tests and older callers)
// ═══════════════════════════════════════════════════════════════════════════

function accountOf(clientOrderId) {
  const o = getOrder(clientOrderId);
  return o ? o.account_id : null;
}

function handleAck(clientOrderId, brokerId) {
  const order = getOrder(clientOrderId);
  if (!order) return { matched: false };
  if (order.broker_order_id == null && brokerId != null) {
    db.run('UPDATE orders SET broker_order_id = ? WHERE id = ?', [brokerId, order.id]);
  }
  return handleOrderStatus(order.account_id, { orderId: brokerId ?? order.broker_order_id, status: 'Submitted' });
}

function handleStatusUpdate({ clientOrderId, status }) {
  const order = getOrder(clientOrderId);
  if (!order) return { matched: false };
  return handleOrderStatus(order.account_id, { orderId: order.broker_order_id, status });
}

function handleFill(fill) {
  const order = getOrder(fill.clientOrderId);
  if (!order) return { matched: false };
  return handleExecDetails(order.account_id, {
    execution: {
      execId: fill.executionId,
      orderId: order.broker_order_id,
      orderRef: order.client_order_id,
      shares: fill.quantity,
      price: fill.avgPriceCents / 100,
      side: fill.side,
      time: fill.time
    }
  });
}

function handleRejection(clientOrderId, reason) {
  markRejected([clientOrderId], reason);
  logEvent('order_rejected', { clientOrderId, accountId: accountOf(clientOrderId), reason });
}

function handleCancellation(clientOrderId, reason) {
  const order = getOrder(clientOrderId);
  if (!order) return;
  if (!setStatus(order, 'cancelled', 'cancellation').success) return;
  journal.confirmOutcome({ clientOrderId, outcome: 'cancelled' });
  logEvent('order_cancelled', { clientOrderId, accountId: order.account_id, reason });
}

// ═══════════════════════════════════════════════════════════════════════════

function parseIbTime(t) {
  if (!t) return null;
  // IBKR: "20261221  14:30:05" (local) or "20261221-14:30:05" (UTC). Keep raw if unparseable.
  const m = String(t).match(/^(\d{4})(\d{2})(\d{2})[ -]+(\d{2}):(\d{2}):(\d{2})/);
  if (!m) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
}

function logEvent(type, detail) {
  try {
    db.run('INSERT INTO events (type, source, detail, created_at) VALUES (?, ?, ?, ?)',
      [type, 'order-manager', JSON.stringify(detail), clock.now()]);
  } catch (err) {
    console.error(`[OrderManager] event log failed (${type}): ${err.message}`);
  }
}

module.exports = {
  STATUS_MAP,
  setStatus,
  modifyWorkingOrder,
  lastPriceCents,
  WORKING_STATUSES,
  setGatewayProvider,
  setIBKRClient,
  reset,
  submit,
  requestCancel,
  cancelAllWorking,
  closeAllPositions,
  flattenAccount,
  wireAccount,
  unwireAccount,
  isWired,
  handleOrderStatus,
  handleOpenOrder,
  handleExecDetails,
  handleCommissionReport,
  handleOrderError,
  // legacy
  handleAck,
  handleStatusUpdate,
  handleFill,
  handleRejection,
  handleCancellation,
  // queries
  getOrder,
  getOrderByBrokerId,
  getOrdersByStatus,
  getOpenOrders,
  getWorkingOrders,
  getPendingQuantity
};
