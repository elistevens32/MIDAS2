'use strict';

/**
 * Circuit Breaker - Phase 10.5
 *
 * Trips after N consecutive failures.
 * When tripped:
 * - Instance is DISABLED
 * - OPEN POSITION is handled per policy (NEVER abandoned)
 *
 * States:
 * - closed: Normal operation
 * - open: Circuit tripped, instance disabled
 * - half_open: Testing if instance can recover
 */

const db = require('../core/db');
const clock = require('../core/clock');

// Default configuration
let config = {
  // Number of consecutive failures before trip
  failureThreshold: 5,

  // How long circuit stays open before half-open (ms)
  resetTimeout: 60000, // 1 minute

  // Policy for open positions when circuit opens
  // Options: 'reduce_only', 'close_immediate', 'alert_only'
  openPositionPolicy: 'reduce_only'
};

// In-memory state cache (also persisted to DB)
const circuitStates = new Map();

/**
 * Configure circuit breaker.
 *
 * @param {Object} newConfig - Configuration options
 */
function configure(newConfig) {
  if (newConfig.failureThreshold !== undefined) {
    config.failureThreshold = newConfig.failureThreshold;
  }
  if (newConfig.resetTimeout !== undefined) {
    config.resetTimeout = newConfig.resetTimeout;
  }
  if (newConfig.openPositionPolicy !== undefined) {
    config.openPositionPolicy = newConfig.openPositionPolicy;
  }
}

/**
 * Get circuit state for an instance.
 *
 * @param {string} instanceId - Instance ID
 * @returns {Object} Circuit state
 */
function getState(instanceId) {
  // Check cache first
  let state = circuitStates.get(instanceId);

  if (!state) {
    // Load from database
    state = loadStateFromDb(instanceId);
    if (state) {
      circuitStates.set(instanceId, state);
    } else {
      // Initialize new state
      state = {
        state: 'closed',
        consecutiveFailures: 0,
        lastFailureAt: null,
        lastSuccessAt: null,
        openedAt: null,
        reason: null
      };
      circuitStates.set(instanceId, state);
    }
  }

  // Check if open circuit should transition to half-open
  if (state.state === 'open') {
    const now = clock.now();
    if (now - state.openedAt >= config.resetTimeout) {
      state.state = 'half_open';
      persistState(instanceId, state);
    }
  }

  return { ...state };
}

/**
 * Record a failure for an instance.
 *
 * @param {string} instanceId - Instance ID
 * @param {string} reason - Failure reason
 */
function recordFailure(instanceId, reason) {
  const now = clock.now();
  let state = getStateInternal(instanceId);

  state.consecutiveFailures++;
  state.lastFailureAt = now;
  state.reason = reason;

  // Check if we should trip the circuit
  if (state.consecutiveFailures >= config.failureThreshold) {
    if (state.state !== 'open') {
      tripCircuit(instanceId, state, reason);
    }
  }

  circuitStates.set(instanceId, state);
  persistState(instanceId, state);
}

/**
 * Record a success for an instance.
 *
 * @param {string} instanceId - Instance ID
 */
function recordSuccess(instanceId) {
  const now = clock.now();
  let state = getStateInternal(instanceId);

  state.consecutiveFailures = 0;
  state.lastSuccessAt = now;

  // If half-open, transition to closed
  if (state.state === 'half_open') {
    state.state = 'closed';
    state.openedAt = null;
    state.reason = null;

    // Log recovery
    logCircuitEvent(instanceId, 'circuit_closed', 'Circuit recovered after successful evaluation');
  }

  circuitStates.set(instanceId, state);
  persistState(instanceId, state);
}

/**
 * Trip the circuit breaker.
 */
function tripCircuit(instanceId, state, reason) {
  const now = clock.now();

  state.state = 'open';
  state.openedAt = now;
  state.reason = reason;

  // Log the trip
  logCircuitEvent(instanceId, 'circuit_opened', `Circuit tripped after ${state.consecutiveFailures} failures: ${reason}`);

  // Handle open position per policy
  handleOpenPosition(instanceId);

  // Send alert
  sendCircuitAlert(instanceId, reason);
}

/**
 * Handle open position when circuit opens.
 */
function handleOpenPosition(instanceId) {
  try {
    // Check if instance has an open position
    const position = getInstancePosition(instanceId);
    if (!position || position.quantity === 0) {
      return; // No position to handle
    }

    switch (config.openPositionPolicy) {
      case 'reduce_only':
        // Raise a trading mode cause for this instance
        raiseTradingModeCause(instanceId, 'circuit_breaker');
        break;

      case 'close_immediate':
        // Queue an immediate close order
        queueCloseOrder(instanceId, position);
        break;

      case 'alert_only':
        // Just send an alert, don't take action
        sendPositionAlert(instanceId, position);
        break;
    }
  } catch (err) {
    // Log error but don't throw - circuit breaker must not fail
    console.error(`Failed to handle open position for ${instanceId}: ${err.message}`);
  }
}

/**
 * Get instance position (stub - will be injected).
 */
function getInstancePosition(instanceId) {
  // Will be implemented with position tracker integration
  return null;
}

/**
 * Raise trading mode cause using triage enforcer.
 */
