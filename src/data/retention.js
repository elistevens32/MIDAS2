'use strict';

/**
 * Bar Retention Policy - Phase 7
 *
 * Purges old bars while protecting:
 * - Bars needed for any instance's warm-up requirement
 * - Base timeframe retained longest
 *
 * KEY BEHAVIOR:
 * - A purge that would break any instance's warm-up is REFUSED
 * - Bars for symbols no longer in config are REPORTED, not auto-removed
 */

const db = require('../core/db');
const clock = require('../core/clock');
const barStore = require('./bar-store');

// Default retention windows (days)
const DEFAULT_RETENTION = Object.freeze({
  '1m': 30,   // 1 month
  '5m': 90,   // 3 months
  '15m': 180, // 6 months
  '30m': 365, // 1 year
  '1h': 365,  // 1 year
  '1d': 730   // 2 years
});

// Configuration
let config = {
  retention: { ...DEFAULT_RETENTION },
  instanceRequirements: [], // Array of { instanceId, symbol, timeframe, warmupBars }
  sendAlert: null
};

/**
 * Initialize retention policy.
 *
 * @param {Object} options - Options
 * @param {Object} [options.retention] - Retention windows by timeframe
 * @param {Array<Object>} [options.instanceRequirements] - Instance warm-up requirements
 * @param {Function} [options.sendAlert] - Alert callback
 */
function init(options = {}) {
  if (options.retention) {
    config.retention = { ...DEFAULT_RETENTION, ...options.retention };
  }
  if (options.instanceRequirements) {
    config.instanceRequirements = options.instanceRequirements;
  }
  if (options.sendAlert) {
    config.sendAlert = options.sendAlert;
  }
}

/**
 * Reset retention policy (for testing).
 */
function reset() {
  config = {
    retention: { ...DEFAULT_RETENTION },
    instanceRequirements: [],
    sendAlert: null
  };
}

/**
 * Register an instance's warm-up requirement.
 *
 * @param {Object} requirement - Requirement
 * @param {string} requirement.instanceId - Instance ID
 * @param {string} requirement.symbol - Symbol
 * @param {string} requirement.timeframe - Timeframe
 * @param {number} requirement.warmupBars - Required warm-up bars
 */
function registerRequirement(requirement) {
  // Remove existing entry for same instance/symbol/timeframe
  config.instanceRequirements = config.instanceRequirements.filter(r =>
    !(r.instanceId === requirement.instanceId &&
      r.symbol === requirement.symbol &&
      r.timeframe === requirement.timeframe)
  );

  config.instanceRequirements.push(requirement);
}

/**
 * Unregister all requirements for an instance.
 *
 * @param {string} instanceId - Instance ID
 */
function unregisterInstance(instanceId) {
  config.instanceRequirements = config.instanceRequirements.filter(r =>
    r.instanceId !== instanceId
  );
}

/**
 * Calculate the cutoff time for a timeframe.
 *
 * @param {string} timeframe - Timeframe
 * @returns {number} Cutoff timestamp (bars older than this can be purged)
 */
function getCutoffTime(timeframe) {
  const retentionDays = config.retention[timeframe] || DEFAULT_RETENTION[timeframe];
  const now = clock.now();
  return now - (retentionDays * 24 * 60 * 60 * 1000);
}

/**
 * Check if a purge would break any instance's requirements.
 *
 * @param {Object} params - Parameters
 * @param {string} params.symbol - Symbol
 * @param {string} params.timeframe - Timeframe
 * @param {number} params.cutoffTime - Proposed cutoff time
 * @returns {Object} Check result
 */
function checkPurgeImpact({ symbol, timeframe, cutoffTime }) {
  const affectedInstances = [];

  for (const req of config.instanceRequirements) {
    if (req.symbol === symbol && req.timeframe === timeframe) {
      // Calculate the oldest bar this instance needs
      const tfMs = barStore.getTimeframeMs(timeframe);
      const now = clock.now();
      const oldestNeeded = now - (req.warmupBars * tfMs);

      if (cutoffTime > oldestNeeded) {
        // Purge would remove bars this instance needs
        affectedInstances.push({
          instanceId: req.instanceId,
          warmupBars: req.warmupBars,
          oldestNeeded,
          proposedCutoff: cutoffTime,
          barsThatWouldBeLost: Math.ceil((cutoffTime - oldestNeeded) / tfMs)
        });
      }
    }
  }

  return {
    wouldBreakRequirements: affectedInstances.length > 0,
    affectedInstances,
    symbol,
    timeframe,
    proposedCutoff: cutoffTime
  };
}

/**
 * Execute purge for a timeframe.
 *
 * @param {Object} params - Parameters
 * @param {string} params.timeframe - Timeframe
 * @param {boolean} [params.force=false] - Force purge even if breaks requirements
 * @returns {Object} Purge result
 */
