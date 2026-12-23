'use strict';

/**
 * Health Aggregator - Phase 15.1
 *
 * The SINGLE OWNER of every organ threshold.
 * The dashboard renders; it does not decide.
 *
 * Critical invariants:
 * - Organ thresholds exist ONLY here and in config
 * - Changing a threshold requires no code change
 * - All twelve organs reflect real state
 * - Reads from State Store, never SQLite
 */

const { stateStore, NAMESPACES } = require('../core/state-store');
const clock = require('../core/clock');

// Try to load config, but don't fail if dependencies missing
let config = null;
try {
  config = require('../core/config');
} catch (err) {
  // Config dependencies not available (e.g., in tests)
}

// Organ status levels
const STATUS = Object.freeze({
  GREEN: 'green',
  AMBER: 'amber',
  RED: 'red',
  UNKNOWN: 'unknown'
});

// Default thresholds (can be overridden via config)
const DEFAULT_THRESHOLDS = Object.freeze({
  // IBKR connection
  ibkr_latency_amber_ms: 500,
  ibkr_latency_red_ms: 2000,
  ibkr_disconnects_amber: 2,
  ibkr_disconnects_red: 5,

  // Scheduler
  scheduler_drift_amber_ms: 5000,
  scheduler_drift_red_ms: 30000,
  scheduler_skipped_amber: 1,
  scheduler_skipped_red: 3,

  // Pipeline
  pipeline_duration_amber_ms: 1000,
  pipeline_duration_red_ms: 5000,
  pipeline_errors_amber: 1,
  pipeline_errors_red: 5,

  // Database
  db_query_amber_ms: 100,
  db_query_red_ms: 500,
  db_disk_amber_mb: 500,
  db_disk_red_mb: 900,

  // Telegram
  telegram_failures_amber: 2,
  telegram_failures_red: 5,
  telegram_queue_amber: 10,
  telegram_queue_red: 50,

  // Healthchecks
  healthchecks_missed_amber: 1,
  healthchecks_missed_red: 3,

  // Event loop
  event_loop_lag_amber_ms: 50,
  event_loop_lag_red_ms: 200,

  // Stale data
  stale_data_amber_s: 30,
  stale_data_red_s: 120
});

let thresholds = { ...DEFAULT_THRESHOLDS };

/**
 * Configure thresholds.
 *
 * @param {Object} newThresholds - Threshold overrides
 */
function configure(newThresholds) {
  thresholds = { ...thresholds, ...newThresholds };
  stateStore.set(NAMESPACES.HEALTH, 'thresholds', thresholds);
}

/**
 * Get current thresholds.
 *
 * @returns {Object} Current thresholds
 */
function getThresholds() {
  return { ...thresholds };
}

/**
 * Load thresholds from config.
 */
function loadFromConfig() {
  if (!config || typeof config.get !== 'function') return;

  const configThresholds = config.get('health.thresholds');
  if (configThresholds) {
    configure(configThresholds);
  }
}

/**
 * Compute status based on value and thresholds.
 *
 * @param {number} value - Current value
 * @param {number} amberThreshold - Amber threshold
 * @param {number} redThreshold - Red threshold
 * @returns {string} Status level
 */
function computeStatus(value, amberThreshold, redThreshold) {
  if (value === null || value === undefined) {
    return STATUS.UNKNOWN;
  }
  if (value >= redThreshold) {
    return STATUS.RED;
  }
  if (value >= amberThreshold) {
    return STATUS.AMBER;
  }
  return STATUS.GREEN;
}

/**
 * Get IBKR connection health.
 *
 * @returns {Object} IBKR health status
 */
