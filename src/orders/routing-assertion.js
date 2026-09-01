'use strict';

/**
 * Routing Assertion - Phase 5
 *
 * Final boundary check before an order is submitted to an adapter.
 * This is the LAST LINE OF DEFENSE preventing order misrouting.
 *
 * CRITICAL:
 * - Called immediately before adapter.submit()
 * - Throws on ANY mismatch
 * - Logs every assertion (pass or fail)
 *
 * Standing Constraint 30:
 * "An instance's declared account is verified against its resolved adapter at arm time."
 *
 * This component enforces that constraint at submission time as well.
 */

const db = require('../core/db');
const clock = require('../core/clock');
const tradingModes = require('../safety/trading-modes');

/**
 * Error thrown when routing assertion fails.
 */
class RoutingAssertionError extends Error {
  constructor(message, details) {
    super(message);
    this.name = 'RoutingAssertionError';
    this.details = details;
    this.timestamp = clock.now();
    this.critical = true;
  }
}

// Statistics
let stats = {
  assertionsPassed: 0,
  assertionsFailed: 0,
  lastAssertedAt: null,
  lastFailedAt: null
};

/**
 * Assert that an order is being submitted to the correct adapter.
 *
 * This MUST be called immediately before submitting an order to any adapter.
 * A failed assertion throws and raises a global mode cause.
 *
 * @param {Object} order - Order being submitted
 * @param {string} order.clientOrderId - Client order ID
 * @param {string} order.accountId - Account ID on the order
 * @param {string} order.instanceId - Instance that created the order
 * @param {Object} adapter - Adapter being submitted to
 * @param {string} adapter.accountId - Account ID of the adapter
 * @throws {RoutingAssertionError} If assertion fails
 */
function assertOrderRouting(order, adapter) {
  const now = clock.now();

  // Validate inputs
  if (!order) {
    const error = new RoutingAssertionError(
      'Order is required for routing assertion',
      { adapter: adapter?.accountId }
    );
    handleFailure(error);
    throw error;
  }

  if (!adapter) {
    const error = new RoutingAssertionError(
      'Adapter is required for routing assertion',
      { orderId: order.clientOrderId, orderAccountId: order.accountId }
    );
    handleFailure(error);
    throw error;
  }

  if (!order.accountId) {
    const error = new RoutingAssertionError(
      `Order ${order.clientOrderId} has no accountId`,
      {
        orderId: order.clientOrderId,
        instanceId: order.instanceId,
        adapterAccountId: adapter.accountId
      }
    );
    handleFailure(error);
    throw error;
  }

  if (!adapter.accountId) {
    const error = new RoutingAssertionError(
      'Adapter has no accountId',
      {
        orderId: order.clientOrderId,
        orderAccountId: order.accountId
      }
    );
    handleFailure(error);
    throw error;
  }

  // THE CRITICAL CHECK: Order accountId must match adapter accountId
  if (order.accountId !== adapter.accountId) {
    const error = new RoutingAssertionError(
      `CRITICAL ROUTING VIOLATION: Order ${order.clientOrderId} for account ${order.accountId} ` +
      `being submitted to adapter for account ${adapter.accountId}`,
      {
        orderId: order.clientOrderId,
        instanceId: order.instanceId,
        symbol: order.symbol,
        action: order.action,
        orderAccountId: order.accountId,
        adapterAccountId: adapter.accountId
      }
    );

    handleFailure(error);
    raiseGlobalCause(error);
    throw error;
  }

  // Assertion passed
  stats.assertionsPassed++;
  stats.lastAssertedAt = now;

  logAssertion({
    orderId: order.clientOrderId,
    instanceId: order.instanceId,
    accountId: order.accountId,
    adapterAccountId: adapter.accountId,
    passed: true
  });
}

/**
 * Assert that a fill is being processed by the correct handler.
 *
 * @param {Object} fill - Fill being processed
 * @param {string} fill.accountId - Account ID on the fill
 * @param {string} expectedAccountId - Expected account ID
 * @throws {RoutingAssertionError} If assertion fails
 */
function assertFillRouting(fill, expectedAccountId) {
  if (!fill) {
    const error = new RoutingAssertionError(
      'Fill is required for routing assertion',
      { expectedAccountId }
    );
    handleFailure(error);
    throw error;
  }

  if (!fill.accountId) {
    const error = new RoutingAssertionError(
      'Fill has no accountId',
      { expectedAccountId, orderId: fill.orderId }
    );
    handleFailure(error);
    throw error;
  }

  if (fill.accountId !== expectedAccountId) {
    const error = new RoutingAssertionError(
      `CRITICAL FILL ROUTING VIOLATION: Fill for account ${fill.accountId} ` +
      `being processed by handler for account ${expectedAccountId}`,
      {
        fillAccountId: fill.accountId,
        expectedAccountId,
        orderId: fill.orderId,
        executionId: fill.executionId
      }
    );

    handleFailure(error);
    raiseGlobalCause(error);
    throw error;
  }

  stats.assertionsPassed++;
  stats.lastAssertedAt = clock.now();
}

