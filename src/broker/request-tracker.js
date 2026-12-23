'use strict';

/**
 * Request Tracker - Phase 4.4
 *
 * Tracks outstanding IBKR API requests and ensures every request
 * either receives a callback or times out with an alert.
 *
 * CRITICAL DESIGN:
 * 1. Every request gets a unique ID and is tracked
 * 2. Requests have timeout thresholds
 * 3. Timeouts escalate to alerts, never silent continuation
 * 4. Outstanding requests are visible on health endpoint
 * 5. State is registered with State Store
 *
 * Standing Constraint: "A startup request that receives no callback
 * raises an alert rather than silent continuation"
 */

const EventEmitter = require('events');
const clock = require('../core/clock');
const resourceRegistry = require('../core/resource-registry');
const { stateStore, NAMESPACES } = require('../core/state-store');

// ═══════════════════════════════════════════════════════════════════════════
// REQUEST TYPES
// ═══════════════════════════════════════════════════════════════════════════

const RequestType = {
  // Connection/handshake
  CONNECT: 'connect',
  CURRENT_TIME: 'currentTime',

  // Account data
  ACCOUNT_SUMMARY: 'accountSummary',
  ACCOUNT_UPDATES: 'accountUpdates',
  POSITIONS: 'positions',

  // Contract data
  CONTRACT_DETAILS: 'contractDetails',

  // Market data
  MARKET_DATA: 'marketData',
  HISTORICAL_DATA: 'historicalData',
  REALTIME_BARS: 'realtimeBars',

  // Orders
  OPEN_ORDERS: 'openOrders',
  EXECUTIONS: 'executions',
  PLACE_ORDER: 'placeOrder',
  CANCEL_ORDER: 'cancelOrder'
};

// Default timeouts by request type (ms)
const DEFAULT_TIMEOUTS = {
  [RequestType.CONNECT]: 30000,
  [RequestType.CURRENT_TIME]: 10000,
  [RequestType.ACCOUNT_SUMMARY]: 15000,
  [RequestType.ACCOUNT_UPDATES]: 15000,
  [RequestType.POSITIONS]: 15000,
  [RequestType.CONTRACT_DETAILS]: 15000,
  [RequestType.MARKET_DATA]: 15000,
  [RequestType.HISTORICAL_DATA]: 60000,
  [RequestType.REALTIME_BARS]: 15000,
  [RequestType.OPEN_ORDERS]: 15000,
  [RequestType.EXECUTIONS]: 15000,
  [RequestType.PLACE_ORDER]: 30000,
  [RequestType.CANCEL_ORDER]: 15000
};

// Request states
const RequestState = {
  PENDING: 'pending',
  ACKNOWLEDGED: 'acknowledged',
  COMPLETED: 'completed',
  TIMEOUT: 'timeout',
  ERROR: 'error',
  CANCELLED: 'cancelled'
};

// ═══════════════════════════════════════════════════════════════════════════
// REQUEST TRACKER
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Request Tracker for IBKR API requests.
 */
class RequestTracker extends EventEmitter {
  /**
   * Create a request tracker.
   *
   * @param {Object} options - Configuration
   * @param {string} options.accountId - Account ID
   * @param {Object} options.timeouts - Custom timeout overrides
   */
  constructor(options = {}) {
    super();

    this.accountId = options.accountId || 'default';
    this.timeouts = { ...DEFAULT_TIMEOUTS, ...options.timeouts };

    // Request storage
    // Map: reqId -> Request object
    this._requests = new Map();

    // Request ID counter (separate from IBKR's nextValidId)
    this._nextReqId = 1;

    // Metrics
    this._metrics = {
      requestsStarted: 0,
      requestsCompleted: 0,
      requestsTimedOut: 0,
      requestsErrored: 0,
      requestsCancelled: 0,
      totalLatencyMs: 0,
      maxLatencyMs: 0
    };

    // Timeout check interval
    this._checkInterval = null;
  }

  /**
   * Start the timeout checker.
   */
  start() {
    if (this._checkInterval) {
      return;
    }

    // Check for timeouts every second
    this._checkInterval = resourceRegistry.registerInterval(
      `request-tracker-${this.accountId}`,
      () => this._checkTimeouts(),
      1000
    );

    console.log(`[RequestTracker:${this.accountId}] Started`);
  }