function getIbkrHealth() {
  const state = stateStore.getAll(NAMESPACES.IBKR) || {};

  const latency = state.latencyMs || 0;
  const disconnects = state.disconnectsToday || 0;
  const connected = state.connected || false;

  const latencyStatus = computeStatus(
    latency,
    thresholds.ibkr_latency_amber_ms,
    thresholds.ibkr_latency_red_ms
  );

  const disconnectStatus = computeStatus(
    disconnects,
    thresholds.ibkr_disconnects_amber,
    thresholds.ibkr_disconnects_red
  );

  // Overall status: reconnecting is amber, disconnected is red
  const reconnecting = state.reconnecting || false;
  let overallStatus = !connected && reconnecting ? STATUS.AMBER :
    !connected ? STATUS.RED :
    [latencyStatus, disconnectStatus].includes(STATUS.RED) ? STATUS.RED :
    [latencyStatus, disconnectStatus].includes(STATUS.AMBER) ? STATUS.AMBER :
    STATUS.GREEN;

  // H4.9: market-hours-aware view (standby when the market is closed,
  // red "2FA required" at any hour, last probe, launcher state)
  const gateway = gatewayView(clock.now(), connected);
  let display = connected ? 'Connected' : (reconnecting ? 'Reconnecting' : 'Disconnected');
  if (gateway) {
    display = gateway.display;
    if (gateway.status) {
      overallStatus = !connected || gateway.status === STATUS.RED ? gateway.status : overallStatus;
    }
  }

  let clockDrift = state.clockDrift !== undefined ? state.clockDrift : null;
  try {
    const drift = require('../broker/clock-drift').getStatus();
    if (drift.lastDriftMs !== null) clockDrift = drift.lastDriftMs;
  } catch (e) { /* not loaded */ }

  return {
    organ: 'ibkr',
    status: overallStatus,
    display,
    gateway,
    connected,
    latencyMs: latency,
    latencyStatus,
    disconnectsToday: disconnects,
    disconnectStatus,
    account: state.account !== undefined ? state.account : null,
    marketDataType: state.marketDataType !== undefined ? state.marketDataType : null,
    farms: state.farms || [],
    clockDrift,
    reconnecting: state.reconnecting || false,
    updatedAt: state.updatedAt !== undefined ? state.updatedAt : null
  };
}

/**
 * H4.9: what the Gateway state means right now (IBKR_CONNECT_PLAN phase 5).
 *
 *   connected                               green  "Connected"
 *   last probe: 2FA / login needed          red    "2FA required" (any hour,
 *                                                  outside restart windows)
 *   restart window, not connected           green  "Scheduled restart" (amber in market hours)
 *   regular hours / pre-market, not conn.   red    "Disconnected"
 *   pre-open ramp, not connected            amber
 *   market closed, probe healthy            green  "Standby, Gateway healthy"
 *   market closed, probe unreachable        amber  "Standby, Gateway unreachable"
 *
 * Reads only in-memory state (state store, Bell, restart window). Returns
 * null when H4 is off or the Bell has no session provider yet (then the
 * plain connected/disconnected status stands).
 *
 * @returns {object|null} { status, display, marketPhase, lastProbe, launcher, restartWindow }
 */
