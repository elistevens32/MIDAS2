'use strict';

/**
 * Trading Modes - Phase 8.1
 *
 * Four modes ordered by restrictiveness: normal < reduce_only < wind_down < flatten
 *
 * Mode is a SET of active causes. The effective mode is the most restrictive
 * mode among all active causes. Clearing one cause with another still active
 * leaves the system restricted.
 *
 * Key invariants:
 * - No condition ever blocks an exit (Standing Constraint 18)
 * - Automated triggers can only increase restriction
 * - Decreasing restriction requires a recorded reason
 * - Mode persists across restart (Standing Constraint 14)
 */

const db = require('../core/db');
const clock = require('../core/clock');

// Mode ordering - higher index = more restrictive
const MODE_ORDER = Object.freeze({
  normal: 0,
  reduce_only: 1,
  wind_down: 2,
  flatten: 3
});

const MODES = Object.freeze(Object.keys(MODE_ORDER));

// Valid modes that can be set as causes (flatten is action, not a cause-driven mode)
const CAUSE_MODES = Object.freeze(['reduce_only', 'wind_down']);

/**
 * Get the current effective trading mode.
 * Returns the most restrictive mode among all active causes,
 * or 'normal' if no causes are active.
 *
 * @returns {string} Current effective mode
 */
function getCurrentMode() {
  const activeCauses = getActiveCauses();

  if (activeCauses.length === 0) {
    return 'normal';
  }

  // Find most restrictive mode among active causes
  let maxOrder = 0;
  for (const cause of activeCauses) {
    const order = MODE_ORDER[cause.mode];
    if (order > maxOrder) {
      maxOrder = order;
    }
  }

  return MODES[maxOrder];
}

/**
 * Get all active (uncleared) causes.
 *
 * @returns {Array<Object>} Active causes with their details
 */
function getActiveCauses() {
  return db.query(`
    SELECT
      id,
      cause_key,
      mode,
      source_module,
      detail,
      clear_condition,
      raised_at
    FROM mode_causes
    WHERE cleared_at IS NULL
    ORDER BY raised_at ASC
  `);
}

/**
 * Get all causes (including cleared) for audit/display.
 *
 * @param {Object} options - Query options
 * @param {number} [options.limit=100] - Maximum records to return
 * @param {boolean} [options.activeOnly=false] - Only active causes
 * @returns {Array<Object>} Causes with their details
 */
function getCauses({ limit = 100, activeOnly = false } = {}) {
  let sql = `
    SELECT *
    FROM mode_causes
  `;

  if (activeOnly) {
    sql += ` WHERE cleared_at IS NULL`;
  }

  sql += ` ORDER BY raised_at DESC LIMIT ?`;

  return db.query(sql, [limit]);
}

/**
 * Raise a cause that restricts trading.
 *
 * Idempotent: raising the same cause twice does not create a duplicate.
 * Automated triggers can only increase restriction.
 *
 * @param {Object} params - Cause parameters
 * @param {string} params.causeKey - Unique identifier for idempotency
 * @param {string} params.mode - Target mode: 'reduce_only' or 'wind_down'
 * @param {string} params.sourceModule - Module that raised the cause
 * @param {string} params.detail - Human-readable description
 * @param {string} params.clearCondition - What must be true to clear this cause
 * @returns {Object} Result with wasRaised and cause details
 */
function raiseCause({ causeKey, mode, sourceModule, detail, clearCondition }) {
  if (!causeKey || typeof causeKey !== 'string') {
    throw new Error('causeKey is required and must be a string');
  }

  if (!CAUSE_MODES.includes(mode)) {
    throw new Error(`Invalid mode: ${mode}. Must be one of: ${CAUSE_MODES.join(', ')}`);
  }

  if (!sourceModule || typeof sourceModule !== 'string') {
    throw new Error('sourceModule is required and must be a string');
  }

  if (!clearCondition || typeof clearCondition !== 'string') {
    throw new Error('clearCondition is required and must be a string');
  }

  const now = clock.now();

  // Check if this cause already exists and is active
  const existing = db.queryOne(`
    SELECT id, mode, cleared_at
    FROM mode_causes
    WHERE cause_key = ?
  `, [causeKey]);

  if (existing && existing.cleared_at === null) {
    // Already active - idempotent, no-op
    return {
      wasRaised: false,
      alreadyActive: true,
      cause: {
        id: existing.id,
        causeKey,
        mode: existing.mode
      }
    };
  }

  if (existing && existing.cleared_at !== null) {
    // Was cleared, can't re-raise - need to use a new key or clear and re-raise
    // For safety, we update the existing record to re-raise it
    db.run(`
      UPDATE mode_causes
      SET mode = ?,
          source_module = ?,
          detail = ?,
          clear_condition = ?,
          raised_at = ?,
          cleared_at = NULL,
          cleared_by = NULL,
          clear_reason = NULL
      WHERE cause_key = ?
    `, [mode, sourceModule, detail || null, clearCondition, now, causeKey]);

    return {
      wasRaised: true,
      reactivated: true,
      cause: {
        id: existing.id,
        causeKey,
        mode
      }
    };
  }

  // New cause
  const result = db.run(`
    INSERT INTO mode_causes (cause_key, mode, source_module, detail, clear_condition, raised_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `, [causeKey, mode, sourceModule, detail || null, clearCondition, now]);

  return {
    wasRaised: true,
    cause: {
      id: result.lastInsertRowid,
      causeKey,
      mode
    }
  };
}

