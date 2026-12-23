'use strict';

/**
 * Order State Machine - Phase 13.1
 *
 * Every state including `unknown` and `chasing`.
 * Every transition persisted BEFORE the next action.
 *
 * Key invariants:
 * - Terminal states are terminal (no transitions out)
 * - Attempted transition out of terminal raises alert
 * - Duplicate message restating same state is idempotent
 * - Legal transition table is data, not scattered conditionals
 */

const db = require('../core/db');
const clock = require('../core/clock');

// All possible order states
const STATES = Object.freeze({
  PENDING: 'pending',           // Journaled, not yet submitted
  SUBMITTED: 'submitted',       // Sent to broker, awaiting ack
  PRESUBMITTED: 'presubmitted', // IBKR PreSubmitted: accepted, held (bracket child, untriggered stop)
  WORKING: 'working',           // Broker acknowledged, in market
  CHASING: 'chasing',           // Repricing due to no fill
  PARTIALLY_FILLED: 'partially_filled', // Some fills received
  FILLED: 'filled',             // Complete - TERMINAL
  CANCELLED: 'cancelled',       // User or system cancelled - TERMINAL
  API_CANCELLED: 'api_cancelled', // Broker cancelled via API - TERMINAL
  REJECTED: 'rejected',         // Broker rejected - TERMINAL
  UNKNOWN: 'unknown',           // Submit errored or timed out
  PENDING_CANCEL: 'pending_cancel', // Cancel requested, awaiting confirm
  PENDING_REPLACE: 'pending_replace', // Modify requested, awaiting confirm
  INACTIVE: 'inactive'          // Broker inactive (needs classification)
});

// Terminal states - no transitions allowed out
const TERMINAL_STATES = Object.freeze([
  STATES.FILLED,
  STATES.CANCELLED,
  STATES.API_CANCELLED,
  STATES.REJECTED
]);

// States supported by schema CHECK constraint
// (partially_filled, working, api_cancelled, pending_cancel, pending_replace not in CHECK)
const SCHEMA_COMPATIBLE_STATES = Object.freeze([
  'pending', 'submitted', 'presubmitted', 'filled', 'cancelled',
  'inactive', 'rejected', 'unknown', 'chasing'
]);

// Legal transitions: from -> [to, to, ...]
// This is DATA, not scattered conditionals
const LEGAL_TRANSITIONS = Object.freeze({
  // Hookup H2.1: the order manager now changes status only through this
  // table, so it also holds the paths IBKR really takes: PreSubmitted
  // (bracket children, untriggered stops), PendingSubmit straight to Filled or
  // Inactive, a local cancel of an order that never reached IBKR, and
  // recovery out of inactive/unknown (H1.1, H2.7).
  [STATES.PENDING]: [
    STATES.SUBMITTED,
    STATES.PRESUBMITTED,
    STATES.FILLED,
    STATES.CANCELLED,
    STATES.INACTIVE,
    STATES.UNKNOWN,
    STATES.REJECTED
  ],
  [STATES.PRESUBMITTED]: [
    STATES.SUBMITTED,
    STATES.WORKING,
    STATES.PARTIALLY_FILLED,
    STATES.FILLED,
    STATES.CANCELLED,
    STATES.REJECTED,
    STATES.INACTIVE,
    STATES.UNKNOWN,
    STATES.CHASING
  ],
  [STATES.SUBMITTED]: [
    STATES.PRESUBMITTED,
    STATES.WORKING,
    STATES.CHASING,         // Direct chase from submitted (when working not in CHECK)
    STATES.PARTIALLY_FILLED,
    STATES.REJECTED,
    STATES.FILLED,
    STATES.CANCELLED,
    STATES.UNKNOWN,
    STATES.INACTIVE
  ],
  [STATES.WORKING]: [
    STATES.PARTIALLY_FILLED,
    STATES.FILLED,
    STATES.CHASING,
    STATES.PENDING_CANCEL,
    STATES.PENDING_REPLACE,
    STATES.CANCELLED,
    STATES.REJECTED,
    STATES.INACTIVE
  ],
  [STATES.CHASING]: [
    STATES.SUBMITTED,         // Reprice accepted (persisted)
    STATES.PRESUBMITTED,
    STATES.WORKING,           // Reprice accepted
    STATES.PARTIALLY_FILLED,
    STATES.FILLED,
    STATES.CANCELLED,         // Slippage cap exceeded or user cancel
    STATES.REJECTED,
    STATES.PENDING_CANCEL
  ],
  [STATES.PARTIALLY_FILLED]: [
    STATES.PARTIALLY_FILLED,  // More partials
    STATES.FILLED,            // Final fill
    STATES.CHASING,           // Start chasing remaining
    STATES.PENDING_CANCEL,
    STATES.PENDING_REPLACE,
    STATES.CANCELLED
  ],
  [STATES.PENDING_CANCEL]: [
    STATES.CANCELLED,
    STATES.FILLED,            // Cancel/fill race
    STATES.PARTIALLY_FILLED,  // Cancel/fill race with partial
    STATES.WORKING            // Cancel rejected
  ],
  [STATES.PENDING_REPLACE]: [
    STATES.WORKING,           // Replace confirmed
    STATES.FILLED,            // Fill arrived first
    STATES.PARTIALLY_FILLED,
    STATES.CANCELLED,         // Replace failed, order cancelled
    STATES.REJECTED           // Replace rejected
  ],
  [STATES.UNKNOWN]: [
    STATES.SUBMITTED,         // Reconciled - order exists (persisted)
    STATES.PRESUBMITTED,
    STATES.INACTIVE,
    STATES.WORKING,           // Reconciled - order exists
    STATES.FILLED,            // Reconciled - already filled
    STATES.REJECTED,          // Reconciled - was rejected
    STATES.CANCELLED          // Reconciled - was cancelled
  ],
  [STATES.INACTIVE]: [
    STATES.SUBMITTED,         // Temporarily inactive, working again (persisted)
    STATES.PRESUBMITTED,
    STATES.WORKING,           // Classified as temporarily inactive
    STATES.REJECTED,          // Classified as rejected
    STATES.CANCELLED          // Classified as broker-terminated
  ],
  // Terminal states have no outbound transitions
  [STATES.FILLED]: [],
  [STATES.CANCELLED]: [],
  [STATES.API_CANCELLED]: [],
  [STATES.REJECTED]: []
});