function gatewayView(now, connected) {
  let hookup;
  try {
    hookup = require('../core/hookup');
  } catch (e) {
    return null;
  }
  if (!hookup.isEnabled('h4') || !hookup.isEnabled('h4_health')) return null;
  let bell;
  try {
    bell = require('../scheduler/bell');
  } catch (e) {
    return null;
  }
  if (!bell.hasProvider()) return null;

  const { marketPhase, PHASE } = require('../notifications/alert-policy');
  const phase = marketPhase(now, bell);
  const gatewayState = stateStore.getAll(NAMESPACES.GATEWAY) || {};
  const probes = gatewayState.probes || {};
  const latest = Object.values(probes).sort((a, b) => b.probed_at - a.probed_at)[0] || null;
  const lastProbe = latest ? {
    outcome: latest.outcome,
    at: latest.probed_at,
    minutesAgo: Math.max(0, Math.round((now - latest.probed_at) / 60000)),
    detail: latest.detail
  } : null;
  const launcher = gatewayState.launcher ? { state: gatewayState.launcher.state, detail: gatewayState.launcher.detail } : null;
  let restartWindow = null;
  try {
    const w = require('../broker/restart-window').getWindowStatus(now);
    if (w.inWindow) restartWindow = { type: w.type, endsAt: w.windowEnd, message: w.message };
  } catch (e) { /* ignore */ }

  const probeText = lastProbe ? `last probe ${lastProbe.minutesAgo} min ago, ${lastProbe.outcome}` : 'not probed yet';
  const marketOpen = phase === PHASE.REGULAR || phase === PHASE.PREMARKET;
  const view = { marketPhase: phase, lastProbe, launcher, restartWindow };

  if (lastProbe && lastProbe.outcome === 'unauthenticated' && !restartWindow) {
    return { ...view, status: STATUS.RED, display: `2FA required: ${lastProbe.detail || 'Gateway needs a login'}` };
  }
  if (connected) {
    return { ...view, status: null, display: 'Connected' };
  }
  if (restartWindow) {
    return { ...view, status: marketOpen ? STATUS.AMBER : STATUS.GREEN, display: `Scheduled restart (${restartWindow.message}), ${probeText}` };
  }
  if (marketOpen) {
    return { ...view, status: STATUS.RED, display: `Disconnected (market ${phase}), ${probeText}` };
  }
  if (phase === PHASE.RAMP) {
    return { ...view, status: STATUS.AMBER, display: `Disconnected, market opens within the hour, ${probeText}` };
  }
  if (lastProbe && lastProbe.outcome === 'healthy') {
    return { ...view, status: STATUS.GREEN, display: `Standby (market ${phase.replace('_', ' ')}), Gateway healthy, ${probeText}` };
  }
  return {
    ...view,
    status: STATUS.AMBER,
    display: `Standby (market ${phase.replace('_', ' ')}), Gateway ${lastProbe ? (lastProbe.outcome === 'timeout' ? 'not answering (dialog?)' : 'unreachable') : 'not probed yet'}, ${probeText}`
  };
}

/**
 * Get scheduler health.
 *
 * @returns {Object} Scheduler health status
 */
function getSchedulerHealth() {
  const state = stateStore.getAll(NAMESPACES.SCHEDULER) || {};

  const drift = state.driftMs || 0;
  const skipped = state.skippedTicks || 0;

  const driftStatus = computeStatus(
    drift,
    thresholds.scheduler_drift_amber_ms,
    thresholds.scheduler_drift_red_ms
  );

  const skippedStatus = computeStatus(
    skipped,
    thresholds.scheduler_skipped_amber,
    thresholds.scheduler_skipped_red
  );

  const overallStatus =
    [driftStatus, skippedStatus].includes(STATUS.RED) ? STATUS.RED :
    [driftStatus, skippedStatus].includes(STATUS.AMBER) ? STATUS.AMBER :
    STATUS.GREEN;

  return {
    organ: 'scheduler',
    status: overallStatus,
    running: state.running || false,
    driftMs: drift,
    driftStatus,
    skippedTicks: skipped,
    skippedStatus,
    lastTickAt: state.lastTickAt || null,
    nextTickAt: state.nextTickAt || null,
    marketPhase: state.marketPhase || 'unknown',
    updatedAt: state.updatedAt || null
  };
}

/**
 * Get pipeline health.
 *
 * @returns {Object} Pipeline health status
 */
