'use strict';

/**
 * Mock IB Gateway — a fake @stoqey/ib IBApi for end-to-end tests.
 *
 * It emits the same events, with the same positional arguments, as
 * @stoqey/ib 1.6.x, so it can be handed to
 * dispatcher.registerIBKRListeners(accountId, mock) in place of a real client.
 *
 * What it simulates:
 *   - connect: connected, nextValidId, managedAccounts (order configurable)
 *   - reqIds / reqManagedAccts / reqMarketDataType / reqMktData (bid/ask/last)
 *   - reqRealTimeBars + pushBar(): 5-second bars driven by the test
 *   - reqAccountSummary: NetLiquidation etc., then accountSummaryEnd
 *   - placeOrder: holds transmit=false orders until a transmit=true order in
 *     the same group arrives (IBKR bracket semantics); market orders fill at
 *     the last price; STP/LMT children trigger on later bars; one child
 *     filling cancels its sibling. openOrder, orderStatus, execDetails and
 *     commissionReport are emitted in IBKR's order.
 *   - fill modes: 'immediate' (default), 'partial' (two executions),
 *     'delayed' (fill on next pushBar), 'reject' (error 201)
 *   - cancelOrder / reqGlobalCancel: orderStatus Cancelled + error 202
 *   - disconnect / restart(): disconnected, then reconnect with a new
 *     nextValidId
 *
 * What it does NOT prove: anything about IBKR's real behaviour (timing,
 * routing, margin, rejections, paper fill quality). It proves MIDAS's wiring.
 */

const { EventEmitter } = require('events');

class MockIBGateway extends EventEmitter {
  /**
   * @param {Object} [options]
   * @param {string[]} [options.managedAccounts] - Accounts IBKR reports
   * @param {number} [options.startOrderId=1000]
   * @param {number} [options.netLiquidation=100000]
   * @param {number} [options.marketDataType=1] - 1 live, 3 delayed
   * @param {boolean} [options.accountsBeforeId=false] - emit managedAccounts first
   * @param {boolean} [options.sync=true] - emit synchronously (deterministic tests)
   */
  constructor(options = {}) {
    super();
    this.managedAccounts = options.managedAccounts || ['DU0000001'];
    this.nextId = options.startOrderId || 1000;
    this.netLiquidation = options.netLiquidation ?? 100000;
    this.marketDataTypeValue = options.marketDataType ?? 1;
    this.accountsBeforeId = Boolean(options.accountsBeforeId);
    this.noLiveData = Boolean(options.noLiveData); // refuse live data like an unsubscribed account
    this.connected = false;

    this.lastPrice = options.price || 500;
    this.barSubs = new Map();     // reqId -> contract
    this.mktDataSubs = new Map(); // reqId -> contract
    this.orders = new Map();      // orderId -> { contract, order, status, filled, transmitted, parentId }
    this.pendingGroup = [];       // untransmitted order ids
    this.fillMode = 'immediate';
    this.delayBars = 2;           // 'delayed' fills after this many bars
    this.rejectNext = null;
    this.execSeq = 0;
    this.permSeq = 900000;
    this.calls = [];              // every API call, for assertions
    this.executions = [];         // every execution, for reqExecutions
    this.positionsByConId = new Map(); // conId -> { contract, position }
  }

  _call(name, args) {
    this.calls.push({ name, args });
  }

