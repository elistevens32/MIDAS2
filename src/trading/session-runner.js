'use strict';

/**
 * Trading Session Runner - Phase 1.1
 *
 * Orchestrates the trading session:
 * - Subscribes to 5-second real-time bars
 * - Evaluates strategies on bar CLOSE
 * - Wires IBKR event handlers to order manager
 *
 * CRITICAL:
 * - Evaluates on BAR CLOSE, not scheduler ticks (per V2Plan2.0)
 * - MIDAS_NO_TRADE must be checked before any order submission
 * - All handlers wired through event dispatcher
 *
 * Real-time bar format from IBKR:
 * - time: Unix timestamp (seconds)
 * - open, high, low, close: prices
 * - volume: bar volume
 * - wap: weighted average price
 * - count: number of trades
 */

const clock = require('../core/clock');
const { dispatcher, EventType } = require('../broker/event-dispatcher');
const { MarketDataGate } = require('./market-data-gate');
const { SnapshotQuoteManager } = require('./snapshot-quote');
const { MARKET_DATA_TYPES } = require('../broker/market-data-type');

// Session states
const SessionState = {
  CREATED: 'created',
  STARTING: 'starting',
  RUNNING: 'running',
  STOPPING: 'stopping',
  STOPPED: 'stopped',
  ERROR: 'error'
};

/**
 * Session Runner
 *
 * Manages the trading session lifecycle and bar-close evaluation.
 */
class SessionRunner {
  constructor(options = {}) {
    this.accountId = options.accountId || 'default';
    this.instanceId = options.instanceId || `session-${Date.now()}`;

    // Components
    this.marketDataGate = null;
    this.snapshotManager = null;
    this.pipeline = null;
    this.orderManager = null;

    // Session state
    this.state = SessionState.CREATED;
    this.startedAt = null;
    this.stoppedAt = null;

    // Real-time bar subscription
    this.symbolSubscriptions = new Map(); // symbol -> { conId, reqId }
    this._nextReqId = 2000; // Separate from snapshot quote reqIds

    // Metrics
    this.metrics = {
      barsReceived: 0,
      evaluations: 0,
      ordersSubmitted: 0,
      errors: 0
    };

    // Bound event handlers (for proper removal)
    this._handleRealtimeBar = this._onRealtimeBar.bind(this);
    this._handleOrderStatus = this._onOrderStatus.bind(this);
    this._handleExecDetails = this._onExecDetails.bind(this);
    this._handleOpenOrder = this._onOpenOrder.bind(this);
    this._handleMarketDataType = this._onMarketDataType.bind(this);

    // Configuration
    this.config = {
      barSizeSeconds: options.barSizeSeconds || 5,
      symbols: options.symbols || [],
      evaluateOnBarClose: true,
      ...options
    };

    // Handlers registered flag
    this._handlersRegistered = false;
  }

  /**
   * Initialize the session with components.
   *
   * @param {Object} components - Session components
   */
  init(components) {
    this.marketDataGate = components.marketDataGate || new MarketDataGate({ accountId: this.accountId });
    this.snapshotManager = components.snapshotManager || new SnapshotQuoteManager({ accountId: this.accountId });
    this.pipeline = components.pipeline;
    this.orderManager = components.orderManager;

    console.log(`[SessionRunner:${this.accountId}] Initialized`);
  }

  /**
   * Register event handlers with the dispatcher.
   */
  registerHandlers() {
    if (this._handlersRegistered) return;

    // Register bar handler
    dispatcher.on(this.accountId, EventType.REALTIME_BAR, this._handleRealtimeBar);

    // Register market data type handler
    dispatcher.on(this.accountId, EventType.MARKET_DATA_TYPE, this._handleMarketDataType);

    // Register order handlers (Phase 1.3)
    dispatcher.on(this.accountId, EventType.ORDER_STATUS, this._handleOrderStatus);
    dispatcher.on(this.accountId, EventType.EXEC_DETAILS, this._handleExecDetails);
    dispatcher.on(this.accountId, EventType.OPEN_ORDER, this._handleOpenOrder);

    // Initialize component handlers
    if (this.marketDataGate) {
      this.marketDataGate.registerHandlers();
    }
    if (this.snapshotManager) {
      this.snapshotManager.registerHandlers();
    }

    this._handlersRegistered = true;
    console.log(`[SessionRunner:${this.accountId}] Event handlers registered`);
  }

  /**
   * Unregister event handlers from the dispatcher.
   */
  unregisterHandlers() {
    if (!this._handlersRegistered) return;

    // Unregister bar handler
    dispatcher.off(this.accountId, EventType.REALTIME_BAR, this._handleRealtimeBar);

    // Unregister market data type handler
    dispatcher.off(this.accountId, EventType.MARKET_DATA_TYPE, this._handleMarketDataType);

    // Unregister order handlers
    dispatcher.off(this.accountId, EventType.ORDER_STATUS, this._handleOrderStatus);
    dispatcher.off(this.accountId, EventType.EXEC_DETAILS, this._handleExecDetails);
    dispatcher.off(this.accountId, EventType.OPEN_ORDER, this._handleOpenOrder);

    // Unregister component handlers
    if (this.marketDataGate) {
      this.marketDataGate.unregisterHandlers();
    }
    if (this.snapshotManager) {
      this.snapshotManager.unregisterHandlers();
    }

    this._handlersRegistered = false;
    console.log(`[SessionRunner:${this.accountId}] Event handlers unregistered`);
  }

