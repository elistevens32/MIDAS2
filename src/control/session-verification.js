'use strict';

/**
 * Session Verification - Phase 17.6
 *
 * Verifies:
 * - Local state matches broker state at session close
 * - All positions reconcile
 * - All order states are final
 * - Visual verification hooks for real-time display
 */

const clock = require('../core/clock');

/**
 * Session verification error.
 */
class SessionVerificationError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'SessionVerificationError';
    this.details = details;
    this.timestamp = clock.toDate().toISOString();
  }
}

/**
 * Position verification result.
 */
class PositionVerification {
  constructor(symbol) {
    this.symbol = symbol;
    this.localQuantity = null;
    this.brokerQuantity = null;
    this.localAvgCost = null;
    this.brokerAvgCost = null;
    this.matches = false;
    this.discrepancy = null;
    this.timestamp = clock.toDate().toISOString();
  }

  setLocal(quantity, avgCost) {
    this.localQuantity = quantity;
    this.localAvgCost = avgCost;
    this._checkMatch();
    return this;
  }

  setBroker(quantity, avgCost) {
    this.brokerQuantity = quantity;
    this.brokerAvgCost = avgCost;
    this._checkMatch();
    return this;
  }

  _checkMatch() {
    if (this.localQuantity === null || this.brokerQuantity === null) {
      return;
    }

    const qtyMatch = this.localQuantity === this.brokerQuantity;
    // Allow small cost difference due to rounding
    const costMatch = this.localAvgCost === null ||
      this.brokerAvgCost === null ||
      Math.abs(this.localAvgCost - this.brokerAvgCost) < 0.01;

    this.matches = qtyMatch && costMatch;

    if (!this.matches) {
      this.discrepancy = {
        quantityDiff: this.brokerQuantity - this.localQuantity,
        costDiff: this.brokerAvgCost - this.localAvgCost
      };
    }
  }

  toJSON() {
    return {
      symbol: this.symbol,
      local: { quantity: this.localQuantity, avgCost: this.localAvgCost },
      broker: { quantity: this.brokerQuantity, avgCost: this.brokerAvgCost },
      matches: this.matches,
      discrepancy: this.discrepancy,
      timestamp: this.timestamp
    };
  }
}

/**
 * Session Close Verifier.
 *
 * Verifies local state matches broker state at session close.
 */
class SessionCloseVerifier {
  constructor(options = {}) {
    this._attributionPrefix = options.attributionPrefix || '[SESSION-VERIFY]';
    this._onLog = options.onLog || console.log;
    this._onError = options.onError || console.error;

    this._verifications = [];
    this._startTime = null;
    this._endTime = null;
    this._sessionId = null;
  }

  /**
   * Start session verification.
   *
   * @param {string} sessionId - Session identifier
   */
  startVerification(sessionId) {
    this._sessionId = sessionId;
    this._startTime = clock.toDate().toISOString();
    this._verifications = [];
    this._log(`Starting session close verification for session ${sessionId}`);
  }

  /**
   * Verify a position.
   *
   * @param {string} symbol - Symbol
   * @param {Object} local - Local position { quantity, avgCost }
   * @param {Object} broker - Broker position { quantity, avgCost }
   * @returns {PositionVerification} Verification result
   */
  verifyPosition(symbol, local, broker) {
    const verification = new PositionVerification(symbol)
      .setLocal(local?.quantity || 0, local?.avgCost || null)
      .setBroker(broker?.quantity || 0, broker?.avgCost || null);

    this._verifications.push(verification);

    if (verification.matches) {
      this._log(`Position ${symbol}: MATCH (qty=${local?.quantity || 0})`);
    } else {
      this._error(`Position ${symbol}: MISMATCH - local=${local?.quantity || 0}, broker=${broker?.quantity || 0}`);
    }

    return verification;
  }

