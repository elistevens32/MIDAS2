'use strict';

/**
 * Health Handlers - Phase 1 TIER 2
 *
 * Handlers for system health monitoring.
 *
 * Standing Constraints:
 * - #7: All times UTC via clock.js
 * - #11: Events table is append-only
 */

const clock = require('../../core/clock');
const db = require('../../core/db');
const eventLog = require('../../core/event-log');

/**
 * Healthcheck Ping - ping all healthchecks.io endpoints.
 *
 * When wired, this will ping external monitoring endpoints.
 * Currently: logs the ping event.
 */
async function healthcheckPing(context) {
  const { timestamp } = context;

  eventLog.logEvent('healthcheck_ping', 'scheduler', {
    timestamp,
    endpoints: 0  // Future: actual endpoint count
  });

  // Future: ping healthchecks.io endpoints
  // const endpoints = config.get('healthchecks.endpoints');
  // for (const endpoint of endpoints) {
  //   await fetch(endpoint.url, { method: 'GET' });
  // }
}

/**
 * System Metrics - record memory, event loop lag, etc.
 *
 * Records Node.js process metrics to the database.
 */
async function systemMetrics(context) {
  const { timestamp } = context;

  const memUsage = process.memoryUsage();
  const uptime = process.uptime();

  const metrics = {
    heapUsedMB: Math.round(memUsage.heapUsed / 1024 / 1024),
    heapTotalMB: Math.round(memUsage.heapTotal / 1024 / 1024),
    rssMB: Math.round(memUsage.rss / 1024 / 1024),
    externalMB: Math.round(memUsage.external / 1024 / 1024),
    uptimeSeconds: Math.round(uptime)
  };

  // Store in system_state
  db.run(`
    INSERT OR REPLACE INTO system_state (key, value, updated_at)
    VALUES (?, ?, ?)
  `, [
    'system_metrics',
    JSON.stringify(metrics),
    timestamp
  ]);

  eventLog.logEvent('system_metrics', 'scheduler', {
    timestamp,
    ...metrics
  });
}

/**
 * Account Snapshot - snapshot account values.
 *
 * Records equity, margin, P&L from broker.
 * Currently: queries local positions table.
 * Future: queries IBKR for real-time account values.
 */
async function accountSnapshot(context) {
  const { timestamp } = context;

  // Query local account summary
  const accounts = db.query(`
    SELECT id, type, enabled FROM accounts WHERE enabled = 1
  `);

  // Query position summaries per account
  const positionSummary = db.query(`
    SELECT
      account_id,
      COUNT(*) as position_count,
      SUM(quantity) as total_quantity
    FROM positions
    WHERE quantity != 0
    GROUP BY account_id
  `);

  const snapshot = {
    timestamp,
    accountCount: accounts.length,
    positions: positionSummary
  };

  db.run(`
    INSERT OR REPLACE INTO system_state (key, value, updated_at)
    VALUES (?, ?, ?)
  `, [
    'account_snapshot',
    JSON.stringify(snapshot),
    timestamp
  ]);

  eventLog.logEvent('account_snapshot', 'scheduler', snapshot);
}

/**
 * Memory Check - check memory usage thresholds.
 *
 * Alerts if memory usage exceeds threshold.
 */
async function memoryCheck(context) {
  const { timestamp } = context;

  const memUsage = process.memoryUsage();
  const heapUsedMB = memUsage.heapUsed / 1024 / 1024;
  const heapTotalMB = memUsage.heapTotal / 1024 / 1024;
  const heapUsagePercent = (heapUsedMB / heapTotalMB) * 100;

  // Threshold: 85% heap usage
  const threshold = 85;
  const exceeded = heapUsagePercent > threshold;

  if (exceeded) {
    console.warn(`[MEMORY] Heap usage ${heapUsagePercent.toFixed(1)}% exceeds ${threshold}%`);

    eventLog.logEvent('memory_threshold_exceeded', 'scheduler', {
      timestamp,
      heapUsedMB: Math.round(heapUsedMB),
      heapTotalMB: Math.round(heapTotalMB),
      heapUsagePercent: Math.round(heapUsagePercent),
      threshold
    });

    // Future: queue alert notification
    // notificationOutbox.enqueue('memory_warning', { heapUsagePercent });
  }
}

/**
 * Stale Data Check - check for stale market data.
 *
 * With hookup.h5 on, data-quality decides (src/data/data-quality.js).
 * Switched off: the pre-H5 check below, which only logs.
 */
async function staleDataCheck(context) {
  // H5.1: staleness module (feed death -> reduce_only, halted symbols)
  const dataQuality = require('../../data/data-quality');
  if (dataQuality.isEnabled('staleness')) {
    return dataQuality.staleDataCheck(context);
  }

  const { timestamp } = context;

  // Query last bar timestamps per symbol
  const lastBars = db.query(`
    SELECT symbol, MAX(open_time) as last_bar_time
    FROM bars
    GROUP BY symbol
  `);

  // Check staleness (5 minutes during market hours)
  const stalenessThresholdMs = 5 * 60 * 1000;
  const staleSymbols = [];

  for (const row of lastBars) {
    const age = timestamp - row.last_bar_time;
    if (age > stalenessThresholdMs) {
      staleSymbols.push({
        symbol: row.symbol,
        lastBarTime: row.last_bar_time,
        ageMs: age
      });
    }
  }

  if (staleSymbols.length > 0) {
    console.warn(`[STALE_DATA] ${staleSymbols.length} symbols have stale data`);

    eventLog.logEvent('stale_data_detected', 'scheduler', {
      timestamp,
      staleCount: staleSymbols.length,
      symbols: staleSymbols.map(s => s.symbol)
    });

    // Future: escalate to reduce_only if critical
  }
}

module.exports = {
  healthcheckPing,
  systemMetrics,
  accountSnapshot,
  memoryCheck,
  staleDataCheck
};
