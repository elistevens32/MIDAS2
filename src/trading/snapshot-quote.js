'use strict';

/**
 * Snapshot Quote Manager - Phase 0.5.1
 *
 * Provides live bid/ask/last price snapshots for bracket order construction.
 *
 * CRITICAL FOR CONTROL STRATEGY:
 * - No bracket can be built without a price reference
 * - Snapshot age is recorded when stop/target are computed (per-cycle metric)
 * - Stale data is detected and reported
 *
 * Tick Field IDs from IBKR API:
 * - 1 = Bid Price
 * - 2 = Ask Price
 * - 4 = Last Price
 * - 6 = High
 * - 7 = Low
 * - 9 = Close
 */

const clock = require('../core/clock');
const { dispatcher, EventType } = require('../broker/event-dispatcher');

// Tick field IDs
const TickType = {
  BID_PRICE: 1,
  ASK_PRICE: 2,
  LAST_PRICE: 4,
  HIGH: 6,
  LOW: 7,
  CLOSE: 9,
  BID_SIZE: 0,
  ASK_SIZE: 3,
  LAST_SIZE: 5
};

// Default staleness threshold (in milliseconds)
const DEFAULT_STALENESS_THRESHOLD_MS = 30000; // 30 seconds

/**
 * Snapshot Quote Manager
 *
 * Tracks live quotes for multiple symbols with snapshot age tracking.
 */
class SnapshotQuoteManager {
  constructor(options = {}) {
    this.accountId = options.accountId || 'default';
    this.stalenessThresholdMs = options.stalenessThresholdMs || DEFAULT_STALENESS_THRESHOLD_MS;

    // Quote storage: Map<symbol, QuoteState>
    this.quotes = new Map();

    // Request ID to symbol mapping
    this.reqIdToSymbol = new Map();
    this.symbolToReqId = new Map();

    // Next request ID (managed externally in production)
    this._nextReqId = 1000;

    // Event handlers (bound for proper removal)
    this._handleTickPrice = this._onTickPrice.bind(this);
    this._handleTickSize = this._onTickSize.bind(this);
    this._handleMarketDataType = this._onMarketDataType.bind(this);

    // Registered flag
    this._handlersRegistered = false;
  }

  /**
   * Register event handlers with the dispatcher.
   */
  registerHandlers() {
    if (this._handlersRegistered) return;

    dispatcher.on(this.accountId, EventType.TICK_PRICE, this._handleTickPrice);
    dispatcher.on(this.accountId, EventType.TICK_SIZE, this._handleTickSize);
    dispatcher.on(this.accountId, EventType.MARKET_DATA_TYPE, this._handleMarketDataType);

    this._handlersRegistered = true;
    console.log(`[SnapshotQuote:${this.accountId}] Event handlers registered`);
  }

  /**
   * Unregister event handlers from the dispatcher.
   */
  unregisterHandlers() {
    if (!this._handlersRegistered) return;

    dispatcher.off(this.accountId, EventType.TICK_PRICE, this._handleTickPrice);
    dispatcher.off(this.accountId, EventType.TICK_SIZE, this._handleTickSize);
    dispatcher.off(this.accountId, EventType.MARKET_DATA_TYPE, this._handleMarketDataType);

    this._handlersRegistered = false;
    console.log(`[SnapshotQuote:${this.accountId}] Event handlers unregistered`);
  }

  /**
   * Subscribe to market data for a symbol.
   *
   * @param {Object} options - Subscription options
   * @param {string} options.symbol - Symbol (e.g., 'SPY')
   * @param {number} options.conId - Contract ID
   * @param {Function} options.requestFn - Function to call reqMktData (injected)
   * @returns {Object} Subscription result
   */
  subscribe({ symbol, conId, requestFn }) {
    if (this.quotes.has(symbol)) {
      console.log(`[SnapshotQuote:${this.accountId}] Already subscribed to ${symbol}`);
      return { subscribed: false, alreadyActive: true, symbol };
    }

    const reqId = this._nextReqId++;

    // Initialize quote state
    this.quotes.set(symbol, {
      symbol,
      conId,
      reqId,
      bid: null,
      bidSize: null,
      ask: null,
      askSize: null,
      last: null,
      lastSize: null,
      high: null,
      low: null,
      close: null,
      bidUpdatedAt: null,
      askUpdatedAt: null,
      lastUpdatedAt: null,
      anyUpdateAt: null,
      marketDataType: null,
      subscribedAt: clock.now()
    });

    this.reqIdToSymbol.set(reqId, symbol);
    this.symbolToReqId.set(symbol, reqId);

    // Call the injected request function
    if (requestFn) {
      requestFn(reqId, { conId, symbol, secType: 'STK', exchange: 'SMART', currency: 'USD' });
    }

    console.log(`[SnapshotQuote:${this.accountId}] Subscribed to ${symbol} (reqId: ${reqId})`);
    return { subscribed: true, symbol, reqId };
  }

