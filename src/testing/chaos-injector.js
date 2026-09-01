'use strict';

/**
 * Chaos Injector - Phase 17.5
 *
 * Random fault injection for stress testing.
 * CRITICAL: Must be seeded, reproducible, and PAPER-ONLY.
 *
 * Simulates adverse conditions:
 * - Connection drops
 * - Delayed callbacks
 * - Duplicate executions
 * - Message loss
 * - Order failures
 * - Data anomalies
 */

const { SeededRandom } = require('../control/control-random');
const { createLiveGuard, LiveGuardError } = require('../control/live-guard');
const clock = require('../core/clock');

/**
 * Fault types that can be injected.
 */
const FaultType = {
  // Connection faults
  CONNECTION_DROP: 'connection.drop',
  RECONNECT_FAILURE: 'connection.reconnect_failure',

  // Callback timing faults
  CALLBACK_DELAYED: 'callback.delayed',
  CALLBACK_OUT_OF_ORDER: 'callback.out_of_order',
  CALLBACK_LOST: 'callback.lost',

  // Order execution faults
  ORDER_REJECTED: 'order.rejected',
  ORDER_DUPLICATE: 'order.duplicate',
  ORDER_PARTIAL_FILL: 'order.partial_fill',
  ORDER_DELAYED_FILL: 'order.delayed_fill',

  // Data feed faults
  DATA_STALE: 'data.stale',
  DATA_GAP: 'data.gap',
  DATA_SPIKE: 'data.spike',

  // System faults
  SYSTEM_PAUSE: 'system.pause',
  SYSTEM_MEMORY_PRESSURE: 'system.memory_pressure'
};

/**
 * Rejection reasons for order rejections.
 */
const RejectionReason = {
  INSUFFICIENT_FUNDS: 'Insufficient funds',
  SYMBOL_NOT_FOUND: 'Symbol not found',
  MARKET_CLOSED: 'Market is closed',
  ORDER_SIZE_EXCEEDED: 'Order size exceeds limit',
  RATE_LIMIT: 'Rate limit exceeded',
  INVALID_ORDER_TYPE: 'Invalid order type',
  HARD_TO_BORROW: 'Stock is hard to borrow'
};

/**
 * Chaos Injector Error.
 */
class ChaosInjectorError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'ChaosInjectorError';
    this.details = details;
    this.timestamp = clock.toDate().toISOString();
  }
}

/**
 * Chaos Injector.
 *
 * Injects random faults in a reproducible, seeded manner.
 * PAPER-ONLY: Refuses to operate on live accounts.
 */
class ChaosInjector {
  /**
   * Create a chaos injector.
   *
   * @param {Object} options - Configuration options
   * @param {number|string} options.seed - PRNG seed (REQUIRED)
   * @param {boolean} [options.enabled=true] - Enable/disable injection
   * @param {Object} [options.probabilities] - Fault probabilities
   * @param {Object} [options.accountConfig] - Account config for paper verification
   */
  constructor(options) {
    if (!options || (options.seed === undefined && options.seed !== 0)) {
      throw new ChaosInjectorError('ChaosInjector requires a seed');
    }

    this._seed = options.seed;
    this._rng = new SeededRandom(options.seed);
    this._enabled = options.enabled !== false;
    this._paperVerified = false;

    // Default probabilities (can be overridden)
    this._probabilities = {
      [FaultType.CONNECTION_DROP]: 0.01,
      [FaultType.RECONNECT_FAILURE]: 0.05,
      [FaultType.CALLBACK_DELAYED]: 0.05,
      [FaultType.CALLBACK_OUT_OF_ORDER]: 0.02,
      [FaultType.CALLBACK_LOST]: 0.005,
      [FaultType.ORDER_REJECTED]: 0.02,
      [FaultType.ORDER_DUPLICATE]: 0.01,
      [FaultType.ORDER_PARTIAL_FILL]: 0.05,
      [FaultType.ORDER_DELAYED_FILL]: 0.03,
      [FaultType.DATA_STALE]: 0.01,
      [FaultType.DATA_GAP]: 0.01,
      [FaultType.DATA_SPIKE]: 0.02,
      [FaultType.SYSTEM_PAUSE]: 0.005,
      [FaultType.SYSTEM_MEMORY_PRESSURE]: 0.01,
      ...options.probabilities
    };

    // Fault parameters
    this._params = {
      callbackDelayMin: 100,
      callbackDelayMax: 3000,
      reconnectDelayMin: 100,
      reconnectDelayMax: 5000,
      spikeMultiplier: 2.0,
      pauseDurationMs: 500,
      staleDurationBars: 3,
      ...options.params
    };

    // Tracking
    this._injectedFaults = [];
    this._faultDecisions = [];
    this._sessionFaultCount = 0;
    this._maxFaultsPerSession = options.maxFaultsPerSession || 100;

    // Account config for paper verification
    this._accountConfig = options.accountConfig || null;
  }

