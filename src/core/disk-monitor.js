'use strict';

/**
 * Disk Space Monitor - Phase 3B
 *
 * Monitors disk space and raises alerts/causes when space is low.
 * Critical safety component to prevent database corruption from disk-full.
 *
 * Thresholds:
 * - Warning: 10% free (alert, no action)
 * - Critical: 5% free (raise mode cause, prevent new writes)
 * - Emergency: 2% free (initiate graceful shutdown)
 *
 * Monitored paths:
 * - Database path (/opt/midas/data)
 * - Log path (/opt/midas/logs)
 * - Replica path (/var/backups/midas/replica)
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const resourceRegistry = require('./resource-registry');

// Thresholds (percentage free)
const THRESHOLD_WARNING = 10;
const THRESHOLD_CRITICAL = 5;
const THRESHOLD_EMERGENCY = 2;

// Check interval (ms)
const CHECK_INTERVAL_MS = 60000; // 1 minute

let checkInterval = null;
let lastStatus = {};
let config = {
  paths: [],
  onWarning: null,
  onCritical: null,
  onEmergency: null,
  onRecovery: null
};

/**
 * Get disk space info for a path
 * @param {string} targetPath - Path to check
 * @returns {{ total: number, free: number, used: number, percentFree: number, mountPoint: string }}
 */
function getDiskSpace(targetPath) {
  try {
    // Use df command for cross-platform compatibility
    const output = execSync(`df -P "${targetPath}" 2>/dev/null | tail -1`, {
      encoding: 'utf8',
      timeout: 5000
    });

    const parts = output.trim().split(/\s+/);
    if (parts.length < 6) {
      throw new Error('Unexpected df output format');
    }

    // df -P output: Filesystem 1024-blocks Used Available Capacity Mounted
    const total = parseInt(parts[1], 10) * 1024; // Convert to bytes
    const used = parseInt(parts[2], 10) * 1024;
    const free = parseInt(parts[3], 10) * 1024;
    const mountPoint = parts[5];

    const percentFree = total > 0 ? (free / total) * 100 : 0;

    return {
      path: targetPath,
      mountPoint,
      total,
      free,
      used,
      percentFree: Math.round(percentFree * 100) / 100
    };
  } catch (err) {
    return {
      path: targetPath,
      mountPoint: 'unknown',
      total: 0,
      free: 0,
      used: 0,
      percentFree: 0,
      error: err.message
    };
  }
}

/**
 * Check all configured paths
 * @returns {Array<{ path: string, status: string, percentFree: number, ... }>}
 */
function checkAllPaths() {
  const results = [];

  for (const targetPath of config.paths) {
    const info = getDiskSpace(targetPath);
    let status = 'ok';

    if (info.error) {
      status = 'error';
    } else if (info.percentFree <= THRESHOLD_EMERGENCY) {
      status = 'emergency';
    } else if (info.percentFree <= THRESHOLD_CRITICAL) {
      status = 'critical';
    } else if (info.percentFree <= THRESHOLD_WARNING) {
      status = 'warning';
    }

    results.push({ ...info, status });
  }

  return results;
}

/**
 * Process disk check results and trigger callbacks
 * @param {Array} results - Results from checkAllPaths
 */
function processResults(results) {
  for (const result of results) {
    const previousStatus = lastStatus[result.path] || 'ok';
    const currentStatus = result.status;

    // Status changed
    if (currentStatus !== previousStatus) {
      // Recovery
      if (previousStatus !== 'ok' && currentStatus === 'ok') {
        if (config.onRecovery) {
          config.onRecovery(result);
        }
      }

      // Degradation
      if (currentStatus === 'warning' && config.onWarning) {
        config.onWarning(result);
      } else if (currentStatus === 'critical' && config.onCritical) {
        config.onCritical(result);
      } else if (currentStatus === 'emergency' && config.onEmergency) {
        config.onEmergency(result);
      }
    }

    lastStatus[result.path] = currentStatus;
  }
}

/**
 * Get the worst status from all paths
 * @returns {string} - 'ok', 'warning', 'critical', 'emergency', or 'error'
 */
function getWorstStatus() {
  const results = checkAllPaths();
  const statuses = results.map(r => r.status);

  if (statuses.includes('emergency')) return 'emergency';
  if (statuses.includes('critical')) return 'critical';
  if (statuses.includes('error')) return 'error';
  if (statuses.includes('warning')) return 'warning';
  return 'ok';
}

/**
 * Initialize the disk monitor
 * @param {Object} options - Configuration options
 * @param {string[]} options.paths - Paths to monitor
 * @param {Function} [options.onWarning] - Called when a path reaches warning threshold
 * @param {Function} [options.onCritical] - Called when a path reaches critical threshold
 * @param {Function} [options.onEmergency] - Called when a path reaches emergency threshold
 * @param {Function} [options.onRecovery] - Called when a path recovers from a threshold
 * @param {number} [options.intervalMs] - Check interval in milliseconds
 */
function init(options = {}) {
  config = {
    paths: options.paths || [
      '/opt/midas/data',
      '/opt/midas/logs',
      '/var/backups/midas/replica'
    ],
    onWarning: options.onWarning || null,
    onCritical: options.onCritical || null,
    onEmergency: options.onEmergency || null,
    onRecovery: options.onRecovery || null
  };

  const intervalMs = options.intervalMs || CHECK_INTERVAL_MS;

  // Initial check
  const results = checkAllPaths();
  for (const result of results) {
    lastStatus[result.path] = result.status;
  }

  // Start periodic checks
  if (checkInterval) {
    resourceRegistry.clearInterval(checkInterval);
  }
  checkInterval = resourceRegistry.registerInterval('disk-monitor-check', () => {
    const results = checkAllPaths();
    processResults(results);
  }, intervalMs);

  return results;
}

/**
 * Stop the disk monitor
 */
function stop() {
  if (checkInterval) {
    resourceRegistry.clearInterval(checkInterval);
    checkInterval = null;
  }
  lastStatus = {};
}

/**
 * Check if disk space is safe for writes
 * @returns {boolean}
 */
function isSafeForWrites() {
  const status = getWorstStatus();
  return status === 'ok' || status === 'warning';
}

/**
 * Get current disk status for health endpoint
 * @returns {Object}
 */
function getStatus() {
  const results = checkAllPaths();
  return {
    status: getWorstStatus(),
    paths: results,
    thresholds: {
      warning: THRESHOLD_WARNING,
      critical: THRESHOLD_CRITICAL,
      emergency: THRESHOLD_EMERGENCY
    }
  };
}

module.exports = {
  init,
  stop,
  getDiskSpace,
  checkAllPaths,
  getWorstStatus,
  isSafeForWrites,
  getStatus,
  THRESHOLD_WARNING,
  THRESHOLD_CRITICAL,
  THRESHOLD_EMERGENCY
};
