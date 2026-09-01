'use strict';

/**
 * Promotion Workflow - Phase 9.3, 9.4
 *
 * Orchestrates the promotion and demotion process.
 *
 * Design principle: ASYMMETRIC FRICTION
 * - Promoting takes ceremony (criteria check, typed confirmation)
 * - Demoting is instant (one click, no criteria, always available)
 *
 * CRITICAL: This module enforces the typed confirmation requirement.
 * Clicking "Yes" is insufficient - the instance ID must be typed exactly.
 */

const db = require('../core/db');
const logger = require('../core/logger');
const clock = require('../core/clock');
const criteriaChecker = require('./criteria-checker');
const rampEnforcer = require('./ramp-enforcer');

/**
 * Error thrown when promotion/demotion fails.
 */
class PromotionError extends Error {
  constructor(message, code, details = {}) {
    super(message);
    this.name = 'PromotionError';
    this.code = code;
    this.details = details;
  }
}

/**
 * Promotion/demotion event types.
 */
const EventType = {
  PROMOTED: 'promoted',
  DEMOTED: 'demoted',
  AUTO_DEMOTED: 'auto_demoted',
  PROMOTION_REFUSED: 'promotion_refused'
};

/**
 * Validate typed confirmation.
 *
 * @param {string} instanceId - Expected instance ID
 * @param {string} typedConfirmation - User's typed confirmation
 * @returns {boolean} True if confirmation matches
 */
function validateTypedConfirmation(instanceId, typedConfirmation) {
  // Exact match required
  return typedConfirmation === instanceId;
}

/**
 * Begin promotion workflow - check criteria without promoting.
 *
 * @param {string} instanceId - Instance ID
 * @param {Object} [options] - Options
 * @returns {Object} Criteria check result
 */
function beginPromotion(instanceId, options = {}) {
  const result = criteriaChecker.checkCriteria(instanceId, options);

  if (!result.eligible) {
    logger.info('promotion-workflow', {
      msg: 'Promotion criteria not met',
      instanceId,
      failures: result.failures.map(f => f.criterion)
    });
  }

  return result;
}

/**
 * Complete promotion with typed confirmation.
 *
 * @param {string} instanceId - Instance ID
 * @param {string} typedConfirmation - User must type the instance ID exactly
 * @param {Object} [options] - Options
 * @param {string} [options.promotedBy] - Who is promoting (user ID, username, etc.)
 * @returns {Object} Promotion result
 */
function completePromotion(instanceId, typedConfirmation, options = {}) {
  const { promotedBy = 'unknown' } = options;
  const database = db.getDb();

  // Validate typed confirmation
  if (!validateTypedConfirmation(instanceId, typedConfirmation)) {
    throw new PromotionError(
      'Typed confirmation does not match instance ID',
      'CONFIRMATION_MISMATCH',
      { instanceId, typedConfirmation }
    );
  }

  // Check criteria one more time
  const criteriaResult = criteriaChecker.checkCriteria(instanceId);

  if (!criteriaResult.eligible) {
    const event = logPromotionEvent(database, {
      instanceId,
      accountId: criteriaResult.accountId,
      eventType: EventType.PROMOTION_REFUSED,
      actor: promotedBy,
      reason: 'Criteria not met',
      criteriaState: JSON.stringify(criteriaResult.checks)
    });

    throw new PromotionError(
      'Promotion criteria not met',
      'CRITERIA_NOT_MET',
      {
        instanceId,
        failures: criteriaResult.failures,
        eventId: event.id
      }
    );
  }

  // Get instance
  const instance = database.prepare(`
    SELECT * FROM strategy_instances WHERE id = ?
  `).get(instanceId);

  if (!instance) {
    throw new PromotionError(
      `Instance not found: ${instanceId}`,
      'INSTANCE_NOT_FOUND',
      { instanceId }
    );
  }

  // Check if already promoted
  if (instance.promoted_at !== null) {
    throw new PromotionError(
      `Instance is already promoted: ${instanceId}`,
      'ALREADY_PROMOTED',
      { instanceId, promotedAt: instance.promoted_at }
    );
  }

  const now = clock.now();

  // Promote the instance
  database.prepare(`
    UPDATE strategy_instances
    SET promoted_at = ?
    WHERE id = ?
  `).run(now, instanceId);

  // Initialize ramp
  const rampResult = rampEnforcer.initializeRamp(instanceId);

  // Log the event
  const event = logPromotionEvent(database, {
    instanceId,
    accountId: instance.account_id,
    eventType: EventType.PROMOTED,
    actor: promotedBy,
    reason: 'Manual promotion with typed confirmation',
    criteriaState: JSON.stringify(criteriaResult.checks)
  });

  logger.info('promotion-workflow', {
    msg: 'Instance promoted',
    instanceId,
    accountId: instance.account_id,
    promotedBy,
    rampSessions: rampResult.sessions
  });

  return {
    instanceId,
    accountId: instance.account_id,
    promotedAt: now,
    promotedBy,
    rampSessions: rampResult.sessions,
    criteriaState: criteriaResult.checks,
    eventId: event.id
  };
}

/**
 * Demote an instance back to paper.
 *
 * Demotion is instant, always available, no criteria required.
 *
 * @param {string} instanceId - Instance ID
 * @param {Object} [options] - Options
 * @param {string} [options.demotedBy] - Who is demoting
 * @param {string} [options.reason] - Reason for demotion
 * @param {boolean} [options.isAuto=false] - Whether this is an auto-demotion
 * @returns {Object} Demotion result
 */
