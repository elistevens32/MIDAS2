'use strict';

/**
 * Connection Manager - Phase 4.2
 *
 * State machine for IBKR connection with readiness gate.
 * This is the SINGLE POINT where tradingEnabled is evaluated.
 *
 * CRITICAL DESIGN:
 * 1. State machine with well-defined states and transitions
 * 2. Readiness gate makes requests before ready STRUCTURALLY IMPOSSIBLE
 * 3. tradingEnabled is THE SINGLE CONDITION gating all order submission
 * 4. Reports WHICH precondition is unmet when gate is false
 *
 * States:
 * - DISCONNECTED: No connection to Gateway
 * - CONNECTING: Connection attempt in progress
 * - CONNECTED: TCP connected but handshake not complete
 * - HANDSHAKING: Waiting for API handshake (nextValidId)
 * - READY: Fully ready for trading requests
 * - RECONNECTING: Lost connection, attempting reconnect
 *
 * The gate reports which specific condition is unmet.
 */

const EventEmitter = require('events');
const clock = require('../core/clock');
const { stateStore, NAMESPACES } = require('../core/state-store');

// ═══════════════════════════════════════════════════════════════════════════
// CONNECTION STATES
// ═══════════════════════════════════════════════════════════════════════════

const ConnectionState = {
  DISCONNECTED: 'disconnected',
  CONNECTING: 'connecting',
  CONNECTED: 'connected',
  HANDSHAKING: 'handshaking',
  READY: 'ready',
  RECONNECTING: 'reconnecting'
};

// Valid state transitions
const VALID_TRANSITIONS = {
  // RECONNECTING: the supervisor marks DISCONNECTED first, then schedules a
  // reconnect. Without this, every Gateway disconnect crashed MIDAS (2026-12-21).
  [ConnectionState.DISCONNECTED]: [ConnectionState.CONNECTING, ConnectionState.RECONNECTING],
  [ConnectionState.CONNECTING]: [ConnectionState.CONNECTED, ConnectionState.DISCONNECTED],
  [ConnectionState.CONNECTED]: [ConnectionState.HANDSHAKING, ConnectionState.DISCONNECTED],
  [ConnectionState.HANDSHAKING]: [ConnectionState.READY, ConnectionState.DISCONNECTED],
  [ConnectionState.READY]: [ConnectionState.DISCONNECTED, ConnectionState.RECONNECTING],
  [ConnectionState.RECONNECTING]: [ConnectionState.CONNECTING, ConnectionState.DISCONNECTED]
};

// ═══════════════════════════════════════════════════════════════════════════
// TRADING ENABLED PRECONDITIONS
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Preconditions that must ALL be true for trading to be enabled.
 * Each precondition is a named check with an evaluation function.
 */
const TradingPreconditions = {
  CONNECTION_READY: 'connection_ready',
  NEXT_VALID_ID_RECEIVED: 'next_valid_id_received',
  ACCOUNT_VERIFIED: 'account_verified',
  NOT_IN_REDUCE_ONLY: 'not_in_reduce_only',
  NOT_IN_FLATTEN: 'not_in_flatten',
  CONTRACT_DETAILS_LOADED: 'contract_details_loaded',
  MARKET_DATA_LIVE: 'market_data_live'
};

// ═══════════════════════════════════════════════════════════════════════════
// CONNECTION MANAGER
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Connection Manager with state machine and trading gate.
 */
class ConnectionManager extends EventEmitter {
  /**
   * Create a connection manager.
   *
   * @param {Object} options - Configuration
   * @param {string} options.accountId - Account ID for this manager
   */
  constructor(options = {}) {
    super();

    this.accountId = options.accountId || 'default';

    // State machine
    this._state = ConnectionState.DISCONNECTED;
    this._previousState = null;
    this._stateChangedAt = clock.now();
    this._stateHistory = [];

    // Handshake data
    this._nextValidId = null;
    this._nextValidIdReceived = false;
    this._serverVersion = null;
    this._connectionTime = null;
    this._managedAccounts = [];
    this._managedAccountsReceived = false;

    // Trading precondition status
    this._preconditions = new Map();
    this._initializePreconditions();

    // Metrics
    this._metrics = {
      stateTransitions: 0,
      readyCount: 0,
      disconnectCount: 0,
      lastReadyAt: null,
      lastDisconnectAt: null,
      totalReadyTime: 0
    };

    // Register with state store
    this._updateStateStore();
  }

