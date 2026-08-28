'use strict';

/**
 * Inactive Classifier - Phase 13.4
 *
 * Disambiguates IBKR `Inactive` status via error code and `whyHeld`.
 * Inactive is NEVER handled as a single outcome.
 *
 * Classification:
 * - rejected: Order was rejected by broker
 * - temporarily_inactive: Waiting for conditions (e.g., locate)
 * - broker_terminated: Broker cancelled the order
 *
 * An unclassifiable Inactive RAISES AN ALERT - fail closed.
 *
 * Critical: `whyHeld` is captured on every order status and persisted.
 * A `whyHeld` value of `locate` on a short sale is surfaced distinctly.
 */

const db = require('../core/db');
const clock = require('../core/clock');
const stateMachine = require('./state-machine');

// Classification outcomes
const CLASSIFICATION = Object.freeze({
  REJECTED: 'rejected',
  TEMPORARILY_INACTIVE: 'temporarily_inactive',
  BROKER_TERMINATED: 'broker_terminated',
  UNCLASSIFIABLE: 'unclassifiable'
});

// Known error codes that indicate rejection
const REJECTION_ERROR_CODES = Object.freeze([
  103, // No trading permission
  104, // Cannot trade
  161, // Cancel rejected
  201, // Order rejected - reason in message
  202, // Order rejected
  321, // Invalid symbol
  322, // No security definition
  323, // Client account not found
  354, // Invalid quantity
  399, // Order quantity too large
  10147, // Invalid order: contract is not available
  10148  // Invalid order: contract is halted
]);

// Known error codes that indicate temporary inactivity
const TEMPORARY_ERROR_CODES = Object.freeze([
  162, // Order cancelled - binding rules
  163, // Order cancelled - binding rules
  166, // IBKR account doesn't have enough funds
  168, // No trading permission
  2104, // Market data farm connection broken
  2105, // Market data farm connection OK
  2106, // Market data farm connection inactive
  10020, // Cannot transmit order ID
  10091  // Order not live
]);

// whyHeld values that indicate specific conditions
const WHY_HELD_VALUES = Object.freeze({
  LOCATE: 'locate',           // Short sale waiting for locate
  MARGIN: 'margin',           // Margin requirement not met
  RESTRICTED: 'restricted',   // Trading restricted
  HALTED: 'halted'            // Trading halted
});

/**
 * Classify an Inactive order status.
 *
 * @param {Object} status - Order status from broker
 * @returns {Object} Classification result
 */
function classify(status) {
  const now = clock.now();

  // whyHeld takes priority - it's the most informative
  if (status.whyHeld) {
    const whyHeldResult = classifyByWhyHeld(status.whyHeld, status);
    if (whyHeldResult.classification !== CLASSIFICATION.UNCLASSIFIABLE) {
      logClassification(status, whyHeldResult);
      return whyHeldResult;
    }
  }

  // Try error code
  if (status.errorCode) {
    const errorResult = classifyByErrorCode(status.errorCode, status);
    if (errorResult.classification !== CLASSIFICATION.UNCLASSIFIABLE) {
      logClassification(status, errorResult);
      return errorResult;
    }
  }

  // Try message content
  if (status.errorMessage) {
    const messageResult = classifyByMessage(status.errorMessage, status);
    if (messageResult.classification !== CLASSIFICATION.UNCLASSIFIABLE) {
      logClassification(status, messageResult);
      return messageResult;
    }
  }

  // UNCLASSIFIABLE - raise alert
  const unclassified = {
    classification: CLASSIFICATION.UNCLASSIFIABLE,
    reason: 'Unable to classify Inactive status',
    status,
    action: 'alert'
  };

  raiseUnclassifiableAlert(status);
  logClassification(status, unclassified);

  return unclassified;
}

/**
 * Classify by whyHeld value.
 */
function classifyByWhyHeld(whyHeld, status) {
  const lowerWhyHeld = whyHeld.toLowerCase();

  // Locate - short sale waiting for locate
  if (lowerWhyHeld.includes('locate')) {
    return {
      classification: CLASSIFICATION.TEMPORARILY_INACTIVE,
      reason: 'Short sale waiting for locate',
      whyHeld,
      isLocate: true,
      action: 'wait'
    };
  }

  // Margin - insufficient margin
  if (lowerWhyHeld.includes('margin')) {
    return {
      classification: CLASSIFICATION.TEMPORARILY_INACTIVE,
      reason: 'Margin requirement not met',
      whyHeld,
      action: 'wait'
    };
  }

  // Restricted - trading restricted
  if (lowerWhyHeld.includes('restricted')) {
    return {
      classification: CLASSIFICATION.REJECTED,
      reason: 'Trading restricted',
      whyHeld,
      action: 'cancel'
    };
  }

  // Halted - trading halted
  if (lowerWhyHeld.includes('halted') || lowerWhyHeld.includes('halt')) {
    return {
      classification: CLASSIFICATION.TEMPORARILY_INACTIVE,
      reason: 'Trading halted',
      whyHeld,
      action: 'wait'
    };
  }

  return { classification: CLASSIFICATION.UNCLASSIFIABLE, whyHeld };
}

/**
 * Classify by error code.
 */
function classifyByErrorCode(errorCode, status) {
  if (REJECTION_ERROR_CODES.includes(errorCode)) {
    return {
      classification: CLASSIFICATION.REJECTED,
      reason: `Rejection error code: ${errorCode}`,
      errorCode,
      action: 'cancel'
    };
  }

  if (TEMPORARY_ERROR_CODES.includes(errorCode)) {
    return {
      classification: CLASSIFICATION.TEMPORARILY_INACTIVE,
      reason: `Temporary error code: ${errorCode}`,
      errorCode,
      action: 'wait'
    };
  }

  return { classification: CLASSIFICATION.UNCLASSIFIABLE, errorCode };
}