function getPipelineHealth() {
  const state = stateStore.getAll(NAMESPACES.PIPELINE) || {};

  const duration = state.avgDurationMs || 0;
  const errors = state.errorsLast5Min || 0;

  const durationStatus = computeStatus(
    duration,
    thresholds.pipeline_duration_amber_ms,
    thresholds.pipeline_duration_red_ms
  );

  const errorStatus = computeStatus(
    errors,
    thresholds.pipeline_errors_amber,
    thresholds.pipeline_errors_red
  );

  const overallStatus =
    [durationStatus, errorStatus].includes(STATUS.RED) ? STATUS.RED :
    [durationStatus, errorStatus].includes(STATUS.AMBER) ? STATUS.AMBER :
    STATUS.GREEN;

  // Control Strategy metrics (3.2 - compact row in Pipeline panel)
  const controlStrategy = getControlStrategyMetrics();

  return {
    organ: 'pipeline',
    status: overallStatus,
    avgDurationMs: duration,
    durationStatus,
    errorsLast5Min: errors,
    errorStatus,
    evaluationsLast5Min: state.evaluationsLast5Min || 0,
    signalsLast5Min: state.signalsLast5Min || 0,
    circuitBreakers: state.circuitBreakers || {},
    controlStrategy,
    updatedAt: state.updatedAt || null
  };
}

/**
 * Get Control Strategy metrics for Health Dashboard.
 * Phase 3.2 - Compact row in Pipeline panel.
 *
 * @returns {Object|null} Control Strategy metrics or null if not available
 */
function getControlStrategyMetrics() {
  // Try to get metrics from control_cycles table
  let db;
  try {
    db = require('../core/db');
  } catch (e) {
    return null;
  }

  try {
    const database = db.getDb();
    if (!database) return null;

    // Get session metrics (last 8 hours)
    const sessionStart = clock.now() - (8 * 60 * 60 * 1000);

    const stats = database.prepare(`
      SELECT
        COUNT(*) as completed,
        SUM(CASE WHEN outcome = 'completed' AND checks_failed = '[]' THEN 1 ELSE 0 END) as passed,
        SUM(CASE WHEN outcome IN ('failed', 'entry_failed', 'timeout', 'interrupted') THEN 1 ELSE 0 END) as failed
      FROM control_cycles
      WHERE created_at > ?
    `).get(sessionStart);

    // Get last cycle
    const lastCycle = database.prepare(`
      SELECT cycle_number, outcome, direction
      FROM control_cycles
      ORDER BY cycle_number DESC
      LIMIT 1
    `).get();

    // Get current phase from strategy state
    let currentPhase = 'IDLE';
    try {
      const stateRow = database.prepare(`
        SELECT state FROM strategy_state
        WHERE instance_id LIKE '%control%' OR instance_id LIKE '%harness%'
        ORDER BY updated_at DESC
        LIMIT 1
      `).get();
      if (stateRow && stateRow.state) {
        const parsed = JSON.parse(stateRow.state);
        currentPhase = parsed.phase || 'IDLE';
      }
    } catch (e) {
      // strategy_state table may not exist or have different schema
    }

    return {
      cyclesCompleted: stats?.completed || 0,
      cyclesPassed: stats?.passed || 0,
      cyclesFailed: stats?.failed || 0,
      lastOutcome: lastCycle?.outcome || null,
      lastCycleNumber: lastCycle?.cycle_number || null,
      currentPhase
    };
  } catch (e) {
    // control_cycles table may not exist
    return null;
  }
}

/**
 * Get database health.
 *
 * @returns {Object} Database health status
 */
function getDatabaseHealth() {
  const state = stateStore.getAll('database') || {};

  const queryTime = state.avgQueryMs || 0;
  const diskUsage = state.diskUsageMb || 0;

  const queryStatus = computeStatus(
    queryTime,
    thresholds.db_query_amber_ms,
    thresholds.db_query_red_ms
  );

  const diskStatus = computeStatus(
    diskUsage,
    thresholds.db_disk_amber_mb,
    thresholds.db_disk_red_mb
  );

  const overallStatus =
    [queryStatus, diskStatus].includes(STATUS.RED) ? STATUS.RED :
    [queryStatus, diskStatus].includes(STATUS.AMBER) ? STATUS.AMBER :
    STATUS.GREEN;

  return {
    organ: 'database',
    status: overallStatus,
    avgQueryMs: queryTime,
    queryStatus,
    diskUsageMb: diskUsage,
    diskStatus,
    walMode: state.walMode || false,
    updatedAt: state.updatedAt || null
  };
}