// State precedence for reporting (higher = reported)
// FIX alignment: pending-cancel and pending-replace outrank fill states
const STATE_PRECEDENCE = Object.freeze({
  [STATES.PENDING_CANCEL]: 100,
  [STATES.PRESUBMITTED]: 65,
  [STATES.PENDING_REPLACE]: 95,
  [STATES.UNKNOWN]: 90,
  [STATES.CHASING]: 85,
  [STATES.PARTIALLY_FILLED]: 80,
  [STATES.WORKING]: 70,
  [STATES.SUBMITTED]: 60,
  [STATES.PENDING]: 50,
  [STATES.INACTIVE]: 40,
  [STATES.FILLED]: 30,
  [STATES.CANCELLED]: 20,
  [STATES.API_CANCELLED]: 15,
  [STATES.REJECTED]: 10
});

/**
 * Check if a state is terminal.
 *
 * @param {string} state - State to check
 * @returns {boolean} True if terminal
 */
function isTerminal(state) {
  return TERMINAL_STATES.includes(state);
}

/**
 * Check if a state is compatible with the schema CHECK constraint.
 *
 * @param {string} state - State to check
 * @returns {boolean} True if compatible
 */
function isSchemaCompatible(state) {
  return SCHEMA_COMPATIBLE_STATES.includes(state);
}

/**
 * Map a state to a schema-compatible equivalent.
 * Returns null if no mapping is possible.
 *
 * @param {string} state - State to map
 * @returns {string|null} Compatible state or null
 */
function toSchemaCompatible(state) {
  if (isSchemaCompatible(state)) {
    return state;
  }
  // Map incompatible states to compatible equivalents
  switch (state) {
    case STATES.PARTIALLY_FILLED:
      return 'submitted'; // Still working, just has partial fills
    case STATES.WORKING:
      return 'submitted';
    case STATES.PENDING_CANCEL:
      return 'submitted'; // Still in-flight
    case STATES.PENDING_REPLACE:
      return 'submitted'; // Still in-flight
    case STATES.API_CANCELLED:
      return 'cancelled'; // Close enough
    default:
      return null;
  }
}

/**
 * Check if a transition is legal.
 *
 * @param {string} from - Current state
 * @param {string} to - Target state
 * @returns {boolean} True if legal
 */
function isLegalTransition(from, to) {
  // Same state is always "legal" (idempotent)
  if (from === to) {
    return true;
  }

  const allowed = LEGAL_TRANSITIONS[from];
  if (!allowed) {
    return false;
  }

  return allowed.includes(to);
}

/**
 * Transition an order to a new state.
 *
 * CRITICAL: Persists transition BEFORE returning.
 *
 * @param {string} clientOrderId - Client order ID
 * @param {string} newState - Target state
 * @param {Object} options - Transition options
 * @returns {Object} Transition result
 */