/**
 * Classify by error message content.
 */
function classifyByMessage(message, status) {
  const lowerMsg = message.toLowerCase();

  // Rejection keywords
  if (lowerMsg.includes('rejected') ||
      lowerMsg.includes('invalid') ||
      lowerMsg.includes('cannot') ||
      lowerMsg.includes('not allowed')) {
    return {
      classification: CLASSIFICATION.REJECTED,
      reason: `Message indicates rejection: ${message}`,
      action: 'cancel'
    };
  }

  // Temporary keywords
  if (lowerMsg.includes('pending') ||
      lowerMsg.includes('waiting') ||
      lowerMsg.includes('queued')) {
    return {
      classification: CLASSIFICATION.TEMPORARILY_INACTIVE,
      reason: `Message indicates temporary: ${message}`,
      action: 'wait'
    };
  }

  // Broker cancellation keywords
  if (lowerMsg.includes('cancelled by broker') ||
      lowerMsg.includes('terminated')) {
    return {
      classification: CLASSIFICATION.BROKER_TERMINATED,
      reason: `Message indicates broker termination: ${message}`,
      action: 'handle_termination'
    };
  }

  return { classification: CLASSIFICATION.UNCLASSIFIABLE };
}

/**
 * Log classification result.
 */
function logClassification(status, result) {
  const now = clock.now();

  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [
    'inactive_classified',
    'inactive-classifier',
    JSON.stringify({
      clientOrderId: status.clientOrderId,
      classification: result.classification,
      reason: result.reason,
      whyHeld: status.whyHeld,
      errorCode: status.errorCode,
      action: result.action
    }),
    now
  ]);
}

/**
 * Raise alert for unclassifiable Inactive.
 */
function raiseUnclassifiableAlert(status) {
  const now = clock.now();

  db.run(`
    INSERT INTO outbox (channel, severity, message, alert_key, created_at)
    VALUES (?, ?, ?, ?, ?)
  `, [
    'telegram',
    'error',
    `Unclassifiable Inactive: ${status.clientOrderId} - ` +
    `whyHeld: ${status.whyHeld || 'none'}, ` +
    `errorCode: ${status.errorCode || 'none'}`,
    `unclassifiable_inactive:${status.clientOrderId}`,
    now
  ]);
}

/**
 * Handle a classified Inactive status.
 *
 * @param {string} clientOrderId - Client order ID
 * @param {Object} classification - Classification result
 * @returns {Object} Handle result
 */
function handleClassified(clientOrderId, classification) {
  const now = clock.now();

  switch (classification.classification) {
    case CLASSIFICATION.REJECTED:
      stateMachine.transition(clientOrderId, stateMachine.STATES.REJECTED, {
        trigger: 'inactive_rejected',
        whyHeld: classification.whyHeld
      });
      return { handled: true, action: 'rejected' };

    case CLASSIFICATION.TEMPORARILY_INACTIVE:
      // Stay in INACTIVE state, waiting for resolution
      db.run(`
        UPDATE orders SET why_held = ?, last_updated = ?
        WHERE client_order_id = ?
      `, [classification.whyHeld || classification.reason, now, clientOrderId]);
      return { handled: true, action: 'waiting' };

    case CLASSIFICATION.BROKER_TERMINATED:
      stateMachine.transition(clientOrderId, stateMachine.STATES.CANCELLED, {
        trigger: 'broker_terminated',
        whyHeld: classification.whyHeld
      });

      // Check if this was a protective order - ALERT
      checkProtectiveTerminated(clientOrderId);

      return { handled: true, action: 'cancelled' };

    case CLASSIFICATION.UNCLASSIFIABLE:
      // Already alerted in classify()
      return { handled: false, action: 'alert_raised' };

    default:
      return { handled: false, action: 'unknown_classification' };
  }
}

/**
 * Check if a terminated order was protective and raise alert.
 */
function checkProtectiveTerminated(clientOrderId) {
  const now = clock.now();

  const order = db.queryOne(`
    SELECT * FROM orders WHERE client_order_id = ?
  `, [clientOrderId]);

  if (!order) return;

  // Check if this was a protective stop order
  if (order.order_type === 'STP' && order.parent_id) {
    // This was a protective order - IMMEDIATE ALERT
    db.run(`
      INSERT INTO outbox (channel, severity, message, alert_key, created_at)
      VALUES (?, ?, ?, ?, ?)
    `, [
      'telegram',
      'critical',
      `PROTECTIVE ORDER TERMINATED: ${clientOrderId} - Position now NAKED! ` +
      `Symbol: ${order.symbol}, Instance: ${order.instance_id}`,
      `protective_terminated:${clientOrderId}`,
      now
    ]);

    db.run(`
      INSERT INTO events (type, source, detail, created_at)
      VALUES (?, ?, ?, ?)
    `, [
      'protective_order_terminated',
      'inactive-classifier',
      JSON.stringify({
        clientOrderId,
        symbol: order.symbol,
        instanceId: order.instance_id,
        parentId: order.parent_id
      }),
      now
    ]);
  }
}

/**
 * Reset module state (for testing).
 */
function reset() {
  // No module state to reset
}

module.exports = {
  // Classification
  CLASSIFICATION,
  classify,
  handleClassified,

  // Testing
  reset,

  // Constants (for testing)
  REJECTION_ERROR_CODES,
  TEMPORARY_ERROR_CODES,
  WHY_HELD_VALUES
};