  /**
   * Verify this is a paper account before allowing chaos injection.
   * MUST be called before any faults are injected.
   *
   * @returns {Promise<boolean>} True if paper verified
   * @throws {ChaosInjectorError} If not a paper account
   */
  async verifyPaperAccount() {
    if (this._paperVerified) {
      return true;
    }

    if (!this._accountConfig) {
      throw new ChaosInjectorError(
        'CHAOS INJECTOR REFUSED: No account config provided',
        { reason: 'Account configuration required for paper verification' }
      );
    }

    try {
      const guard = createLiveGuard();
      await guard.verify(this._accountConfig);
      this._paperVerified = true;
      return true;
    } catch (error) {
      if (error instanceof LiveGuardError) {
        throw new ChaosInjectorError(
          'CHAOS INJECTOR REFUSED: Live account detected',
          {
            reason: 'Chaos injection only allowed on paper accounts',
            guardError: error.message
          }
        );
      }
      throw error;
    }
  }

  /**
   * Check if a fault should be injected (probabilistic).
   *
   * @param {string} faultType - Type of fault
   * @param {Object} [context] - Optional context for decision
   * @returns {Object} Decision result { shouldInject, faultType, probability }
   */
  shouldInject(faultType, context = {}) {
    if (!this._enabled) {
      return { shouldInject: false, reason: 'disabled' };
    }

    if (this._sessionFaultCount >= this._maxFaultsPerSession) {
      return { shouldInject: false, reason: 'max_faults_reached' };
    }

    const probability = this._probabilities[faultType] || 0;
    const roll = this._rng.next();
    const shouldInject = roll < probability;

    const decision = {
      faultType,
      probability,
      roll,
      shouldInject,
      timestamp: clock.toDate().toISOString(),
      rngState: this._rng.getState(),
      context
    };

    this._faultDecisions.push(decision);

    return decision;
  }

  /**
   * Inject a connection drop fault.
   *
   * @param {Object} context - Connection context
   * @returns {Object|null} Fault details or null if not injected
   */
  injectConnectionDrop(context = {}) {
    const decision = this.shouldInject(FaultType.CONNECTION_DROP, context);

    if (!decision.shouldInject) {
      return null;
    }

    const reconnectDelay = this._rng.nextInt(
      this._params.reconnectDelayMin,
      this._params.reconnectDelayMax
    );

    const fault = {
      type: FaultType.CONNECTION_DROP,
      reconnectDelay,
      timestamp: clock.toDate().toISOString(),
      faultId: this._generateFaultId()
    };

    this._recordFault(fault);
    return fault;
  }

  /**
   * Inject a callback delay fault.
   *
   * @param {Object} context - Callback context
   * @returns {Object|null} Fault details with delay or null
   */
  injectCallbackDelay(context = {}) {
    const decision = this.shouldInject(FaultType.CALLBACK_DELAYED, context);

    if (!decision.shouldInject) {
      return null;
    }

    const delay = this._rng.nextInt(
      this._params.callbackDelayMin,
      this._params.callbackDelayMax
    );

    const fault = {
      type: FaultType.CALLBACK_DELAYED,
      delay,
      timestamp: clock.toDate().toISOString(),
      faultId: this._generateFaultId()
    };

    this._recordFault(fault);
    return fault;
  }

  /**
   * Inject an order rejection fault.
   *
   * @param {Object} context - Order context
   * @returns {Object|null} Fault details with rejection reason
   */
  injectOrderRejection(context = {}) {
    const decision = this.shouldInject(FaultType.ORDER_REJECTED, context);

    if (!decision.shouldInject) {
      return null;
    }

    const reasons = Object.values(RejectionReason);
    const reason = this._rng.choice(reasons);

    const fault = {
      type: FaultType.ORDER_REJECTED,
      reason,
      timestamp: clock.toDate().toISOString(),
      faultId: this._generateFaultId(),
      context
    };

    this._recordFault(fault);
    return fault;
  }

  /**
   * Inject a partial fill fault.
   *
   * @param {number} originalQuantity - Original order quantity
   * @param {Object} context - Order context
   * @returns {Object|null} Fault details with fill quantity
   */
  injectPartialFill(originalQuantity, context = {}) {
    const decision = this.shouldInject(FaultType.ORDER_PARTIAL_FILL, context);

    if (!decision.shouldInject) {
      return null;
    }

    // Fill between 10% and 90% of original quantity
    const fillPercent = 0.1 + this._rng.next() * 0.8;
    const filledQuantity = Math.max(1, Math.floor(originalQuantity * fillPercent));
    const remainingQuantity = originalQuantity - filledQuantity;

    const fault = {
      type: FaultType.ORDER_PARTIAL_FILL,
      originalQuantity,
      filledQuantity,
      remainingQuantity,
      fillPercent,
      timestamp: clock.toDate().toISOString(),
      faultId: this._generateFaultId()
    };

    this._recordFault(fault);
    return fault;
  }

