'use strict';

/**
 * Rule Circuit Breaker - Phase 11.3
 *
 * Per-rule circuit breaker: N consecutive exceptions disables that rule.
 *
 * CRITICAL DISTINCTION:
 * - A rule that throws = VETO (fail closed)
 * - A DISABLED rule = SKIPPED (not treated as veto)
 *
 * A broken rule blocking everything is worse than one skipped loudly.
 * When a circuit breaker trips, the rule is removed from evaluation
 * and an alert is raised.
 */

const clock = require('../core/clock');

// Default configuration
const DEFAULT_CONFIG = Object.freeze({
  consecutiveFailuresThreshold: 5,
  resetWindowMs: 5 * 60 * 1000, // 5 minutes
  halfOpenAfterMs: 30 * 1000   // 30 seconds in half-open state
});

// Circuit breaker states
const STATE = Object.freeze({
  CLOSED: 'closed',      // Normal operation
  OPEN: 'open',          // Disabled, not evaluating
  HALF_OPEN: 'half_open' // Testing if rule recovered
});

// Per-rule circuit state
const circuits = new Map();

// Configuration
let config = { ...DEFAULT_CONFIG };

// Alert callback
let alertCallback = null;

/**
 * Initialize circuit breaker.
 *
 * @param {Object} options - Configuration options
 */
function init(options = {}) {
  if (options.consecutiveFailuresThreshold !== undefined) {
    config.consecutiveFailuresThreshold = options.consecutiveFailuresThreshold;
  }
  if (options.resetWindowMs !== undefined) {
    config.resetWindowMs = options.resetWindowMs;
  }
  if (options.halfOpenAfterMs !== undefined) {
    config.halfOpenAfterMs = options.halfOpenAfterMs;
  }
  if (options.onAlert) {
    alertCallback = options.onAlert;
  }
}

/**
 * Reset circuit breaker (for testing).
 */
function reset() {
  circuits.clear();
  config = { ...DEFAULT_CONFIG };
  alertCallback = null;
}

/**
 * Get or create circuit state for a rule.
 *
 * @param {string} ruleId - Rule ID
 * @returns {Object} Circuit state
 */
function getCircuit(ruleId) {
  if (!circuits.has(ruleId)) {
    circuits.set(ruleId, {
      ruleId,
      state: STATE.CLOSED,
      consecutiveFailures: 0,
      lastFailureTime: null,
      openedAt: null,
      totalFailures: 0,
      totalSuccesses: 0
    });
  }
  return circuits.get(ruleId);
}

/**
 * Check if a rule is currently disabled by its circuit breaker.
 *
 * @param {string} ruleId - Rule ID
 * @returns {boolean} True if rule is disabled (should be SKIPPED)
 */
function isDisabled(ruleId) {
  const circuit = getCircuit(ruleId);

  if (circuit.state === STATE.CLOSED) {
    return false;
  }

  if (circuit.state === STATE.OPEN) {
    // Check if we should transition to half-open
    const now = clock.now();
    if (circuit.openedAt && (now - circuit.openedAt) >= config.halfOpenAfterMs) {
      circuit.state = STATE.HALF_OPEN;
      return false; // Allow one test evaluation
    }
    return true; // Still disabled
  }

  // HALF_OPEN: allow evaluation to test recovery
  return false;
}

/**
 * Record a successful evaluation.
 *
 * @param {string} ruleId - Rule ID
 */
function recordSuccess(ruleId) {
  const circuit = getCircuit(ruleId);

  circuit.totalSuccesses++;
  circuit.consecutiveFailures = 0;

  if (circuit.state === STATE.HALF_OPEN) {
    // Rule recovered, close the circuit
    circuit.state = STATE.CLOSED;
    circuit.openedAt = null;

    if (alertCallback) {
      alertCallback({
        type: 'circuit_closed',
        ruleId,
        message: `Rule '${ruleId}' circuit breaker recovered`
      });
    }
  }
}

/**
 * Record a failed evaluation (rule threw).
 *
 * @param {string} ruleId - Rule ID
 * @param {Error} error - The error that was thrown
 * @returns {Object} Result with state change info
 */