/**
 * Clear a cause, potentially reducing restriction.
 *
 * Clearing requires:
 * - A reason string (recorded in the event log)
 * - Cleared by identifier (who/what cleared it)
 *
 * @param {Object} params - Clear parameters
 * @param {string} params.causeKey - The cause to clear
 * @param {string} params.clearedBy - Who/what is clearing (e.g., 'operator:john', 'system:reconnect')
 * @param {string} params.reason - Why this is being cleared (required)
 * @returns {Object} Result with wasCleared and mode transition info
 */
function clearCause({ causeKey, clearedBy, reason }) {
  if (!causeKey || typeof causeKey !== 'string') {
    throw new Error('causeKey is required and must be a string');
  }

  if (!clearedBy || typeof clearedBy !== 'string') {
    throw new Error('clearedBy is required and must be a string');
  }

  if (!reason || typeof reason !== 'string') {
    throw new Error('reason is required and must be a string');
  }

  const modeBefore = getCurrentMode();

  const existing = db.queryOne(`
    SELECT id, mode, cleared_at
    FROM mode_causes
    WHERE cause_key = ?
  `, [causeKey]);

  if (!existing) {
    return {
      wasCleared: false,
      notFound: true,
      modeBefore,
      modeAfter: modeBefore
    };
  }

  if (existing.cleared_at !== null) {
    return {
      wasCleared: false,
      alreadyCleared: true,
      modeBefore,
      modeAfter: modeBefore
    };
  }

  const now = clock.now();

  db.run(`
    UPDATE mode_causes
    SET cleared_at = ?,
        cleared_by = ?,
        clear_reason = ?
    WHERE cause_key = ?
  `, [now, clearedBy, reason, causeKey]);

  const modeAfter = getCurrentMode();

  // Log the mode transition event
  logModeEvent({
    type: 'cause_cleared',
    causeKey,
    clearedBy,
    reason,
    modeBefore,
    modeAfter
  });

  return {
    wasCleared: true,
    modeBefore,
    modeAfter,
    restrictionDecreased: MODE_ORDER[modeAfter] < MODE_ORDER[modeBefore]
  };
}

/**
 * Clear all active causes (operator action only).
 *
 * @param {Object} params - Clear parameters
 * @param {string} params.clearedBy - Who is clearing (must start with 'operator:')
 * @param {string} params.reason - Why this is being cleared
 * @returns {Object} Result with count and mode transition info
 */
function clearAllCauses({ clearedBy, reason }) {
  if (!clearedBy || !clearedBy.startsWith('operator:')) {
    throw new Error('clearAllCauses requires operator: prefix in clearedBy');
  }

  if (!reason || typeof reason !== 'string') {
    throw new Error('reason is required and must be a string');
  }

  const modeBefore = getCurrentMode();
  const activeCauses = getActiveCauses();

  if (activeCauses.length === 0) {
    return {
      cleared: 0,
      modeBefore,
      modeAfter: modeBefore
    };
  }

  const now = clock.now();

  db.run(`
    UPDATE mode_causes
    SET cleared_at = ?,
        cleared_by = ?,
        clear_reason = ?
    WHERE cleared_at IS NULL
  `, [now, clearedBy, reason]);

  const modeAfter = getCurrentMode();

  // Log the mode transition event
  logModeEvent({
    type: 'all_causes_cleared',
    clearedBy,
    reason,
    modeBefore,
    modeAfter,
    causesCleared: activeCauses.map(c => c.cause_key)
  });

  return {
    cleared: activeCauses.length,
    modeBefore,
    modeAfter
  };
}

/**
 * Check if an action is allowed in the current mode.
 *
 * Key rule: No condition ever blocks an exit (Standing Constraint 18).
 *
 * @param {string} action - 'open' or 'close'
 * @returns {Object} Result with allowed flag and current mode
 */
