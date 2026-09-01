'use strict';

/**
 * Risk Limits - Phase 12.1
 *
 * Config-driven limits with per-instance settings and global ceiling.
 *
 * Hierarchy:
 * 1. Per-instance limits (from strategy_instances.params)
 * 2. Global defaults (from system config)
 * 3. Hardcoded floors (safety backstop)
 */

const db = require('../core/db');
const clock = require('../core/clock');

// Global default limits (system config)
let globalDefaults = {
  // Portfolio limits
  maxConcurrentPositions: 10,
  maxGrossExposureCents: 100000000, // $1M
  maxPortfolioRiskPercent: 0.10,    // 10%

  // Per-instance defaults
  maxPositionShares: 1000,
  maxPositionValueCents: 10000000,  // $100k
  riskPerTrade: 0.01,               // 1%

  // Daily limits
  dailyLossLimitCents: 500000,      // $5k
  maxConsecutiveLosses: 3,

  // Overnight
  overnightExposureLimitPercent: 0.10, // 10%

  // Governor
  entryRateLimit: 10,               // Entries per minute
  governorWindowMs: 60000           // 1 minute window
};

// Hardcoded safety floors
const SAFETY_FLOORS = {
  maxConcurrentPositions: 50,       // Never more than 50 positions
  maxGrossExposureCents: 500000000, // Never more than $5M
  minPositionValue: 100             // Skip positions < $1
};

/**
 * Configure global defaults.
 *
 * @param {Object} config - Configuration
 */
function configure(config) {
  for (const key in config) {
    if (globalDefaults.hasOwnProperty(key)) {
      globalDefaults[key] = config[key];
    }
  }
}

/**
 * Get limits for an instance.
 *
 * Merges per-instance settings with global defaults.
 *
 * @param {string} instanceId - Instance ID
 * @returns {Object} Merged limits
 */
function getLimits(instanceId) {
  // Get instance params
  const instance = db.queryOne(`
    SELECT params FROM strategy_instances WHERE id = ?
  `, [instanceId]);

  const instanceParams = instance ? JSON.parse(instance.params || '{}') : {};
  const risk = instanceParams.risk || {};

  // Merge with defaults
  return {
    // Per-instance limits
    maxPositionShares: risk.maxPositionShares || globalDefaults.maxPositionShares,
    maxPositionValueCents: risk.maxPositionValueCents || globalDefaults.maxPositionValueCents,
    riskPerTrade: risk.riskPerTrade || globalDefaults.riskPerTrade,
    dailyLossLimitCents: risk.dailyLossLimitCents || globalDefaults.dailyLossLimitCents,
    maxConsecutiveLosses: risk.maxConsecutiveLosses || globalDefaults.maxConsecutiveLosses,

    // Global limits (not overridable per-instance)
    maxConcurrentPositions: globalDefaults.maxConcurrentPositions,
    maxGrossExposureCents: globalDefaults.maxGrossExposureCents,
    maxPortfolioRiskPercent: globalDefaults.maxPortfolioRiskPercent,
    overnightExposureLimitPercent: globalDefaults.overnightExposureLimitPercent,
    entryRateLimit: globalDefaults.entryRateLimit,
    governorWindowMs: globalDefaults.governorWindowMs
  };
}

/**
 * Get global portfolio limits.
 *
 * @returns {Object} Global limits
 */
function getGlobalLimits() {
  return {
    maxConcurrentPositions: Math.min(
      globalDefaults.maxConcurrentPositions,
      SAFETY_FLOORS.maxConcurrentPositions
    ),
    maxGrossExposureCents: Math.min(
      globalDefaults.maxGrossExposureCents,
      SAFETY_FLOORS.maxGrossExposureCents
    ),
    maxPortfolioRiskPercent: globalDefaults.maxPortfolioRiskPercent,
    overnightExposureLimitPercent: globalDefaults.overnightExposureLimitPercent
  };
}

/**
 * Get current portfolio state for limit checks.
 *
 * @returns {Object} Portfolio state
 */
function getPortfolioState() {
  // Count open positions
  const positionCount = db.queryOne(`
    SELECT COUNT(*) as count FROM positions WHERE quantity != 0
  `);

  // Calculate gross exposure
  const exposure = db.queryOne(`
    SELECT SUM(ABS(quantity * avg_entry_cents)) as total FROM positions WHERE quantity != 0
  `);

  return {
    openPositions: positionCount ? positionCount.count : 0,
    grossExposureCents: exposure ? (exposure.total || 0) : 0
  };
}

/**
 * Get instance daily stats.
 *
 * @param {string} instanceId - Instance ID
 * @returns {Object} Daily stats
 */
function getInstanceDailyStats(instanceId) {
  const now = clock.now();
  const todayStart = clock.toDate(now).setUTCHours(0, 0, 0, 0);

  // Realized P&L today
  const pnl = db.queryOne(`
    SELECT SUM(realized_pnl_cents) as total
    FROM fills f
    JOIN orders o ON f.order_id = o.id
    WHERE o.instance_id = ? AND f.filled_at >= ?
  `, [instanceId, todayStart]);

  // Consecutive losses (look at recent closed positions)
  const recent = db.query(`
    SELECT realized_pnl_cents
    FROM positions
    WHERE instance_id = ? AND closed_at IS NOT NULL
    ORDER BY closed_at DESC
    LIMIT 10
  `, [instanceId]);

  let consecutiveLosses = 0;
  for (const pos of recent) {
    if (pos.realized_pnl_cents < 0) {
      consecutiveLosses++;
    } else {
      break;
    }
  }

  return {
    realizedPnlCents: pnl ? (pnl.total || 0) : 0,
    consecutiveLosses
  };
}

/**
 * Check if position value meets minimum.
 *
 * @param {number} valueCents - Position value in cents
 * @returns {boolean} True if meets minimum
 */
function meetsMinimumValue(valueCents) {
  return valueCents >= SAFETY_FLOORS.minPositionValue * 100; // Convert to cents
}

/**
 * Get default configuration.
 *
 * @returns {Object} Defaults
 */
function getDefaults() {
  return { ...globalDefaults };
}

/**
 * Reset to defaults (for testing).
 */
function reset() {
  globalDefaults = {
    maxConcurrentPositions: 10,
    maxGrossExposureCents: 100000000,
    maxPortfolioRiskPercent: 0.10,
    maxPositionShares: 1000,
    maxPositionValueCents: 10000000,
    riskPerTrade: 0.01,
    dailyLossLimitCents: 500000,
    maxConsecutiveLosses: 3,
    overnightExposureLimitPercent: 0.10,
    entryRateLimit: 10,
    governorWindowMs: 60000
  };
}

module.exports = {
  configure,
  getLimits,
  getGlobalLimits,
  getPortfolioState,
  getInstanceDailyStats,
  meetsMinimumValue,
  getDefaults,
  reset
};