  /**
   * Verify all positions match.
   *
   * @param {Map|Object} localPositions - Local positions by symbol
   * @param {Map|Object} brokerPositions - Broker positions by symbol
   * @returns {Object} Verification summary
   */
  verifyAllPositions(localPositions, brokerPositions) {
    const localMap = localPositions instanceof Map
      ? localPositions
      : new Map(Object.entries(localPositions));

    const brokerMap = brokerPositions instanceof Map
      ? brokerPositions
      : new Map(Object.entries(brokerPositions));

    // Get all symbols from both sides
    const allSymbols = new Set([...localMap.keys(), ...brokerMap.keys()]);

    for (const symbol of allSymbols) {
      const local = localMap.get(symbol);
      const broker = brokerMap.get(symbol);
      this.verifyPosition(symbol, local, broker);
    }

    return this.getSummary();
  }

  /**
   * Get verification summary.
   *
   * @returns {Object} Summary
   */
  getSummary() {
    this._endTime = clock.toDate().toISOString();

    const matches = this._verifications.filter(v => v.matches);
    const mismatches = this._verifications.filter(v => !v.matches);

    return {
      sessionId: this._sessionId,
      startTime: this._startTime,
      endTime: this._endTime,
      totalPositions: this._verifications.length,
      matchedPositions: matches.length,
      mismatchedPositions: mismatches.length,
      allMatch: mismatches.length === 0,
      verifications: this._verifications.map(v => v.toJSON()),
      mismatches: mismatches.map(v => v.toJSON())
    };
  }

  /**
   * Finalize verification and report.
   *
   * @returns {Object} Final report
   * @throws {SessionVerificationError} If mismatches found
   */
  finalize(throwOnMismatch = true) {
    const summary = this.getSummary();

    if (summary.allMatch) {
      this._log(`Session ${this._sessionId} verification PASSED: ${summary.totalPositions} positions verified`);
    } else {
      this._error(`Session ${this._sessionId} verification FAILED: ${summary.mismatchedPositions} mismatches`);

      if (throwOnMismatch) {
        throw new SessionVerificationError(
          `Session verification failed: ${summary.mismatchedPositions} position mismatches`,
          summary
        );
      }
    }

    return summary;
  }

  _log(message) {
    this._onLog(`${this._attributionPrefix} ${message}`);
  }

  _error(message) {
    this._onError(`${this._attributionPrefix} ${message}`);
  }
}

/**
 * Trade Visualizer.
 *
 * Emits trade events for real-time chart display.
 */
class TradeVisualizer {
  constructor(options = {}) {
    this._attributionPrefix = options.attributionPrefix || '[TRADE-VIS]';
    this._onTrade = options.onTrade || null;
    this._onLog = options.onLog || console.log;
    this._trades = [];
    this._listeners = new Set();
  }

  /**
   * Register a trade listener.
   *
   * @param {Function} listener - Callback function
   * @returns {Function} Unsubscribe function
   */
  subscribe(listener) {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  /**
   * Emit a trade event.
   *
   * @param {Object} trade - Trade details
   */
  emitTrade(trade) {
    const enrichedTrade = {
      ...trade,
      visualTimestamp: clock.now(),
      attribution: this._attributionPrefix
    };

    this._trades.push(enrichedTrade);
    this._log(`Trade: ${trade.side} ${trade.quantity} ${trade.symbol} @ ${trade.price}`);

    // Notify listeners
    for (const listener of this._listeners) {
      try {
        listener(enrichedTrade);
      } catch (error) {
        this._log(`Listener error: ${error.message}`);
      }
    }

    // Call direct handler if provided
    if (this._onTrade) {
      this._onTrade(enrichedTrade);
    }
  }

  /**
   * Get all trades.
   *
   * @returns {Object[]} Trades
   */
  getTrades() {
    return [...this._trades];
  }

  /**
   * Get trade count.
   *
   * @returns {number} Trade count
   */
  getTradeCount() {
    return this._trades.length;
  }

  /**
   * Clear trades.
   */
  clear() {
    this._trades = [];
  }

  _log(message) {
    this._onLog(`${this._attributionPrefix} ${message}`);
  }
}

/**
 * Chart Trade Marker.
 *
 * Creates markers for trades on candlestick chart.
 */
class ChartTradeMarker {
  /**
   * Create marker for a trade.
   *
   * @param {Object} trade - Trade details
   * @returns {Object} Chart marker
   */
  static createMarker(trade) {
    const isEntry = trade.action === 'entry';
    const isBuy = trade.side === 'buy';

    return {
      time: trade.timestamp,
      position: isBuy ? 'belowBar' : 'aboveBar',
      color: isBuy ? '#26a69a' : '#ef5350',
      shape: isEntry ? 'arrowUp' : 'arrowDown',
      text: `${trade.side.toUpperCase()} ${trade.quantity}`,
      size: 2
    };
  }

