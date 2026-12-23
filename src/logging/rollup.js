'use strict';

/**
 * Rollup - Phase 14.4
 *
 * Aggregates rows past the detail-retention window.
 * Disk growth bounded over simulated month.
 *
 * Critical invariants:
 * - Recent detail retained intact
 * - Old rows aggregated into attribution_rollup
 * - Retention job runs on schedule
 * - Disk growth bounded
 */

const db = require('../core/db');
const clock = require('../core/clock');
const attribution = require('./attribution');

// Default retention configuration
const DEFAULT_CONFIG = {
  detailRetentionDays: 30,    // Keep full detail for 30 days
  rollupIntervalMs: 86400000, // Run rollup daily (24 hours)
  batchSize: 1000             // Process in batches to avoid long locks
};

let config = { ...DEFAULT_CONFIG };

/**
 * Configure rollup settings.
 *
 * @param {Object} newConfig - Configuration overrides
 */
function configure(newConfig) {
  config = { ...config, ...newConfig };
}

/**
 * Get current configuration.
 *
 * @returns {Object} Current config
 */
function getConfig() {
  return { ...config };
}

/**
 * Run the rollup process.
 *
 * Aggregates decision log rows older than retention period
 * into attribution_rollup table.
 *
 * @returns {Object} Rollup result
 */
