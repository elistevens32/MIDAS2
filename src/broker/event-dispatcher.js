'use strict';

/**
 * Event Dispatcher - Phase 4.3
 *
 * Per-account event routing implementing Outcome C pattern.
 *
 * OUTCOME C REQUIREMENTS (from CLIENT_LIFECYCLE_PROBE_RESULT.md):
 * 1. Register listeners per client instance (not once at module init)
 * 2. Handlers receive client as first parameter
 * 3. Teardown before registering - remove existing listeners by name first
 * 4. Named handler functions only - NEVER inline arrows
 * 5. NEVER use removeAllListeners()
 *
 * CRITICAL DESIGN:
 * - Events are tagged with account ID
 * - Handlers are registered per account
 * - Global handlers receive all events (for logging, metrics)
 * - Event names follow IBKR naming convention
 * - No event can reach a handler for the wrong account
 * - ALL IBKR listener registration happens in this file ONLY
 */

const EventEmitter = require('events');
const clock = require('../core/clock');

// ═══════════════════════════════════════════════════════════════════════════
// EVENT TYPES
// ═══════════════════════════════════════════════════════════════════════════

const EventType = {
  // Connection events
  CONNECTED: 'connected',
  DISCONNECTED: 'disconnected',
  RECONNECTING: 'reconnecting',
  RECONNECT_FAILED: 'reconnectFailed',

  // API events
  READY: 'ready',
  SERVER: 'server',
  MANAGED_ACCOUNTS: 'managedAccounts',
  NEXT_VALID_ID: 'nextValidId',

  // Data events
  ACCOUNT_SUMMARY: 'accountSummary',
  ACCOUNT_SUMMARY_END: 'accountSummaryEnd',
  ACCOUNT_UPDATE: 'accountUpdate',
  ACCOUNT_UPDATE_END: 'accountUpdateEnd',
  POSITION: 'position',
  POSITION_END: 'positionEnd',

  // Order events
  ORDER_STATUS: 'orderStatus',
  OPEN_ORDER: 'openOrder',
  OPEN_ORDER_END: 'openOrderEnd',
  EXEC_DETAILS: 'execDetails',
  EXEC_DETAILS_END: 'execDetailsEnd',
  COMMISSION_REPORT: 'commissionReport',

  // Market data events
  TICK_PRICE: 'tickPrice',
  TICK_SIZE: 'tickSize',
  TICK_STRING: 'tickString',
  TICK_GENERIC: 'tickGeneric',
  TICK_EFP: 'tickEFP',
  TICK_SNAPSHOT_END: 'tickSnapshotEnd',
  MARKET_DATA_TYPE: 'marketDataType',
  REALTIME_BAR: 'realtimeBar',
  HISTORICAL_DATA: 'historicalData',
  HISTORICAL_DATA_END: 'historicalDataEnd',
  HISTORICAL_DATA_UPDATE: 'historicalDataUpdate',

  // Contract events
  CONTRACT_DETAILS: 'contractDetails',
  CONTRACT_DETAILS_END: 'contractDetailsEnd',
  BOND_CONTRACT_DETAILS: 'bondContractDetails',

  // Health events
  HEARTBEAT: 'heartbeat',
  FARM_STATUS: 'farmStatus',
  ERROR: 'error',
  WARNING: 'warning',
  CURRENT_TIME: 'currentTime'
};

// ═══════════════════════════════════════════════════════════════════════════
// EVENT DISPATCHER
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Event Dispatcher for per-account event routing.
 */
