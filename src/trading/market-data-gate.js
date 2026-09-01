'use strict';

/**
 * Market Data Gate - Phase 0.5.2
 *
 * HARD GATE: reqMarketDataType must return type 1 (LIVE).
 * If it returns delayed, STOP AND REPORT.
 *
 * Stops computed from a 15-minute-old price are meaningless
 * and the whole harness would be measuring nothing.
 *
 * This gate MUST pass before the control strategy harness can run.
 */

const clock = require('../core/clock');
const { dispatcher, EventType } = require('../broker/event-dispatcher');
const { MARKET_DATA_TYPES, MARKET_DATA_TYPE_NAMES } = require('../broker/market-data-type');

const GateStatus = {
  UNKNOWN: 'unknown',
  CHECKING: 'checking',
  PASSED: 'passed',
  FAILED: 'failed'
};

/**
 * Market Data Gate
 *
 * Verifies that market data is LIVE before allowing trading.
 * This is a HARD GATE - if it fails, the harness must not run.
 */
class MarketDataGate {
  constructor(options = {}) {
    this.accountId = options.accountId || 'default';

    // Gate state
    this.status = GateStatus.UNKNOWN;
    this.lastCheckedAt = null;
    this.lastDataType = null;
    this.failureReason = null;

    // Check timeout (wait this long for market data type callback)
    this.checkTimeoutMs = options.checkTimeoutMs || 10000;

    // Pending check state
    this._pendingCheck = null;

    // Event handler (bound for proper removal)
    this._handleMarketDataType = this._onMarketDataType.bind(this);

    // Registered flag
    this._handlersRegistered = false;
  }

  /**
   * Register event handlers with the dispatcher.
   */
  registerHandlers() {
    if (this._handlersRegistered) return;

    dispatcher.on(this.accountId, EventType.MARKET_DATA_TYPE, this._handleMarketDataType);

    this._handlersRegistered = true;
    console.log(`[MarketDataGate:${this.accountId}] Event handlers registered`);
  }

  /**
   * Unregister event handlers from the dispatcher.
   */
  unregisterHandlers() {
    if (!this._handlersRegistered) return;

    dispatcher.off(this.accountId, EventType.MARKET_DATA_TYPE, this._handleMarketDataType);

    this._handlersRegistered = false;
    console.log(`[MarketDataGate:${this.accountId}] Event handlers unregistered`);
  }

  /**
   * Handle market data type event.
   */
  _onMarketDataType(event) {
    const { reqId, marketDataType } = event;
    const now = clock.now();

    this.lastDataType = marketDataType;
    this.lastCheckedAt = now;

    const typeName = MARKET_DATA_TYPE_NAMES[marketDataType] || `unknown(${marketDataType})`;

    if (marketDataType === MARKET_DATA_TYPES.LIVE) {
      this.status = GateStatus.PASSED;
      this.failureReason = null;
      console.log(`[MarketDataGate:${this.accountId}] PASSED - Market data type is LIVE (type 1)`);
    } else {
      this.status = GateStatus.FAILED;
      this.failureReason = `Market data type is ${typeName} (type ${marketDataType}), NOT LIVE`;
      console.error(`[MarketDataGate:${this.accountId}] FAILED - ${this.failureReason}`);
      console.error(`[MarketDataGate:${this.accountId}] STOP: Stops computed from 15-minute-old prices are meaningless!`);
    }

    // Resolve pending check if any
    if (this._pendingCheck) {
      this._pendingCheck.resolve({
        passed: this.status === GateStatus.PASSED,
        dataType: marketDataType,
        typeName,
        reason: this.failureReason
      });
      this._pendingCheck = null;
    }
  }

  /**
   * Check if the gate has passed.
   *
   * @returns {boolean} True if market data is LIVE
   */
  hasPassed() {
    return this.status === GateStatus.PASSED;
  }

  /**
   * Check if the gate has failed.
   *
   * @returns {boolean} True if market data is NOT LIVE
   */
  hasFailed() {
    return this.status === GateStatus.FAILED;
  }

  /**
   * Assert that the gate has passed.
   * Throws if market data is not LIVE.
   */
  assertPassed() {
    if (this.status === GateStatus.UNKNOWN) {
      throw new Error('Market data type has not been checked yet');
    }
    if (this.status === GateStatus.CHECKING) {
      throw new Error('Market data type check is in progress');
    }
    if (this.status === GateStatus.FAILED) {
      throw new Error(`MARKET DATA GATE FAILED: ${this.failureReason}`);
    }
  }

  /**
   * Request a market data type check.
   *
   * This initiates a check by requesting market data.
   * The actual check happens when the marketDataType callback fires.
   *
   * @param {Function} requestFn - Function to request market data type
   * @returns {Promise<Object>} Check result
   */
  async check(requestFn) {
    if (this._pendingCheck) {
      console.log(`[MarketDataGate:${this.accountId}] Check already in progress`);
      return this._pendingCheck.promise;
    }

    this.status = GateStatus.CHECKING;

    // Create a promise that will be resolved when the callback fires
    let resolvePromise;
    let rejectPromise;
    const promise = new Promise((resolve, reject) => {
      resolvePromise = resolve;
      rejectPromise = reject;
    });

    this._pendingCheck = {
      promise,
      resolve: resolvePromise,
      reject: rejectPromise,
      startedAt: clock.now()
    };

    // Set up timeout
    const timeoutId = setTimeout(() => {
      if (this._pendingCheck) {
        this.status = GateStatus.FAILED;
        this.failureReason = `Market data type check timed out after ${this.checkTimeoutMs}ms`;
        console.error(`[MarketDataGate:${this.accountId}] FAILED - ${this.failureReason}`);

        this._pendingCheck.resolve({
          passed: false,
          timeout: true,
          reason: this.failureReason
        });
        this._pendingCheck = null;
      }
    }, this.checkTimeoutMs);

    // Clear timeout when resolved
    promise.then(() => clearTimeout(timeoutId)).catch(() => clearTimeout(timeoutId));

    // Request market data type
    if (requestFn) {
      requestFn();
    }

    console.log(`[MarketDataGate:${this.accountId}] Checking market data type...`);
    return promise;
  }

  /**
   * Get current gate status.
   *
   * @returns {Object} Gate status
   */
  getStatus() {
    return {
      accountId: this.accountId,
      status: this.status,
      passed: this.status === GateStatus.PASSED,
      failed: this.status === GateStatus.FAILED,
      dataType: this.lastDataType,
      typeName: this.lastDataType !== null ? (MARKET_DATA_TYPE_NAMES[this.lastDataType] || 'unknown') : null,
      failureReason: this.failureReason,
      lastCheckedAt: this.lastCheckedAt
    };
  }

  /**
   * Get a human-readable report for logging.
   *
   * @returns {string} Report
   */
  getReport() {
    const status = this.getStatus();

    if (status.passed) {
      return `Market Data Gate: PASSED - Type ${status.dataType} (${status.typeName})`;
    } else if (status.failed) {
      return `Market Data Gate: FAILED - ${status.failureReason}\n  *** STOP: The harness must not run with delayed data! ***`;
    } else if (status.status === GateStatus.CHECKING) {
      return 'Market Data Gate: CHECKING...';
    } else {
      return 'Market Data Gate: NOT CHECKED';
    }
  }

  /**
   * Reset state (for testing).
   */
  reset() {
    this.status = GateStatus.UNKNOWN;
    this.lastCheckedAt = null;
    this.lastDataType = null;
    this.failureReason = null;
    this._pendingCheck = null;
  }
}

module.exports = {
  MarketDataGate,
  GateStatus,
  MARKET_DATA_TYPES
};