  /**
   * Unsubscribe from market data for a symbol.
   *
   * @param {string} symbol - Symbol
   * @param {Function} cancelFn - Function to call cancelMktData (injected)
   */
  unsubscribe(symbol, cancelFn) {
    const quote = this.quotes.get(symbol);
    if (!quote) {
      console.log(`[SnapshotQuote:${this.accountId}] Not subscribed to ${symbol}`);
      return;
    }

    const reqId = quote.reqId;

    // Call the injected cancel function
    if (cancelFn) {
      cancelFn(reqId);
    }

    this.quotes.delete(symbol);
    this.reqIdToSymbol.delete(reqId);
    this.symbolToReqId.delete(symbol);

    console.log(`[SnapshotQuote:${this.accountId}] Unsubscribed from ${symbol}`);
  }

  /**
   * Handle tick price event.
   */
  _onTickPrice(event) {
    const { tickerId, field, value } = event;
    const symbol = this.reqIdToSymbol.get(tickerId);
    if (!symbol) return;

    const quote = this.quotes.get(symbol);
    if (!quote) return;

    const now = clock.now();
    quote.anyUpdateAt = now;

    switch (field) {
      case TickType.BID_PRICE:
        quote.bid = value;
        quote.bidUpdatedAt = now;
        break;
      case TickType.ASK_PRICE:
        quote.ask = value;
        quote.askUpdatedAt = now;
        break;
      case TickType.LAST_PRICE:
        quote.last = value;
        quote.lastUpdatedAt = now;
        break;
      case TickType.HIGH:
        quote.high = value;
        break;
      case TickType.LOW:
        quote.low = value;
        break;
      case TickType.CLOSE:
        quote.close = value;
        break;
    }
  }

  /**
   * Handle tick size event.
   */
  _onTickSize(event) {
    const { tickerId, field, value } = event;
    const symbol = this.reqIdToSymbol.get(tickerId);
    if (!symbol) return;

    const quote = this.quotes.get(symbol);
    if (!quote) return;

    quote.anyUpdateAt = clock.now();

    switch (field) {
      case TickType.BID_SIZE:
        quote.bidSize = value;
        break;
      case TickType.ASK_SIZE:
        quote.askSize = value;
        break;
      case TickType.LAST_SIZE:
        quote.lastSize = value;
        break;
    }
  }

  /**
   * Handle market data type event.
   */
  _onMarketDataType(event) {
    const { reqId, marketDataType } = event;
    const symbol = this.reqIdToSymbol.get(reqId);
    if (!symbol) return;

    const quote = this.quotes.get(symbol);
    if (!quote) return;

    quote.marketDataType = marketDataType;
    quote.marketDataTypeUpdatedAt = clock.now();

    console.log(`[SnapshotQuote:${this.accountId}] Market data type for ${symbol}: ${marketDataType}`);
  }