class EventDispatcher {
  constructor() {
    // Per-account event emitters
    this.accountEmitters = new Map();

    // Global event emitter (receives all events)
    this.globalEmitter = new EventEmitter();
    this.globalEmitter.setMaxListeners(100);
    // IBKR 'error' events are ordinary traffic (2104/2106/2158 farm messages
    // arrive on every connect). Node's EventEmitter THROWS when an 'error'
    // event has no listener, so without this every IBKR message threw
    // ERR_UNHANDLED_ERROR back into the IBKR client callback.
    this.globalEmitter.on(EventType.ERROR, () => {});

    // Metrics
    this.eventCounts = new Map();
    this.lastEventAt = new Map();

    // Registered handlers per client (for proper teardown)
    // Map: client -> Map: eventName -> boundHandler
    this._clientHandlers = new Map();
  }

  /**
   * Get or create an event emitter for an account.
   *
   * @param {string} accountId - Account ID
   * @returns {EventEmitter} Account's event emitter
   */
  _getAccountEmitter(accountId) {
    if (!this.accountEmitters.has(accountId)) {
      const emitter = new EventEmitter();
      emitter.setMaxListeners(50);
      emitter.on(EventType.ERROR, () => {}); // see constructor: never throw on IBKR errors
      this.accountEmitters.set(accountId, emitter);
    }
    return this.accountEmitters.get(accountId);
  }

  /**
   * Register a handler for an account's events.
   *
   * @param {string} accountId - Account ID
   * @param {string} eventType - Event type
   * @param {Function} handler - Event handler (must be named function)
   */
  on(accountId, eventType, handler) {
    const emitter = this._getAccountEmitter(accountId);
    emitter.on(eventType, handler);
  }

  /**
   * Register a one-time handler for an account's events.
   *
   * @param {string} accountId - Account ID
   * @param {string} eventType - Event type
   * @param {Function} handler - Event handler (must be named function)
   */
  once(accountId, eventType, handler) {
    const emitter = this._getAccountEmitter(accountId);
    emitter.once(eventType, handler);
  }

  /**
   * Remove a specific handler for an account's events.
   *
   * @param {string} accountId - Account ID
   * @param {string} eventType - Event type
   * @param {Function} handler - Event handler to remove
   */
  off(accountId, eventType, handler) {
    const emitter = this.accountEmitters.get(accountId);
    if (emitter) {
      emitter.off(eventType, handler);
    }
  }

  /**
   * Remove all handlers for an account by explicitly removing each one.
   * NEVER uses removeAllListeners() per Outcome C.
   *
   * @param {string} accountId - Account ID
   */
  clearAccountHandlers(accountId) {
    const emitter = this.accountEmitters.get(accountId);
    if (emitter) {
      // Remove each event type's listeners one by one
      for (const eventType of Object.values(EventType)) {
        const listeners = emitter.listeners(eventType);
        for (const listener of listeners) {
          emitter.off(eventType, listener);
        }
      }
      this.accountEmitters.delete(accountId);
    }
  }

  /**
   * Register a global handler (receives events from all accounts).
   *
   * @param {string} eventType - Event type
   * @param {Function} handler - Event handler (must be named function)
   */
  onGlobal(eventType, handler) {
    this.globalEmitter.on(eventType, handler);
  }

  /**
   * Remove a global handler.
   *
   * @param {string} eventType - Event type
   * @param {Function} handler - Event handler
   */
  offGlobal(eventType, handler) {
    this.globalEmitter.off(eventType, handler);
  }

  /**
   * Dispatch an event to the appropriate account and global handlers.
   *
   * @param {string} accountId - Account ID
   * @param {string} eventType - Event type
   * @param {Object} data - Event data
   */
  dispatch(accountId, eventType, data) {
    const eventData = {
      accountId,
      eventType,
      timestamp: clock.now(),
      ...data
    };

    // Track metrics
    this._trackEvent(accountId, eventType);

    // Dispatch to account-specific handlers
    const emitter = this.accountEmitters.get(accountId);
    if (emitter) {
      emitter.emit(eventType, eventData);
    }

    // Dispatch to global handlers
    this.globalEmitter.emit(eventType, eventData);
  }