  /**
   * Start the trading session.
   *
   * @param {Object} options - Start options
   * @param {Function} options.requestRealTimeBars - Function to call reqRealTimeBars
   * @param {Function} options.requestMktData - Function to call reqMktData
   * @param {Function} options.requestMarketDataType - Function to request market data type
   * @returns {Promise<Object>} Start result
   */
  async start({ requestRealTimeBars, requestMktData, requestMarketDataType }) {
    if (this.state !== SessionState.CREATED && this.state !== SessionState.STOPPED) {
      return { started: false, reason: `Invalid state: ${this.state}` };
    }

    this.state = SessionState.STARTING;
    this.startedAt = clock.now();

    try {
      // Register handlers
      this.registerHandlers();

      // Phase 0.5.2: Check market data type (HARD GATE)
      if (requestMarketDataType) {
        console.log(`[SessionRunner:${this.accountId}] Checking market data type...`);
        const gateResult = await this.marketDataGate.check(requestMarketDataType);

        if (!gateResult.passed) {
          this.state = SessionState.ERROR;
          console.error(`[SessionRunner:${this.accountId}] HARD GATE FAILED: ${gateResult.reason}`);
          return {
            started: false,
            reason: `Market data gate failed: ${gateResult.reason}`,
            gateResult
          };
        }
        console.log(`[SessionRunner:${this.accountId}] Market data gate PASSED`);
      }

      // Subscribe to real-time bars for each symbol
      for (const symbolConfig of this.config.symbols) {
        const { symbol, conId } = symbolConfig;

        // Subscribe to snapshot quotes (for bracket pricing)
        if (requestMktData) {
          this.snapshotManager.subscribe({
            symbol,
            conId,
            requestFn: requestMktData
          });
        }

        // Subscribe to real-time bars
        if (requestRealTimeBars) {
          const reqId = this._nextReqId++;
          this.symbolSubscriptions.set(symbol, { conId, reqId });

          requestRealTimeBars(reqId, {
            conId,
            symbol,
            secType: 'STK',
            exchange: 'SMART',
            currency: 'USD'
          }, '', this.config.barSizeSeconds, 'TRADES', false);

          console.log(`[SessionRunner:${this.accountId}] Subscribed to ${this.config.barSizeSeconds}s bars for ${symbol} (reqId: ${reqId})`);
        }
      }

      this.state = SessionState.RUNNING;
      console.log(`[SessionRunner:${this.accountId}] Session started`);

      return { started: true };

    } catch (err) {
      this.state = SessionState.ERROR;
      console.error(`[SessionRunner:${this.accountId}] Start error:`, err.message);
      return { started: false, reason: err.message };
    }
  }

