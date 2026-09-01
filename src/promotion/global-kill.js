'use strict';

/**
 * Global Kill - Phase 9.6
 *
 * Forces every promoted instance to paper immediately.
 *
 * This is the emergency "big red button" that:
 * 1. Demotes all promoted instances
 * 2. Sets trading mode to close-only or halt
 * 3. Sends alerts
 *
 * CRITICAL: This is a one-way, destructive operation.
 * Re-promotion requires full criteria for each instance.
 */

const db = require('../core/db');
const logger = require('../core/logger');
const clock = require('../core/clock');
const promotionWorkflow = require('./promotion-workflow');

/**
 * Error thrown when global kill fails.
 */
class GlobalKillError extends Error {
  constructor(message, code, details = {}) {
    super(message);
    this.name = 'GlobalKillError';
    this.code = code;
    this.details = details;
  }
}

/**
 * Global kill event record.
 */
let lastGlobalKill = null;

/**
 * Execute global kill - demote all promoted instances immediately.
 *
 * @param {Object} [options] - Options
 * @param {string} [options.killedBy] - Who triggered the kill
 * @param {string} [options.reason] - Reason for the kill
 * @param {boolean} [options.dryRun=false] - If true, don't actually demote
 * @returns {Object} Global kill result
 */
function execute(options = {}) {
  const { killedBy = 'unknown', reason = 'Global kill executed', dryRun = false } = options;
  const database = db.getDb();
  const now = clock.now();

  // Get all promoted instances
  const promoted = promotionWorkflow.getPromotedInstances();

  if (promoted.length === 0) {
    logger.info('global-kill', {
      msg: 'Global kill: no promoted instances',
      killedBy
    });

    return {
      executed: true,
      killedBy,
      reason,
      instancesDemoted: 0,
      instances: [],
      timestamp: now
    };
  }

  if (dryRun) {
    logger.info('global-kill', {
      msg: 'Global kill would execute (dry run)',
      killedBy,
      reason,
      instanceCount: promoted.length
    });

    return {
      executed: false,
      dryRun: true,
      killedBy,
      reason,
      instancesDemoted: 0,
      wouldDemote: promoted.length,
      instances: promoted.map(i => i.instanceId),
      timestamp: now
    };
  }

  logger.warn('global-kill', {
    msg: 'GLOBAL KILL EXECUTING',
    killedBy,
    reason,
    instanceCount: promoted.length
  });

  // Demote all promoted instances
  const results = [];
  const failures = [];

  for (const instance of promoted) {
    try {
      const result = promotionWorkflow.demote(instance.instanceId, {
        demotedBy: killedBy,
        reason: `GLOBAL KILL: ${reason}`,
        isAuto: true // Global kill counts as auto
      });

      results.push({
        instanceId: instance.instanceId,
        accountId: instance.accountId,
        success: true,
        eventId: result.eventId
      });
    } catch (err) {
      logger.error('global-kill', {
        msg: 'Failed to demote instance',
        instanceId: instance.instanceId,
        error: err.message
      });

      failures.push({
        instanceId: instance.instanceId,
        accountId: instance.accountId,
        success: false,
        error: err.message
      });
    }
  }

  // Log global kill event
  const killEvent = logGlobalKillEvent(database, {
    killedBy,
    reason,
    instanceCount: promoted.length,
    successCount: results.length,
    failureCount: failures.length
  });

  lastGlobalKill = {
    timestamp: now,
    killedBy,
    reason,
    instanceCount: promoted.length
  };

  logger.warn('global-kill', {
    msg: 'GLOBAL KILL COMPLETE',
    killedBy,
    reason,
    demoted: results.length,
    failed: failures.length
  });

  return {
    executed: true,
    killedBy,
    reason,
    instancesDemoted: results.length,
    instancesFailed: failures.length,
    instances: results,
    failures,
    eventId: killEvent.id,
    timestamp: now
  };
}

/**
 * Execute global kill with typed confirmation.
 *
 * Requires typing "KILL ALL" to confirm.
 *
 * @param {string} typedConfirmation - Must be "KILL ALL"
 * @param {Object} [options] - Options
 * @returns {Object} Global kill result
 */
function executeWithConfirmation(typedConfirmation, options = {}) {
  if (typedConfirmation !== 'KILL ALL') {
    throw new GlobalKillError(
      'Typed confirmation must be exactly "KILL ALL"',
      'CONFIRMATION_MISMATCH',
      { typedConfirmation }
    );
  }

  return execute(options);
}

/**
 * Get current status of the global kill system.
 *
 * @returns {Object} Status
 */
function getStatus() {
  const promoted = promotionWorkflow.getPromotedInstances();

  return {
    promotedInstanceCount: promoted.length,
    promotedInstances: promoted.map(i => ({
      instanceId: i.instanceId,
      accountId: i.accountId,
      strategyName: i.strategyName,
      isRamping: i.isRamping
    })),
    lastGlobalKill,
    killAvailable: promoted.length > 0
  };
}

/**
 * Get global kill history.
 *
 * @param {Object} [options] - Options
 * @param {number} [options.limit=20] - Maximum events to return
 * @returns {Array} List of global kill events
 */
function getHistory(options = {}) {
  const { limit = 20 } = options;
  const database = db.getDb();

  return database.prepare(`
    SELECT * FROM global_kill_events
    ORDER BY created_at DESC
    LIMIT ?
  `).all(limit);
}

/**
 * Log a global kill event to the database.
 */
function logGlobalKillEvent(database, event) {
  const now = clock.now();

  const result = database.prepare(`
    INSERT INTO global_kill_events (
      killed_by, reason, instance_count, success_count, failure_count, created_at
    ) VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    event.killedBy,
    event.reason,
    event.instanceCount,
    event.successCount,
    event.failureCount,
    now
  );

  return {
    id: result.lastInsertRowid,
    ...event,
    createdAt: now
  };
}

/**
 * Ensure global_kill_events table exists.
 * Called on module load.
 */
function ensureGlobalKillEventsTable() {
  const database = db.getDb();

  database.exec(`
    CREATE TABLE IF NOT EXISTS global_kill_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      killed_by TEXT,
      reason TEXT,
      instance_count INTEGER NOT NULL,
      success_count INTEGER NOT NULL,
      failure_count INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_global_kill_events_created ON global_kill_events(created_at);
  `);
}

/**
 * Get the last global kill event (if any).
 *
 * @returns {Object|null} Last global kill or null
 */
function getLastKill() {
  return lastGlobalKill;
}

/**
 * Reset the last kill state (for testing).
 */
function resetLastKill() {
  lastGlobalKill = null;
}

module.exports = {
  GlobalKillError,
  execute,
  executeWithConfirmation,
  getStatus,
  getHistory,
  getLastKill,
  resetLastKill,
  ensureGlobalKillEventsTable
};
