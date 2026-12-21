'use strict';

/**
 * Health Data Collector - Phase 0
 *
 * Bridges existing components to the stateStore so the Health Dashboard
 * can display real data. This is the MISSING PIECE that Phase 15 built
 * the aggregator for but never connected.
 *
 * Collects from:
 * - Event loop monitor (lagMs)
 * - Scheduler (running, ticks, drift)
 * - Database (WAL mode, disk usage)
 * - Process (uptime, memory)
 * - Trading mode
 */

const { stateStore, NAMESPACES } = require('../core/state-store');
const clock = require('../core/clock');
const db = require('../core/db');
const fs = require('fs');
const path = require('path');
const resourceRegistry = require('../core/resource-registry');
const adapterRegistry = require('../broker/adapter-registry');

let collectionInterval = null;
let startTime = null;
let scheduler = null;
let eventLoopMonitor = null;

/**
 * Initialize the health collector.
 *
 * @param {Object} options - Configuration
 * @param {Object} [options.scheduler] - Scheduler instance
 * @param {Object} [options.eventLoopMonitor] - Event loop monitor instance
 * @param {number} [options.intervalMs=1000] - Collection interval
 */
function init(options = {}) {
  scheduler = options.scheduler || null;
  eventLoopMonitor = options.eventLoopMonitor || null;
  startTime = clock.now();

  // Set initial state
  stateStore.set(NAMESPACES.HEALTH, 'acceptingWork', false);
  stateStore.set(NAMESPACES.HEALTH, 'tradingMode', 'unknown');
}

/**
 * Start collecting health data.
 *
 * @param {number} [intervalMs=1000] - Collection interval
 */
function start(intervalMs = 1000) {
  if (collectionInterval) {
    return;
  }

  startTime = clock.now();

  // Collect immediately
  collect();

  // Then collect periodically
  collectionInterval = resourceRegistry.registerInterval('health-collector', collect, intervalMs);
}

/**
 * Stop collecting health data.
 */
function stop() {
  if (collectionInterval) {
    resourceRegistry.clearInterval(collectionInterval);
    collectionInterval = null;
  }
}

/**
 * Collect all health data and push to stateStore.
 */
function collect() {
  const now = clock.now();

  collectEventLoop(now);
  collectScheduler(now);
  collectDatabase(now);
  collectProcess(now);
  collectTradingMode(now);
  collectIbkrFromRegistry(now);
  collectIbkrDefaults(now);
  collectTelegramDefaults(now);
  collectHealthchecksDefaults(now);
  collectPipelineDefaults(now);
}

// Stale threshold: reset IBKR state if not updated in 5 minutes
const IBKR_STALE_THRESHOLD_MS = 5 * 60 * 1000;

/**
 * Set IBKR defaults if not already set by an adapter, or if state is stale.
 * Staleness indicates the connection supervisor has stopped updating,
 * which means we should reset to "not connected" rather than show stale
 * "reconnecting" state indefinitely.
 */
function collectIbkrDefaults(now) {
  const current = stateStore.getAll(NAMESPACES.IBKR);
  const isStale = current && current.updatedAt && (now - current.updatedAt > IBKR_STALE_THRESHOLD_MS);

  if (!current || !current.updatedAt || isStale) {
    // No adapter has updated IBKR state, or state is stale - set defaults
    if (isStale) {
      console.log('[HealthCollector] IBKR state stale, resetting to disconnected');
    }
    stateStore.update(NAMESPACES.IBKR, {
      connected: false,
      latencyMs: 0,
      account: 'Not Connected',
      marketDataType: 'N/A',
      farms: [],
      clockDrift: 0,  // Will display as "0ms"
      reconnecting: false,
      disconnectsToday: 0,
      updatedAt: now
    });
  }
}

/**
 * Poll adapter-registry for IBKR connection status.
 * Updates state store with actual connection data from supervisors.
 */
