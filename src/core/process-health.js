'use strict';

/**
 * Process health (Hookup Plan V2, H1.8): event-loop delay and disk space.
 *
 *   event-loop-monitor: measures the event-loop delay every 5 s (writes
 *     system_health; rows older than 7 days are pruned hourly). The health
 *     page's event-loop organ reads it through the health collector.
 *   disk-monitor: free space where the database and the logs live, every
 *     minute. At or below the critical threshold (5%) raises
 *     disk_space_critical through the trading-mode policy (reduce_only,
 *     global); cleared again when space recovers. Shown on the health page
 *     (organ 'disk').
 *
 * Switch: hookup.h1_process_health.
 */

const path = require('path');
const db = require('./db');
const clock = require('./clock');
const hookup = require('./hookup');
const resourceRegistry = require('./resource-registry');
const eventLoopMonitor = require('./event-loop-monitor');
const diskMonitor = require('./disk-monitor');
const { stateStore } = require('./state-store');

const DISK_CAUSE = 'disk_space_critical';
const EVENT_LOOP_INTERVAL_MS = 5000;
const RETENTION_MS = 7 * 24 * 3600 * 1000;
let started = false;

function enabled() {
  return hookup.isEnabled('h1') && hookup.isEnabled('h1_process_health');
}

function defaultPaths() {
  const dbPath = process.env.MIDAS_DB_PATH || './data/midas.db';
  const logDir = process.env.LOG_DIR || './logs';
  return [...new Set([path.resolve(path.dirname(dbPath)), path.resolve(logDir)])];
}

function publishDisk() {
  try {
    const s = diskMonitor.getStatus();
    stateStore.set('disk', 'status', s.status);
    stateStore.set('disk', 'paths', s.paths.map(p => ({ path: p.path, percentFree: p.percentFree, status: p.status })));
    stateStore.set('disk', 'updatedAt', clock.now());
  } catch (err) {
    // health display is best effort
  }
}

function onDiskCritical(result) {
  console.error(`[DISK] ${result.path}: ${result.percentFree}% free (${result.status})`);
  require('../safety/trading-mode-policy').applyPolicy({
    detectorId: DISK_CAUSE,
    sourceModule: 'disk-monitor',
    detail: `${result.path}: ${result.percentFree}% free`,
    clearCondition: 'Free space above the critical threshold (cleared automatically)'
  });
  publishDisk();
}

function onDiskRecovered(result) {
  if (diskMonitor.isSafeForWrites()) {
    require('../triage/enforcer').clearModeCause(DISK_CAUSE, {
      clearedBy: 'system:disk-monitor',
      reason: `free space recovered (${result.path}: ${result.percentFree}%)`
    });
  }
  publishDisk();
}

function pruneMeasurements() {
  try {
    db.run("DELETE FROM system_health WHERE metric = 'event_loop_delay_ms' AND created_at < ?",
      [clock.now() - RETENTION_MS]);
  } catch (err) {
    // database not ready yet
  }
}

/**
 * Start both monitors. Returns the event-loop monitor for the health collector.
 * @param {Object} [options] - { paths, diskIntervalMs }
 */
function start(options = {}) {
  if (!enabled() || started) return { started: false, eventLoopMonitor: started ? eventLoopMonitor : null };
  started = true;

  eventLoopMonitor.init({ measurementIntervalMs: EVENT_LOOP_INTERVAL_MS });
  eventLoopMonitor.start();
  resourceRegistry.registerInterval('event-loop-prune', pruneMeasurements, 3600000);

  const results = diskMonitor.init({
    paths: options.paths || defaultPaths(),
    intervalMs: options.diskIntervalMs,
    onCritical: onDiskCritical,
    onEmergency: onDiskCritical,
    onRecovery: onDiskRecovered,
    onWarning: (r) => { console.warn(`[DISK] ${r.path}: ${r.percentFree}% free (warning)`); publishDisk(); }
  });
  // Already critical at startup: the monitor only reports changes
  for (const r of results) {
    if (r.status === 'critical' || r.status === 'emergency') onDiskCritical(r);
  }
  publishDisk();
  resourceRegistry.registerInterval('disk-health-publish', publishDisk, 60000);

  return { started: true, eventLoopMonitor };
}

function stop() {
  if (!started) return;
  eventLoopMonitor.stop();
  diskMonitor.stop();
  resourceRegistry.clearInterval('event-loop-prune');
  resourceRegistry.clearInterval('disk-health-publish');
  started = false;
}

module.exports = { start, stop, enabled, defaultPaths, onDiskCritical, onDiskRecovered, publishDisk, DISK_CAUSE };