function purgeBars({ timeframe, force = false }) {
  const cutoffTime = getCutoffTime(timeframe);
  const now = clock.now();

  // Get unique symbols with bars older than cutoff
  const symbolRows = db.query(`
    SELECT DISTINCT symbol FROM bars
    WHERE timeframe = ? AND open_time < ?
  `, [timeframe, cutoffTime]);

  const results = {
    timeframe,
    cutoffTime,
    symbolsProcessed: 0,
    barsDeleted: 0,
    symbolsRefused: [],
    symbolsNoLongerNeeded: []
  };

  for (const { symbol } of symbolRows) {
    // Check if any instance needs this symbol
    const hasRequirement = config.instanceRequirements.some(r =>
      r.symbol === symbol && r.timeframe === timeframe
    );

    if (!hasRequirement) {
      // Symbol no longer in any instance - report but don't auto-delete
      results.symbolsNoLongerNeeded.push(symbol);
      continue;
    }

    // Check purge impact
    const impact = checkPurgeImpact({ symbol, timeframe, cutoffTime });

    if (impact.wouldBreakRequirements && !force) {
      results.symbolsRefused.push({
        symbol,
        affectedInstances: impact.affectedInstances
      });
      continue;
    }

    // Execute purge for this symbol
    const deleteResult = db.run(`
      DELETE FROM bars
      WHERE symbol = ? AND timeframe = ? AND open_time < ?
    `, [symbol, timeframe, cutoffTime]);

    results.barsDeleted += deleteResult.changes;
    results.symbolsProcessed++;
  }

  // Log purge
  logEvent({
    type: 'purge_executed',
    timeframe,
    cutoffTime,
    barsDeleted: results.barsDeleted,
    symbolsRefused: results.symbolsRefused.length,
    symbolsNoLongerNeeded: results.symbolsNoLongerNeeded.length
  });

  // Report symbols no longer needed
  if (results.symbolsNoLongerNeeded.length > 0 && config.sendAlert) {
    config.sendAlert({
      severity: 'info',
      alertKey: 'retention:orphaned_symbols',
      message: formatOrphanedSymbolsAlert(timeframe, results.symbolsNoLongerNeeded)
    });
  }

  return results;
}

/**
 * Format orphaned symbols alert.
 */
function formatOrphanedSymbolsAlert(timeframe, symbols) {
  return [
    `ORPHANED BAR DATA: ${timeframe}`,
    '',
    `Symbols no longer in any instance configuration:`,
    symbols.map(s => `  - ${s}`).join('\n'),
    '',
    'WHAT TO DO:',
    'These bars are retained for safety but consume storage.',
    'To remove, run: /purge-orphaned-bars --symbols ' + symbols.join(','),
    '',
    'RUNBOOK: #orphaned-bars'
  ].join('\n');
}

/**
 * Execute purge for all timeframes.
 *
 * @param {Object} options - Options
 * @param {boolean} [options.force=false] - Force purge
 * @returns {Object} Aggregate results
 */
function purgeAll({ force = false } = {}) {
  const results = {
    timeframes: {},
    totalBarsDeleted: 0,
    totalRefused: 0
  };

  for (const timeframe of Object.keys(barStore.TIMEFRAMES)) {
    const tfResult = purgeBars({ timeframe, force });
    results.timeframes[timeframe] = tfResult;
    results.totalBarsDeleted += tfResult.barsDeleted;
    results.totalRefused += tfResult.symbolsRefused.length;
  }

  return results;
}

/**
 * Get retention status.
 *
 * @returns {Object} Status
 */
function getStatus() {
  const status = {
    retention: config.retention,
    requirements: config.instanceRequirements.length,
    symbols: new Set(config.instanceRequirements.map(r => r.symbol)).size,
    cutoffs: {}
  };

  for (const timeframe of Object.keys(barStore.TIMEFRAMES)) {
    status.cutoffs[timeframe] = getCutoffTime(timeframe);
  }

  return status;
}

/**
 * Estimate purge impact without executing.
 *
 * @param {string} timeframe - Timeframe
 * @returns {Object} Estimate
 */
function estimatePurge(timeframe) {
  const cutoffTime = getCutoffTime(timeframe);

  const countRow = db.queryOne(`
    SELECT COUNT(*) as count FROM bars
    WHERE timeframe = ? AND open_time < ?
  `, [timeframe, cutoffTime]);

  const symbolRows = db.query(`
    SELECT symbol, COUNT(*) as count FROM bars
    WHERE timeframe = ? AND open_time < ?
    GROUP BY symbol
  `, [timeframe, cutoffTime]);

  const wouldRefuse = [];
  for (const { symbol } of symbolRows) {
    const impact = checkPurgeImpact({ symbol, timeframe, cutoffTime });
    if (impact.wouldBreakRequirements) {
      wouldRefuse.push({ symbol, impact });
    }
  }

  return {
    timeframe,
    cutoffTime,
    totalBars: countRow?.count || 0,
    symbolBreakdown: symbolRows,
    wouldRefuse
  };
}

/**
 * Log event.
 */
function logEvent(eventData) {
  const now = clock.now();

  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, ['retention', 'retention', JSON.stringify(eventData), now]);
}

/**
 * Force delete orphaned bars (not in any instance).
 *
 * @param {Object} params - Parameters
 * @param {Array<string>} params.symbols - Symbols to purge
 * @param {string} [params.reason] - Reason for purge
 * @returns {Object} Result
 */
function forceDeleteOrphaned({ symbols, reason }) {
  let totalDeleted = 0;

  for (const symbol of symbols) {
    // Verify symbol is not in any instance
    const hasRequirement = config.instanceRequirements.some(r => r.symbol === symbol);
    if (hasRequirement) {
      continue; // Skip - still has requirements
    }

    const result = db.run(`DELETE FROM bars WHERE symbol = ?`, [symbol]);
    totalDeleted += result.changes;
  }

  logEvent({
    type: 'orphaned_bars_deleted',
    symbols,
    reason,
    totalDeleted
  });

  return {
    deleted: totalDeleted,
    symbols
  };
}

module.exports = {
  // Lifecycle
  init,
  reset,

  // Requirement management
  registerRequirement,
  unregisterInstance,

  // Purge operations
  checkPurgeImpact,
  purgeBars,
  purgeAll,
  estimatePurge,
  forceDeleteOrphaned,

  // Status
  getStatus,
  getCutoffTime,

  // Constants
  DEFAULT_RETENTION
};
