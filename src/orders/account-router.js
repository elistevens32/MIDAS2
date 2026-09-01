'use strict';

/**
 * Account Router - Phase 5
 *
 * Routes orders to the correct adapter based on instance's declared account.
 * This is the critical routing layer that ensures an order can ONLY reach
 * the adapter for its instance's account.
 *
 * CRITICAL DESIGN:
 * 1. Every order MUST have an accountId (derived from instance)
 * 2. Routing resolution happens at intent translation time
 * 3. A routing assertion at the adapter boundary prevents misrouting
 *
 * Standing Constraint 30:
 * "An instance's declared account is verified against its resolved adapter at arm time."
 */

const db = require('../core/db');
const clock = require('../core/clock');
const adapterRegistry = require('../broker/adapter-registry');
const accountRegistry = require('../core/account-registry');
const tradingModes = require('../safety/trading-modes');

/**
 * Error thrown when routing fails.
 */
class RoutingError extends Error {
  constructor(message, code, details) {
    super(message);
    this.name = 'RoutingError';
    this.code = code;
    this.details = details;
    this.timestamp = clock.now();
  }
}

/**
 * Routing context for an instance.
 * Immutable after creation.
 */
class RoutingContext {
  constructor({ instanceId, accountId, adapter }) {
    this.instanceId = instanceId;
    this.accountId = accountId;
    this.adapter = adapter;
    this.createdAt = clock.now();
    Object.freeze(this);
  }
}

// Active routing contexts by instance ID
const routingContexts = new Map();

// Statistics
let stats = {
  routingsResolved: 0,
  routingsFailed: 0,
  ordersRouted: 0,
  mismatchesDetected: 0,
  lastRoutedAt: null
};

/**
 * Resolve routing for an instance.
 *
 * This determines which adapter an instance's orders should go to.
 * MUST be called before any order can be routed.
 *
 * @param {Object} instance - Strategy instance
 * @param {string} instance.id - Instance ID
 * @param {string} instance.accountId - Declared account ID
 * @returns {RoutingContext} The routing context
 * @throws {RoutingError} If routing cannot be resolved
 */
function resolveRouting(instance) {
  if (!instance) {
    throw new RoutingError(
      'Instance is required for routing resolution',
      'MISSING_INSTANCE',
      {}
    );
  }

  if (!instance.id) {
    throw new RoutingError(
      'Instance ID is required for routing resolution',
      'MISSING_INSTANCE_ID',
      { instance }
    );
  }

  if (!instance.accountId) {
    throw new RoutingError(
      `Instance ${instance.id} has no declared accountId`,
      'MISSING_ACCOUNT_ID',
      { instanceId: instance.id }
    );
  }

  // Check if routing is already resolved
  if (routingContexts.has(instance.id)) {
    const existing = routingContexts.get(instance.id);
    // Verify account hasn't changed (would be a serious error)
    if (existing.accountId !== instance.accountId) {
      throw new RoutingError(
        `CRITICAL: Instance ${instance.id} accountId changed from ${existing.accountId} to ${instance.accountId}`,
        'ACCOUNT_CHANGED',
        {
          instanceId: instance.id,
          existingAccountId: existing.accountId,
          newAccountId: instance.accountId
        }
      );
    }
    return existing;
  }

  // Validate account exists
  const account = accountRegistry.getAccount(instance.accountId);
  if (!account) {
    stats.routingsFailed++;
    throw new RoutingError(
      `Account not found: ${instance.accountId}`,
      'ACCOUNT_NOT_FOUND',
      { instanceId: instance.id, accountId: instance.accountId }
    );
  }

  // Get effective account (handles MIDAS_FORCE_ALL_PAPER)
  const effectiveAccountId = adapterRegistry.getEffectiveAccount(instance.accountId);

  // Get the adapter for this account
  let adapter;
  try {
    adapter = adapterRegistry.getAdapter(effectiveAccountId);
  } catch (err) {
    stats.routingsFailed++;
    throw new RoutingError(
      `Failed to get adapter for account ${effectiveAccountId}: ${err.message}`,
      'ADAPTER_RESOLUTION_FAILED',
      {
        instanceId: instance.id,
        accountId: instance.accountId,
        effectiveAccountId,
        originalError: err.message
      }
    );
  }

  // Verify adapter accountId matches
  if (adapter.accountId !== effectiveAccountId) {
    stats.routingsFailed++;
    stats.mismatchesDetected++;
    raiseRoutingMismatch(instance, effectiveAccountId, adapter.accountId);
    throw new RoutingError(
      `CRITICAL: Adapter accountId mismatch! Expected ${effectiveAccountId}, got ${adapter.accountId}`,
      'ADAPTER_MISMATCH',
      {
        instanceId: instance.id,
        expectedAccountId: effectiveAccountId,
        actualAccountId: adapter.accountId
      }
    );
  }

  // Create routing context
  const context = new RoutingContext({
    instanceId: instance.id,
    accountId: effectiveAccountId,
    adapter
  });

  routingContexts.set(instance.id, context);
  stats.routingsResolved++;

  logRoutingResolved(instance, context);

  return context;
}

