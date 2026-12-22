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
 *   H4.3 Telegram commands
 *   H4.4 Healthchecks.io (pinged by the healthcheck_ping scheduler task)
 *   H4.5 Gateway probe: down vs needs a login / 2FA, gateway_probes table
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
 * Is one H4 step on? `hookup.h4: false` switches off every step; each step
 * also has its own flat key (h4_notifications, h4_alert_policy, ...).
 */
function stepEnabled(step) {
  return isEnabled() && hookup.isEnabled(`h4_${step}`);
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

  // H4.1: notifications on. With h4_notifications off, alert() only logs.
  const notifications = require('../notifications');
  if (!stepEnabled('notifications')) {
    console.log('[H4] Notifications off (hookup.h4_notifications=false); alerts are logged only');
    started = true;
    return true;
  }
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

  // H4.3: Telegram commands (/status /mode /halt /flatten /ack)
  if (stepEnabled('commands') && settings.commands.enabled && !options.noPolling) {
    startCommands();
  }

  // H4.4: Healthchecks.io (pinged by the healthcheck_ping task every 5 min)
  if (stepEnabled('healthchecks') && settings.healthchecks.configured) {
    const healthchecks = require('../notifications/healthchecks');
    healthchecks.init({
      urls: settings.healthchecks.urls,
      autoCreate: settings.healthchecks.autoCreate,
      request: options.healthchecksRequest
    });
  }

  const summary = settingsLoader.describe(settings);
  console.log(`[H4] Notifications started: Telegram ${summary.telegram}; commands ${summary.commands}; Healthchecks.io ${summary.healthchecks}`);

  started = true;
  return true;
}

/**
 * Status lines for Telegram /status (and the log).
 */
function statusText() {
  const lines = [];
  try {
    const tradingModes = require('../safety/trading-modes');
    const causes = tradingModes.getActiveCauses();
    lines.push(`Mode: ${tradingModes.getCurrentMode()}${causes.length ? ` (${causes.map(c => c.cause_key).join(', ')})` : ''}`);
  } catch (e) { lines.push('Mode: unknown'); }
  const mask = (id) => { try { return require('../broker/paper-guard').maskAccountId(id); } catch (e) { return id; } };
  for (const [accountId, sup] of supervisors) {
    const ready = sup.isReady && sup.isReady();
    lines.push(`IBKR ${mask(accountId)}: ${ready ? 'connected' : 'NOT connected'}`);
  }
  try {
    const probe = require('../broker/gateway-probe');
    for (const p of probe.getLatest()) {
      lines.push(`Probe ${mask(p.account_id)}: ${p.outcome}, ${Math.round((Date.now() - p.probed_at) / 60000)} min ago`);
    }
  } catch (e) { /* probe not available */ }
  try {
    const launcher = require('../broker/gateway-launcher').getStatus();
    lines.push(`Gateway launcher: ${launcher.state}`);
  } catch (e) { /* ignore */ }
  try {
    lines.push(`Alerts waiting: ${require('../notifications').outbox.getPendingCount()}`);
  } catch (e) { /* ignore */ }
  return lines.join('\n');
}

function startCommands(deps = {}) {
  const commands = require('../notifications/commands');
  const telegram = require('../notifications/telegram');
  commands.init({ allowedChatIds: settings.commands.allowedChatIds });
  return telegram.startPolling({
    request: deps.request,
    pollTimeoutSec: deps.pollTimeoutSec,
    errorDelayMs: deps.errorDelayMs,
    onMessage: async ({ chatId, text }) => {
      const r = await commands.process({ chatId, text }, { statusText });
      if (r.unauthorized) {
        console.warn(`[H4] Telegram command from a chat that is not allowed was ignored: ${String(text).slice(0, 40)}`);
        return null;
      }
      if (r.response) return r.response;
      return r.error ? `❌ ${r.error}. Try /help` : null;
    }
  });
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
    if (stepEnabled('alert_policy')) connectionAlerts().attach(accountId, supervisor);
  }
  if (stepEnabled('alert_policy')) connectionAlerts().start();

  // H4.5: Gateway probe (paper accounts only), results to the alert policy
  if (stepEnabled('probe') && !require('../broker/gateway-probe').getInstance()) {
    const registry = require('../core/account-registry');
    const accounts = connections.map(c => c.account || registry.getAccount(c.accountId)).filter(Boolean);
    require('../broker/gateway-probe').startForAccounts(accounts, {
      isSupervisorReady: (id) => { const s = supervisors.get(id); return Boolean(s && s.isReady && s.isReady()); },
      onResult: (id, probe) => { if (stepEnabled('alert_policy')) connectionAlerts().onProbe(id, probe); }
    });
  }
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
    require('../notifications/telegram').stopPolling();
    require('../notifications/healthchecks').reset();
    require('../broker/gateway-probe').stop();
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
  stepEnabled,
  start,
  attachSupervisors,
  stop,
  getSupervisors,
  getSettings,
  isStarted,
  startCommands,
  statusText,
  _reset
};