/**
 * Get Telegram health.
 *
 * @returns {Object} Telegram health status
 */
function getTelegramHealth() {
  const state = stateStore.getAll('telegram') || {};

  const failures = state.failuresLast5Min || 0;
  const queueSize = state.queueSize || 0;

  const failureStatus = computeStatus(
    failures,
    thresholds.telegram_failures_amber,
    thresholds.telegram_failures_red
  );

  const queueStatus = computeStatus(
    queueSize,
    thresholds.telegram_queue_amber,
    thresholds.telegram_queue_red
  );

  const overallStatus =
    [failureStatus, queueStatus].includes(STATUS.RED) ? STATUS.RED :
    [failureStatus, queueStatus].includes(STATUS.AMBER) ? STATUS.AMBER :
    STATUS.GREEN;

  return {
    organ: 'telegram',
    status: overallStatus,
    connected: state.connected || false,
    failuresLast5Min: failures,
    failureStatus,
    queueSize,
    queueStatus,
    messagesSentToday: state.messagesSentToday || 0,
    updatedAt: state.updatedAt || null
  };
}

/**
 * Get Healthchecks.io health.
 *
 * @returns {Object} Healthchecks health status
 */
function getHealthchecksHealth() {
  const state = stateStore.getAll('healthchecks') || {};

  const missed = state.missedChecks || 0;

  const status = computeStatus(
    missed,
    thresholds.healthchecks_missed_amber,
    thresholds.healthchecks_missed_red
  );

  return {
    organ: 'healthchecks',
    status,
    configured: state.configured || false,
    missedChecks: missed,
    lastPingAt: state.lastPingAt || null,
    updatedAt: state.updatedAt || null
  };
}

/**
 * Get autonomy metrics.
 *
 * @returns {Object} Autonomy status
 */
function getAutonomyHealth() {
  const state = stateStore.getAll(NAMESPACES.AUTONOMY) || {};

  const daysSinceIntervention = state.daysSinceIntervention || 0;

  return {
    organ: 'autonomy',
    status: STATUS.GREEN, // Autonomy is informational, not health-critical
    daysSinceIntervention,
    lastInterventionAt: state.lastInterventionAt || null,
    tradeCount: state.tradeCount || 0,
    errorCount: state.errorCount || 0,
    uptimeSeconds: state.uptimeSeconds || 0,
    updatedAt: state.updatedAt || null
  };
}

/**
 * Get event loop health.
 *
 * @returns {Object} Event loop status
 */
function getEventLoopHealth() {
  const state = stateStore.getAll('eventloop') || {};

  const lag = state.lagMs || 0;

  const status = computeStatus(
    lag,
    thresholds.event_loop_lag_amber_ms,
    thresholds.event_loop_lag_red_ms
  );

  return {
    organ: 'eventloop',
    status,
    lagMs: lag,
    updatedAt: state.updatedAt || null
  };
}

/**
 * Disk space where the database and logs live (Hookup H1.8, published by
 * src/core/process-health.js).
 */
function getDiskHealth() {
  const state = stateStore.getAll('disk') || {};
  const map = { ok: STATUS.GREEN, warning: STATUS.AMBER, critical: STATUS.RED, emergency: STATUS.RED, error: STATUS.AMBER };
  return {
    organ: 'disk',
    status: state.status ? (map[state.status] || STATUS.UNKNOWN) : STATUS.UNKNOWN,
    paths: state.paths || [],
    updatedAt: state.updatedAt || null
  };
}

/**
 * Get all health statuses.
 *
 * @returns {Object} Complete health report
 */
