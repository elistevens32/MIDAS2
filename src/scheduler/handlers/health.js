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
 * Healthcheck Ping - ping the six Healthchecks.io checks (Hookup Plan H4.4).
 *
 * Every 5 minutes each subsystem pings success or /fail. If MIDAS stops, the
 * Mac sleeps or the scheduler stalls, the pings stop and Healthchecks.io
 * alerts on the silence; that is the point. Not configured = nothing sent.
 *
 *   process       always success (this ran)
 *   scheduler     always success (the tick loop ran this task)
 *   database      SELECT 1 works
 *   broker        an IBKR connection is ready; inside a Gateway restart
 *                 window or on the weekend a lost connection is not a failure
 *   data          market not in regular hours, or a connection is ready
 *                 (bar staleness is H5's job)
 *   notifications no alert has waited more than 10 minutes in the outbox
 */
async function healthcheckPing(context) {
  const { timestamp } = context;
  const healthchecks = require('../../notifications/healthchecks');
  if (!healthchecks.isInitialized()) return;

  const checks = subsystemHealth(timestamp);
  const results = {};
  for (const [subsystem, check] of Object.entries(checks)) {
    if (!healthchecks.listConfigured().includes(subsystem)) continue;
    const r = await healthchecks.ping(subsystem, { forcePing: true, status: check.ok ? 'success' : 'fail' });
    results[subsystem] = { ok: check.ok, why: check.why, delivered: r.success };
  }

  const failed = Object.entries(results).filter(([, r]) => !r.ok).map(([k, r]) => `${k} (${r.why})`);
  if (failed.length) console.warn(`[HEALTHCHECKS] reporting failure: ${failed.join(', ')}`);
  eventLog.logEvent('healthcheck_ping', 'scheduler', { timestamp, endpoints: Object.keys(results).length, results });
}

/**
 * Decide each subsystem's health. Exported for tests and the health page.
 */
function subsystemHealth(timestamp) {
  const out = {
    process: { ok: true, why: 'running' },
    scheduler: { ok: true, why: 'tick loop running' }
  };

  try {
    db.queryOne('SELECT 1 AS ok');
    out.database = { ok: true, why: 'responsive' };
  } catch (err) {
    out.database = { ok: false, why: err.message };
  }

  let ready = false;
  try {
    const sups = require('../../broker/adapter-registry').getAllSupervisors();
    ready = [...sups.values()].some(s => s && s.isReady && s.isReady());
  } catch (e) { /* no registry */ }
  let maintenance = null;
  try {
    const w = require('../../broker/restart-window').getWindowStatus(timestamp);
    if (w.inWindow) maintenance = `${w.type} restart window`;
  } catch (e) { /* ignore */ }
  let phase = 'unknown';
  try {
    phase = require('../../notifications/alert-policy').marketPhase(timestamp);
  } catch (e) { /* ignore */ }
  if (!maintenance && phase === 'weekend') maintenance = 'weekend';

  out.broker = ready ? { ok: true, why: 'connected' }
    : maintenance ? { ok: true, why: `not connected (${maintenance})` }
      : { ok: false, why: 'IBKR not connected' };
  out.data = phase !== 'regular' || ready ? { ok: true, why: phase === 'regular' ? 'connected' : `market ${phase}` }
    : { ok: false, why: 'regular hours without a connection' };

  try {
    const oldest = db.queryOne('SELECT MIN(created_at) AS t FROM outbox WHERE sent_at IS NULL');
    const waited = oldest && oldest.t ? timestamp - oldest.t : 0;
    out.notifications = waited > 10 * 60 * 1000
      ? { ok: false, why: `an alert has waited ${Math.round(waited / 60000)} min` }
      : { ok: true, why: 'outbox draining' };
  } catch (err) {
    out.notifications = { ok: false, why: err.message };
  }
  return out;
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
  subsystemHealth,
  systemMetrics,
  accountSnapshot,
  memoryCheck,
  staleDataCheck
};