/**
 * Get routing context for an instance.
 *
 * @param {string} instanceId - Instance ID
 * @returns {RoutingContext|null} Routing context or null
 */
function getRoutingContext(instanceId) {
  return routingContexts.get(instanceId) || null;
}

/**
 * Get routing context for an instance, throws if not found.
 *
 * @param {string} instanceId - Instance ID
 * @returns {RoutingContext} Routing context
 * @throws {RoutingError} If routing not resolved
 */
function requireRoutingContext(instanceId) {
  const context = routingContexts.get(instanceId);
  if (!context) {
    throw new RoutingError(
      `Routing not resolved for instance ${instanceId}. Call resolveRouting() first.`,
      'ROUTING_NOT_RESOLVED',
      { instanceId }
    );
  }
  return context;
}

/**
 * Route an order to its correct adapter.
 *
 * This is called when an order is ready to be submitted.
 * The order MUST have been created by an instance with resolved routing.
 *
 * @param {Object} order - Order to route
 * @param {string} order.instanceId - Instance that created the order
 * @param {string} [order.accountId] - Account ID (validated against routing)
 * @returns {Object} Routing result with adapter
 * @throws {RoutingError} If routing fails
 */
function routeOrder(order) {
  if (!order) {
    throw new RoutingError(
      'Order is required for routing',
      'MISSING_ORDER',
      {}
    );
  }

  if (!order.instanceId) {
    throw new RoutingError(
      'Order must have instanceId',
      'MISSING_INSTANCE_ID',
      { order }
    );
  }

  const context = requireRoutingContext(order.instanceId);

  // If order has accountId, verify it matches the routing context
  if (order.accountId && order.accountId !== context.accountId) {
    stats.mismatchesDetected++;
    raiseRoutingMismatch(
      { id: order.instanceId, accountId: order.accountId },
      context.accountId,
      order.accountId
    );
    throw new RoutingError(
      `Order accountId ${order.accountId} does not match routing context ${context.accountId}`,
      'ORDER_ACCOUNT_MISMATCH',
      {
        orderId: order.clientOrderId,
        instanceId: order.instanceId,
        orderAccountId: order.accountId,
        routingAccountId: context.accountId
      }
    );
  }

  // Ensure order has accountId set
  if (!order.accountId) {
    order.accountId = context.accountId;
  }

  stats.ordersRouted++;
  stats.lastRoutedAt = clock.now();

  return {
    routed: true,
    adapter: context.adapter,
    accountId: context.accountId,
    instanceId: order.instanceId,
    orderId: order.clientOrderId
  };
}

/**
 * Validate that an order's routing matches its declared account.
 *
 * @param {Object} order - Order to validate
 * @param {string} expectedAccountId - Expected account ID
 * @returns {Object} Validation result
 */
function validateOrderRouting(order, expectedAccountId) {
  if (!order.instanceId) {
    return {
      valid: false,
      reason: 'Order missing instanceId'
    };
  }

  const context = getRoutingContext(order.instanceId);
  if (!context) {
    return {
      valid: false,
      reason: `Routing not resolved for instance ${order.instanceId}`
    };
  }

  if (context.accountId !== expectedAccountId) {
    return {
      valid: false,
      reason: `Routing accountId ${context.accountId} does not match expected ${expectedAccountId}`
    };
  }

  return {
    valid: true,
    routingContext: context
  };
}

/**
 * Clear routing for an instance.
 *
 * Should be called when an instance is stopped or disarmed.
 *
 * @param {string} instanceId - Instance ID
 * @returns {boolean} True if routing was cleared
 */
