'use strict';

/**
 * Order Gateway — the adapter boundary for orders.
 *
 * This is the ONLY module that calls IBKR placeOrder / cancelOrder /
 * reqGlobalCancel. Every call passes two gates first:
 *   1. MIDAS_NO_TRADE (no-trade-guard)        - blocks everything when 'true'
 *   2. Paper-only guard (paper-guard)         - blocks anything not paper
 * Cancels are NOT blocked by MIDAS_NO_TRADE: cancelling can only reduce risk.
 * They still require the paper guard (we never act on a live account).
 *
 * IBKR order ids: IBKR keys every order event on a numeric orderId that the
 * client allocates. The first valid id arrives in nextValidId on connect; we
 * refuse to place anything until we have seen one for this connection.
 *
 * Brackets: the caller passes the parent and children together. The parent
 * and all but the last child go out with transmit=false, the last child with
 * transmit=true, so IBKR activates the bracket atomically and an entry can
 * never fill without its protective orders attached.
 */

const { dispatcher, EventType } = require('./event-dispatcher');
const noTradeGuard = require('./no-trade-guard');
const paperGuard = require('./paper-guard');
const accountRegistry = require('../core/account-registry');
const hookup = require('../core/hookup');
const money = require('../core/money');

/** Hookup H2.6: every order is checked against the gateway's account. */
function routingOn() {
  return hookup.isEnabled('h2') && hookup.isEnabled('h2_routing');
}

function assertRouting(o, gateway) {
  if (!routingOn()) return;
  require('../orders/routing-assertion').assertOrderRouting(o, gateway);
}

const gateways = new Map(); // accountId -> OrderGateway

// Entry blockers (Hookup Plan H1.2, H1.10): named checks that can refuse NEW
// positions while still letting exits, stop/target children of an allowed
// entry, and cancels through (Standing Constraint 18: exits never blocked).
// Each blocker: (accountId, order) -> reason string | null.
const entryBlockers = new Map();

class EntryBlockedError extends Error {
  constructor(message, blocker) {
    super(message);
    this.name = 'EntryBlockedError';
    this.code = 'ENTRY_BLOCKED';
    this.blocker = blocker;
  }
}

/** An order that opens or adds to a position (not an exit, not protective). */
function isEntryOrder(o) {
  if (!o) return false;
  if (o.isExit || o.isProtective) return false;
  return true;
}

function addEntryBlocker(name, fn) {
  if (typeof fn !== 'function') throw new Error('addEntryBlocker: fn must be a function');
  entryBlockers.set(name, fn);
}

function removeEntryBlocker(name) {
  entryBlockers.delete(name);
}

/**
 * Why an entry would be refused on this account right now (null = allowed).
 * @returns {{blocker: string, reason: string}|null}
 */
function entryBlockReason(accountId, order = {}) {
  for (const [name, fn] of entryBlockers) {
    let reason = null;
    try {
      reason = fn(accountId, order);
    } catch (err) {
      reason = `entry check '${name}' failed: ${err.message}`;
    }
    if (reason) return { blocker: name, reason };
  }
  return null;
}

class OrderGateway {
  /**
   * @param {Object} options
   * @param {string} options.accountId - Configured account id
   * @param {Function} options.getApi - Returns the IBApi instance (or null)
   * @param {Function} [options.getAccount] - Returns the account record
   */
  constructor({ accountId, getApi, getAccount }) {
    if (!accountId) throw new Error('OrderGateway: accountId is required');
    if (typeof getApi !== 'function') throw new Error('OrderGateway: getApi is required');

    this.accountId = accountId;
    this.getApi = getApi;
    this.getAccount = getAccount || (() => accountRegistry.getAccount(accountId));
    this.nextOrderId = null;

    this._onNextValidId = (e) => {
      const id = Number(e.orderId);
      if (Number.isInteger(id) && (this.nextOrderId === null || id > this.nextOrderId)) {
        this.nextOrderId = id;
      }
    };
    this._onManagedAccounts = (e) => {
      paperGuard.recordManagedAccounts(this.accountId, e.accountsList);
    };
    this._onDisconnected = () => {
      // Ids are per connection; wait for a fresh nextValidId after reconnect.
      this.nextOrderId = null;
    };

    dispatcher.on(accountId, EventType.NEXT_VALID_ID, this._onNextValidId);
    dispatcher.on(accountId, EventType.MANAGED_ACCOUNTS, this._onManagedAccounts);
    dispatcher.on(accountId, EventType.DISCONNECTED, this._onDisconnected);
  }

