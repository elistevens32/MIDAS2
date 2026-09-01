'use strict';

/**
 * Event Loop Monitor module - Phase 1
 *
 * Continuous event loop delay measurement.
 * Warns and alerts at configured thresholds.
 *
 * Exit criteria:
 * - Event loop delay is measured continuously and recorded to system_health
 * - Sustained delay beyond warning threshold alerts
 * - Beyond hard threshold raises an alert and records the event
 * - Measurement itself does not meaningfully contribute to load
 */

const db = require('./db');
const clock = require('./clock');
const resourceRegistry = require('./resource-registry');

let isRunning = false;
let config = {
  warnThresholdMs: 100,
  alertThresholdMs: 500,
  measurementIntervalMs: 1000
};
let lastCheck = null;
let consecutiveWarnings = 0;
let consecutiveAlerts = 0;
let alertCallback = null;

/**
 * Initialize the event loop monitor.
 *
 * @param {Object} [options] - Configuration options
 * @param {number} [options.warnThresholdMs=100] - Warning threshold in ms
 * @param {number} [options.alertThresholdMs=500] - Alert threshold in ms
 * @param {number} [options.measurementIntervalMs=1000] - Measurement interval in ms
 * @param {Function} [options.onAlert] - Callback for alerts
 */
function init(options = {}) {
  config = {
    warnThresholdMs: options.warnThresholdMs || 100,
    alertThresholdMs: options.alertThresholdMs || 500,
    measurementIntervalMs: options.measurementIntervalMs || 1000
  };
  alertCallback = options.onAlert || null;
}

/**
 * Start monitoring the event loop.
 */
function start() {
  if (isRunning) {
    return;
  }

  isRunning = true;
  lastCheck = clock.monotonicMs();

  // Use resource registry for the interval
  resourceRegistry.registerInterval(
    'event-loop-monitor',
    measureDelay,
    config.measurementIntervalMs
  );
}

/**
 * Stop monitoring the event loop.
 */
function stop() {
  if (!isRunning) {
    return;
  }

  isRunning = false;
  resourceRegistry.clearInterval('event-loop-monitor');
  lastCheck = null;
}

/**
 * Measure the current event loop delay.
 * Called on each measurement interval.
 */
function measureDelay() {
  const now = clock.monotonicMs();
  const expectedInterval = config.measurementIntervalMs;
  const actualInterval = now - lastCheck;
  const delay = Math.max(0, actualInterval - expectedInterval);

  lastCheck = now;

  // Record to system_health
  recordMetric('event_loop_delay_ms', delay);

  // Check thresholds
  if (delay >= config.alertThresholdMs) {
    consecutiveAlerts++;
    consecutiveWarnings++;
    handleAlert(delay);
  } else if (delay >= config.warnThresholdMs) {
    consecutiveWarnings++;
    consecutiveAlerts = 0;
    handleWarning(delay);
  } else {
    consecutiveWarnings = 0;
    consecutiveAlerts = 0;
  }

  return delay;
}

/**
 * Handle a warning-level delay.
 *
 * @param {number} delay - Measured delay in ms
 */
function handleWarning(delay) {
  // Log warning (will be connected to logger in production)
  if (process.env.NODE_ENV !== 'test') {
    console.warn(`[EVENT_LOOP] Warning: ${delay}ms delay (threshold: ${config.warnThresholdMs}ms)`);
  }
}

/**
 * Handle an alert-level delay.
 *
 * @param {number} delay - Measured delay in ms
 */
function handleAlert(delay) {
  // Record event
  try {
    db.run(
      'INSERT INTO events (type, source, detail, created_at) VALUES (?, ?, ?, ?)',
      [
        'event_loop_delay_alert',
        'event-loop-monitor',
        JSON.stringify({
          delayMs: delay,
          thresholdMs: config.alertThresholdMs,
          consecutiveAlerts
        }),
        clock.now()
      ]
    );
  } catch (err) {
    // DB might not be available during testing
  }

  // Log alert
  if (process.env.NODE_ENV !== 'test') {
    console.error(`[EVENT_LOOP] ALERT: ${delay}ms delay (threshold: ${config.alertThresholdMs}ms)`);
  }

  // Call alert callback if provided
  if (alertCallback) {
    alertCallback({
      type: 'event_loop_delay',
      delayMs: delay,
      thresholdMs: config.alertThresholdMs,
      consecutiveAlerts
    });
  }
}

/**
 * Record a metric to system_health.
 *
 * @param {string} metric - Metric name
 * @param {number} value - Metric value
 */
function recordMetric(metric, value) {
  try {
    db.run(
      'INSERT INTO system_health (metric, value, created_at) VALUES (?, ?, ?)',
      [metric, value, clock.now()]
    );
  } catch (err) {
    // DB might not be available during testing
  }
}

/**
 * Get current status.
 *
 * @returns {Object} Monitor status
 */
function getStatus() {
  return {
    isRunning,
    config: { ...config },
    consecutiveWarnings,
    consecutiveAlerts
  };
}

/**
 * Get recent delay measurements.
 *
 * @param {number} [limit=100] - Maximum records to return
 * @returns {Array} Recent measurements
 */
function getRecentMeasurements(limit = 100) {
  try {
    const rows = db.query(
      `SELECT value, created_at FROM system_health
       WHERE metric = 'event_loop_delay_ms'
       ORDER BY created_at DESC LIMIT ?`,
      [limit]
    );
    return rows.map(row => ({
      delayMs: row.value,
      timestamp: row.created_at
    }));
  } catch (err) {
    return [];
  }
}

/**
 * Get statistics over a time range.
 *
 * @param {number} [since] - Start timestamp (default: last hour)
 * @returns {Object} Statistics
 */
function getStats(since) {
  const sinceTime = since || (clock.now() - 3600000); // Last hour

  try {
    const row = db.queryOne(
      `SELECT
        COUNT(*) as count,
        AVG(value) as avg,
        MIN(value) as min,
        MAX(value) as max
       FROM system_health
       WHERE metric = 'event_loop_delay_ms' AND created_at >= ?`,
      [sinceTime]
    );

    if (!row || row.count === 0) {
      return { count: 0, avg: 0, min: 0, max: 0 };
    }

    return {
      count: row.count,
      avg: Math.round(row.avg * 100) / 100,
      min: row.min,
      max: row.max
    };
  } catch (err) {
    return { count: 0, avg: 0, min: 0, max: 0 };
  }
}

/**
 * Inject a deliberate delay for testing.
 * This blocks the event loop synchronously.
 *
 * @param {number} ms - Milliseconds to block
 */
function injectDelay(ms) {
  const end = clock.now() + ms;
  while (clock.now() < end) {
    // Busy wait - intentionally blocking
  }
}

/**
 * Reset the monitor state (for testing).
 */
function reset() {
  stop();
  consecutiveWarnings = 0;
  consecutiveAlerts = 0;
  alertCallback = null;
}

module.exports = {
  init,
  start,
  stop,
  measureDelay,
  getStatus,
  getRecentMeasurements,
  getStats,
  injectDelay,
  reset
};