function getAllHealth() {
  const now = clock.now();

  const organs = {
    ibkr: getIbkrHealth(),
    scheduler: getSchedulerHealth(),
    pipeline: getPipelineHealth(),
    database: getDatabaseHealth(),
    telegram: getTelegramHealth(),
    healthchecks: getHealthchecksHealth(),
    autonomy: getAutonomyHealth(),
    eventloop: getEventLoopHealth()
  };
  // Disk organ only once the disk monitor has reported (H1.8 switched on)
  if (stateStore.get('disk', 'status')) organs.disk = getDiskHealth();

  // Compute overall status
  const statuses = Object.values(organs).map(o => o.status);
  const overall = statuses.includes(STATUS.RED) ? STATUS.RED :
    statuses.includes(STATUS.AMBER) ? STATUS.AMBER :
    statuses.includes(STATUS.UNKNOWN) ? STATUS.UNKNOWN :
    STATUS.GREEN;

  // Get active issues (non-green organs)
  const activeIssues = Object.entries(organs)
    .filter(([_, o]) => o.status !== STATUS.GREEN)
    .map(([name, o]) => ({ organ: name, status: o.status }));

  // System info
  const commitId = process.env.GIT_COMMIT || 'unknown';
  const nodeVersion = process.version;
  const acceptingWork = stateStore.get(NAMESPACES.HEALTH, 'acceptingWork') || false;
  const mode = stateStore.get(NAMESPACES.HEALTH, 'tradingMode') || 'unknown';

  return {
    overall,
    organs,
    activeIssues,
    acceptingWork,
    mode,
    commitId,
    nodeVersion,
    timestamp: now
  };
}

/**
 * Check if data is stale.
 *
 * @param {number} updatedAt - Last update timestamp
 * @returns {Object} Staleness info
 */
function checkStaleness(updatedAt) {
  if (!updatedAt) {
    return { stale: true, age: null, status: STATUS.UNKNOWN };
  }

  const now = clock.now();
  const ageSeconds = (now - updatedAt) / 1000;

  const status = computeStatus(
    ageSeconds,
    thresholds.stale_data_amber_s,
    thresholds.stale_data_red_s
  );

  return {
    stale: status !== STATUS.GREEN,
    ageSeconds,
    status
  };
}

/**
 * Get connection latency history for chart.
 *
 * @param {number} limit - Number of data points
 * @returns {Array} Latency history
 */
function getLatencyHistory(limit = 100) {
  const history = stateStore.get(NAMESPACES.IBKR, 'latencyHistory') || [];
  return history.slice(-limit);
}

/**
 * Record a latency measurement.
 *
 * @param {number} latencyMs - Latency in milliseconds
 */
function recordLatency(latencyMs) {
  const history = stateStore.get(NAMESPACES.IBKR, 'latencyHistory') || [];
  history.push({
    timestamp: clock.now(),
    latencyMs
  });

  // Keep last 1000 measurements
  if (history.length > 1000) {
    history.shift();
  }

  stateStore.set(NAMESPACES.IBKR, 'latencyHistory', history);
  stateStore.set(NAMESPACES.IBKR, 'latencyMs', latencyMs);
  stateStore.set(NAMESPACES.IBKR, 'updatedAt', clock.now());
}

/**
 * Reset module state (for testing).
 */
function reset() {
  thresholds = { ...DEFAULT_THRESHOLDS };
  stateStore.clear(NAMESPACES.HEALTH);
}

module.exports = {
  getDiskHealth,
  gatewayView,
  // Constants
  STATUS,
  DEFAULT_THRESHOLDS,

  // Configuration
  configure,
  getThresholds,
  loadFromConfig,

  // Health checks
  getIbkrHealth,
  getSchedulerHealth,
  getPipelineHealth,
  getDatabaseHealth,
  getTelegramHealth,
  getHealthchecksHealth,
  getAutonomyHealth,
  getEventLoopHealth,
  getAllHealth,

  // Utilities
  computeStatus,
  checkStaleness,
  getLatencyHistory,
  recordLatency,

  // Testing
  reset
};