  /**
   * Inject a duplicate execution report.
   *
   * @param {Object} executionReport - Original execution report
   * @param {Object} context - Execution context
   * @returns {Object|null} Duplicate report or null
   */
  injectDuplicateExecution(executionReport, context = {}) {
    const decision = this.shouldInject(FaultType.ORDER_DUPLICATE, context);

    if (!decision.shouldInject) {
      return null;
    }

    const fault = {
      type: FaultType.ORDER_DUPLICATE,
      originalReport: executionReport,
      duplicateReport: { ...executionReport, isDuplicate: true },
      timestamp: clock.toDate().toISOString(),
      faultId: this._generateFaultId()
    };

    this._recordFault(fault);
    return fault;
  }

  /**
   * Inject a data spike fault.
   *
   * @param {number} price - Original price
   * @param {Object} context - Data context
   * @returns {Object|null} Fault details with spiked price
   */
  injectDataSpike(price, context = {}) {
    const decision = this.shouldInject(FaultType.DATA_SPIKE, context);

    if (!decision.shouldInject) {
      return null;
    }

    // Spike up or down
    const direction = this._rng.nextBool() ? 1 : -1;
    const spikedPrice = price * (1 + direction * this._params.spikeMultiplier);

    const fault = {
      type: FaultType.DATA_SPIKE,
      originalPrice: price,
      spikedPrice,
      direction: direction > 0 ? 'up' : 'down',
      multiplier: this._params.spikeMultiplier,
      timestamp: clock.toDate().toISOString(),
      faultId: this._generateFaultId()
    };

    this._recordFault(fault);
    return fault;
  }

  /**
   * Inject a data gap fault.
   *
   * @param {Object} context - Data context
   * @returns {Object|null} Fault details with gap duration
   */
  injectDataGap(context = {}) {
    const decision = this.shouldInject(FaultType.DATA_GAP, context);

    if (!decision.shouldInject) {
      return null;
    }

    const gapBars = this._rng.nextInt(1, this._params.staleDurationBars);

    const fault = {
      type: FaultType.DATA_GAP,
      gapBars,
      timestamp: clock.toDate().toISOString(),
      faultId: this._generateFaultId()
    };

    this._recordFault(fault);
    return fault;
  }

  /**
   * Check for any applicable fault in a generic way.
   *
   * @param {string} eventType - Type of event (order, data, callback, etc.)
   * @param {Object} context - Event context
   * @returns {Object|null} Fault if injected, null otherwise
   */
  checkFault(eventType, context = {}) {
    const applicableFaults = this._getApplicableFaults(eventType);

    for (const faultType of applicableFaults) {
      const decision = this.shouldInject(faultType, context);
      if (decision.shouldInject) {
        return this._createFault(faultType, context);
      }
    }

    return null;
  }

  /**
   * Get applicable fault types for an event type.
   *
   * @param {string} eventType - Event type
   * @returns {string[]} Applicable fault types
   */
  _getApplicableFaults(eventType) {
    const mapping = {
      order: [
        FaultType.ORDER_REJECTED,
        FaultType.ORDER_PARTIAL_FILL,
        FaultType.ORDER_DELAYED_FILL,
        FaultType.ORDER_DUPLICATE
      ],
      data: [
        FaultType.DATA_STALE,
        FaultType.DATA_GAP,
        FaultType.DATA_SPIKE
      ],
      callback: [
        FaultType.CALLBACK_DELAYED,
        FaultType.CALLBACK_OUT_OF_ORDER,
        FaultType.CALLBACK_LOST
      ],
      connection: [
        FaultType.CONNECTION_DROP,
        FaultType.RECONNECT_FAILURE
      ],
      system: [
        FaultType.SYSTEM_PAUSE,
        FaultType.SYSTEM_MEMORY_PRESSURE
      ]
    };

    return mapping[eventType] || [];
  }