function transition(clientOrderId, newState, options = {}) {
  const now = clock.now();

  // Get current state
  const order = db.queryOne(
    'SELECT status, why_held FROM orders WHERE client_order_id = ?',
    [clientOrderId]
  );

  if (!order) {
    return {
      success: false,
      reason: 'order_not_found',
      clientOrderId
    };
  }

  const currentState = order.status;

  // Idempotent: same state is no-op (no alert)
  if (currentState === newState) {
    return {
      success: true,
      idempotent: true,
      state: currentState,
      clientOrderId
    };
  }

  // Terminal state check
  if (isTerminal(currentState)) {
    // Attempted transition out of terminal state - ALERT
    raiseTerminalTransitionAlert(clientOrderId, currentState, newState);
    return {
      success: false,
      reason: 'terminal_state',
      currentState,
      attemptedState: newState,
      clientOrderId
    };
  }

  // Legal transition check
  if (!isLegalTransition(currentState, newState)) {
    // Log illegal transition but don't crash
    logIllegalTransition(clientOrderId, currentState, newState);
    return {
      success: false,
      reason: 'illegal_transition',
      currentState,
      attemptedState: newState,
      clientOrderId
    };
  }

  // PERSIST BEFORE ACTION (Standing Constraint)
  // Map to schema-compatible state if needed
  const persistedState = toSchemaCompatible(newState) || newState;

  db.run(`
    UPDATE orders
    SET status = ?, last_updated = ?, why_held = COALESCE(?, why_held)
    WHERE client_order_id = ?
  `, [persistedState, now, options.whyHeld || null, clientOrderId]);

  // Log transition event
  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [
    'order_state_transition',
    'state-machine',
    JSON.stringify({
      clientOrderId,
      from: currentState,
      to: newState,
      trigger: options.trigger || 'unknown',
      whyHeld: options.whyHeld
    }),
    now
  ]);

  return {
    success: true,
    previousState: currentState,
    state: newState,
    clientOrderId,
    transitionedAt: now
  };
}

/**
 * Get the effective state for reporting.
 *
 * Uses precedence when an order has multiple flags.
 *
 * @param {string} clientOrderId - Client order ID
 * @returns {Object} State info
 */
function getEffectiveState(clientOrderId) {
  const order = db.queryOne(`
    SELECT status, why_held, pending_cancel_at, pending_replace_at
    FROM orders WHERE client_order_id = ?
  `, [clientOrderId]);

  if (!order) {
    return { state: null, clientOrderId };
  }

  let effectiveState = order.status;

  // Apply precedence
  if (order.pending_cancel_at && !isTerminal(order.status)) {
    if (STATE_PRECEDENCE[STATES.PENDING_CANCEL] > STATE_PRECEDENCE[order.status]) {
      effectiveState = STATES.PENDING_CANCEL;
    }
  }

  if (order.pending_replace_at && !isTerminal(order.status)) {
    if (STATE_PRECEDENCE[STATES.PENDING_REPLACE] > STATE_PRECEDENCE[effectiveState]) {
      effectiveState = STATES.PENDING_REPLACE;
    }
  }

  return {
    state: effectiveState,
    rawState: order.status,
    whyHeld: order.why_held,
    hasPendingCancel: !!order.pending_cancel_at,
    hasPendingReplace: !!order.pending_replace_at,
    clientOrderId
  };
}

/**
 * Raise alert for attempted transition out of terminal state.
 */
function raiseTerminalTransitionAlert(clientOrderId, currentState, attemptedState) {
  const now = clock.now();

  db.run(`
    INSERT INTO outbox (channel, severity, message, alert_key, created_at)
    VALUES (?, ?, ?, ?, ?)
  `, [
    'telegram',
    'error',
    `Terminal state violation: ${clientOrderId} in ${currentState}, attempted ${attemptedState}`,
    `terminal_violation:${clientOrderId}`,
    now
  ]);

  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [
    'terminal_state_violation',
    'state-machine',
    JSON.stringify({ clientOrderId, currentState, attemptedState }),
    now
  ]);
}

/**
 * Log illegal transition attempt.
 */
function logIllegalTransition(clientOrderId, currentState, attemptedState) {
  const now = clock.now();

  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [
    'illegal_state_transition',
    'state-machine',
    JSON.stringify({ clientOrderId, currentState, attemptedState }),
    now
  ]);
}

/**
 * Get all orders in a given state.
 *
 * @param {string} state - State to query
 * @returns {Array} Orders in that state
 */
function getOrdersInState(state) {
  return db.query(
    'SELECT * FROM orders WHERE status = ?',
    [state]
  );
}

/**
 * Get orders requiring attention (unknown, inactive, etc).
 *
 * @returns {Array} Orders requiring attention
 */
function getOrdersRequiringAttention() {
  return db.query(`
    SELECT * FROM orders
    WHERE status IN (?, ?, ?)
    ORDER BY last_updated ASC
  `, [STATES.UNKNOWN, STATES.INACTIVE, STATES.CHASING]);
}

/**
 * Reset module state (for testing).
 */
function reset() {
  // No module state to reset
}

module.exports = {
  // States
  STATES,
  TERMINAL_STATES,
  LEGAL_TRANSITIONS,
  STATE_PRECEDENCE,
  SCHEMA_COMPATIBLE_STATES,

  // State checks
  isTerminal,
  isLegalTransition,
  isSchemaCompatible,
  toSchemaCompatible,

  // Transitions
  transition,
  getEffectiveState,

  // Queries
  getOrdersInState,
  getOrdersRequiringAttention,

  // Testing
  reset
};
