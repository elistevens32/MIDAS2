'use strict';

/**
 * Ramp Enforcer - Phase 9.2
 *
 * Forces newly promoted instances to run at minimum size for N sessions.
 *
 * The ramp cap applies IN ADDITION TO normal sizing - the position is
 * the lesser of what the sizer produces and the ramp cap.
 *
 * Configuration (per-account risk config):
 *   live:
 *     ramp:
 *       sessions: 10
 *       max_position_value_cents: 50000    # $500 notional cap
 *       max_shares: 10
 *
 * CRITICAL: This module ONLY constrains sizing. It does not block trading.
 */

const db = require('../core/db');
const config = require('../core/config');
const logger = require('../core/logger');

/**
 * Default ramp configuration.
 */
const DEFAULT_RAMP_CONFIG = {
  sessions: 10,
  maxPositionValueCents: 50000,  // $500
  maxShares: 10
};

/**
 * Error thrown when ramp enforcement fails.
 */
class RampError extends Error {
  constructor(message, code, details = {}) {
    super(message);
    this.name = 'RampError';
    this.code = code;
    this.details = details;
  }
}

/**
 * Get ramp configuration for an account.
 *
 * @param {string} accountId - Account ID
 * @returns {Object} Ramp configuration
 */
function getRampConfig(accountId) {
  const accountConfig = config.get(`accounts.${accountId}.live.ramp`, {});

  return {
    sessions: accountConfig.sessions ?? DEFAULT_RAMP_CONFIG.sessions,
    maxPositionValueCents: accountConfig.max_position_value_cents ?? DEFAULT_RAMP_CONFIG.maxPositionValueCents,
    maxShares: accountConfig.max_shares ?? DEFAULT_RAMP_CONFIG.maxShares
  };
}

/**
 * Check if an instance is currently ramping.
 *
 * @param {string} instanceId - Instance ID
 * @returns {Object} Ramp status
 */
function getRampStatus(instanceId) {
  const database = db.getDb();

  const instance = database.prepare(`
    SELECT id, account_id, promoted_at, ramp_sessions_remaining
    FROM strategy_instances
    WHERE id = ?
  `).get(instanceId);

  if (!instance) {
    throw new RampError(
      `Instance not found: ${instanceId}`,
      'INSTANCE_NOT_FOUND',
      { instanceId }
    );
  }

  const isRamping = instance.promoted_at !== null &&
                    instance.ramp_sessions_remaining !== null &&
                    instance.ramp_sessions_remaining > 0;

  const rampConfig = getRampConfig(instance.account_id);

  return {
    instanceId,
    accountId: instance.account_id,
    isRamping,
    promotedAt: instance.promoted_at,
    sessionsRemaining: instance.ramp_sessions_remaining,
    totalSessions: rampConfig.sessions,
    rampConfig: isRamping ? rampConfig : null
  };
}

/**
 * Apply ramp cap to a proposed order size.
 *
 * The ramp cap is a CEILING - the position is the lesser of:
 * 1. What the sizer produces
 * 2. The ramp cap
 *
 * @param {string} instanceId - Instance ID
 * @param {number} proposedQuantity - Quantity from sizer
 * @param {number} priceCents - Current price in cents
 * @returns {Object} Constrained order info
 */
function applyRampCap(instanceId, proposedQuantity, priceCents) {
  const status = getRampStatus(instanceId);

  if (!status.isRamping) {
    return {
      instanceId,
      isRamping: false,
      originalQuantity: proposedQuantity,
      cappedQuantity: proposedQuantity,
      wasCapped: false
    };
  }

  const rampConfig = status.rampConfig;

  // Calculate maximum quantity based on value cap
  const maxQuantityByValue = priceCents > 0
    ? Math.floor(rampConfig.maxPositionValueCents / priceCents)
    : rampConfig.maxShares;

  // Use the more restrictive of shares cap or value cap
  const maxQuantity = Math.min(rampConfig.maxShares, maxQuantityByValue);

  // Apply the cap
  const cappedQuantity = Math.min(Math.abs(proposedQuantity), maxQuantity);
  const signedCappedQuantity = proposedQuantity >= 0 ? cappedQuantity : -cappedQuantity;
  const wasCapped = Math.abs(signedCappedQuantity) < Math.abs(proposedQuantity);

  if (wasCapped) {
    logger.info('ramp-enforcer', {
      msg: 'Ramp cap applied',
      instanceId,
      originalQuantity: proposedQuantity,
      cappedQuantity: signedCappedQuantity,
      maxShares: rampConfig.maxShares,
      maxValueCents: rampConfig.maxPositionValueCents,
      priceCents,
      sessionsRemaining: status.sessionsRemaining
    });
  }

  return {
    instanceId,
    isRamping: true,
    originalQuantity: proposedQuantity,
    cappedQuantity: signedCappedQuantity,
    wasCapped,
    sessionsRemaining: status.sessionsRemaining,
    rampConfig
  };
}

