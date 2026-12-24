'use strict';

/**
 * Account State Manager - Phase 5.1
 *
 * Manages live account state from IBKR: equity, buying power, margin.
 *
 * Critical invariants:
 * - Sizing uses LIVE equity. Config constants appear nowhere.
 * - Stale account data blocks sizing and escalates to reduce_only.
 * - State Store registration: equity, buying power, margin, staleness timestamp.
 *
 * Standing Constraints applied:
 * - #7: All times UTC via clock.js
 * - #14: Mode persists across restart
 */

const db = require('../core/db');
const clock = require('../core/clock');
const money = require('../core/money');
const enforcer = require('../triage/enforcer');

// State keys for system_state table
const ACCOUNT_STATE_KEY = 'account_state';
// Cause key matches registry entry RECON-013
const STALENESS_CAUSE_KEY = 'stale_account_data';

// Default staleness threshold (60 seconds) - can be overridden by config
let stalenessThresholdMs = 60000;

/**
 * Account state structure:
 * {
 *   netLiquidationCents: number,
 *   availableFundsCents: number,
 *   buyingPowerCents: number,
 *   marginUsedCents: number,
 *   unrealizedPnlCents: number,
 *   realizedPnlCents: number,
 *   lastUpdatedAt: number (timestamp),
 *   accountId: string
 * }
 */

/**
 * Configure the staleness threshold.
 *
 * @param {number} thresholdMs - Staleness threshold in milliseconds
 */
function configure({ stalenessThresholdMs: threshold }) {
  if (threshold && typeof threshold === 'number' && threshold > 0) {
    stalenessThresholdMs = threshold;
  }
}

/**
 * Get the current staleness threshold.
 *
 * @returns {number} Staleness threshold in milliseconds
 */
function getStalenessThreshold() {
  return stalenessThresholdMs;
}

/**
 * Get the current account state from the State Store.
 *
 * @returns {Object|null} Account state or null if not set
 */
function getState() {
  const row = db.queryOne(
    'SELECT value FROM system_state WHERE key = ?',
    [ACCOUNT_STATE_KEY]
  );

  if (!row) {
    return null;
  }

  return JSON.parse(row.value);
}

/**
 * Save account state to the State Store and record a snapshot.
 *
 * @param {Object} state - Account state
 */
function saveState(state) {
  const now = clock.now();
  const value = JSON.stringify(state);

  db.transaction(() => {
    // Save to system_state for runtime access
    const existing = db.queryOne(
      'SELECT 1 FROM system_state WHERE key = ?',
      [ACCOUNT_STATE_KEY]
    );

    if (existing) {
      db.run(
        'UPDATE system_state SET value = ?, updated_at = ? WHERE key = ?',
        [value, now, ACCOUNT_STATE_KEY]
      );
    } else {
      db.run(
        'INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, ?)',
        [ACCOUNT_STATE_KEY, value, now]
      );
    }

    // Record in account_snapshots (permanent history)
    db.run(`
      INSERT INTO account_snapshots (
        account_id,
        net_liquidation_cents,
        available_funds_cents,
        buying_power_cents,
        margin_used_cents,
        unrealized_pnl_cents,
        realized_pnl_cents,
        created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `, [
      state.accountId,
      state.netLiquidationCents,
      state.availableFundsCents,
      state.buyingPowerCents,
      state.marginUsedCents,
      state.unrealizedPnlCents,
      state.realizedPnlCents,
      now
    ]);
  });
}

/**
 * Update account state from IBKR account values.
 *
 * Called by the event dispatcher when account updates are received.
 *
 * @param {Object} accountValues - Account values from IBKR
 * @param {string} accountValues.accountId - Account ID
 * @param {number} accountValues.netLiquidation - Net liquidation value in dollars
 * @param {number} accountValues.availableFunds - Available funds in dollars
 * @param {number} accountValues.buyingPower - Buying power in dollars
 * @param {number} accountValues.marginUsed - Margin used in dollars
 * @param {number} accountValues.unrealizedPnl - Unrealized P&L in dollars
 * @param {number} accountValues.realizedPnl - Realized P&L in dollars
 */
function updateFromIBKR(accountValues) {
  const centsOrNull = (v) => (Number.isFinite(v) ? money.toCents(v) : null);
  const now = clock.now();

  const state = {
    accountId: accountValues.accountId,
    netLiquidationCents: centsOrNull(accountValues.netLiquidation),
    availableFundsCents: centsOrNull(accountValues.availableFunds),
    buyingPowerCents: centsOrNull(accountValues.buyingPower),
    marginUsedCents: centsOrNull(accountValues.marginUsed),
    unrealizedPnlCents: centsOrNull(accountValues.unrealizedPnl),
    realizedPnlCents: centsOrNull(accountValues.realizedPnl),
    lastUpdatedAt: now
  };

  saveState(state);

  // Clear staleness cause if it was raised
  clearStalenessCause();
}

/**
 * Check if account data is stale.
 *
 * @returns {Object} { isStale, ageMs, thresholdMs }
 */
function checkStaleness() {
  const state = getState();
  const now = clock.now();

  if (!state) {
    return {
      isStale: true,
      ageMs: null,
      thresholdMs: stalenessThresholdMs,
      reason: 'no_account_data'
    };
  }

  const ageMs = now - state.lastUpdatedAt;
  const isStale = ageMs > stalenessThresholdMs;

  return {
    isStale,
    ageMs,
    thresholdMs: stalenessThresholdMs,
    reason: isStale ? 'exceeded_threshold' : null
  };
}

