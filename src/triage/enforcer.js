'use strict';

/**
 * Triage Enforcer - Phase 0.5 Registry Enforcement
 *
 * Provides raiseModeCause() which enforces that:
 * 1. Every cause_key exists in the triage registry
 * 2. Tier and scope come FROM THE REGISTRY, never from the caller
 * 3. The cause_key is static (resource goes in a separate parameter)
 *
 * This replaces the old raiseCause() function in trading-modes.js which
 * accepted caller-supplied scope and mode.
 */

const registry = require('./registry');
const tradingModes = require('../safety/trading-modes');
const clock = require('../core/clock');
const db = require('../core/db');

/**
 * Map tier to mode.
 * Tier 0 = alert only, no mode change
 * Tier 1 = auto-recoverable, no persistent cause
 * Tier 2 = reduce_only
 * Tier 3 = wind_down
 */
const TIER_TO_MODE = {
  0: null,           // Alert only, no mode change
  1: null,           // Auto-recoverable, handled differently
  2: 'reduce_only',
  3: 'wind_down'
};

/**
 * Raise a mode cause with registry enforcement.
 *
 * The cause_key MUST exist in the triage registry. Tier and scope are read
 * from the registry, never accepted from the caller.
 *
 * @param {string} causeKey - Static cause_key from registry (e.g., 'circuit_breaker_trip')
 * @param {Object} [options] - Options
 * @param {string} [options.resource] - Specific resource (instance/account/symbol/order id)
 * @param {string} [options.detail] - Human-readable description
 * @param {string} [options.clearCondition] - What must be true to clear
 * @param {string} [options.sourceModule] - Source module (defaults to registry module)
 * @returns {Object} Result with entry, wasRaised, etc.
 * @throws {Error} If cause_key is not in registry
 */