  /**
   * Track event for metrics.
   *
   * @param {string} accountId - Account ID
   * @param {string} eventType - Event type
   */
  _trackEvent(accountId, eventType) {
    const key = `${accountId}:${eventType}`;

    const count = this.eventCounts.get(key) || 0;
    this.eventCounts.set(key, count + 1);

    this.lastEventAt.set(key, clock.now());
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // OUTCOME C: IBKR CLIENT REGISTRATION
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Register all IBKR event listeners on a client.
   * This is the ONLY place IBKR listeners are registered.
   * Implements Outcome C: teardown before registering.
   *
   * @param {string} accountId - Account ID
   * @param {IBApi} client - IBApi client instance
   */
  registerIBKRListeners(accountId, client) {
    // First, unregister any existing handlers for this client
    this.unregisterIBKRListeners(client);

    const { EventName } = require('@stoqey/ib');

    // Create handler storage for this client
    const handlers = new Map();
    this._clientHandlers.set(client, handlers);

    const dispatcher = this;

    // ─────────────────────────────────────────────────────────────────────────
    // Connection Events
    // ─────────────────────────────────────────────────────────────────────────

    function handleConnected() {
      dispatcher.dispatch(accountId, EventType.CONNECTED, {});
    }
    handlers.set(EventName.connected, handleConnected);
    client.on(EventName.connected, handleConnected);

    function handleDisconnected() {
      dispatcher.dispatch(accountId, EventType.DISCONNECTED, {});
    }
    handlers.set(EventName.disconnected, handleDisconnected);
    client.on(EventName.disconnected, handleDisconnected);

    function handleServer(version, connectionTime) {
      dispatcher.dispatch(accountId, EventType.SERVER, {
        version,
        connectionTime
      });
    }
    handlers.set(EventName.server, handleServer);
    client.on(EventName.server, handleServer);

    function handleNextValidId(orderId) {
      dispatcher.dispatch(accountId, EventType.NEXT_VALID_ID, { orderId });
    }
    handlers.set(EventName.nextValidId, handleNextValidId);
    client.on(EventName.nextValidId, handleNextValidId);

    function handleManagedAccounts(accountsList) {
      dispatcher.dispatch(accountId, EventType.MANAGED_ACCOUNTS, { accountsList });
    }
    handlers.set(EventName.managedAccounts, handleManagedAccounts);
    client.on(EventName.managedAccounts, handleManagedAccounts);

    function handleCurrentTime(time) {
      dispatcher.dispatch(accountId, EventType.CURRENT_TIME, { time });
    }
    handlers.set(EventName.currentTime, handleCurrentTime);
    client.on(EventName.currentTime, handleCurrentTime);

    // ─────────────────────────────────────────────────────────────────────────
    // Error Events
    // ─────────────────────────────────────────────────────────────────────────

    function handleError(err, code, reqId) {
      dispatcher.dispatch(accountId, EventType.ERROR, {
        error: err,
        code,
        reqId
      });
    }
    handlers.set(EventName.error, handleError);
    client.on(EventName.error, handleError);

    // ─────────────────────────────────────────────────────────────────────────
    // Position Events
    // ─────────────────────────────────────────────────────────────────────────

    function handlePosition(account, contract, pos, avgCost) {
      dispatcher.dispatch(accountId, EventType.POSITION, {
        account,
        contract,
        position: pos,
        avgCost
      });
    }
    handlers.set(EventName.position, handlePosition);
    client.on(EventName.position, handlePosition);

    function handlePositionEnd() {
      dispatcher.dispatch(accountId, EventType.POSITION_END, {});
    }
    handlers.set(EventName.positionEnd, handlePositionEnd);
    client.on(EventName.positionEnd, handlePositionEnd);

    // ─────────────────────────────────────────────────────────────────────────
    // Order Events
    // ─────────────────────────────────────────────────────────────────────────

    function handleOrderStatus(orderId, status, filled, remaining, avgFillPrice, permId, parentId, lastFillPrice, clientId, whyHeld, mktCapPrice) {
      dispatcher.dispatch(accountId, EventType.ORDER_STATUS, {
        orderId,
        status,
        filled,
        remaining,
        avgFillPrice,
        permId,
        parentId,
        lastFillPrice,
        clientId,
        whyHeld,
        mktCapPrice
      });
    }
    handlers.set(EventName.orderStatus, handleOrderStatus);
    client.on(EventName.orderStatus, handleOrderStatus);

    function handleOpenOrder(orderId, contract, order, orderState) {
      dispatcher.dispatch(accountId, EventType.OPEN_ORDER, {
        orderId,
        contract,
        order,
        orderState
      });
    }
    handlers.set(EventName.openOrder, handleOpenOrder);
    client.on(EventName.openOrder, handleOpenOrder);

    function handleOpenOrderEnd() {
      dispatcher.dispatch(accountId, EventType.OPEN_ORDER_END, {});
    }
    handlers.set(EventName.openOrderEnd, handleOpenOrderEnd);
    client.on(EventName.openOrderEnd, handleOpenOrderEnd);

    function handleExecDetails(reqId, contract, execution) {
      dispatcher.dispatch(accountId, EventType.EXEC_DETAILS, {
        reqId,
        contract,
        execution
      });
    }
    handlers.set(EventName.execDetails, handleExecDetails);
    client.on(EventName.execDetails, handleExecDetails);

    function handleExecDetailsEnd(reqId) {
      dispatcher.dispatch(accountId, EventType.EXEC_DETAILS_END, { reqId });
    }
    handlers.set(EventName.execDetailsEnd, handleExecDetailsEnd);
    client.on(EventName.execDetailsEnd, handleExecDetailsEnd);

    function handleCommissionReport(commissionReport) {
      dispatcher.dispatch(accountId, EventType.COMMISSION_REPORT, { commissionReport });
    }
    handlers.set(EventName.commissionReport, handleCommissionReport);
    client.on(EventName.commissionReport, handleCommissionReport);

    // ─────────────────────────────────────────────────────────────────────────
    // Account Events
    // ─────────────────────────────────────────────────────────────────────────

    function handleAccountSummary(reqId, account, tag, value, currency) {
      dispatcher.dispatch(accountId, EventType.ACCOUNT_SUMMARY, {
        reqId,
        account,
        tag,
        value,
        currency
      });
    }
    handlers.set(EventName.accountSummary, handleAccountSummary);
    client.on(EventName.accountSummary, handleAccountSummary);

    function handleAccountSummaryEnd(reqId) {
      dispatcher.dispatch(accountId, EventType.ACCOUNT_SUMMARY_END, { reqId });
    }
    handlers.set(EventName.accountSummaryEnd, handleAccountSummaryEnd);
    client.on(EventName.accountSummaryEnd, handleAccountSummaryEnd);

    function handleUpdateAccountValue(key, value, currency, accountName) {
      dispatcher.dispatch(accountId, EventType.ACCOUNT_UPDATE, {
        key,
        value,
        currency,
        accountName
      });
    }
    handlers.set(EventName.updateAccountValue, handleUpdateAccountValue);
    client.on(EventName.updateAccountValue, handleUpdateAccountValue);

    function handleAccountDownloadEnd(accountName) {
      dispatcher.dispatch(accountId, EventType.ACCOUNT_UPDATE_END, { accountName });
    }
    handlers.set(EventName.accountDownloadEnd, handleAccountDownloadEnd);
    client.on(EventName.accountDownloadEnd, handleAccountDownloadEnd);

    // ─────────────────────────────────────────────────────────────────────────
    // Contract Events
    // ─────────────────────────────────────────────────────────────────────────

    function handleContractDetails(reqId, contractDetails) {
      dispatcher.dispatch(accountId, EventType.CONTRACT_DETAILS, {
        reqId,
        contractDetails
      });
    }
    handlers.set(EventName.contractDetails, handleContractDetails);
    client.on(EventName.contractDetails, handleContractDetails);

    function handleContractDetailsEnd(reqId) {
      dispatcher.dispatch(accountId, EventType.CONTRACT_DETAILS_END, { reqId });
    }
    handlers.set(EventName.contractDetailsEnd, handleContractDetailsEnd);
    client.on(EventName.contractDetailsEnd, handleContractDetailsEnd);

    // ─────────────────────────────────────────────────────────────────────────
    // Market Data Events
    // ─────────────────────────────────────────────────────────────────────────

    function handleTickPrice(tickerId, field, value, attribs) {
      dispatcher.dispatch(accountId, EventType.TICK_PRICE, {
        tickerId,
        field,
        value,
        attribs
      });
    }
    handlers.set(EventName.tickPrice, handleTickPrice);
    client.on(EventName.tickPrice, handleTickPrice);

    function handleTickSize(tickerId, field, value) {
      dispatcher.dispatch(accountId, EventType.TICK_SIZE, {
        tickerId,
        field,
        value
      });
    }
    handlers.set(EventName.tickSize, handleTickSize);
    client.on(EventName.tickSize, handleTickSize);

    function handleTickString(tickerId, field, value) {
      dispatcher.dispatch(accountId, EventType.TICK_STRING, {
        tickerId,
        field,
        value
      });
    }
    handlers.set(EventName.tickString, handleTickString);
    client.on(EventName.tickString, handleTickString);

    function handleTickGeneric(tickerId, field, value) {
      dispatcher.dispatch(accountId, EventType.TICK_GENERIC, {
        tickerId,
        field,
        value
      });
    }
    handlers.set(EventName.tickGeneric, handleTickGeneric);
    client.on(EventName.tickGeneric, handleTickGeneric);

    function handleMarketDataType(reqId, marketDataType) {
      dispatcher.dispatch(accountId, EventType.MARKET_DATA_TYPE, {
        reqId,
        marketDataType
      });
    }
    handlers.set(EventName.marketDataType, handleMarketDataType);
    client.on(EventName.marketDataType, handleMarketDataType);

    function handleRealtimeBar(reqId, time, open, high, low, close, volume, wap, count) {
      dispatcher.dispatch(accountId, EventType.REALTIME_BAR, {
        reqId,
        time,
        open,
        high,
        low,
        close,
        volume,
        wap,
        count
      });
    }
    handlers.set(EventName.realtimeBar, handleRealtimeBar);
    client.on(EventName.realtimeBar, handleRealtimeBar);

    // @stoqey/ib 1.6.x emits historical bars as positional arguments, one
    // call per bar, and marks the end of an answer with one more call whose
    // time is "finished-<start>-<end>" (it never emits historicalDataEnd).
    // Consumers get {reqId, bar} objects and a HISTORICAL_DATA_END event.
    function historicalBar(time, open, high, low, close, volume, count, WAP) {
      return { time, open, high, low, close, volume, count, wap: WAP };
    }

    function handleHistoricalData(reqId, time, open, high, low, close, volume, count, WAP) {
      if (typeof time === 'string' && time.startsWith('finished')) {
        // "finished-<start>-<end>"; dates may contain spaces but not dashes
        const parts = time.split('-');
        dispatcher.dispatch(accountId, EventType.HISTORICAL_DATA_END, {
          reqId,
          start: parts[1] || null,
          end: parts[2] || null
        });
        return;
      }
      dispatcher.dispatch(accountId, EventType.HISTORICAL_DATA, {
        reqId,
        bar: historicalBar(time, open, high, low, close, volume, count, WAP)
      });
    }
    handlers.set(EventName.historicalData, handleHistoricalData);
    client.on(EventName.historicalData, handleHistoricalData);

    // Kept for library versions that do emit a separate end event
    function handleHistoricalDataEnd(reqId, start, end) {
      dispatcher.dispatch(accountId, EventType.HISTORICAL_DATA_END, {
        reqId,
        start,
        end
      });
    }
    handlers.set(EventName.historicalDataEnd, handleHistoricalDataEnd);
    client.on(EventName.historicalDataEnd, handleHistoricalDataEnd);

    function handleHistoricalDataUpdate(reqId, time, open, high, low, close, volume, count, WAP) {
      dispatcher.dispatch(accountId, EventType.HISTORICAL_DATA_UPDATE, {
        reqId,
        bar: historicalBar(time, open, high, low, close, volume, count, WAP)
      });
    }
    handlers.set(EventName.historicalDataUpdate, handleHistoricalDataUpdate);
    client.on(EventName.historicalDataUpdate, handleHistoricalDataUpdate);

    console.log(`[EventDispatcher] Registered ${handlers.size} IBKR listeners for account ${accountId}`);
  }

  /**
   * Unregister all IBKR event listeners from a client.
   * Removes each listener explicitly by name (never removeAllListeners).
   *
   * @param {IBApi} client - IBApi client instance
   */
  unregisterIBKRListeners(client) {
    const handlers = this._clientHandlers.get(client);
    if (!handlers) {
      return;
    }

    let count = 0;
    for (const [eventName, handler] of handlers) {
      client.removeListener(eventName, handler);
      count++;
    }

    this._clientHandlers.delete(client);
    console.log(`[EventDispatcher] Unregistered ${count} IBKR listeners`);
  }

  /**
   * Get listener count for an IBKR client.
   *
   * @param {IBApi} client - IBApi client instance
   * @returns {number} Number of registered handlers
   */
  getIBKRListenerCount(client) {
    const handlers = this._clientHandlers.get(client);
    return handlers ? handlers.size : 0;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // STATISTICS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Get listener count for an account.
   *
   * @param {string} accountId - Account ID
   * @returns {number} Total listener count
   */
  getListenerCount(accountId) {
    const emitter = this.accountEmitters.get(accountId);
    if (!emitter) return 0;

    let total = 0;
    for (const eventType of Object.values(EventType)) {
      total += emitter.listenerCount(eventType);
    }
    return total;
  }

  /**
   * Get event statistics for an account.
   *
   * @param {string} accountId - Account ID
   * @returns {Object} Event statistics
   */
  getEventStats(accountId) {
    const stats = {
      accountId,
      listeners: this.getListenerCount(accountId),
      events: {}
    };

    for (const [key, count] of this.eventCounts) {
      if (key.startsWith(`${accountId}:`)) {
        const eventType = key.split(':')[1];
        stats.events[eventType] = {
          count,
          lastAt: this.lastEventAt.get(key)
        };
      }
    }

    return stats;
  }

  /**
   * Get global event statistics.
   *
   * @returns {Object} Global statistics
   */
  getGlobalStats() {
    return {
      accountCount: this.accountEmitters.size,
      globalListeners: this._getGlobalListenerCount(),
      totalEvents: this._getTotalEventCount(),
      ibkrClients: this._clientHandlers.size
    };
  }

  /**
   * Get global listener count.
   */
  _getGlobalListenerCount() {
    let total = 0;
    for (const eventType of Object.values(EventType)) {
      total += this.globalEmitter.listenerCount(eventType);
    }
    return total;
  }

  /**
   * Get total event count.
   */
  _getTotalEventCount() {
    let total = 0;
    for (const count of this.eventCounts.values()) {
      total += count;
    }
    return total;
  }

  /**
   * Reset event counters.
   */
  resetCounters() {
    this.eventCounts.clear();
    this.lastEventAt.clear();
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// SINGLETON INSTANCE
// ═══════════════════════════════════════════════════════════════════════════

const dispatcher = new EventDispatcher();

module.exports = {
  EventType,
  EventDispatcher,
  dispatcher
};