function raiseTradingModeCause(instanceId, source) {
  try {
    const enforcer = require('../triage/enforcer');
    enforcer.raiseModeCause('circuit_breaker_trip', {
      resource: instanceId,
      detail: `Circuit breaker tripped for instance ${instanceId}`
    });
  } catch (err) {
    // Module may not be available during early startup
    console.error('[CircuitBreaker] Failed to raise mode cause:', err.message);
  }
}

/**
 * Queue close order (stub - will be injected).
 */
function queueCloseOrder(instanceId, position) {
  // Will be implemented with order manager integration
  logCircuitEvent(instanceId, 'close_queued', `Close order queued for ${position.quantity} shares`);
}

/**
 * Send position alert (stub).
 */
function sendPositionAlert(instanceId, position) {
  logCircuitEvent(instanceId, 'position_alert', `Position ${position.quantity} shares requires manual attention`);
}

/**
 * Send circuit alert.
 */
function sendCircuitAlert(instanceId, reason) {
  try {
    db.run(`
      INSERT INTO outbox (channel, severity, message, alert_key, created_at)
      VALUES (?, ?, ?, ?, ?)
    `, [
      'telegram',
      'warning',
      `Circuit breaker tripped for ${instanceId}: ${reason}`,
      `circuit_breaker:${instanceId}`,
      clock.now()
    ]);
  } catch (err) {
    // Logging failure shouldn't crash circuit breaker
  }
}

/**
 * Log circuit event.
 */
function logCircuitEvent(instanceId, eventType, detail) {
  try {
    db.run(`
      INSERT INTO events (type, source, detail, created_at)
      VALUES (?, ?, ?, ?)
    `, [
      eventType,
      'circuit-breaker',
      JSON.stringify({ instanceId, detail }),
      clock.now()
    ]);
  } catch (err) {
    // Logging failure shouldn't crash circuit breaker
  }
}

/**
 * Manually reset a circuit.
 *
 * @param {string} instanceId - Instance ID
 */
function manualReset(instanceId) {
  const state = {
    state: 'closed',
    consecutiveFailures: 0,
    lastFailureAt: null,
    lastSuccessAt: clock.now(),
    openedAt: null,
    reason: null
  };

  circuitStates.set(instanceId, state);
  persistState(instanceId, state);

  logCircuitEvent(instanceId, 'circuit_manual_reset', 'Circuit manually reset');

  // Clear any trading mode cause
  try {
    const enforcer = require('../triage/enforcer');
    enforcer.clearModeCause('circuit_breaker_trip', {
      resource: instanceId,
      clearedBy: 'manual_reset',
      reason: 'Circuit breaker manually reset'
    });
  } catch (err) {
    // Module may not be available during early startup
    console.error('[CircuitBreaker] Failed to clear mode cause:', err.message);
  }
}

/**
 * Get internal state (creates if missing).
 */
function getStateInternal(instanceId) {
  let state = circuitStates.get(instanceId);
  if (!state) {
    state = {
      state: 'closed',
      consecutiveFailures: 0,
      lastFailureAt: null,
      lastSuccessAt: null,
      openedAt: null,
      reason: null
    };
    circuitStates.set(instanceId, state);
  }
  return state;
}

/**
 * Load state from database.
 */
function loadStateFromDb(instanceId) {
  try {
    const row = db.queryOne(`
      SELECT * FROM instance_health WHERE instance_id = ?
    `, [instanceId]);

    if (!row) {
      return null;
    }

    return {
      state: row.circuit_state,
      consecutiveFailures: row.consecutive_errors,
      lastFailureAt: null, // Not stored in current schema
      lastSuccessAt: row.last_signal_at,
      openedAt: null, // Would need schema update
      reason: row.last_error
    };
  } catch (err) {
    return null;
  }
}

/**
 * Persist state to database.
 */
function persistState(instanceId, state) {
  try {
    db.run(`
      INSERT INTO instance_health (instance_id, consecutive_errors, circuit_state, last_error, last_signal_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(instance_id) DO UPDATE SET
        consecutive_errors = excluded.consecutive_errors,
        circuit_state = excluded.circuit_state,
        last_error = excluded.last_error,
        last_signal_at = COALESCE(excluded.last_signal_at, last_signal_at)
    `, [
      instanceId,
      state.consecutiveFailures,
      state.state,
      state.reason,
      state.lastSuccessAt
    ]);
  } catch (err) {
    // Persistence failure shouldn't crash circuit breaker
  }
}

/**
 * Get all circuits in open state.
 *
 * @returns {Array<Object>} Open circuits
 */
function getOpenCircuits() {
  try {
    const rows = db.query(`
      SELECT instance_id, circuit_state, consecutive_errors, last_error
      FROM instance_health
      WHERE circuit_state = 'open'
    `);

    return rows.map(row => ({
      instanceId: row.instance_id,
      state: row.circuit_state,
      consecutiveFailures: row.consecutive_errors,
      reason: row.last_error
    }));
  } catch (err) {
    return [];
  }
}

/**
 * Reset all state (for testing).
 */
function reset() {
  circuitStates.clear();
  config = {
    failureThreshold: 5,
    resetTimeout: 60000,
    openPositionPolicy: 'reduce_only'
  };
}

module.exports = {
  configure,
  getState,
  recordFailure,
  recordSuccess,
  manualReset,
  getOpenCircuits,
  reset
};