  /**
   * Initialize all preconditions to false.
   */
  _initializePreconditions() {
    for (const name of Object.values(TradingPreconditions)) {
      this._preconditions.set(name, {
        name,
        met: false,
        reason: 'Not yet evaluated',
        lastCheckedAt: null
      });
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // STATE MACHINE
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Get current connection state.
   *
   * @returns {string} Current state
   */
  getState() {
    return this._state;
  }

  /**
   * Check if connection is ready.
   *
   * @returns {boolean} True if ready
   */
  isReady() {
    return this._state === ConnectionState.READY;
  }

  /**
   * Transition to a new state.
   *
   * @param {string} newState - Target state
   * @param {Object} data - Additional data for the transition
   * @throws {Error} If transition is invalid
   */
  transition(newState, data = {}) {
    const validTargets = VALID_TRANSITIONS[this._state] || [];

    if (!validTargets.includes(newState)) {
      const error = new Error(
        `Invalid state transition: ${this._state} -> ${newState}. ` +
        `Valid targets: [${validTargets.join(', ')}]`
      );
      this.emit('error', { error, from: this._state, to: newState });
      throw error;
    }

    const now = clock.now();
    const duration = now - this._stateChangedAt;

    // Track ready time
    if (this._state === ConnectionState.READY) {
      this._metrics.totalReadyTime += duration;
    }

    // Update state
    this._previousState = this._state;
    this._state = newState;
    this._stateChangedAt = now;
    this._metrics.stateTransitions++;

    // Track in history (bounded)
    this._stateHistory.push({
      from: this._previousState,
      to: newState,
      at: now,
      duration,
      data
    });
    if (this._stateHistory.length > 100) {
      this._stateHistory.shift();
    }

    // Update metrics
    if (newState === ConnectionState.READY) {
      this._metrics.readyCount++;
      this._metrics.lastReadyAt = now;
      this._updatePrecondition(TradingPreconditions.CONNECTION_READY, true, 'Connection ready');
    } else if (newState === ConnectionState.DISCONNECTED) {
      this._metrics.disconnectCount++;
      this._metrics.lastDisconnectAt = now;
      this._updatePrecondition(TradingPreconditions.CONNECTION_READY, false, 'Disconnected');
      this._clearHandshakeData();
    }

    // Emit event
    this.emit('stateChange', {
      from: this._previousState,
      to: newState,
      at: now,
      data
    });

    // Update state store
    this._updateStateStore();

    console.log(`[ConnectionManager:${this.accountId}] ${this._previousState} -> ${newState}`);
  }

  /**
   * Clear handshake data on disconnect.
   */
  _clearHandshakeData() {
    this._nextValidId = null;
    this._nextValidIdReceived = false;
    this._serverVersion = null;
    this._connectionTime = null;
    this._managedAccounts = [];
    this._managedAccountsReceived = false;

    this._updatePrecondition(
      TradingPreconditions.NEXT_VALID_ID_RECEIVED,
      false,
      'Handshake data cleared'
    );
    this._updatePrecondition(
      TradingPreconditions.ACCOUNT_VERIFIED,
      false,
      'Handshake data cleared'
    );
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // HANDSHAKE HANDLING
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Handle server version message (first message in handshake).
   *
   * @param {number} version - Server version
   * @param {string} connectionTime - Connection time string
   */
  handleServerVersion(version, connectionTime) {
    this._serverVersion = version;
    this._connectionTime = connectionTime;

    console.log(`[ConnectionManager:${this.accountId}] Server version: ${version}`);

    // Transition to handshaking if connected
    if (this._state === ConnectionState.CONNECTED) {
      this.transition(ConnectionState.HANDSHAKING, { serverVersion: version });
    }
  }

  /**
   * Handle nextValidId message.
   * Part of the handshake - BOTH nextValidId AND managedAccounts required for READY.
   *
   * @param {number} orderId - Next valid order ID
   */
  handleNextValidId(orderId) {
    this._nextValidId = orderId;
    this._nextValidIdReceived = true;

    this._updatePrecondition(
      TradingPreconditions.NEXT_VALID_ID_RECEIVED,
      true,
      `Next valid ID: ${orderId}`
    );

    console.log(`[ConnectionManager:${this.accountId}] Next valid ID: ${orderId}`);

    // Check if BOTH events received - only then transition to READY
    this._checkReadiness();
  }

  /**
   * Handle managed accounts message.
   * Part of the handshake - BOTH nextValidId AND managedAccounts required for READY.
   *
   * @param {string} accountsList - Comma-separated account list
   */
  handleManagedAccounts(accountsList) {
    this._managedAccounts = accountsList.split(',').map(a => a.trim()).filter(Boolean);
    this._managedAccountsReceived = true;

    this._updatePrecondition(
      TradingPreconditions.ACCOUNT_VERIFIED,
      true,
      `Managed accounts: ${this._managedAccounts.join(', ')}`
    );

    console.log(`[ConnectionManager:${this.accountId}] Managed accounts: ${this._managedAccounts.join(', ')}`);

    // Check if BOTH events received - only then transition to READY
    this._checkReadiness();
  }

  /**
   * Check if BOTH handshake events have been received.
   * Only transitions to READY when nextValidId AND managedAccounts are both received.
   */
  _checkReadiness() {
    if (this._state !== ConnectionState.HANDSHAKING) {
      return;
    }

    if (!this._nextValidIdReceived) {
      console.log(`[ConnectionManager:${this.accountId}] Waiting for nextValidId...`);
      return;
    }

    if (!this._managedAccountsReceived) {
      console.log(`[ConnectionManager:${this.accountId}] Waiting for managedAccounts...`);
      return;
    }

    // BOTH events received - transition to READY
    console.log(`[ConnectionManager:${this.accountId}] Both handshake events received, transitioning to READY`);
    this.transition(ConnectionState.READY, {
      nextValidId: this._nextValidId,
      managedAccounts: this._managedAccounts
    });
  }

  /**
   * Get next valid order ID.
   * Returns null if not yet received - caller MUST handle this.
   *
   * @returns {number|null} Next valid ID or null
   */
  getNextValidId() {
    return this._nextValidId;
  }

  /**
   * Consume and increment the next valid order ID.
   * CRITICAL: Only call this when ready to submit an order.
   *
   * @returns {number} Order ID to use
   * @throws {Error} If not ready
   */
  consumeNextValidId() {
    if (!this.isReady()) {
      throw new Error('Cannot consume order ID: connection not ready');
    }
    if (this._nextValidId === null) {
      throw new Error('Cannot consume order ID: nextValidId not received');
    }

    const id = this._nextValidId;
    this._nextValidId++;
    return id;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // TRADING ENABLED GATE
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Update a precondition status.
   *
   * @param {string} name - Precondition name
   * @param {boolean} met - Whether condition is met
   * @param {string} reason - Explanation
   */
  _updatePrecondition(name, met, reason) {
    const precondition = this._preconditions.get(name);
    if (precondition) {
      precondition.met = met;
      precondition.reason = reason;
      precondition.lastCheckedAt = clock.now();
    }

    this._updateStateStore();
  }

  /**
   * Set a precondition externally.
   * Used by other components to update their status.
   *
   * @param {string} name - Precondition name
   * @param {boolean} met - Whether condition is met
   * @param {string} reason - Explanation
   */
  setPrecondition(name, met, reason) {
    if (!this._preconditions.has(name)) {
      console.warn(`[ConnectionManager] Unknown precondition: ${name}`);
      return;
    }

    this._updatePrecondition(name, met, reason);

    this.emit('preconditionChange', {
      name,
      met,
      reason,
      tradingEnabled: this.isTradingEnabled()
    });
  }

  /**
   * Check if trading is enabled.
   * This is THE SINGLE evaluation point for the trading gate.
   *
   * @returns {boolean} True if all preconditions are met
   */
  isTradingEnabled() {
    for (const precondition of this._preconditions.values()) {
      if (!precondition.met) {
        return false;
      }
    }
    return true;
  }

  /**
   * Get the status of all preconditions.
   * Reports WHICH precondition is unmet.
   *
   * @returns {Object} Precondition status
   */
  getTradingGateStatus() {
    const status = {
      tradingEnabled: true,
      unmetConditions: [],
      metConditions: [],
      preconditions: {}
    };

    for (const [name, precondition] of this._preconditions) {
      status.preconditions[name] = {
        met: precondition.met,
        reason: precondition.reason,
        lastCheckedAt: precondition.lastCheckedAt
      };

      if (precondition.met) {
        status.metConditions.push(name);
      } else {
        status.unmetConditions.push(name);
        status.tradingEnabled = false;
      }
    }

    return status;
  }

  /**
   * Get a human-readable explanation of why trading is disabled.
   *
   * @returns {string|null} Explanation or null if enabled
   */
  getTradingDisabledReason() {
    const status = this.getTradingGateStatus();

    if (status.tradingEnabled) {
      return null;
    }

    const reasons = status.unmetConditions.map(name => {
      const precondition = this._preconditions.get(name);
      return `${name}: ${precondition.reason}`;
    });

    return reasons.join('; ');
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // READINESS GATE
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Assert that the connection is ready.
   * Use this to gate any request that requires readiness.
   *
   * @throws {Error} If not ready
   */
  assertReady() {
    if (!this.isReady()) {
      throw new Error(
        `Connection not ready for requests. ` +
        `State: ${this._state}, ` +
        `NextValidId: ${this._nextValidId === null ? 'not received' : this._nextValidId}`
      );
    }
  }

  /**
   * Assert that trading is enabled.
   * Use this to gate any order submission.
   *
   * @throws {Error} If trading is disabled
   */
  assertTradingEnabled() {
    if (!this.isTradingEnabled()) {
      const reason = this.getTradingDisabledReason();
      throw new Error(`Trading disabled: ${reason}`);
    }
  }

  /**
   * Execute a function only if ready.
   * Makes pre-ready requests structurally impossible.
   *
   * @param {Function} fn - Function to execute
   * @returns {*} Function result
   * @throws {Error} If not ready
   */
  whenReady(fn) {
    this.assertReady();
    return fn();
  }

  /**
   * Execute a function only if trading is enabled.
   * Makes trading when disabled structurally impossible.
   *
   * @param {Function} fn - Function to execute
   * @returns {*} Function result
   * @throws {Error} If trading disabled
   */
  whenTradingEnabled(fn) {
    this.assertTradingEnabled();
    return fn();
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // STATE STORE
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Update state store with current status.
   */
  _updateStateStore() {
    const gateStatus = this.getTradingGateStatus();

    stateStore.update(NAMESPACES.BROKER, {
      accountId: this.accountId,
      connectionState: this._state,
      previousState: this._previousState,
      stateChangedAt: this._stateChangedAt,
      isReady: this.isReady(),
      nextValidId: this._nextValidId,
      serverVersion: this._serverVersion,
      managedAccounts: this._managedAccounts,
      tradingEnabled: gateStatus.tradingEnabled,
      tradingGate: gateStatus,
      metrics: this._metrics,
      updatedAt: clock.now()
    });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // STATUS AND METRICS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Get full status.
   *
   * @returns {Object} Status
   */
  getStatus() {
    return {
      accountId: this.accountId,
      state: this._state,
      previousState: this._previousState,
      stateChangedAt: this._stateChangedAt,
      isReady: this.isReady(),
      handshake: {
        nextValidId: this._nextValidId,
        serverVersion: this._serverVersion,
        connectionTime: this._connectionTime,
        managedAccounts: this._managedAccounts
      },
      tradingGate: this.getTradingGateStatus(),
      metrics: this._metrics
    };
  }

  /**
   * Get state history.
   *
   * @returns {Array} State transition history
   */
  getStateHistory() {
    return [...this._stateHistory];
  }

  /**
   * Reset for testing.
   */
  reset() {
    this._state = ConnectionState.DISCONNECTED;
    this._previousState = null;
    this._stateChangedAt = clock.now();
    this._stateHistory = [];
    this._clearHandshakeData();
    this._initializePreconditions();
    this._metrics = {
      stateTransitions: 0,
      readyCount: 0,
      disconnectCount: 0,
      lastReadyAt: null,
      lastDisconnectAt: null,
      totalReadyTime: 0
    };
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// EXPORTS
// ═══════════════════════════════════════════════════════════════════════════

module.exports = {
  ConnectionManager,
  ConnectionState,
  TradingPreconditions,
  VALID_TRANSITIONS
};