  dispose() {
    dispatcher.off(this.accountId, EventType.NEXT_VALID_ID, this._onNextValidId);
    dispatcher.off(this.accountId, EventType.MANAGED_ACCOUNTS, this._onManagedAccounts);
    dispatcher.off(this.accountId, EventType.DISCONNECTED, this._onDisconnected);
  }

  /**
   * Ask IBKR for a fresh nextValidId and the managed account list.
   * @returns {boolean} false when there is no connection
   */
  refresh() {
    const api = this.getApi();
    if (!api) return false;
    if (typeof api.reqIds === 'function') api.reqIds(-1);
    if (typeof api.reqManagedAccts === 'function') api.reqManagedAccts();
    return true;
  }

  /**
   * Is the gateway able to place orders right now?
   * @returns {{ready: boolean, reason: string|null}}
   */
  readiness() {
    if (noTradeGuard.isNoTradeActive()) return { ready: false, reason: 'MIDAS_NO_TRADE is active' };
    const check = paperGuard.checkAccount(this.getAccount());
    if (!check.ok) return { ready: false, reason: check.reasons.join('; ') };
    if (!paperGuard.isConfirmedByBroker(this.accountId)) {
      return { ready: false, reason: 'IBKR has not confirmed the account on this connection (managedAccounts)' };
    }
    if (!this.getApi()) return { ready: false, reason: 'no IBKR connection' };
    if (this.nextOrderId === null) return { ready: false, reason: 'no nextValidId received on this connection' };
    return { ready: true, reason: null };
  }

  _assertCanPlace(order) {
    // Gate 1: MIDAS_NO_TRADE (throws NoTradeError)
    noTradeGuard.assertTradingAllowed({
      clientOrderId: order && order.clientOrderId,
      symbol: order && order.symbol,
      action: order && order.action
    });
    // Gate 2: paper only (throws PaperGuardError)
    paperGuard.assertPaper(this.getAccount(), 'placeOrder');
    if (!paperGuard.isConfirmedByBroker(this.accountId)) {
      throw new paperGuard.PaperGuardError(
        'Paper-only guard blocked placeOrder: IBKR has not confirmed the account on this connection'
      );
    }
    // Gate 3: entry blockers (shutdown, startup gate). Exits pass.
    if (isEntryOrder(order)) {
      const blocked = entryBlockReason(this.accountId, order);
      if (blocked) {
        throw new EntryBlockedError(`Entry blocked (${blocked.blocker}): ${blocked.reason}`, blocked.blocker);
      }
    }
    const api = this.getApi();
    if (!api) throw new Error('OrderGateway: no IBKR connection');
    if (this.nextOrderId === null) throw new Error('OrderGateway: no nextValidId received yet');
    return api;
  }

  /**
   * Allocate IBKR order ids for a group of orders (consecutive).
   * @param {number} count
   * @returns {number[]}
   */
  allocateIds(count) {
    if (this.nextOrderId === null) throw new Error('OrderGateway: no nextValidId received yet');
    const ids = [];
    for (let i = 0; i < count; i++) ids.push(this.nextOrderId++);
    return ids;
  }

  /**
   * Place a single order or a bracket group.
   *
   * @param {Object[]} group - Orders in submission order; children reference
   *   their parent by `parentClientOrderId`. Each order: { clientOrderId,
   *   brokerOrderId, symbol, conId, action, quantity, orderType,
   *   limitPriceCents, stopPriceCents, tif, ocaGroup, outsideRth }
   * @returns {Object[]} [{ clientOrderId, brokerOrderId, transmit }]
   */
  placeGroup(group) {
    if (!Array.isArray(group) || group.length === 0) throw new Error('placeGroup: empty group');
    // Routing first: an order for another account never reaches the guards' "allowed" path.
    for (const o of group) assertRouting(o, this);
    const api = this._assertCanPlace(group[0]);
    for (const o of group.slice(1)) this._assertCanPlace(o);

    const byClientId = new Map(group.map(o => [o.clientOrderId, o]));
    const sent = [];

    group.forEach((o, index) => {
      if (!Number.isInteger(o.brokerOrderId)) {
        throw new Error(`placeGroup: order ${o.clientOrderId} has no brokerOrderId`);
      }
      const isLast = index === group.length - 1;
      const parent = o.parentClientOrderId ? byClientId.get(o.parentClientOrderId) : null;
      if (o.parentClientOrderId && !parent) {
        throw new Error(`placeGroup: parent ${o.parentClientOrderId} not in group`);
      }
      const transmit = group.length === 1 ? true : isLast;

      const contract = toIbContract(o);
      const ibOrder = toIbOrder(o, {
        account: this.accountId,
        transmit,
        parentId: parent ? parent.brokerOrderId : undefined
      });
      api.placeOrder(o.brokerOrderId, contract, ibOrder);
      sent.push({ clientOrderId: o.clientOrderId, brokerOrderId: o.brokerOrderId, transmit });
    });

    return sent;
  }