  callsOf(name) {
    return this.calls.filter(c => c.name === name);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Connection
  // ─────────────────────────────────────────────────────────────────────────

  connect() {
    this._call('connect', []);
    this.connected = true;
    this.emit('connected');
    this.emit('server', 176, '20261221 09:00:00 EST');
    if (this.accountsBeforeId) {
      this.emit('managedAccounts', this.managedAccounts.join(','));
      this.emit('nextValidId', this.nextId);
    } else {
      this.emit('nextValidId', this.nextId);
      this.emit('managedAccounts', this.managedAccounts.join(','));
    }
    return this;
  }

  disconnect() {
    this._call('disconnect', []);
    this.connected = false;
    this.emit('disconnected');
    return this;
  }

  /** Simulate the nightly Gateway restart: drop, then come back. */
  restart({ nextOrderIdJump = 100 } = {}) {
    this.disconnect();
    this.nextId += nextOrderIdJump;
    this.connect();
  }

  get isConnected() {
    return this.connected;
  }

  reqIds() {
    this._call('reqIds', []);
    this.emit('nextValidId', this.nextId);
  }

  reqManagedAccts() {
    this._call('reqManagedAccts', []);
    this.emit('managedAccounts', this.managedAccounts.join(','));
  }

  reqCurrentTime() {
    this.emit('currentTime', Math.floor(Date.now() / 1000));
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Market data
  // ─────────────────────────────────────────────────────────────────────────

  /** No answer, as on the real Gateway: the type comes with each reqMktData. */
  reqMarketDataType(type) {
    this._call('reqMarketDataType', [type]);
    this.requestedDataType = type;
  }

  reqMktData(reqId, contract) {
    this._call('reqMktData', [reqId, contract]);
    if (this.noLiveData && this.requestedDataType === 1) {
      this.emit('error', new Error('Requested market data requires additional subscription for API. Delayed market data is available.'), 10089, reqId);
      return;
    }
    this.mktDataSubs.set(reqId, contract);
    this.emit('marketDataType', reqId, this.marketDataTypeValue);
    this._emitQuote(reqId);
  }

  cancelMktData(reqId) {
    this._call('cancelMktData', [reqId]);
    this.mktDataSubs.delete(reqId);
  }

  _emitQuote(reqId) {
    const p = this.lastPrice;
    this.emit('tickPrice', reqId, 1, round2(p - 0.01), {}); // bid
    this.emit('tickPrice', reqId, 2, round2(p + 0.01), {}); // ask
    this.emit('tickPrice', reqId, 4, round2(p), {});        // last
  }

  reqRealTimeBars(reqId, contract) {
    this._call('reqRealTimeBars', [reqId, contract]);
    if (this.noLiveData) {
      this.emit('error', new Error('Invalid Real-time Query: No market data permissions'), 420, reqId);
      return;
    }
    this.barSubs.set(reqId, contract);
  }

  cancelRealTimeBars(reqId) {
    this._call('cancelRealTimeBars', [reqId]);
    this.barSubs.delete(reqId);
  }

  reqHistoricalData() {
    this._call('reqHistoricalData', Array.from(arguments));
  }

  cancelHistoricalData() {}

  /**
   * Emit one 5-second bar on every bar subscription and move the market.
   * @param {number} timeSec - Bar start time (Unix seconds)
   * @param {number} close - Close price in dollars
   */
  pushBar(timeSec, close) {
    const open = this.lastPrice;
    this.lastPrice = close;
    const high = Math.max(open, close);
    const low = Math.min(open, close);

    // Delayed fills complete before the bar is seen
    this._fillDelayed();
    // Price moved: protective orders may trigger
    this._checkTriggers(high, low);

    for (const reqId of this.barSubs.keys()) {
      this.emit('realtimeBar', reqId, timeSec, open, high, low, close, 100, close, 10);
    }
    for (const reqId of this.mktDataSubs.keys()) this._emitQuote(reqId);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Account
  // ─────────────────────────────────────────────────────────────────────────

  reqAccountSummary(reqId) {
    this._call('reqAccountSummary', [reqId]);
    const account = this.managedAccounts[0];
    const values = {
      NetLiquidation: this.netLiquidation,
      AvailableFunds: this.netLiquidation * 0.9,
      BuyingPower: this.netLiquidation * 4,
      MaintMarginReq: 0,
      UnrealizedPnL: 0,
      RealizedPnL: 0
    };
    for (const [tag, value] of Object.entries(values)) {
      this.emit('accountSummary', reqId, account, tag, String(value), 'USD');
    }
    this.emit('accountSummaryEnd', reqId);
  }

  cancelAccountSummary(reqId) {
    this._call('cancelAccountSummary', [reqId]);
  }

  reqPositions() {
    this._call('reqPositions', []);
    for (const p of this.positionsByConId.values()) {
      this.emit('position', this.managedAccounts[0], p.contract, p.position, p.avgCost || 0);
    }
    this.emit('positionEnd');
  }

  cancelPositions() {
    this._call('cancelPositions', []);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Orders
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Make the next placeOrder fail with an IBKR error.
   */
  setRejectNext(code = 201, message = 'Order rejected - reason: mock rejection') {
    this.rejectNext = { code, message };
  }

  setFillMode(mode) {
    this.fillMode = mode;
  }

  placeOrder(orderId, contract, order) {
    this._call('placeOrder', [orderId, contract, { ...order }]);
    if (orderId >= this.nextId) this.nextId = orderId + 1;

    // Same id as a transmitted working order: a modification (IBKR keeps
    // the fills and status, takes the new quantity/prices).
    const existing = this.orders.get(orderId);
    if (existing && existing.transmitted && isWorking(existing)) {
      this.modifications = (this.modifications || 0) + 1;
      if (this.rejectNextModify) {
        const { code, message } = this.rejectNextModify;
        this.rejectNextModify = null;
        this.emit('error', new Error(message), code, orderId);
        return;
      }
      const apply = () => {
        if (!isWorking(existing)) return; // filled or cancelled meanwhile
        existing.order = { ...existing.order, ...order, parentId: existing.order.parentId };
        this.emit('openOrder', orderId, existing.contract, existing.order, { status: existing.status });
        this._status(existing);
      };
      if (this.holdModifications) {
        this.heldModifications = this.heldModifications || [];
        this.heldModifications.push(apply);
      } else {
        apply();
      }
      return;
    }

    const record = {
      orderId,
      contract,
      order: { ...order },
      status: 'PendingSubmit',
      filled: 0,
      transmitted: false,
      parentId: order.parentId || 0,
      permId: ++this.permSeq
    };
    this.orders.set(orderId, record);

    if (this.rejectNext) {
      const { code, message } = this.rejectNext;
      this.rejectNext = null;
      record.status = 'Cancelled';
      this.emit('error', new Error(message), code, orderId);
      return;
    }

    if (order.transmit === false) {
      this.pendingGroup.push(orderId);
      return;
    }

    // transmit=true: release this order and any held orders of its group
    const group = [...this.pendingGroup, orderId];
    this.pendingGroup = [];
    if (this.holdAcks) {
      // IBKR has not answered yet (tests: order in flight)
      this.heldGroups = this.heldGroups || [];
      this.heldGroups.push(group);
      return;
    }
    // IBKR accepts the whole group, then works the parent
    for (const id of group) this._accept(this.orders.get(id));
    for (const id of group) this._work(this.orders.get(id));
  }

  /** Apply (and confirm) the modifications held by holdModifications, in order. */
  releaseModifications({ keepHolding = false } = {}) {
    const held = this.heldModifications || [];
    this.heldModifications = [];
    if (!keepHolding) this.holdModifications = false;
    for (const apply of held) apply();
    return held.length;
  }

  /** Answer every group held by holdAcks. */
  releaseAcks() {
    this.holdAcks = false;
    const groups = this.heldGroups || [];
    this.heldGroups = [];
    for (const group of groups) {
      for (const id of group) this._accept(this.orders.get(id));
      for (const id of group) this._work(this.orders.get(id));
    }
  }

  _accept(rec) {
    rec.transmitted = true;
    const isChild = rec.parentId !== 0;
    rec.status = isChild ? 'PreSubmitted' : 'Submitted';
    this.emit('openOrder', rec.orderId, rec.contract, rec.order, { status: rec.status });
    this._status(rec);
  }

  _work(rec) {
    if (rec.status !== 'Submitted') return; // children wait for the parent
    const isChild = rec.parentId !== 0;
    if (!isChild && rec.order.orderType === 'MKT') {
      if (this.fillMode === 'reject') {
        rec.status = 'Cancelled';
        this.emit('error', new Error('Order rejected - reason: mock fill-mode reject'), 201, rec.orderId);
        return;
      }
      if (this.fillMode === 'delayed') {
        rec.delayed = this.delayBars;
        return;
      }
      if (this.fillMode === 'half') {
        // Half fills now, the rest stays working (fillRest() completes it)
        this._fill(rec, Math.floor(rec.order.totalQuantity / 2), this.lastPrice, false);
        return;
      }
      this._fill(rec, rec.order.totalQuantity, this.lastPrice, this.fillMode === 'partial');
    }
  }

  /** Fill what is left of an order (after fill mode 'half'). */
  fillRest(orderId, price = this.lastPrice) {
    const rec = this.orders.get(orderId);
    if (!rec || !isWorking(rec)) return;
    this._fill(rec, rec.order.totalQuantity - rec.filled, price, false);
  }

  _fillDelayed() {
    for (const rec of this.orders.values()) {
      if (rec.delayed && rec.status !== 'Cancelled' && rec.status !== 'Filled') {
        rec.delayed -= 1;
        if (rec.delayed <= 0) {
          rec.delayed = 0;
          this._fill(rec, rec.order.totalQuantity - rec.filled, this.lastPrice, false);
        }
      }
    }
  }

  _fill(rec, qty, price, partial) {
    const parts = partial && qty > 1 ? [Math.floor(qty / 2), qty - Math.floor(qty / 2)] : [qty];
    for (const shares of parts) {
      rec.filled += shares;
      const execId = `0000e${String(++this.execSeq).padStart(4, '0')}.01.01`;
      const execution = {
        execId,
        orderId: rec.orderId,
        shares,
        cumQty: rec.filled,
        price,
        avgPrice: price,
        side: rec.order.action === 'BUY' ? 'BOT' : 'SLD',
        time: '20261221-15:00:00',
        orderRef: rec.order.orderRef,
        permId: rec.permId,
        acctNumber: this.managedAccounts[0]
      };
      rec.status = rec.filled >= rec.order.totalQuantity ? 'Filled' : 'Submitted';
      this.executions.push({ contract: rec.contract, execution });
      const conId = rec.contract && rec.contract.conId;
      if (conId != null) {
        const p = this.positionsByConId.get(conId) || { contract: rec.contract, position: 0, avgCost: price };
        p.position += rec.order.action === 'BUY' ? shares : -shares;
        this.positionsByConId.set(conId, p);
      }
      this._status(rec, price);
      this.emit('execDetails', -1, rec.contract, execution);
      this.emit('commissionReport', { execId, commission: 1.0, currency: 'USD', realizedPNL: Number.MAX_VALUE });
    }

    if (rec.status === 'Filled') {
      if (rec.parentId === 0) {
        // Parent filled: children go live
        for (const child of this.orders.values()) {
          if (child.parentId === rec.orderId && child.transmitted && child.status === 'PreSubmitted') {
            child.status = 'Submitted';
            this._status(child);
          }
        }
      } else {
        // A child filled: cancel its sibling(s) (bracket OCA behaviour)
        for (const sib of this.orders.values()) {
          if (sib.parentId === rec.parentId && sib.orderId !== rec.orderId && isWorking(sib)) {
            sib.status = 'Cancelled';
            this._status(sib);
          }
        }
      }
    }
  }

  _checkTriggers(high, low) {
    for (const rec of Array.from(this.orders.values())) {
      if (rec.parentId === 0 || rec.status !== 'Submitted') continue;
      const { orderType, action, auxPrice, lmtPrice } = rec.order;
      const remaining = rec.order.totalQuantity - rec.filled;
      if (orderType === 'STP') {
        if (action === 'SELL' && low <= auxPrice) this._fill(rec, remaining, auxPrice, false);
        else if (action === 'BUY' && high >= auxPrice) this._fill(rec, remaining, auxPrice, false);
      } else if (orderType === 'LMT') {
        if (action === 'SELL' && high >= lmtPrice) this._fill(rec, remaining, lmtPrice, false);
        else if (action === 'BUY' && low <= lmtPrice) this._fill(rec, remaining, lmtPrice, false);
      }
    }
  }

  _status(rec, lastFillPrice = 0) {
    this.emit(
      'orderStatus',
      rec.orderId,
      rec.status,
      rec.filled,
      rec.order.totalQuantity - rec.filled,
      rec.filled > 0 ? lastFillPrice || this.lastPrice : 0,
      rec.permId,
      rec.parentId,
      lastFillPrice,
      1,
      '',
      0
    );
  }

  cancelOrder(orderId) {
    this._call('cancelOrder', [orderId]);
    const rec = this.orders.get(orderId);
    if (!rec || !isWorking(rec)) {
      this.emit('error', new Error(`OrderId ${orderId} that needs to be cancelled is not found.`), 10147, orderId);
      return;
    }
    rec.status = 'Cancelled';
    this._status(rec);
    this.emit('error', new Error(`Order Canceled - reason:`), 202, orderId);
  }

  reqGlobalCancel() {
    this._call('reqGlobalCancel', []);
    for (const rec of this.orders.values()) {
      if (isWorking(rec)) {
        rec.status = 'Cancelled';
        this._status(rec);
      }
    }
  }

  reqOpenOrders() {
    this._call('reqOpenOrders', []);
    for (const rec of this.orders.values()) {
      if (isWorking(rec)) this.emit('openOrder', rec.orderId, rec.contract, rec.order, { status: rec.status });
    }
    this.emit('openOrderEnd');
  }

  reqAllOpenOrders() {
    this._call('reqAllOpenOrders', []);
    for (const rec of this.orders.values()) {
      if (isWorking(rec)) this.emit('openOrder', rec.orderId, rec.contract, rec.order, { status: rec.status });
    }
    this.emit('openOrderEnd');
  }

  /** Replays every execution of the "day" (all of them), then execDetailsEnd. */
  reqExecutions(reqId) {
    this._call('reqExecutions', Array.from(arguments));
    if (this.silentExecutions) return;
    for (const x of this.executions) this.emit('execDetails', reqId, x.contract, x.execution);
    this.emit('execDetailsEnd', reqId);
  }

  workingOrders() {
    return Array.from(this.orders.values()).filter(isWorking);
  }
}

function isWorking(rec) {
  return ['PendingSubmit', 'PreSubmitted', 'Submitted'].includes(rec.status);
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

module.exports = { MockIBGateway };