  /**
   * Stop the timeout checker.
   */
  stop() {
    if (this._checkInterval) {
      // registerInterval returns the registry NAME, not a timer: clear it
      // through the registry (the global clearInterval(name) did nothing, so
      // a stopped tracker kept running).
      resourceRegistry.clearInterval(this._checkInterval);
      this._checkInterval = null;
    }

    console.log(`[RequestTracker:${this.accountId}] Stopped`);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // REQUEST LIFECYCLE
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Generate a new request ID.
   *
   * @returns {number} New request ID
   */
  nextReqId() {
    return this._nextReqId++;
  }

  /**
   * Start tracking a request.
   *
   * @param {number} reqId - Request ID
   * @param {string} type - Request type
   * @param {Object} metadata - Additional metadata
   * @returns {Object} Request tracking object
   */
  startRequest(reqId, type, metadata = {}) {
    const now = clock.now();
    const timeout = this.timeouts[type] || 30000;

    const request = {
      reqId,
      type,
      state: RequestState.PENDING,
      startedAt: now,
      acknowledgedAt: null,
      completedAt: null,
      timeoutAt: now + timeout,
      timeoutMs: timeout,
      metadata,
      error: null,
      latencyMs: null
    };

    this._requests.set(reqId, request);
    this._metrics.requestsStarted++;

    this._updateStateStore();

    this.emit('requestStarted', {
      reqId,
      type,
      timeoutAt: request.timeoutAt
    });

    console.log(`[RequestTracker:${this.accountId}] Started ${type} request ${reqId}`);

    return request;
  }

  /**
   * Mark a request as acknowledged (received partial response).
   *
   * @param {number} reqId - Request ID
   */
  acknowledgeRequest(reqId) {
    const request = this._requests.get(reqId);
    if (!request) {
      console.warn(`[RequestTracker] Unknown request ${reqId} acknowledged`);
      return;
    }

    if (request.state === RequestState.PENDING) {
      request.state = RequestState.ACKNOWLEDGED;
      request.acknowledgedAt = clock.now();

      // Extend timeout for acknowledged requests
      request.timeoutAt = request.acknowledgedAt + request.timeoutMs;

      this._updateStateStore();

      this.emit('requestAcknowledged', { reqId, type: request.type });
    }
  }

  /**
   * Mark a request as completed successfully.
   *
   * @param {number} reqId - Request ID
   * @param {*} result - Optional result data
   */
  completeRequest(reqId, result = null) {
    const request = this._requests.get(reqId);
    if (!request) {
      // This can happen for unsolicited messages
      return;
    }

    const now = clock.now();
    request.state = RequestState.COMPLETED;
    request.completedAt = now;
    request.latencyMs = now - request.startedAt;

    // Update metrics
    this._metrics.requestsCompleted++;
    this._metrics.totalLatencyMs += request.latencyMs;
    if (request.latencyMs > this._metrics.maxLatencyMs) {
      this._metrics.maxLatencyMs = request.latencyMs;
    }

    // Remove from tracking
    this._requests.delete(reqId);

    this._updateStateStore();

    this.emit('requestCompleted', {
      reqId,
      type: request.type,
      latencyMs: request.latencyMs,
      result
    });

    console.log(`[RequestTracker:${this.accountId}] Completed ${request.type} request ${reqId} in ${request.latencyMs}ms`);
  }

  /**
   * Mark a request as failed with an error.
   *
   * @param {number} reqId - Request ID
   * @param {Error|Object} error - Error information
   */
  failRequest(reqId, error) {
    const request = this._requests.get(reqId);
    if (!request) {
      return;
    }

    const now = clock.now();
    request.state = RequestState.ERROR;
    request.completedAt = now;
    request.latencyMs = now - request.startedAt;
    request.error = error;

    this._metrics.requestsErrored++;

    // Remove from tracking
    this._requests.delete(reqId);

    this._updateStateStore();

    this.emit('requestFailed', {
      reqId,
      type: request.type,
      error,
      latencyMs: request.latencyMs
    });

    console.error(`[RequestTracker:${this.accountId}] Failed ${request.type} request ${reqId}:`, error);
  }

  /**
   * Cancel a request.
   *
   * @param {number} reqId - Request ID
   * @param {string} reason - Cancellation reason
   */
  cancelRequest(reqId, reason = 'user cancelled') {
    const request = this._requests.get(reqId);
    if (!request) {
      return;
    }

    request.state = RequestState.CANCELLED;
    request.completedAt = clock.now();
    request.error = { message: reason };

    this._metrics.requestsCancelled++;

    // Remove from tracking
    this._requests.delete(reqId);

    this._updateStateStore();

    this.emit('requestCancelled', {
      reqId,
      type: request.type,
      reason
    });

    console.log(`[RequestTracker:${this.accountId}] Cancelled ${request.type} request ${reqId}: ${reason}`);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // TIMEOUT HANDLING
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Check for timed out requests.
   */
  _checkTimeouts() {
    const now = clock.now();
    const timedOut = [];

    for (const [reqId, request] of this._requests) {
      if (now >= request.timeoutAt) {
        timedOut.push(reqId);
      }
    }

    for (const reqId of timedOut) {
      this._handleTimeout(reqId);
    }
  }

  /**
   * Handle a request timeout.
   * CRITICAL: This MUST escalate to an alert, never silent continuation.
   *
   * @param {number} reqId - Request ID that timed out
   */
  _handleTimeout(reqId) {
    const request = this._requests.get(reqId);
    if (!request) {
      return;
    }

    const now = clock.now();
    request.state = RequestState.TIMEOUT;
    request.completedAt = now;
    request.latencyMs = now - request.startedAt;
    request.error = {
      message: `Request timed out after ${request.timeoutMs}ms`,
      code: 'TIMEOUT'
    };

    this._metrics.requestsTimedOut++;

    // Remove from tracking
    this._requests.delete(reqId);

    this._updateStateStore();

    // Emit timeout event - this MUST be handled by an alert system
    this.emit('requestTimeout', {
      reqId,
      type: request.type,
      timeoutMs: request.timeoutMs,
      metadata: request.metadata
    });

    // Log as error - timeouts are never acceptable silent failures
    console.error(
      `[RequestTracker:${this.accountId}] TIMEOUT: ${request.type} request ${reqId} ` +
      `did not receive callback within ${request.timeoutMs}ms - ALERT REQUIRED`
    );
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // QUERIES
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Get a tracked request.
   *
   * @param {number} reqId - Request ID
   * @returns {Object|null} Request or null
   */
  getRequest(reqId) {
    return this._requests.get(reqId) || null;
  }

  /**
   * Get all pending requests.
   *
   * @returns {Array} Pending requests
   */
  getPendingRequests() {
    const pending = [];
    for (const request of this._requests.values()) {
      if (request.state === RequestState.PENDING || request.state === RequestState.ACKNOWLEDGED) {
        pending.push({ ...request });
      }
    }
    return pending;
  }

  /**
   * Get count of pending requests.
   *
   * @returns {number} Pending count
   */
  getPendingCount() {
    return this._requests.size;
  }

  /**
   * Get pending requests by type.
   *
   * @param {string} type - Request type
   * @returns {Array} Matching requests
   */
  getPendingByType(type) {
    const matching = [];
    for (const request of this._requests.values()) {
      if (request.type === type) {
        matching.push({ ...request });
      }
    }
    return matching;
  }

  /**
   * Check if there are any pending requests.
   *
   * @returns {boolean} True if pending requests exist
   */
  hasPendingRequests() {
    return this._requests.size > 0;
  }

  /**
   * Get metrics.
   *
   * @returns {Object} Metrics
   */
  getMetrics() {
    const avgLatency = this._metrics.requestsCompleted > 0
      ? this._metrics.totalLatencyMs / this._metrics.requestsCompleted
      : 0;

    return {
      ...this._metrics,
      pendingRequests: this._requests.size,
      avgLatencyMs: Math.round(avgLatency)
    };
  }

  /**
   * Get full status for health endpoint.
   *
   * @returns {Object} Status
   */
  getStatus() {
    return {
      accountId: this.accountId,
      running: this._checkInterval !== null,
      pendingRequests: this.getPendingRequests(),
      pendingCount: this._requests.size,
      metrics: this.getMetrics()
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // STATE STORE
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Update state store with current status.
   */
  _updateStateStore() {
    stateStore.update(NAMESPACES.BROKER, {
      [`requestTracker_${this.accountId}`]: {
        pendingCount: this._requests.size,
        pendingRequests: Array.from(this._requests.values()).map(r => ({
          reqId: r.reqId,
          type: r.type,
          state: r.state,
          startedAt: r.startedAt,
          timeoutAt: r.timeoutAt
        })),
        metrics: this.getMetrics(),
        updatedAt: clock.now()
      }
    });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // CLEANUP
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Clear all pending requests (e.g., on disconnect).
   *
   * @param {string} reason - Reason for clearing
   */
  clearAll(reason = 'connection lost') {
    const count = this._requests.size;

    for (const [reqId] of this._requests) {
      this.cancelRequest(reqId, reason);
    }

    console.log(`[RequestTracker:${this.accountId}] Cleared ${count} pending requests: ${reason}`);
  }

  /**
   * Reset tracker for testing.
   */
  reset() {
    this.stop();
    this._requests.clear();
    this._nextReqId = 1;
    this._metrics = {
      requestsStarted: 0,
      requestsCompleted: 0,
      requestsTimedOut: 0,
      requestsErrored: 0,
      requestsCancelled: 0,
      totalLatencyMs: 0,
      maxLatencyMs: 0
    };
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// EXPORTS
// ═══════════════════════════════════════════════════════════════════════════

module.exports = {
  RequestTracker,
  RequestType,
  RequestState,
  DEFAULT_TIMEOUTS
};