  /**
   * Create markers for multiple trades.
   *
   * @param {Object[]} trades - Array of trades
   * @returns {Object[]} Array of chart markers
   */
  static createMarkers(trades) {
    return trades.map(trade => this.createMarker(trade));
  }
}

/**
 * Real-time Trade Stream.
 *
 * Manages streaming of trades to visual components.
 */
class RealTimeTradeStream {
  constructor(options = {}) {
    this._visualizer = new TradeVisualizer(options);
    this._verifier = new SessionCloseVerifier(options);
    this._attributionPrefix = options.attributionPrefix || '[RT-STREAM]';
    this._onLog = options.onLog || console.log;

    this._sessionActive = false;
    this._sessionId = null;
    this._positionTracker = new Map();
  }

  /**
   * Start a trading session.
   *
   * @param {string} sessionId - Session ID
   */
  startSession(sessionId) {
    this._sessionId = sessionId;
    this._sessionActive = true;
    this._positionTracker.clear();
    this._visualizer.clear();
    this._log(`Session ${sessionId} started`);
  }

  /**
   * Process and emit a trade.
   *
   * @param {Object} trade - Trade details
   */
  processTrade(trade) {
    if (!this._sessionActive) {
      throw new SessionVerificationError('No active session');
    }

    // Update position tracker
    const current = this._positionTracker.get(trade.symbol) || { quantity: 0, avgCost: 0 };
    const delta = trade.side === 'buy' ? trade.quantity : -trade.quantity;
    const newQuantity = current.quantity + delta;

    // Simple average cost update
    let newAvgCost = current.avgCost;
    if (delta > 0 && newQuantity > 0) {
      // Buying more
      const totalCost = (current.quantity * current.avgCost) + (trade.quantity * trade.price);
      newAvgCost = totalCost / newQuantity;
    } else if (delta < 0 && newQuantity < 0) {
      // Selling more short
      const totalCost = (Math.abs(current.quantity) * current.avgCost) + (trade.quantity * trade.price);
      newAvgCost = totalCost / Math.abs(newQuantity);
    }

    this._positionTracker.set(trade.symbol, {
      quantity: newQuantity,
      avgCost: newAvgCost
    });

    // Emit for visualization
    this._visualizer.emitTrade({
      ...trade,
      sessionId: this._sessionId,
      positionAfter: newQuantity
    });
  }

  /**
   * End session and verify against broker.
   *
   * @param {Map|Object} brokerPositions - Broker positions
   * @returns {Object} Verification summary
   */
  endSession(brokerPositions) {
    if (!this._sessionActive) {
      throw new SessionVerificationError('No active session to end');
    }

    this._verifier.startVerification(this._sessionId);

    const summary = this._verifier.verifyAllPositions(
      Object.fromEntries(this._positionTracker),
      brokerPositions
    );

    this._sessionActive = false;
    this._log(`Session ${this._sessionId} ended: ${summary.allMatch ? 'VERIFIED' : 'MISMATCH'}`);

    return summary;
  }

  /**
   * Get trade visualizer.
   *
   * @returns {TradeVisualizer} Visualizer
   */
  getVisualizer() {
    return this._visualizer;
  }

  /**
   * Get current positions.
   *
   * @returns {Map} Position map
   */
  getPositions() {
    return new Map(this._positionTracker);
  }

  /**
   * Check if session is active.
   *
   * @returns {boolean} Session active
   */
  isActive() {
    return this._sessionActive;
  }

  _log(message) {
    this._onLog(`${this._attributionPrefix} ${message}`);
  }
}

module.exports = {
  SessionVerificationError,
  PositionVerification,
  SessionCloseVerifier,
  TradeVisualizer,
  ChartTradeMarker,
  RealTimeTradeStream
};