function collectIbkrFromRegistry(now) {
  try {
    const status = adapterRegistry.getRegistryStatus();

    if (!status.initialized || status.supervisors.length === 0) {
      return; // Let collectIbkrDefaults handle the "not connected" state
    }

    // Find the first connected supervisor (or any supervisor for status)
    const connectedSupervisor = status.supervisors.find(s => s.connected);
    const anySupervisor = connectedSupervisor || status.supervisors[0];

    if (anySupervisor) {
      stateStore.update(NAMESPACES.IBKR, {
        connected: anySupervisor.connected,
        account: anySupervisor.accountId,
        reconnecting: anySupervisor.reconnecting || false,
        disconnectsToday: anySupervisor.disconnectsToday || 0,
        latencyMs: 0,  // Not tracked by supervisor currently
        marketDataType: 'N/A',
        farms: [],
        clockDrift: 0,
        updatedAt: now
      });
    }
  } catch (err) {
    // Adapter registry may not be initialized yet - ignore silently
  }
}

/**
 * Set Telegram defaults if not already set.
 */
function collectTelegramDefaults(now) {
  const current = stateStore.getAll('telegram');
  if (!current || !current.updatedAt) {
    stateStore.update('telegram', {
      connected: false,
      failuresLast5Min: 0,
      queueSize: 0,
      messagesSentToday: 0,
      updatedAt: now
    });
  }
}

/**
 * Set Healthchecks defaults if not already set.
 */
function collectHealthchecksDefaults(now) {
  const current = stateStore.getAll('healthchecks');
  if (!current || !current.updatedAt) {
    stateStore.update('healthchecks', {
      configured: false,
      missedChecks: 0,
      lastPingAt: null,
      updatedAt: now
    });
  }
}

/**
 * Set Pipeline defaults if not already set.
 */
function collectPipelineDefaults(now) {
  const current = stateStore.getAll(NAMESPACES.PIPELINE);
  if (!current || !current.updatedAt) {
    stateStore.update(NAMESPACES.PIPELINE, {
      avgDurationMs: 0,
      errorsLast5Min: 0,
      evaluationsLast5Min: 0,
      signalsLast5Min: 0,
      circuitBreakers: {},
      updatedAt: now
    });
  }
}

/**
 * Collect event loop health.
 */
function collectEventLoop(now) {
  let lagMs = 0;

  if (eventLoopMonitor && typeof eventLoopMonitor.getStatus === 'function') {
    const status = eventLoopMonitor.getStatus();
    const recent = eventLoopMonitor.getRecentMeasurements
      ? eventLoopMonitor.getRecentMeasurements(1)
      : [];
    lagMs = recent.length > 0 ? recent[0].delayMs : 0;
  }

  stateStore.set('eventloop', 'lagMs', lagMs);
  stateStore.set('eventloop', 'updatedAt', now);
}

/**
 * Collect scheduler health.
 */
function collectScheduler(now) {
  let running = false;
  let driftMs = 0;
  let skippedTicks = 0;
  let lastTickAt = null;
  let marketPhase = 'unknown';

  if (scheduler) {
    if (typeof scheduler.isRunning === 'function') {
      running = scheduler.isRunning();
    }
    if (typeof scheduler.getStats === 'function') {
      const stats = scheduler.getStats();
      driftMs = stats.maxDriftMs || 0;
      skippedTicks = stats.overruns || 0;
    }
  }

  stateStore.update(NAMESPACES.SCHEDULER, {
    running,
    driftMs,
    skippedTicks,
    lastTickAt,
    nextTickAt: null,
    marketPhase,
    updatedAt: now
  });
}

/**
 * Collect database health.
 */
function collectDatabase(now) {
  let walMode = false;
  let diskUsageMb = 0;
  let avgQueryMs = 0;

  try {
    if (typeof db.isInitialized === 'function' && db.isInitialized()) {
      // Check WAL mode
      walMode = db.getJournalMode() === 'wal';

      // Get database file size (including WAL and SHM files)
      const dbPath = process.env.MIDAS_DB_PATH || './data/midas.db';
      let totalSize = 0;
      for (const suffix of ['', '-wal', '-shm']) {
        const filePath = dbPath + suffix;
        if (fs.existsSync(filePath)) {
          totalSize += fs.statSync(filePath).size;
        }
      }
      // Show KB if less than 1MB, otherwise MB
      diskUsageMb = totalSize < 1024 * 1024
        ? Math.round(totalSize / 1024 * 100) / 100 / 1024  // Still in MB but small
        : Math.round(totalSize / (1024 * 1024) * 100) / 100;

      // Estimate query time (simple timing)
      const start = clock.monotonicMs();
      db.query('SELECT 1');
      avgQueryMs = clock.monotonicMs() - start;
    }
  } catch (err) {
    // Database might not be available
  }

  stateStore.update('database', {
    walMode,
    diskUsageMb,
    avgQueryMs,
    updatedAt: now
  });
}