  /**
   * Create a fault object.
   *
   * @param {string} faultType - Fault type
   * @param {Object} context - Context
   * @returns {Object} Fault object
   */
  _createFault(faultType, context) {
    const fault = {
      type: faultType,
      timestamp: clock.toDate().toISOString(),
      faultId: this._generateFaultId(),
      context
    };

    // Add type-specific details
    switch (faultType) {
      case FaultType.CALLBACK_DELAYED:
        fault.delay = this._rng.nextInt(
          this._params.callbackDelayMin,
          this._params.callbackDelayMax
        );
        break;
      case FaultType.ORDER_REJECTED:
        fault.reason = this._rng.choice(Object.values(RejectionReason));
        break;
      case FaultType.DATA_SPIKE:
        fault.multiplier = this._params.spikeMultiplier;
        break;
      case FaultType.DATA_GAP:
        fault.gapBars = this._rng.nextInt(1, this._params.staleDurationBars);
        break;
      case FaultType.SYSTEM_PAUSE:
        fault.duration = this._params.pauseDurationMs;
        break;
    }

    this._recordFault(fault);
    return fault;
  }

  /**
   * Generate unique fault ID.
   *
   * @returns {string} Fault ID
   */
  _generateFaultId() {
    return `chaos-${this._seed}-${this._sessionFaultCount + 1}`;
  }

  /**
   * Record a fault injection.
   *
   * @param {Object} fault - Fault details
   */
  _recordFault(fault) {
    this._injectedFaults.push(fault);
    this._sessionFaultCount++;
  }

  /**
   * Get all injected faults.
   *
   * @returns {Object[]} List of injected faults
   */
  getInjectedFaults() {
    return [...this._injectedFaults];
  }

  /**
   * Get all fault decisions (including non-injected).
   *
   * @returns {Object[]} List of fault decisions
   */
  getFaultDecisions() {
    return [...this._faultDecisions];
  }

  /**
   * Get session statistics.
   *
   * @returns {Object} Statistics
   */
  getStats() {
    const faultsByType = {};
    for (const fault of this._injectedFaults) {
      faultsByType[fault.type] = (faultsByType[fault.type] || 0) + 1;
    }

    return {
      seed: this._seed,
      enabled: this._enabled,
      paperVerified: this._paperVerified,
      totalDecisions: this._faultDecisions.length,
      totalFaultsInjected: this._sessionFaultCount,
      maxFaultsPerSession: this._maxFaultsPerSession,
      faultsByType,
      rngState: this._rng.getState()
    };
  }

  /**
   * Get state for serialization.
   *
   * @returns {Object} State
   */
  getState() {
    return {
      seed: this._seed,
      enabled: this._enabled,
      probabilities: this._probabilities,
      params: this._params,
      rngState: this._rng.getState(),
      sessionFaultCount: this._sessionFaultCount,
      paperVerified: this._paperVerified
    };
  }

  /**
   * Restore from state.
   *
   * @param {Object} state - Saved state
   * @param {Object} accountConfig - Account config for paper verification
   * @returns {ChaosInjector} Restored injector
   */
  static fromState(state, accountConfig = null) {
    const injector = new ChaosInjector({
      seed: state.seed,
      enabled: state.enabled,
      probabilities: state.probabilities,
      params: state.params,
      accountConfig
    });

    // Restore RNG state
    injector._rng = SeededRandom.fromState(state.rngState);
    injector._sessionFaultCount = state.sessionFaultCount;
    injector._paperVerified = state.paperVerified;

    return injector;
  }

  /**
   * Reset session counters.
   */
  resetSession() {
    this._sessionFaultCount = 0;
    this._injectedFaults = [];
    this._faultDecisions = [];
  }

  /**
   * Set enabled state.
   *
   * @param {boolean} enabled - Enable/disable
   */
  setEnabled(enabled) {
    this._enabled = enabled;
  }

  /**
   * Update fault probability.
   *
   * @param {string} faultType - Fault type
   * @param {number} probability - New probability (0-1)
   */
  setProbability(faultType, probability) {
    if (probability < 0 || probability > 1) {
      throw new ChaosInjectorError('Probability must be between 0 and 1');
    }
    this._probabilities[faultType] = probability;
  }
}

/**
 * Create a paper-verified chaos injector.
 *
 * @param {Object} options - Options including accountConfig
 * @returns {Promise<ChaosInjector>} Verified chaos injector
 */
async function createChaosInjector(options) {
  const injector = new ChaosInjector(options);
  await injector.verifyPaperAccount();
  return injector;
}

/**
 * Create a test-only chaos injector (bypasses paper verification).
 * ONLY for unit tests - never use in production.
 *
 * @param {Object} options - Options
 * @returns {ChaosInjector} Test chaos injector
 */
function createTestChaosInjector(options) {
  const injector = new ChaosInjector({
    ...options,
    accountConfig: null // No account config needed
  });
  injector._paperVerified = true; // Force paper verified for testing
  return injector;
}

module.exports = {
  ChaosInjector,
  ChaosInjectorError,
  FaultType,
  RejectionReason,
  createChaosInjector,
  createTestChaosInjector
};
