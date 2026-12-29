'use strict';

/**
 * Trading Session Runner - Phase 1.1 + 0.5.4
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
 * Phase 0.5.4 FIXES:
 * - Subscription REQUESTED is not subscription STREAMING
 * - A subscription that never streams is a SILENT FAILURE
 * - Now tracks FIRST BAR per symbol as confirmation
 * - ALL symbols must confirm before state = RUNNING
 * - Timeout NAMES outstanding symbols (not just "timeout")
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
const tripwireManager = require('../tripwire/manager');
const barEvents = require('../data/bar-events');

// Session states
const SessionState = {
  CREATED: 'created',
  STARTING: 'starting',
  AWAITING_BARS: 'awaiting_bars', // Phase 0.5.4: Subscribed but waiting for first bars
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
    this.pipelines = []; // one per strategy instance (Hookup H7.1)
    this.orderManager = null;

    // Session state
    this.state = SessionState.CREATED;
    this.startedAt = null;
    this.stoppedAt = null;
    this.lastBarAt = null; // when the last 5-second bar arrived

    // Real-time bar subscription
    this.symbolSubscriptions = new Map(); // symbol -> { conId, reqId }
    this._nextReqId = 2000; // Separate from snapshot quote reqIds

    // Phase 0.5.4: Bar confirmation tracking
    // Subscription REQUESTED is not subscription STREAMING.
    // A subscription whose request succeeds but never streams is a silent failure.
    this._pendingBarConfirmations = new Set(); // symbols awaiting first bar
    this._confirmedSymbols = new Set(); // symbols that have received at least one bar
    this._barConfirmationTimeoutId = null;
    this._onBarConfirmationTimeout = null; // callback for timeout (mode cause)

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
      // Phase 0.5.4: Bar confirmation timeout = bar period + 50% margin
      // If no first bar within this time, raise mode cause
      barConfirmationTimeoutMs: options.barConfirmationTimeoutMs ||
        ((options.barSizeSeconds || 5) * 1000 * 1.5),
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
    this.pipelines = components.pipelines || (components.pipeline ? [components.pipeline] : []);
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
   * @param {Function} [options.cancelRealTimeBars] - Function to cancel real-time bars
   * @param {Function} [options.cancelMktData] - Function to cancel market data
   * @returns {Promise<Object>} Start result
   */
  async start({ requestRealTimeBars, requestMktData, requestMarketDataType, cancelRealTimeBars, cancelMktData }) {
    // A failed start can be tried again: drop what it left behind first
    if (this.state === SessionState.ERROR) this.stop({ cancelRealTimeBars, cancelMktData });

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
        const gateResult = await this.marketDataGate.check(requestMarketDataType, this._probe(requestMktData, cancelMktData));

        // The market closed while IBKR was answering
        if (this.state !== SessionState.STARTING) {
          return { started: false, reason: `Stopped while starting: ${this.state}` };
        }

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

      // Phase 0.5.4: Clear any previous confirmation state
      this._pendingBarConfirmations.clear();
      this._confirmedSymbols.clear();
      if (this._barConfirmationTimeoutId) {
        clearTimeout(this._barConfirmationTimeoutId);
        this._barConfirmationTimeoutId = null;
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

          // Phase 0.5.4: Track this symbol as awaiting first bar
          this._pendingBarConfirmations.add(symbol);

          requestRealTimeBars(reqId, {
            conId,
            symbol,
            secType: 'STK',
            exchange: 'SMART',
            currency: 'USD'
          }, '', this.config.barSizeSeconds, 'TRADES', false);

          console.log(`[SessionRunner:${this.accountId}] Subscribed to ${this.config.barSizeSeconds}s bars for ${symbol} (reqId: ${reqId}) - awaiting first bar`);
        }
      }

      // Phase 0.5.4: Set state to AWAITING_BARS, not RUNNING
      // Subscription REQUESTED is not subscription STREAMING!
      if (this._pendingBarConfirmations.size > 0) {
        this.state = SessionState.AWAITING_BARS;
        console.log(`[SessionRunner:${this.accountId}] Awaiting first bars from: ${Array.from(this._pendingBarConfirmations).join(', ')}`);

        // Set up timeout to detect stuck subscriptions
        this._barConfirmationTimeoutId = setTimeout(() => {
          this._handleBarConfirmationTimeout();
        }, this.config.barConfirmationTimeoutMs);
      } else {
        // No symbols to wait for (edge case: empty symbols array)
        this.state = SessionState.RUNNING;
        console.log(`[SessionRunner:${this.accountId}] Session started (no bar subscriptions)`);
      }

      return { started: true, awaitingBars: this._pendingBarConfirmations.size };

    } catch (err) {
      this.state = SessionState.ERROR;
      console.error(`[SessionRunner:${this.accountId}] Start error:`, err.message);
      return { started: false, reason: err.message };
    }
  }

  /** The gate's probe: quotes for the first symbol, under the gate's own request id. */
  _probe(requestMktData, cancelMktData) {
    const first = this.config.symbols[0];
    if (!requestMktData || !first) return {};
    return {
      request: (reqId) => requestMktData(reqId, {
        conId: first.conId, symbol: first.symbol, secType: 'STK', exchange: 'SMART', currency: 'USD'
      }),
      cancel: cancelMktData
    };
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
    // Phase 0.5.4: Allow stop from AWAITING_BARS state too. Also while starting
    // and after an error, or one failed start would block every later one.
    if (![SessionState.RUNNING, SessionState.AWAITING_BARS, SessionState.STARTING, SessionState.ERROR].includes(this.state)) {
      return { stopped: false, reason: `Not running: ${this.state}` };
    }

    this.state = SessionState.STOPPING;

    // Phase 0.5.4: Clear bar confirmation timeout
    if (this._barConfirmationTimeoutId) {
      clearTimeout(this._barConfirmationTimeoutId);
      this._barConfirmationTimeoutId = null;
    }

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
   * Phase 0.5.4: First bar confirms subscription is STREAMING.
   * This is where bar-close evaluation happens.
   */
  _onRealtimeBar(event) {
    // Phase 0.5.4: Accept bars in AWAITING_BARS state (for confirmation)
    if (this.state !== SessionState.RUNNING && this.state !== SessionState.AWAITING_BARS) return;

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

    // Phase 0.5.4: Track first bar confirmation per symbol
    if (this._pendingBarConfirmations.has(symbol)) {
      this._pendingBarConfirmations.delete(symbol);
      this._confirmedSymbols.add(symbol);
      console.log(`[SessionRunner:${this.accountId}] FIRST BAR received for ${symbol} - subscription confirmed (${this._pendingBarConfirmations.size} remaining)`);

      // Check if ALL symbols are now confirmed
      if (this._pendingBarConfirmations.size === 0 && this.state === SessionState.AWAITING_BARS) {
        // Clear timeout
        if (this._barConfirmationTimeoutId) {
          clearTimeout(this._barConfirmationTimeoutId);
          this._barConfirmationTimeoutId = null;
        }

        this.state = SessionState.RUNNING;
        console.log(`[SessionRunner:${this.accountId}] ALL bar subscriptions confirmed - session now RUNNING`);
      }
    }

    this.metrics.barsReceived++;
    this.lastBarAt = clock.now();

    // Hookup H3.2: tripwires before the strategy, so an exit is in flight
    // before the pipeline evaluates this bar (switch: hookup.h3_tripwires).
    try {
      tripwireManager.onBar({ accountId: this.accountId, symbol, conId, close, high, low, barTimestamp: time * 1000 });
    } catch (err) {
      console.error(`[SessionRunner:${this.accountId}] Tripwire evaluation error for ${symbol}:`, err.message);
    }
    // Data quality (H5): staleness sees the bars strategies act on
    barEvents.emitBar({ symbol, timeframe: `${this.config.barSizeSeconds}s`, openTime: time * 1000, source: 'realtime' });

    // BAR CLOSE EVALUATION: every instance that trades this symbol, in turn.
    // One that throws never stops the ones after it.
    if (!this.config.evaluateOnBarClose) return;
    for (const pipeline of this.pipelines) {
      if (pipeline.symbols && !pipeline.symbols.includes(symbol)) continue;
      try {
        const result = pipeline.evaluate({
          symbol,
          conId,
          barTimestamp: time * 1000, // Convert to milliseconds
          bar: { open, high, low, close, volume, wap, count }
        });

        this.metrics.evaluations++;

        if (result.outcome === 'orders_submitted') {
          this.metrics.ordersSubmitted++;
        }

      } catch (err) {
        this.metrics.errors++;
        console.error(`[SessionRunner:${this.accountId}] Evaluation error for ${pipeline.instanceId || 'pipeline'} on ${symbol}:`, err.message);
      }
    }
  }

  /**
   * Phase 0.5.4: Handle bar confirmation timeout.
   *
   * If we don't receive first bars within the timeout period,
   * this is a SILENT FAILURE - no error, no data, no evaluations.
   * We must name the outstanding symbols and raise a mode cause.
   */
  _handleBarConfirmationTimeout() {
    if (this._pendingBarConfirmations.size === 0) return;

    const outstanding = Array.from(this._pendingBarConfirmations);
    const confirmed = Array.from(this._confirmedSymbols);

    const reason = `Bar confirmation timeout: No first bar received within ${this.config.barConfirmationTimeoutMs}ms. ` +
      `Outstanding: [${outstanding.join(', ')}]. Confirmed: [${confirmed.join(', ') || 'none'}]`;

    console.error(`[SessionRunner:${this.accountId}] *** BAR CONFIRMATION TIMEOUT ***`);
    console.error(`[SessionRunner:${this.accountId}] ${reason}`);
    console.error(`[SessionRunner:${this.accountId}] This is a SILENT FAILURE - subscriptions requested but not streaming!`);

    this.state = SessionState.ERROR;
    this._barConfirmationTimeoutId = null;

    // Call timeout callback if provided (for mode cause)
    if (this._onBarConfirmationTimeout) {
      this._onBarConfirmationTimeout({
        accountId: this.accountId,
        outstanding,
        confirmed,
        reason,
        timeoutMs: this.config.barConfirmationTimeoutMs
      });
    }
  }

  /**
   * Set callback for bar confirmation timeout.
   *
   * Phase 0.5.4: Called when bar subscriptions time out without receiving first bar.
   *
   * @param {Function} callback - Function to call on timeout
   */
  setOnBarConfirmationTimeout(callback) {
    this._onBarConfirmationTimeout = callback;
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

    // The real order manager subscribes to order events itself (wireAccount);
    // forwarding here as well would process every event twice.
    if (this._orderManagerSelfWired()) return;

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

    // Hookup H3.1: arm / resize / disarm tripwires once the fill is applied
    try { tripwireManager.onExecution(this.accountId); } catch (err) { /* logged by the manager */ }

    if (this._orderManagerSelfWired()) return;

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

    if (this._orderManagerSelfWired()) return;

    // Wire to order manager ack handler if available
    if (this.orderManager && this.orderManager.handleAck && orderId) {
      this.orderManager.handleAck(orderId, orderId); // clientOrderId, brokerId
    }
  }

  _orderManagerSelfWired() {
    return Boolean(this.orderManager && typeof this.orderManager.isWired === 'function' &&
      this.orderManager.isWired(this.accountId));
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
      isAwaitingBars: this.state === SessionState.AWAITING_BARS,
      startedAt: this.startedAt,
      stoppedAt: this.stoppedAt,
      lastBarAt: this.lastBarAt,
      uptime: this.startedAt && this.state === SessionState.RUNNING
        ? clock.now() - this.startedAt
        : null,
      subscriptions: Array.from(this.symbolSubscriptions.keys()),
      // Phase 0.5.4: Bar confirmation status
      barConfirmation: {
        pending: Array.from(this._pendingBarConfirmations),
        confirmed: Array.from(this._confirmedSymbols),
        allConfirmed: this._pendingBarConfirmations.size === 0 && this._confirmedSymbols.size > 0
      },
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
      hasBarConfirmationTimeoutHandler: this._onBarConfirmationTimeout !== null,
      orderManagerConnected: this.orderManager !== null,
      pipelineConnected: this.pipelines.length > 0,
      instances: this.pipelines.map(p => p.instanceId).filter(Boolean)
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

    // Phase 0.5.4: Clear bar confirmation state
    this._pendingBarConfirmations.clear();
    this._confirmedSymbols.clear();
    if (this._barConfirmationTimeoutId) {
      clearTimeout(this._barConfirmationTimeoutId);
      this._barConfirmationTimeoutId = null;
    }
    this._onBarConfirmationTimeout = null;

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