  /**
   * Stop the trading session.
   *
   * @param {Object} options - Stop options
   * @param {Function} options.cancelRealTimeBars - Function to cancel real-time bars
   * @param {Function} options.cancelMktData - Function to cancel market data
   * @returns {Object} Stop result
   */
  stop({ cancelRealTimeBars, cancelMktData } = {}) {
    if (this.state !== SessionState.RUNNING) {
      return { stopped: false, reason: `Not running: ${this.state}` };
    }

    this.state = SessionState.STOPPING;

    // Cancel real-time bar subscriptions
    for (const [symbol, sub] of this.symbolSubscriptions) {
      if (cancelRealTimeBars) {
        cancelRealTimeBars(sub.reqId);
        console.log(`[SessionRunner:${this.accountId}] Cancelled ${symbol} bars (reqId: ${sub.reqId})`);
      }

      // Cancel snapshot quotes
      if (cancelMktData) {
        this.snapshotManager.unsubscribe(symbol, cancelMktData);
      }
    }

    this.symbolSubscriptions.clear();

    // Unregister handlers
    this.unregisterHandlers();

    this.state = SessionState.STOPPED;
    this.stoppedAt = clock.now();

    console.log(`[SessionRunner:${this.accountId}] Session stopped`);

    return {
      stopped: true,
      duration: this.stoppedAt - this.startedAt,
      metrics: this.metrics
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // EVENT HANDLERS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Handle real-time bar event.
   *
   * This is where bar-close evaluation happens.
   */
  _onRealtimeBar(event) {
    if (this.state !== SessionState.RUNNING) return;

    const { reqId, time, open, high, low, close, volume, wap, count } = event;

    // Find symbol for this reqId
    let symbol = null;
    let conId = null;
    for (const [sym, sub] of this.symbolSubscriptions) {
      if (sub.reqId === reqId) {
        symbol = sym;
        conId = sub.conId;
        break;
      }
    }

    if (!symbol) {
      console.warn(`[SessionRunner:${this.accountId}] Unknown bar reqId: ${reqId}`);
      return;
    }

    this.metrics.barsReceived++;

    // BAR CLOSE EVALUATION
    if (this.config.evaluateOnBarClose && this.pipeline) {
      try {
        const result = this.pipeline.evaluate({
          symbol,
          conId,
          barTimestamp: time * 1000 // Convert to milliseconds
        });

        this.metrics.evaluations++;

        if (result.outcome === 'orders_submitted') {
          this.metrics.ordersSubmitted++;
        }

      } catch (err) {
        this.metrics.errors++;
        console.error(`[SessionRunner:${this.accountId}] Evaluation error for ${symbol}:`, err.message);
      }
    }
  }

  /**
   * Handle market data type event.
   */
  _onMarketDataType(event) {
    // Market data gate handles this directly
    // Log for visibility
    const { marketDataType } = event;
    const typeName = marketDataType === MARKET_DATA_TYPES.LIVE ? 'LIVE' :
                     marketDataType === MARKET_DATA_TYPES.DELAYED ? 'DELAYED' :
                     marketDataType === MARKET_DATA_TYPES.FROZEN ? 'FROZEN' : 'UNKNOWN';

    console.log(`[SessionRunner:${this.accountId}] Market data type: ${typeName} (${marketDataType})`);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // ORDER HANDLERS (Phase 1.3)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Handle order status event.
   *
   * Wired to orderManager.handleStatusUpdate (Phase 1.3)
   */
  _onOrderStatus(event) {
    const {
      orderId, status, filled, remaining, avgFillPrice,
      permId, parentId, lastFillPrice, clientId, whyHeld
    } = event;

    console.log(`[SessionRunner:${this.accountId}] ORDER_STATUS: orderId=${orderId} status=${status} filled=${filled}`);

    // Wire to order manager if available
    if (this.orderManager && this.orderManager.handleStatusUpdate) {
      this.orderManager.handleStatusUpdate({
        clientOrderId: orderId,
        status,
        filled,
        remaining,
        avgFillPrice,
        whyHeld
      });
    }
  }

  /**
   * Handle execution details event.
   *
   * Wired to orderManager.handleFill (Phase 1.3)
   */
  _onExecDetails(event) {
    const { reqId, contract, execution } = event;

    console.log(`[SessionRunner:${this.accountId}] EXEC_DETAILS: execId=${execution?.execId} orderId=${execution?.orderId} shares=${execution?.shares}`);

    // Wire to order manager if available
    if (this.orderManager && this.orderManager.handleFill && execution) {
      this.orderManager.handleFill({
        clientOrderId: execution.orderId,
        executionId: execution.execId,
        quantity: execution.shares,
        avgPriceCents: Math.round(execution.price * 100),
        side: execution.side,
        time: execution.time
      });
    }
  }

  /**
   * Handle open order event.
   *
   * Wired to verify order acknowledgement (Phase 1.3)
   */
  _onOpenOrder(event) {
    const { orderId, contract, order, orderState } = event;

    console.log(`[SessionRunner:${this.accountId}] OPEN_ORDER: orderId=${orderId} status=${orderState?.status} symbol=${contract?.symbol}`);

    // Wire to order manager ack handler if available
    if (this.orderManager && this.orderManager.handleAck && orderId) {
      this.orderManager.handleAck(orderId, orderId); // clientOrderId, brokerId
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // STATUS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Get session status.
   *
   * @returns {Object} Session status
   */
  getStatus() {
    return {
      accountId: this.accountId,
      instanceId: this.instanceId,
      state: this.state,
      isRunning: this.state === SessionState.RUNNING,
      startedAt: this.startedAt,
      stoppedAt: this.stoppedAt,
      uptime: this.startedAt && this.state === SessionState.RUNNING
        ? clock.now() - this.startedAt
        : null,
      subscriptions: Array.from(this.symbolSubscriptions.keys()),
      metrics: this.metrics,
      marketDataGate: this.marketDataGate ? this.marketDataGate.getStatus() : null,
      snapshotManager: this.snapshotManager ? this.snapshotManager.getStatus() : null
    };
  }

  /**
   * Check if handlers are wired correctly.
   *
   * @returns {Object} Handler status
   */
  getHandlerStatus() {
    return {
      handlersRegistered: this._handlersRegistered,
      hasOrderStatusHandler: true,
      hasExecDetailsHandler: true,
      hasOpenOrderHandler: true,
      hasRealtimeBarHandler: true,
      hasMarketDataTypeHandler: true,
      orderManagerConnected: this.orderManager !== null,
      pipelineConnected: this.pipeline !== null
    };
  }

  /**
   * Reset session state (for testing).
   */
  reset() {
    this.state = SessionState.CREATED;
    this.startedAt = null;
    this.stoppedAt = null;
    this.symbolSubscriptions.clear();
    this.metrics = {
      barsReceived: 0,
      evaluations: 0,
      ordersSubmitted: 0,
      errors: 0
    };
    this._handlersRegistered = false;

    if (this.marketDataGate) {
      this.marketDataGate.reset();
    }
    if (this.snapshotManager) {
      this.snapshotManager.reset();
    }
  }
}

module.exports = {
  SessionRunner,
  SessionState
};