/**
 * Collect process health (autonomy metrics).
 */
function collectProcess(now) {
  const uptimeSeconds = Math.floor((now - startTime) / 1000);

  stateStore.update(NAMESPACES.AUTONOMY, {
    uptimeSeconds,
    daysSinceIntervention: 0,
    tradeCount: 0,
    errorCount: 0,
    updatedAt: now
  });
}

/**
 * Collect trading mode.
 */
function collectTradingMode(now) {
  // Check MIDAS_NO_TRADE environment variable
  const noTrade = process.env.MIDAS_NO_TRADE === 'true';
  const mode = noTrade ? 'no_trade' : 'normal';

  stateStore.set(NAMESPACES.HEALTH, 'tradingMode', mode);
  stateStore.set(NAMESPACES.HEALTH, 'acceptingWork', !noTrade);
}

/**
 * Update IBKR connection state.
 * Called by the IBKR adapter when connection state changes.
 *
 * @param {Object} state - Connection state
 */
function updateIbkrState(state) {
  const now = clock.now();

  stateStore.update(NAMESPACES.IBKR, {
    connected: state.connected || false,
    latencyMs: state.latencyMs || 0,
    account: state.account || null,
    marketDataType: state.marketDataType || null,
    farms: state.farms || [],
    clockDrift: state.clockDrift || null,
    reconnecting: state.reconnecting || false,
    disconnectsToday: state.disconnectsToday || 0,
    updatedAt: now
  });
}

/**
 * Update Telegram state.
 *
 * @param {Object} state - Telegram state
 */
function updateTelegramState(state) {
  const now = clock.now();

  stateStore.update('telegram', {
    connected: state.connected || false,
    failuresLast5Min: state.failures || 0,
    queueSize: state.queueSize || 0,
    messagesSentToday: state.messagesSentToday || 0,
    updatedAt: now
  });
}

/**
 * Update Healthchecks.io state.
 *
 * @param {Object} state - Healthchecks state
 */
function updateHealthchecksState(state) {
  const now = clock.now();

  stateStore.update('healthchecks', {
    configured: state.configured || false,
    missedChecks: state.missedChecks || 0,
    lastPingAt: state.lastPingAt || null,
    updatedAt: now
  });
}

/**
 * Update pipeline state.
 *
 * @param {Object} state - Pipeline state
 */
function updatePipelineState(state) {
  const now = clock.now();

  stateStore.update(NAMESPACES.PIPELINE, {
    avgDurationMs: state.avgDurationMs || 0,
    errorsLast5Min: state.errors || 0,
    evaluationsLast5Min: state.evaluations || 0,
    signalsLast5Min: state.signals || 0,
    circuitBreakers: state.circuitBreakers || {},
    updatedAt: now
  });
}

/**
 * Record an IBKR latency measurement.
 *
 * @param {number} latencyMs - Latency in milliseconds
 */
function recordLatency(latencyMs) {
  const healthAggregator = require('./health-aggregator');
  healthAggregator.recordLatency(latencyMs);
}

/**
 * Get collector status.
 *
 * @returns {Object} Collector status
 */
function getStatus() {
  return {
    running: collectionInterval !== null,
    startTime,
    hasScheduler: scheduler !== null,
    hasEventLoopMonitor: eventLoopMonitor !== null
  };
}

/**
 * Reset collector (for testing).
 */
function reset() {
  stop();
  scheduler = null;
  eventLoopMonitor = null;
  startTime = null;
}

module.exports = {
  init,
  start,
  stop,
  collect,
  updateIbkrState,
  updateTelegramState,
  updateHealthchecksState,
  updatePipelineState,
  recordLatency,
  getStatus,
  reset
};
