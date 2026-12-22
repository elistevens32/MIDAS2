'use strict';

/**
 * Hookup Plan V2, phase H4: alerts and connection visibility.
 *
 * Everything H4 connects is started from here, so the orchestrator has only
 * three call sites (start, attachSupervisors, stop) and the whole phase can be
 * switched off with `hookup.h4: false` in config/system.yaml (or
 * MIDAS_HOOKUP_H4=false for one run).
 *
 *   H4.1 notifications: outbox drains to Telegram (or to the log when
 *        Telegram is not configured)
 *   H4.2 alert policy: connection monitor feeds notifications/alert-policy
 *   H4.6 restart window: disconnects classified by broker/restart-window
 */

const hookup = require('../core/hookup');
const settingsLoader = require('../notifications/settings');

let started = false;
let settings = null;
const supervisors = new Map(); // accountId -> supervisor

function isEnabled() {
  return hookup.isEnabled('h4');
}

/**
 * Start H4 services that do not need a broker connection.
 *
 * @param {object} [options]
 * @param {object} [options.db] - better-sqlite3 handle (default core/db)
 * @param {object} [options.settings] - preloaded settings (tests)
 * @returns {boolean} whether H4 started
 */
function start(options = {}) {
  if (started) return true;
  if (!isEnabled()) {
    console.log('[H4] Alerts and connection visibility are off (hookup.h4=false)');
    return false;
  }

  settings = options.settings || settingsLoader.load();
  const db = options.db || require('../core/db').getDb();

  // H4.1: notifications on
  const notifications = require('../notifications');
  notifications.init({
    db,
    config: {
      telegram: settings.telegram,
      routing: settings.routing,
      dedup: settings.dedup,
      quietHours: settings.quietHours,
      outbox: settings.outbox,
      escalation: settings.escalation
    }
  });
  notifications.start();
  const summary = settingsLoader.describe(settings);
  console.log(`[H4] Notifications started: Telegram ${summary.telegram}; commands ${summary.commands}; Healthchecks.io ${summary.healthchecks}`);

  started = true;
  return true;
}

/**
 * Attach H4 listeners to the connection supervisors (one per account).
 *
 * @param {Array<{accountId: string, adapter: object}>} connections
 */
function attachSupervisors(connections) {
  if (!started) return;
  for (const { accountId, adapter } of connections) {
    const supervisor = adapter && adapter.supervisor;
    if (!supervisor || supervisors.has(accountId)) continue;
    supervisors.set(accountId, supervisor);
    // H4.2 / H4.6: alert policy, restart-window classification, connection_status
    connectionAlerts().attach(accountId, supervisor);
  }
  connectionAlerts().start();
}

function connectionAlerts() {
  return require('../broker/connection-alerts');
}

/**
 * Stop H4 services (graceful shutdown).
 */
function stop() {
  if (!started) return;
  try {
    connectionAlerts().reset();
    require('../notifications').stop();
  } catch (err) {
    console.error('[H4] stop error:', err.message);
  }
  supervisors.clear();
  started = false;
}

function getSupervisors() {
  return supervisors;
}

function getSettings() {
  return settings;
}

function isStarted() {
  return started;
}

/** Test helper. */
function _reset() {
  stop();
  settings = null;
}

module.exports = {
  isEnabled,
  start,
  attachSupervisors,
  stop,
  getSupervisors,
  getSettings,
  isStarted,
  _reset
};