function recordFailure(ruleId, error) {
  const circuit = getCircuit(ruleId);
  const now = clock.now();

  // Check if we should reset the failure count (window expired)
  if (circuit.lastFailureTime && (now - circuit.lastFailureTime) > config.resetWindowMs) {
    circuit.consecutiveFailures = 0;
  }

  circuit.consecutiveFailures++;
  circuit.totalFailures++;
  circuit.lastFailureTime = now;

  const result = {
    ruleId,
    consecutiveFailures: circuit.consecutiveFailures,
    previousState: circuit.state,
    newState: circuit.state,
    tripped: false
  };

  // In HALF_OPEN, a single failure reopens the circuit
  if (circuit.state === STATE.HALF_OPEN) {
    circuit.state = STATE.OPEN;
    circuit.openedAt = now;
    result.newState = STATE.OPEN;
    result.tripped = true;

    if (alertCallback) {
      alertCallback({
        type: 'circuit_reopened',
        severity: 'warning',
        ruleId,
        message: `Rule '${ruleId}' circuit breaker reopened after test failure`,
        error: error.message
      });
    }

    return result;
  }

  // In CLOSED, check if we've hit the threshold
  if (circuit.state === STATE.CLOSED &&
      circuit.consecutiveFailures >= config.consecutiveFailuresThreshold) {
    circuit.state = STATE.OPEN;
    circuit.openedAt = now;
    result.newState = STATE.OPEN;
    result.tripped = true;

    if (alertCallback) {
      alertCallback({
        type: 'circuit_opened',
        severity: 'error',
        ruleId,
        message: `Rule '${ruleId}' DISABLED by circuit breaker after ${circuit.consecutiveFailures} consecutive failures`,
        error: error.message,
        detail: {
          consecutiveFailures: circuit.consecutiveFailures,
          totalFailures: circuit.totalFailures
        }
      });
    }
  }

  return result;
}

/**
 * Manually open a circuit (disable a rule).
 *
 * @param {string} ruleId - Rule ID
 * @param {string} reason - Reason for manual disable
 */
function manualOpen(ruleId, reason) {
  const circuit = getCircuit(ruleId);
  circuit.state = STATE.OPEN;
  circuit.openedAt = clock.now();

  if (alertCallback) {
    alertCallback({
      type: 'circuit_manual_open',
      severity: 'warning',
      ruleId,
      message: `Rule '${ruleId}' manually disabled: ${reason}`
    });
  }
}

/**
 * Manually close a circuit (re-enable a rule).
 *
 * @param {string} ruleId - Rule ID
 */
function manualClose(ruleId) {
  const circuit = getCircuit(ruleId);
  circuit.state = STATE.CLOSED;
  circuit.openedAt = null;
  circuit.consecutiveFailures = 0;

  if (alertCallback) {
    alertCallback({
      type: 'circuit_manual_close',
      ruleId,
      message: `Rule '${ruleId}' manually re-enabled`
    });
  }
}

/**
 * Get status of all circuits.
 *
 * @returns {Array<Object>} Array of circuit statuses
 */
function getAllStatus() {
  const statuses = [];
  for (const [ruleId, circuit] of circuits) {
    statuses.push({
      ruleId,
      state: circuit.state,
      consecutiveFailures: circuit.consecutiveFailures,
      totalFailures: circuit.totalFailures,
      totalSuccesses: circuit.totalSuccesses,
      lastFailureTime: circuit.lastFailureTime,
      openedAt: circuit.openedAt
    });
  }
  return statuses;
}

/**
 * Get status of a single circuit.
 *
 * @param {string} ruleId - Rule ID
 * @returns {Object|null} Circuit status or null if not tracked
 */
function getStatus(ruleId) {
  const circuit = circuits.get(ruleId);
  if (!circuit) return null;

  return {
    ruleId: circuit.ruleId,
    state: circuit.state,
    isDisabled: isDisabled(ruleId),
    consecutiveFailures: circuit.consecutiveFailures,
    totalFailures: circuit.totalFailures,
    totalSuccesses: circuit.totalSuccesses,
    lastFailureTime: circuit.lastFailureTime,
    openedAt: circuit.openedAt
  };
}

/**
 * Get list of currently disabled rules.
 *
 * @returns {Array<string>} List of disabled rule IDs
 */
function getDisabledRules() {
  const disabled = [];
  for (const [ruleId] of circuits) {
    if (isDisabled(ruleId)) {
      disabled.push(ruleId);
    }
  }
  return disabled;
}

module.exports = {
  // Lifecycle
  init,
  reset,

  // State checks
  isDisabled,
  getDisabledRules,

  // Recording
  recordSuccess,
  recordFailure,

  // Manual control
  manualOpen,
  manualClose,

  // Status
  getStatus,
  getAllStatus,

  // Constants
  STATE,
  DEFAULT_CONFIG
};