function raiseModeCause(causeKey, { resource = null, detail = null, clearCondition = null, sourceModule = null } = {}) {
  // Look up in registry
  const entry = registry.lookup(causeKey);

  if (!entry) {
    throw new Error(
      `Uncatalogued mode cause: '${causeKey}'. Every cause must have a ` +
      `triage registry entry defining its tier and scope. Add it to ` +
      `triage/<module>/registry.yaml before raising.`
    );
  }

  // Get tier and scope FROM REGISTRY
  const tier = entry.tier;
  const scope = entry.scope || 'global';
  const mode = TIER_TO_MODE[tier];

  // Tier 0 and 1 don't set persistent causes
  if (mode === null) {
    return {
      entry,
      wasRaised: false,
      reason: tier === 0 ? 'Tier 0: alert only' : 'Tier 1: auto-recoverable',
      tier,
      scope
    };
  }

  // For Tier 2/3, raise a persistent cause
  const now = clock.now();
  const actualSourceModule = sourceModule || entry.module;
  const actualClearCondition = clearCondition || entry.response || 'Manual clearance required';

  // Determine accountId for account-scoped causes
  // If scope is 'account' and resource looks like an account ID, use it
  let accountId = null;
  if (scope === 'account' && resource) {
    accountId = resource;
  }

  // Check if this cause already exists and is active
  const existing = db.queryOne(`
    SELECT id, mode, cleared_at
    FROM mode_causes
    WHERE cause_key = ? AND (resource = ? OR (resource IS NULL AND ? IS NULL))
      AND cleared_at IS NULL
  `, [causeKey, resource, resource]);

  if (existing) {
    // Already active - idempotent
    return {
      entry,
      wasRaised: false,
      alreadyActive: true,
      cause: {
        id: existing.id,
        causeKey,
        resource,
        mode: existing.mode,
        tier,
        scope
      }
    };
  }

  // Check for previously cleared cause with same key/resource
  const previouslyCleared = db.queryOne(`
    SELECT id
    FROM mode_causes
    WHERE cause_key = ? AND (resource = ? OR (resource IS NULL AND ? IS NULL))
      AND cleared_at IS NOT NULL
    ORDER BY cleared_at DESC
    LIMIT 1
  `, [causeKey, resource, resource]);

  if (previouslyCleared) {
    // Reactivate existing record
    db.run(`
      UPDATE mode_causes
      SET mode = ?,
          scope = ?,
          account_id = ?,
          source_module = ?,
          detail = ?,
          clear_condition = ?,
          raised_at = ?,
          cleared_at = NULL,
          cleared_by = NULL,
          clear_reason = NULL
      WHERE id = ?
    `, [mode, scope, accountId, actualSourceModule, detail, actualClearCondition, now, previouslyCleared.id]);

    return {
      entry,
      wasRaised: true,
      reactivated: true,
      cause: {
        id: previouslyCleared.id,
        causeKey,
        resource,
        mode,
        tier,
        scope
      }
    };
  }

  // Insert new cause
  const result = db.run(`
    INSERT INTO mode_causes (
      cause_key, resource, mode, scope, account_id,
      source_module, detail, clear_condition, raised_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [causeKey, resource, mode, scope, accountId, actualSourceModule, detail, actualClearCondition, now]);

  // Log event
  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [
    'mode_cause_raised',
    'triage-enforcer',
    JSON.stringify({ causeKey, resource, mode, tier, scope, entry: entry.id }),
    now
  ]);

  return {
    entry,
    wasRaised: true,
    cause: {
      id: result.lastInsertRowid,
      causeKey,
      resource,
      mode,
      tier,
      scope
    }
  };
}

/**
 * Clear a mode cause.
 *
 * @param {string} causeKey - The cause_key to clear
 * @param {Object} options - Options
 * @param {string} [options.resource] - Specific resource to clear (null clears global)
 * @param {string} options.clearedBy - Who is clearing (e.g., 'operator:john', 'system:reconnect')
 * @param {string} options.reason - Why this is being cleared
 * @returns {Object} Result with wasCleared
 */
function clearModeCause(causeKey, { resource = null, clearedBy, reason }) {
  if (!clearedBy || typeof clearedBy !== 'string') {
    throw new Error('clearedBy is required and must be a string');
  }

  if (!reason || typeof reason !== 'string') {
    throw new Error('reason is required and must be a string');
  }

  const now = clock.now();

  // Find active cause
  const existing = db.queryOne(`
    SELECT id, mode, scope
    FROM mode_causes
    WHERE cause_key = ? AND (resource = ? OR (resource IS NULL AND ? IS NULL))
      AND cleared_at IS NULL
  `, [causeKey, resource, resource]);

  if (!existing) {
    return {
      wasCleared: false,
      notFound: true
    };
  }

  // Clear it
  db.run(`
    UPDATE mode_causes
    SET cleared_at = ?,
        cleared_by = ?,
        clear_reason = ?
    WHERE id = ?
  `, [now, clearedBy, reason, existing.id]);

  // Log event
  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [
    'mode_cause_cleared',
    'triage-enforcer',
    JSON.stringify({ causeKey, resource, clearedBy, reason }),
    now
  ]);

  return {
    wasCleared: true,
    causeKey,
    resource,
    clearedBy,
    reason
  };
}

/**
 * Get active causes, optionally filtered.
 *
 * @param {Object} [filter] - Filter options
 * @param {string} [filter.scope] - Filter by scope
 * @param {string} [filter.causeKey] - Filter by cause_key
 * @param {string} [filter.resource] - Filter by resource
 * @returns {Array} Active causes
 */
function getActiveCauses(filter = {}) {
  let sql = `
    SELECT id, cause_key, resource, mode, scope, account_id,
           source_module, detail, clear_condition, raised_at
    FROM mode_causes
    WHERE cleared_at IS NULL
  `;
  const params = [];

  if (filter.scope) {
    sql += ` AND scope = ?`;
    params.push(filter.scope);
  }

  if (filter.causeKey) {
    sql += ` AND cause_key = ?`;
    params.push(filter.causeKey);
  }

  if (filter.resource) {
    sql += ` AND resource = ?`;
    params.push(filter.resource);
  }

  sql += ` ORDER BY raised_at ASC`;

  return db.query(sql, params);
}

/**
 * Check if a cause_key is catalogued in the registry.
 *
 * @param {string} causeKey - The cause_key to check
 * @returns {boolean} True if catalogued
 */
function isCatalogued(causeKey) {
  return registry.lookup(causeKey) !== null;
}

/**
 * Get the registry entry for a cause_key.
 *
 * @param {string} causeKey - The cause_key
 * @returns {Object|null} Registry entry or null
 */
function getEntry(causeKey) {
  return registry.lookup(causeKey);
}

module.exports = {
  raiseModeCause,
  clearModeCause,
  getActiveCauses,
  isCatalogued,
  getEntry,
  TIER_TO_MODE
};