/**
 * Initialize ramp for a newly promoted instance.
 *
 * @param {string} instanceId - Instance ID
 * @returns {Object} Ramp initialization result
 */
function initializeRamp(instanceId) {
  const database = db.getDb();

  const instance = database.prepare(`
    SELECT id, account_id, promoted_at FROM strategy_instances WHERE id = ?
  `).get(instanceId);

  if (!instance) {
    throw new RampError(
      `Instance not found: ${instanceId}`,
      'INSTANCE_NOT_FOUND',
      { instanceId }
    );
  }

  if (!instance.promoted_at) {
    throw new RampError(
      `Instance is not promoted: ${instanceId}`,
      'NOT_PROMOTED',
      { instanceId }
    );
  }

  const rampConfig = getRampConfig(instance.account_id);

  database.prepare(`
    UPDATE strategy_instances
    SET ramp_sessions_remaining = ?
    WHERE id = ?
  `).run(rampConfig.sessions, instanceId);

  logger.info('ramp-enforcer', {
    msg: 'Ramp initialized',
    instanceId,
    sessions: rampConfig.sessions,
    maxShares: rampConfig.maxShares,
    maxValueCents: rampConfig.maxPositionValueCents
  });

  return {
    instanceId,
    sessions: rampConfig.sessions,
    rampConfig
  };
}

/**
 * Decrement ramp sessions for an instance after a trading session.
 *
 * Should be called at end of each trading day for promoted instances.
 *
 * @param {string} instanceId - Instance ID
 * @returns {Object} Updated ramp status
 */
function decrementSession(instanceId) {
  const database = db.getDb();

  const instance = database.prepare(`
    SELECT id, account_id, promoted_at, ramp_sessions_remaining
    FROM strategy_instances
    WHERE id = ?
  `).get(instanceId);

  if (!instance) {
    throw new RampError(
      `Instance not found: ${instanceId}`,
      'INSTANCE_NOT_FOUND',
      { instanceId }
    );
  }

  if (instance.ramp_sessions_remaining === null || instance.ramp_sessions_remaining <= 0) {
    return {
      instanceId,
      sessionsRemaining: 0,
      wasDecremented: false,
      rampComplete: true
    };
  }

  const newRemaining = instance.ramp_sessions_remaining - 1;

  database.prepare(`
    UPDATE strategy_instances
    SET ramp_sessions_remaining = ?
    WHERE id = ?
  `).run(newRemaining, instanceId);

  const rampComplete = newRemaining === 0;

  logger.info('ramp-enforcer', {
    msg: rampComplete ? 'Ramp complete' : 'Ramp session decremented',
    instanceId,
    sessionsRemaining: newRemaining
  });

  return {
    instanceId,
    sessionsRemaining: newRemaining,
    wasDecremented: true,
    rampComplete
  };
}

/**
 * Clear ramp status (for demotion or reset).
 *
 * @param {string} instanceId - Instance ID
 * @returns {Object} Clear result
 */
function clearRamp(instanceId) {
  const database = db.getDb();

  const result = database.prepare(`
    UPDATE strategy_instances
    SET ramp_sessions_remaining = NULL
    WHERE id = ?
  `).run(instanceId);

  logger.info('ramp-enforcer', {
    msg: 'Ramp cleared',
    instanceId
  });

  return {
    instanceId,
    cleared: result.changes > 0
  };
}

/**
 * Get all instances currently ramping.
 *
 * @returns {Array} List of ramping instances
 */
function getRampingInstances() {
  const database = db.getDb();

  const instances = database.prepare(`
    SELECT id, account_id, promoted_at, ramp_sessions_remaining
    FROM strategy_instances
    WHERE promoted_at IS NOT NULL
      AND ramp_sessions_remaining IS NOT NULL
      AND ramp_sessions_remaining > 0
  `).all();

  return instances.map(instance => ({
    instanceId: instance.id,
    accountId: instance.account_id,
    promotedAt: instance.promoted_at,
    sessionsRemaining: instance.ramp_sessions_remaining,
    rampConfig: getRampConfig(instance.account_id)
  }));
}

/**
 * Decrement sessions for all ramping instances.
 *
 * Should be called at end of each trading day.
 *
 * @returns {Object} Decrement results
 */
function decrementAllSessions() {
  const ramping = getRampingInstances();
  const results = [];

  for (const instance of ramping) {
    const result = decrementSession(instance.instanceId);
    results.push(result);
  }

  const completed = results.filter(r => r.rampComplete).length;

  logger.info('ramp-enforcer', {
    msg: 'Decremented all ramp sessions',
    instancesUpdated: results.length,
    rampsCompleted: completed
  });

  return {
    updated: results.length,
    completed,
    results
  };
}

module.exports = {
  RampError,
  DEFAULT_RAMP_CONFIG,
  getRampConfig,
  getRampStatus,
  applyRampCap,
  initializeRamp,
  decrementSession,
  clearRamp,
  getRampingInstances,
  decrementAllSessions
};