function isActionAllowed(action) {
  const mode = getCurrentMode();

  if (action === 'close' || action === 'exit') {
    // Exits are NEVER blocked - Standing Constraint 18
    return { allowed: true, mode, reason: null };
  }

  if (action === 'open' || action === 'entry') {
    switch (mode) {
      case 'normal':
        return { allowed: true, mode, reason: null };
      case 'reduce_only':
        return { allowed: false, mode, reason: 'Mode is reduce_only: new positions blocked' };
      case 'wind_down':
        return { allowed: false, mode, reason: 'Mode is wind_down: actively closing positions' };
      case 'flatten':
        return { allowed: false, mode, reason: 'Mode is flatten: emergency flatten in progress' };
      default:
        return { allowed: false, mode, reason: `Unknown mode: ${mode}` };
    }
  }

  throw new Error(`Unknown action: ${action}. Must be 'open'/'entry' or 'close'/'exit'`);
}

/**
 * Check if the current mode allows position management.
 * (Managing existing positions, e.g., adjusting stops)
 *
 * @returns {Object} Result with allowed flag and current mode
 */
function isManagementAllowed() {
  const mode = getCurrentMode();

  // Management is allowed in normal, reduce_only, and wind_down
  // Only flatten disables management
  const allowed = mode !== 'flatten';

  return {
    allowed,
    mode,
    reason: allowed ? null : 'Mode is flatten: only flat positions, no management'
  };
}

/**
 * Compare two modes by restrictiveness.
 *
 * @param {string} modeA - First mode
 * @param {string} modeB - Second mode
 * @returns {number} Negative if A < B, 0 if equal, positive if A > B
 */
function compareModes(modeA, modeB) {
  if (!(modeA in MODE_ORDER)) {
    throw new Error(`Invalid mode: ${modeA}`);
  }
  if (!(modeB in MODE_ORDER)) {
    throw new Error(`Invalid mode: ${modeB}`);
  }

  return MODE_ORDER[modeA] - MODE_ORDER[modeB];
}

/**
 * Check if modeA is more restrictive than modeB.
 *
 * @param {string} modeA - First mode
 * @param {string} modeB - Second mode
 * @returns {boolean} True if modeA is more restrictive
 */
function isMoreRestrictive(modeA, modeB) {
  return compareModes(modeA, modeB) > 0;
}

/**
 * Log a mode-related event.
 *
 * @param {Object} eventData - Event details
 */
function logModeEvent(eventData) {
  const now = clock.now();

  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, ['mode_change', 'trading-modes', JSON.stringify(eventData), now]);
}

/**
 * Get mode status for display in /status, dashboard, topbar.
 *
 * @returns {Object} Mode status with causes
 */
function getModeStatus() {
  const mode = getCurrentMode();
  const activeCauses = getActiveCauses();

  return {
    mode,
    isRestricted: mode !== 'normal',
    canOpen: mode === 'normal',
    canClose: true, // Always true - Standing Constraint 18
    canManage: mode !== 'flatten',
    activeCauses: activeCauses.map(c => ({
      key: c.cause_key,
      mode: c.mode,
      source: c.source_module,
      detail: c.detail,
      clearCondition: c.clear_condition,
      raisedAt: c.raised_at
    }))
  };
}

/**
 * Get mode history for reporting.
 *
 * @param {Object} options - Query options
 * @param {number} [options.since] - Start timestamp
 * @param {number} [options.until] - End timestamp
 * @param {number} [options.limit=100] - Maximum records
 * @returns {Array<Object>} Mode change events
 */
function getModeHistory({ since, until, limit = 100 } = {}) {
  let sql = `
    SELECT *
    FROM events
    WHERE type = 'mode_change'
  `;

  const params = [];

  if (since) {
    sql += ` AND created_at >= ?`;
    params.push(since);
  }

  if (until) {
    sql += ` AND created_at <= ?`;
    params.push(until);
  }

  sql += ` ORDER BY created_at DESC LIMIT ?`;
  params.push(limit);

  const rows = db.query(sql, params);

  return rows.map(row => ({
    ...row,
    detail: JSON.parse(row.detail)
  }));
}

module.exports = {
  // Mode queries
  getCurrentMode,
  getActiveCauses,
  getCauses,
  getModeStatus,
  getModeHistory,

  // Mode mutations
  raiseCause,
  clearCause,
  clearAllCauses,

  // Action checks
  isActionAllowed,
  isManagementAllowed,

  // Mode comparison
  compareModes,
  isMoreRestrictive,

  // Constants
  MODES,
  MODE_ORDER,
  CAUSE_MODES
};