function demote(instanceId, options = {}) {
  const { demotedBy = 'unknown', reason = 'Manual demotion', isAuto = false } = options;
  const database = db.getDb();

  // Get instance
  const instance = database.prepare(`
    SELECT * FROM strategy_instances WHERE id = ?
  `).get(instanceId);

  if (!instance) {
    throw new PromotionError(
      `Instance not found: ${instanceId}`,
      'INSTANCE_NOT_FOUND',
      { instanceId }
    );
  }

  const wasPromoted = instance.promoted_at !== null;

  // Clear promotion and ramp
  database.prepare(`
    UPDATE strategy_instances
    SET promoted_at = NULL, ramp_sessions_remaining = NULL
    WHERE id = ?
  `).run(instanceId);

  // Log the event
  const eventType = isAuto ? EventType.AUTO_DEMOTED : EventType.DEMOTED;
  const event = logPromotionEvent(database, {
    instanceId,
    accountId: instance.account_id,
    eventType,
    actor: demotedBy,
    reason
  });

  logger.info('promotion-workflow', {
    msg: isAuto ? 'Instance auto-demoted' : 'Instance demoted',
    instanceId,
    accountId: instance.account_id,
    demotedBy,
    reason,
    wasPromoted
  });

  return {
    instanceId,
    accountId: instance.account_id,
    demotedAt: clock.now(),
    demotedBy,
    reason,
    wasPromoted,
    isAuto,
    eventId: event.id
  };
}

/**
 * Get promotion status for an instance.
 *
 * @param {string} instanceId - Instance ID
 * @returns {Object} Promotion status
 */
function getStatus(instanceId) {
  const database = db.getDb();

  const instance = database.prepare(`
    SELECT id, account_id, promotable, promoted_at, ramp_sessions_remaining
    FROM strategy_instances
    WHERE id = ?
  `).get(instanceId);

  if (!instance) {
    throw new PromotionError(
      `Instance not found: ${instanceId}`,
      'INSTANCE_NOT_FOUND',
      { instanceId }
    );
  }

  const isPromoted = instance.promoted_at !== null;
  const isRamping = isPromoted &&
                    instance.ramp_sessions_remaining !== null &&
                    instance.ramp_sessions_remaining > 0;

  return {
    instanceId,
    accountId: instance.account_id,
    promotable: instance.promotable === 1,
    isPromoted,
    promotedAt: instance.promoted_at,
    isRamping,
    rampSessionsRemaining: instance.ramp_sessions_remaining
  };
}

/**
 * Get all promoted instances.
 *
 * @param {Object} [options] - Options
 * @param {string} [options.accountId] - Filter by account
 * @returns {Array} List of promoted instances
 */
function getPromotedInstances(options = {}) {
  const { accountId } = options;
  const database = db.getDb();

  let query = `
    SELECT id, account_id, strategy_name, promoted_at, ramp_sessions_remaining
    FROM strategy_instances
    WHERE promoted_at IS NOT NULL
  `;
  const params = [];

  if (accountId) {
    query += ' AND account_id = ?';
    params.push(accountId);
  }

  query += ' ORDER BY promoted_at DESC';

  return database.prepare(query).all(...params).map(instance => ({
    instanceId: instance.id,
    accountId: instance.account_id,
    strategyName: instance.strategy_name,
    promotedAt: instance.promoted_at,
    rampSessionsRemaining: instance.ramp_sessions_remaining,
    isRamping: instance.ramp_sessions_remaining !== null && instance.ramp_sessions_remaining > 0
  }));
}

/**
 * Get promotion history for an instance.
 *
 * @param {string} instanceId - Instance ID
 * @param {Object} [options] - Options
 * @param {number} [options.limit=50] - Maximum events to return
 * @returns {Array} List of promotion events
 */
function getHistory(instanceId, options = {}) {
  const { limit = 50 } = options;
  const database = db.getDb();

  return database.prepare(`
    SELECT * FROM promotion_events
    WHERE instance_id = ?
    ORDER BY created_at DESC
    LIMIT ?
  `).all(instanceId, limit);
}

/**
 * Log a promotion event to the database.
 */
function logPromotionEvent(database, event) {
  const now = clock.now();

  const result = database.prepare(`
    INSERT INTO promotion_events (
      instance_id, account_id, event_type, actor, reason, criteria_state, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    event.instanceId,
    event.accountId,
    event.eventType,
    event.actor,
    event.reason,
    event.criteriaState || null,
    now
  );

  return {
    id: result.lastInsertRowid,
    ...event,
    createdAt: now
  };
}

/**
 * Ensure promotion_events table exists.
 * Called on module load.
 */
function ensurePromotionEventsTable() {
  const database = db.getDb();

  database.exec(`
    CREATE TABLE IF NOT EXISTS promotion_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      instance_id TEXT NOT NULL,
      account_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      actor TEXT,
      reason TEXT,
      criteria_state TEXT,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (instance_id) REFERENCES strategy_instances(id),
      FOREIGN KEY (account_id) REFERENCES accounts(id),
      CHECK (event_type IN ('promoted', 'demoted', 'auto_demoted', 'promotion_refused'))
    );

    CREATE INDEX IF NOT EXISTS idx_promotion_events_instance ON promotion_events(instance_id);
    CREATE INDEX IF NOT EXISTS idx_promotion_events_account ON promotion_events(account_id);
    CREATE INDEX IF NOT EXISTS idx_promotion_events_type ON promotion_events(event_type);
  `);
}

module.exports = {
  PromotionError,
  EventType,
  validateTypedConfirmation,
  beginPromotion,
  completePromotion,
  demote,
  getStatus,
  getPromotedInstances,
  getHistory,
  ensurePromotionEventsTable
};