/**
 * Raise a staleness cause to escalate to reduce_only mode.
 * Scope and tier come from registry entry RECON-013.
 *
 * @param {string} reason - Why data is considered stale
 */
function raiseStalenessCause(reason) {
  require('../safety/trading-mode-policy').applyPolicy({
    detectorId: STALENESS_CAUSE_KEY,
    sourceModule: 'account-state',
    detail: reason
  });
}

/**
 * Clear the staleness cause when fresh data arrives.
 */
function clearStalenessCause() {
  const { wasCleared } = enforcer.clearModeCause(STALENESS_CAUSE_KEY, {
    clearedBy: 'system:account-state',
    reason: 'Fresh account data received'
  });

  return wasCleared;
}

/**
 * Enforce staleness check and escalate if needed.
 * Should be called periodically (e.g., on each tick).
 *
 * @returns {Object} Staleness check result
 */
function enforceStaleness() {
  const result = checkStaleness();

  if (result.isStale) {
    raiseStalenessCause(
      result.reason === 'no_account_data'
        ? 'No account data available'
        : `Account data is ${result.ageMs}ms old (threshold: ${result.thresholdMs}ms)`
    );
  }

  return result;
}

/**
 * Get live equity for sizing calculations.
 *
 * CRITICAL: This is the ONLY source of equity for sizing.
 * No config constants. No hardcoded values.
 *
 * @returns {Object} { equityCents, isValid, error }
 */
function getEquityForSizing() {
  const stalenessResult = checkStaleness();

  if (stalenessResult.isStale) {
    return {
      equityCents: null,
      isValid: false,
      error: stalenessResult.reason === 'no_account_data'
        ? 'No account data available'
        : `Account data stale (${stalenessResult.ageMs}ms old)`
    };
  }

  const state = getState();

  return {
    equityCents: state.netLiquidationCents,
    isValid: true,
    error: null
  };
}

/**
 * Get buying power for position checks.
 *
 * @returns {Object} { buyingPowerCents, isValid, error }
 */
function getBuyingPower() {
  const stalenessResult = checkStaleness();

  if (stalenessResult.isStale) {
    return {
      buyingPowerCents: null,
      isValid: false,
      error: stalenessResult.reason === 'no_account_data'
        ? 'No account data available'
        : `Account data stale (${stalenessResult.ageMs}ms old)`
    };
  }

  const state = getState();

  return {
    buyingPowerCents: state.buyingPowerCents,
    isValid: true,
    error: null
  };
}

/**
 * Get margin used.
 *
 * @returns {Object} { marginUsedCents, isValid, error }
 */
function getMarginUsed() {
  const stalenessResult = checkStaleness();

  if (stalenessResult.isStale) {
    return {
      marginUsedCents: null,
      isValid: false,
      error: stalenessResult.reason === 'no_account_data'
        ? 'No account data available'
        : `Account data stale (${stalenessResult.ageMs}ms old)`
    };
  }

  const state = getState();

  return {
    marginUsedCents: state.marginUsedCents,
    isValid: true,
    error: null
  };
}

/**
 * Get full account status for display.
 *
 * @returns {Object} Full account status
 */
function getAccountStatus() {
  const state = getState();
  const staleness = checkStaleness();

  return {
    hasData: state !== null,
    isStale: staleness.isStale,
    ageMs: staleness.ageMs,
    thresholdMs: staleness.thresholdMs,
    ...(state && {
      accountId: state.accountId,
      netLiquidationCents: state.netLiquidationCents,
      availableFundsCents: state.availableFundsCents,
      buyingPowerCents: state.buyingPowerCents,
      marginUsedCents: state.marginUsedCents,
      unrealizedPnlCents: state.unrealizedPnlCents,
      realizedPnlCents: state.realizedPnlCents,
      lastUpdatedAt: state.lastUpdatedAt
    })
  };
}

/**
 * Get recent account snapshots for analysis.
 *
 * @param {Object} options - Query options
 * @param {number} [options.limit=100] - Maximum records
 * @param {number} [options.since] - Start timestamp
 * @returns {Array<Object>} Account snapshots
 */
function getSnapshots({ limit = 100, since } = {}) {
  let sql = 'SELECT * FROM account_snapshots';
  const params = [];

  if (since) {
    sql += ' WHERE created_at >= ?';
    params.push(since);
  }

  sql += ' ORDER BY created_at DESC LIMIT ?';
  params.push(limit);

  return db.query(sql, params);
}

/**
 * Clear account state (for testing).
 */
function clearState() {
  db.run('DELETE FROM system_state WHERE key = ?', [ACCOUNT_STATE_KEY]);
}

module.exports = {
  // Configuration
  configure,
  getStalenessThreshold,

  // State management
  getState,
  updateFromIBKR,
  clearState,

  // Staleness checks
  checkStaleness,
  enforceStaleness,
  raiseStalenessCause,
  clearStalenessCause,

  // Data access for sizing
  getEquityForSizing,
  getBuyingPower,
  getMarginUsed,

  // Display and reporting
  getAccountStatus,
  getSnapshots,

  // Constants
  STALENESS_CAUSE_KEY
};