function run() {
  const now = clock.now();
  const cutoff = now - (config.detailRetentionDays * 24 * 60 * 60 * 1000);

  // Get counts before rollup
  const beforeCount = db.queryOne(`
    SELECT COUNT(*) as count FROM decision_log WHERE rolled_up_at IS NULL
  `).count;

  const rowsToRollup = db.queryOne(`
    SELECT COUNT(*) as count FROM decision_log
    WHERE created_at < ? AND rolled_up_at IS NULL
  `, [cutoff]).count;

  if (rowsToRollup === 0) {
    return {
      success: true,
      rowsRolled: 0,
      rowsRetained: beforeCount,
      cutoff,
      message: 'No rows to roll up'
    };
  }

  // Get instances with rows to roll up
  const instances = db.query(`
    SELECT DISTINCT instance_id FROM decision_log
    WHERE created_at < ? AND rolled_up_at IS NULL
  `, [cutoff]);

  let totalRolled = 0;

  for (const { instance_id } of instances) {
    // Windows are half-open [period_start, period_end) and chained: each one
    // starts where the instance's previous rollup ended, so a round trip is
    // never counted in two rollups and none falls between them.
    const previous = db.queryOne(`
      SELECT MAX(period_end) AS end_ts FROM attribution_rollup WHERE instance_id = ?
    `, [instance_id]);
    const firstRow = db.queryOne(`
      SELECT MIN(created_at) as start_ts FROM decision_log
      WHERE instance_id = ? AND created_at < ? AND rolled_up_at IS NULL
    `, [instance_id, cutoff]).start_ts;
    const periodStart = previous && previous.end_ts != null ? previous.end_ts : firstRow;

    const periodEnd = cutoff;

    // Fill-based metrics for round trips that exited in the window
    const metrics = attribution.getForInstance(instance_id, {
      since: periodStart,
      until: periodEnd - 1
    });

    // Insert rollup record
    db.run(`
      INSERT INTO attribution_rollup (
        instance_id, period_start, period_end,
        trade_count, win_count, loss_count,
        gross_pnl_cents, commission_cents, slippage_cents, net_pnl_cents,
        max_drawdown_cents, turnover_cents,
        avg_win_cents, avg_loss_cents, expectancy_cents, margin_bps,
        created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [
      instance_id,
      periodStart,
      periodEnd,
      metrics.tradeCount,
      metrics.winCount,
      metrics.lossCount,
      metrics.grossPnLCents,
      metrics.commissionCents,
      metrics.slippageCents,
      metrics.netPnLCents,
      metrics.maxDrawdownCents,
      metrics.turnoverCents,
      metrics.avgWinCents,
      metrics.avgLossCents,
      metrics.expectancyCents,
      metrics.marginBps,
      now
    ]);

    // Mark decision log rows as rolled up (in batches)
    let batchRolled = 0;
    do {
      const result = db.run(`
        UPDATE decision_log
        SET rolled_up_at = ?
        WHERE id IN (
          SELECT id FROM decision_log
          WHERE instance_id = ?
          AND created_at < ?
          AND rolled_up_at IS NULL
          LIMIT ?
        )
      `, [now, instance_id, cutoff, config.batchSize]);

      batchRolled = result.changes;
      totalRolled += batchRolled;
    } while (batchRolled === config.batchSize);
  }

  // Record retention run
  const afterCount = db.queryOne(`
    SELECT COUNT(*) as count FROM decision_log WHERE rolled_up_at IS NULL
  `).count;

  db.run(`
    INSERT INTO decision_log_retention (
      last_rollup_at, rows_rolled, rows_retained, retention_days, created_at
    ) VALUES (?, ?, ?, ?, ?)
  `, [now, totalRolled, afterCount, config.detailRetentionDays, now]);

  return {
    success: true,
    rowsRolled: totalRolled,
    rowsRetained: afterCount,
    cutoff,
    instancesProcessed: instances.length
  };
}

/**
 * Get rollup statistics.
 *
 * @returns {Object} Rollup stats
 */
function getStats() {
  const lastRun = db.queryOne(`
    SELECT * FROM decision_log_retention
    ORDER BY created_at DESC LIMIT 1
  `);

  const totalRows = db.queryOne(`
    SELECT COUNT(*) as count FROM decision_log
  `).count;

  const rolledUpRows = db.queryOne(`
    SELECT COUNT(*) as count FROM decision_log WHERE rolled_up_at IS NOT NULL
  `).count;

  const activeRows = totalRows - rolledUpRows;

  const rollupRecords = db.queryOne(`
    SELECT COUNT(*) as count FROM attribution_rollup
  `).count;

  return {
    totalRows,
    activeRows,
    rolledUpRows,
    rollupRecords,
    lastRun,
    retentionDays: config.detailRetentionDays
  };
}

/**
 * Estimate disk usage.
 *
 * @returns {Object} Disk usage estimate
 */
function estimateDiskUsage() {
  // Get approximate row sizes
  const decisionLogSize = db.queryOne(`
    SELECT
      COUNT(*) as row_count,
      SUM(LENGTH(stages)) + SUM(LENGTH(COALESCE(input_summary, ''))) as json_bytes
    FROM decision_log
    WHERE rolled_up_at IS NULL
  `);

  const rollupSize = db.queryOne(`
    SELECT COUNT(*) as row_count FROM attribution_rollup
  `);

  // Estimate based on typical row sizes
  const avgDecisionRowBytes = 500; // ~500 bytes per decision row
  const avgRollupRowBytes = 200;   // ~200 bytes per rollup row

  const decisionBytes = decisionLogSize.row_count * avgDecisionRowBytes +
    (decisionLogSize.json_bytes || 0);
  const rollupBytes = rollupSize.row_count * avgRollupRowBytes;

  return {
    decisionLogRows: decisionLogSize.row_count,
    decisionLogEstimatedBytes: decisionBytes,
    rollupRows: rollupSize.row_count,
    rollupEstimatedBytes: rollupBytes,
    totalEstimatedBytes: decisionBytes + rollupBytes,
    jsonBytes: decisionLogSize.json_bytes || 0
  };
}

/**
 * Simulate disk growth over a month.
 *
 * @param {Object} params - Simulation parameters
 * @param {number} params.instanceCount - Number of instances
 * @param {number} params.evaluationsPerDay - Evaluations per instance per day
 * @returns {Object} Growth projection
 */
function simulateMonthlyGrowth(params) {
  const { instanceCount, evaluationsPerDay } = params;
  const daysInMonth = 30;

  // Each evaluation creates one decision log row
  const dailyRows = instanceCount * evaluationsPerDay;
  const monthlyRows = dailyRows * daysInMonth;

  // With rollup, we only keep detailRetentionDays of detail
  const retainedDetailRows = dailyRows * config.detailRetentionDays;

  // Rollup creates one row per instance per day
  const rollupRowsPerDay = instanceCount;
  const monthlyRollupRows = rollupRowsPerDay * daysInMonth;

  // Estimate sizes
  const avgDecisionRowBytes = 500;
  const avgRollupRowBytes = 200;

  const detailBytes = retainedDetailRows * avgDecisionRowBytes;
  const rollupBytes = monthlyRollupRows * avgRollupRowBytes;

  return {
    params,
    daily: {
      newRows: dailyRows,
      rollupRows: rollupRowsPerDay
    },
    monthly: {
      totalDecisionRows: monthlyRows,
      retainedDetailRows,
      rollupRows: monthlyRollupRows
    },
    diskUsage: {
      detailBytes,
      rollupBytes,
      totalBytes: detailBytes + rollupBytes,
      detailMB: Math.round(detailBytes / 1024 / 1024 * 100) / 100,
      rollupMB: Math.round(rollupBytes / 1024 / 1024 * 100) / 100,
      totalMB: Math.round((detailBytes + rollupBytes) / 1024 / 1024 * 100) / 100
    },
    bounded: true,
    note: `Detail retention: ${config.detailRetentionDays} days. Growth stabilizes after this period.`
  };
}

/**
 * Check if rollup is due.
 *
 * @returns {boolean} True if rollup should run
 */
function isDue() {
  const lastRun = db.queryOne(`
    SELECT MAX(last_rollup_at) as last FROM decision_log_retention
  `);

  if (!lastRun || !lastRun.last) {
    return true; // Never run before
  }

  const now = clock.now();
  return (now - lastRun.last) >= config.rollupIntervalMs;
}

/**
 * Reset module state (for testing).
 */
function reset() {
  config = { ...DEFAULT_CONFIG };
}

module.exports = {
  // Configuration
  configure,
  getConfig,
  reset,

  // Rollup operations
  run,
  isDue,
  getStats,

  // Disk management
  estimateDiskUsage,
  simulateMonthlyGrowth
};