  /**
   * Modify a working order: IBKR placeOrder with the same order id. Same
   * guards as placing (a modification of an entry is an entry).
   *
   * @param {Object} o - Full order as for placeGroup, with brokerOrderId
   * @param {Object} [opts]
   * @param {number} [opts.parentBrokerOrderId] - for a bracket child
   */
  modifyOrder(o, { parentBrokerOrderId } = {}) {
    if (!Number.isInteger(o.brokerOrderId)) throw new Error(`modifyOrder: ${o.clientOrderId} has no brokerOrderId`);
    assertRouting(o, this);
    const api = this._assertCanPlace(o);
    const ibOrder = toIbOrder(o, {
      account: this.accountId,
      transmit: true,
      parentId: parentBrokerOrderId != null ? parentBrokerOrderId : undefined
    });
    api.placeOrder(o.brokerOrderId, toIbContract(o), ibOrder);
    return { clientOrderId: o.clientOrderId, brokerOrderId: o.brokerOrderId };
  }

  /**
   * Cancel one order. Not blocked by MIDAS_NO_TRADE (reduces risk);
   * still paper-only.
   */
  cancelOrder(brokerOrderId) {
    paperGuard.assertPaper(this.getAccount(), 'cancelOrder');
    const api = this.getApi();
    if (!api) throw new Error('OrderGateway: no IBKR connection');
    api.cancelOrder(brokerOrderId);
  }

  /**
   * Cancel every open order on this connection (IBKR reqGlobalCancel).
   */
  globalCancel() {
    paperGuard.assertPaper(this.getAccount(), 'reqGlobalCancel');
    const api = this.getApi();
    if (!api) throw new Error('OrderGateway: no IBKR connection');
    api.reqGlobalCancel();
  }
}

/**
 * Price sent to IBKR. An entry whose price is not whole cents is refused
 * (Hookup H7.4); exits and protective orders are rounded, never refused.
 */
function centsToPrice(cents, order) {
  if (cents == null) return undefined;
  const mustGo = order.isExit || order.isProtective || order.parentClientOrderId;
  if (!mustGo) money.assertMoney(cents, `${order.clientOrderId} price`);
  return money.toDollars(Math.round(cents));
}

function toIbContract(o) {
  return {
    conId: o.conId,
    symbol: o.symbol,
    secType: 'STK',
    exchange: 'SMART',
    currency: 'USD'
  };
}

function toIbOrder(o, { account, transmit, parentId }) {
  const order = {
    action: o.action,
    totalQuantity: o.quantity,
    orderType: o.orderType,
    tif: o.tif || 'DAY',
    transmit,
    orderRef: o.clientOrderId,
    account,
    outsideRth: Boolean(o.outsideRth)
  };
  if (parentId !== undefined) order.parentId = parentId;
  // Bracket children are linked by parentId; IBKR cancels the sibling when one
  // fills (canonical IBKR bracket). An explicit OCA group is only used for
  // stand-alone orders.
  if (o.ocaGroup && parentId === undefined) {
    order.ocaGroup = o.ocaGroup;
    order.ocaType = 1; // cancel remaining orders in the group on fill
  }
  if (o.orderType === 'LMT') order.lmtPrice = centsToPrice(o.limitPriceCents, o);
  if (o.orderType === 'STP') order.auxPrice = centsToPrice(o.stopPriceCents, o);
  return order;
}

/**
 * Get (or create) the gateway for an account.
 */
function getGateway(accountId, options = {}) {
  let gw = gateways.get(accountId);
  if (!gw) {
    const getApi = options.getApi || (() => {
      try {
        const adapterRegistry = require('./adapter-registry');
        return adapterRegistry.getAdapter(accountId).getApi();
      } catch (err) {
        return null;
      }
    });
    gw = new OrderGateway({ accountId, getApi, getAccount: options.getAccount });
    gateways.set(accountId, gw);
  }
  return gw;
}

function hasGateway(accountId) {
  return gateways.has(accountId);
}

function reset() {
  for (const gw of gateways.values()) gw.dispose();
  gateways.clear();
}

module.exports = {
  OrderGateway,
  EntryBlockedError,
  isEntryOrder,
  addEntryBlocker,
  removeEntryBlocker,
  entryBlockReason,
  getGateway,
  hasGateway,
  toIbOrder,
  toIbContract,
  reset
};