function clearRouting(instanceId) {
  const existed = routingContexts.delete(instanceId);
  if (existed) {
    logRoutingCleared(instanceId);
  }
  return existed;
}

/**
 * Clear all routing contexts.
 *
 * Typically called during shutdown.
 */
function clearAllRouting() {
  const count = routingContexts.size;
  routingContexts.clear();
  console.log(`[AccountRouter] Cleared ${count} routing contexts`);
}

/**
 * Raise a global mode cause for routing mismatch.
 *
 * Standing Constraint 32:
 * "A routing mismatch is a `global` mode cause. It indicates a MIDAS defect."
 */
function raiseRoutingMismatch(instance, expectedAccountId, actualAccountId) {
  const causeKey = `routing_mismatch:${instance.id}`;

  try {
    tradingModes.raiseCause({
      causeKey,
      mode: 'reduce_only',
      sourceModule: 'account-router',
      clearCondition: 'Manual review and fix required',
      scope: 'global', // Routing mismatch is a global cause
      detail: JSON.stringify({
        instanceId: instance.id,
        declaredAccountId: instance.accountId,
        expectedAccountId,
        actualAccountId,
        detectedAt: clock.now()
      })
    });
  } catch (err) {
    // Log but don't throw - the routing error is already being thrown
    console.error('[AccountRouter] Failed to raise routing mismatch cause:', err.message);
  }

  // Log critical event
  try {
    db.run(`
      INSERT INTO events (type, source, detail, created_at)
      VALUES (?, ?, ?, ?)
    `, [
      'routing_mismatch',
      'account-router',
      JSON.stringify({
        instanceId: instance.id,
        declaredAccountId: instance.accountId,
        expectedAccountId,
        actualAccountId,
        severity: 'critical'
      }),
      clock.now()
    ]);
  } catch (err) {
    console.error('[AccountRouter] Failed to log routing mismatch event:', err.message);
  }
}

/**
 * Log routing resolution.
 */
function logRoutingResolved(instance, context) {
  console.log(
    `[AccountRouter] Routing resolved: instance=${instance.id} → account=${context.accountId}`
  );

  try {
    db.run(`
      INSERT INTO events (type, source, detail, created_at)
      VALUES (?, ?, ?, ?)
    `, [
      'routing_resolved',
      'account-router',
      JSON.stringify({
        instanceId: instance.id,
        declaredAccountId: instance.accountId,
        resolvedAccountId: context.accountId
      }),
      clock.now()
    ]);
  } catch (err) {
    // Ignore logging errors
  }
}

/**
 * Log routing cleared.
 */
function logRoutingCleared(instanceId) {
  console.log(`[AccountRouter] Routing cleared: instance=${instanceId}`);

  try {
    db.run(`
      INSERT INTO events (type, source, detail, created_at)
      VALUES (?, ?, ?, ?)
    `, [
      'routing_cleared',
      'account-router',
      JSON.stringify({ instanceId }),
      clock.now()
    ]);
  } catch (err) {
    // Ignore logging errors
  }
}

/**
 * Get routing statistics.
 *
 * @returns {Object} Stats
 */
function getStats() {
  return {
    ...stats,
    activeContexts: routingContexts.size
  };
}

/**
 * Reset statistics (for testing).
 */
function resetStats() {
  stats = {
    routingsResolved: 0,
    routingsFailed: 0,
    ordersRouted: 0,
    mismatchesDetected: 0,
    lastRoutedAt: null
  };
}

/**
 * Reset all state (for testing).
 */
function reset() {
  routingContexts.clear();
  resetStats();
}

/**
 * Check if routing is resolved for an instance.
 *
 * @param {string} instanceId - Instance ID
 * @returns {boolean} True if resolved
 */
function hasRouting(instanceId) {
  return routingContexts.has(instanceId);
}

/**
 * Get all active routing contexts.
 *
 * @returns {Array<RoutingContext>} All contexts
 */
function getAllRoutingContexts() {
  return Array.from(routingContexts.values());
}

module.exports = {
  // Core API
  resolveRouting,
  getRoutingContext,
  requireRoutingContext,
  routeOrder,
  validateOrderRouting,

  // Lifecycle
  clearRouting,
  clearAllRouting,
  hasRouting,

  // Queries
  getAllRoutingContexts,
  getStats,

  // Testing
  reset,
  resetStats,

  // Error class
  RoutingError
};