  /**
   * Get the current quote snapshot for a symbol.
   *
   * Returns the snapshot with computed age for stop/target computation.
   *
   * @param {string} symbol - Symbol
   * @returns {Object|null} Quote snapshot with age
   */
  getSnapshot(symbol) {
    const quote = this.quotes.get(symbol);
    if (!quote) return null;

    const now = clock.now();

    // Compute ages
    const bidAgeMs = quote.bidUpdatedAt ? now - quote.bidUpdatedAt : null;
    const askAgeMs = quote.askUpdatedAt ? now - quote.askUpdatedAt : null;
    const lastAgeMs = quote.lastUpdatedAt ? now - quote.lastUpdatedAt : null;
    const anyAgeMs = quote.anyUpdateAt ? now - quote.anyUpdateAt : null;

    // The snapshot age is the time since the most recent update
    const snapshotAgeMs = anyAgeMs;

    // hasPricingData: bid AND ask are MANDATORY for bracket pricing
    // last is OPTIONAL — thin markets and after-hours often quote without recent trades
    // Decision recorded in MODULE_HOOKUP.md Phase 0.5.2
    const hasPricingData = quote.bid !== null && quote.ask !== null;

    // Compute which mandatory fields are missing (for error messages)
    const missingFields = [];
    if (quote.bid === null) missingFields.push('bid');
    if (quote.ask === null) missingFields.push('ask');

    return {
      symbol: quote.symbol,
      conId: quote.conId,
      bid: quote.bid,
      ask: quote.ask,
      last: quote.last,
      bidSize: quote.bidSize,
      askSize: quote.askSize,
      high: quote.high,
      low: quote.low,
      close: quote.close,
      marketDataType: quote.marketDataType,
      bidUpdatedAt: quote.bidUpdatedAt,
      askUpdatedAt: quote.askUpdatedAt,
      lastUpdatedAt: quote.lastUpdatedAt,
      snapshotAgeMs,
      bidAgeMs,
      askAgeMs,
      lastAgeMs,
      isStale: snapshotAgeMs !== null && snapshotAgeMs > this.stalenessThresholdMs,
      // DEPRECATED: hasAllPrices - use hasPricingData instead
      // Kept for backwards compatibility but will be removed
      hasAllPrices: hasPricingData,
      // NEW: hasPricingData - bid AND ask required, last optional
      hasPricingData,
      // NEW: missingFields - which mandatory fields are missing
      missingFields,
      capturedAt: now
    };
  }

  /**
   * Get the mid price for a symbol.
   *
   * @param {string} symbol - Symbol
   * @returns {number|null} Mid price or null if unavailable
   */
  getMidPrice(symbol) {
    const snapshot = this.getSnapshot(symbol);
    if (!snapshot || snapshot.bid === null || snapshot.ask === null) return null;
    return (snapshot.bid + snapshot.ask) / 2;
  }

  /**
   * Check if we have valid data for order construction.
   *
   * Uses hasPricingData (bid AND ask required, last optional).
   * Decision: Thin markets and after-hours quote without recent trades.
   *
   * @param {string} symbol - Symbol
   * @returns {Object} Validation result
   */
  isValidForOrders(symbol) {
    const snapshot = this.getSnapshot(symbol);

    if (!snapshot) {
      return {
        valid: false,
        reason: `No quote data for ${symbol}`
      };
    }

    if (!snapshot.hasPricingData) {
      return {
        valid: false,
        reason: `Incomplete snapshot for ${symbol}: missing ${snapshot.missingFields.join(', ')}`
      };
    }

    if (snapshot.isStale) {
      return {
        valid: false,
        reason: `Stale quote data for ${symbol}: age ${snapshot.snapshotAgeMs}ms exceeds threshold ${this.stalenessThresholdMs}ms`
      };
    }

    return {
      valid: true,
      snapshot
    };
  }

  /**
   * Get status for all subscribed symbols.
   *
   * @returns {Object} Status object
   */
  getStatus() {
    const symbols = {};
    for (const [symbol, quote] of this.quotes) {
      const snapshot = this.getSnapshot(symbol);
      symbols[symbol] = {
        subscribed: true,
        hasPricingData: snapshot?.hasPricingData || false,
        hasLast: snapshot?.last !== null,
        isStale: snapshot?.isStale || false,
        marketDataType: quote.marketDataType,
        snapshotAgeMs: snapshot?.snapshotAgeMs,
        missingFields: snapshot?.missingFields || []
      };
    }

    return {
      accountId: this.accountId,
      subscriptionCount: this.quotes.size,
      symbols
    };
  }

  /**
   * Reset state (for testing).
   */
  reset() {
    this.quotes.clear();
    this.reqIdToSymbol.clear();
    this.symbolToReqId.clear();
    this._nextReqId = 1000;
  }
}

module.exports = {
  SnapshotQuoteManager,
  TickType,
  DEFAULT_STALENESS_THRESHOLD_MS
};