/**
 * Assert that a position update is for the correct account.
 *
 * @param {Object} position - Position update
 * @param {string} position.accountId - Account ID
 * @param {string} expectedAccountId - Expected account ID
 * @throws {RoutingAssertionError} If assertion fails
 */
function assertPositionRouting(position, expectedAccountId) {
  if (!position) {
    const error = new RoutingAssertionError(
      'Position is required for routing assertion',
      { expectedAccountId }
    );
    handleFailure(error);
    throw error;
  }

  if (!position.accountId) {
    const error = new RoutingAssertionError(
      'Position has no accountId',
      { expectedAccountId, symbol: position.symbol }
    );
    handleFailure(error);
    throw error;
  }

  if (position.accountId !== expectedAccountId) {
    const error = new RoutingAssertionError(
      `CRITICAL POSITION ROUTING VIOLATION: Position for account ${position.accountId} ` +
      `being processed by handler for account ${expectedAccountId}`,
      {
        positionAccountId: position.accountId,
        expectedAccountId,
        symbol: position.symbol
      }
    );

    handleFailure(error);
    raiseGlobalCause(error);
    throw error;
  }

  stats.assertionsPassed++;
  stats.lastAssertedAt = clock.now();
}

/**
 * Handle an assertion failure.
 */
function handleFailure(error) {
  stats.assertionsFailed++;
  stats.lastFailedAt = clock.now();

  console.error('[RoutingAssertion] ASSERTION FAILED:', error.message);
  console.error('[RoutingAssertion] Details:', JSON.stringify(error.details, null, 2));

  logAssertion({
    ...error.details,
    passed: false,
    errorMessage: error.message
  });
}

/**
 * Raise a global mode cause for routing violation.
 *
 * A routing violation is ALWAYS global because it indicates a MIDAS defect.
 */
function raiseGlobalCause(error) {
  const causeKey = `routing_violation:${error.details.orderId || 'unknown'}`;

  try {
    tradingModes.raiseCause({
      causeKey,
      mode: 'reduce_only', // Don't open new positions until fixed
      sourceModule: 'routing-assertion',
      clearCondition: 'Manual review required - routing violation detected',
      scope: 'global',
      detail: JSON.stringify(error.details)
    });
  } catch (causeError) {
    console.error('[RoutingAssertion] Failed to raise mode cause:', causeError.message);
  }
}

/**
 * Log an assertion (pass or fail) to the database.
 */
function logAssertion(details) {
  try {
    db.run(`
      INSERT INTO events (type, source, detail, created_at)
      VALUES (?, ?, ?, ?)
    `, [
      details.passed ? 'routing_assertion_passed' : 'routing_assertion_failed',
      'routing-assertion',
      JSON.stringify(details),
      clock.now()
    ]);
  } catch (err) {
    // Don't let logging errors affect the flow
    console.error('[RoutingAssertion] Failed to log assertion:', err.message);
  }
}

/**
 * Create a routing-checked submission wrapper.
 *
 * This wraps an adapter's submit function to ensure the routing
 * assertion is always performed.
 *
 * @param {Object} adapter - Adapter to wrap
 * @param {Function} submitFn - Original submit function
 * @returns {Function} Wrapped submit function
 */
function createCheckedSubmit(adapter, submitFn) {
  return function checkedSubmit(order) {
    assertOrderRouting(order, adapter);
    return submitFn.call(adapter, order);
  };
}

/**
 * Get assertion statistics.
 *
 * @returns {Object} Stats
 */
function getStats() {
  return { ...stats };
}

/**
 * Reset statistics (for testing).
 */
function resetStats() {
  stats = {
    assertionsPassed: 0,
    assertionsFailed: 0,
    lastAssertedAt: null,
    lastFailedAt: null
  };
}

/**
 * Check if any assertions have failed.
 *
 * @returns {boolean} True if failures occurred
 */
function hasFailures() {
  return stats.assertionsFailed > 0;
}

module.exports = {
  // Core assertions
  assertOrderRouting,
  assertFillRouting,
  assertPositionRouting,

  // Wrapper factory
  createCheckedSubmit,

  // Statistics
  getStats,
  resetStats,
  hasFailures,

  // Error class
  RoutingAssertionError
};
