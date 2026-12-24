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
 *   H4.7 clock drift: supervisor heartbeat -> clock-drift -> system_clock_drift
 *   uptime alerts: the computer slept, MIDAS froze, or it runs on battery
 *   H4.8 request tracker: IBKR requests tracked until answered (request-tap)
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

  // Sleep, freeze and battery alerts (2026-12-23 lag report)
  if (stepEnabled('uptime')) require('../notifications/uptime-alerts').start(options.uptime);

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
  try { lines.push(...require('../notifications/uptime-alerts').statusLines()); } catch (e) { /* ignore */ }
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
    onMessage: async ({ chatId, text, threadId }) => {
      const r = await commands.process({ chatId, text }, { statusText, threadId });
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
    // H4.2 / H4.6: alert policy, restart-window classification
    if (stepEnabled('alert_policy')) connectionAlerts().attach(accountId, supervisor);
  }
  if (stepEnabled('alert_policy')) connectionAlerts().start();

  // H4.7: clock drift from the supervisors' heartbeat (IBKR server time)
  if (stepEnabled('clock_drift')) {
    for (const supervisor of supervisors.values()) watchClockDrift(supervisor);
  }

  // H4.8: track IBKR requests until answered; a request never answered alerts
  if (stepEnabled('request_tracker')) {
    for (const [accountId, supervisor] of supervisors) watchRequests(accountId, supervisor);
  }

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

/**
 * H4.7: drift beyond 5 s (two heartbeats in a row) raises system_clock_drift
 * through the trading-mode policy (reduce_only, config/trading-mode-policy.yaml)
 * and alerts; back within 2 s clears it.
 */
function watchRequests(accountId, supervisor) {
  const mask = (id) => { try { return require('../broker/paper-guard').maskAccountId(id); } catch (e) { return id; } };
  require('../broker/request-tap').watchSupervisor(accountId, supervisor, {
    onTimeout: (e) => {
      const what = `${e.type}${e.metadata && e.metadata.symbol ? ` (${e.metadata.symbol})` : ''}`;
      try {
        require('../core/event-log').logEvent('ibkr_request_timeout', 'broker/request-tap', {
          accountId, type: e.type, reqId: e.reqId, timeoutMs: e.timeoutMs, metadata: e.metadata
        });
      } catch (err) { /* no db */ }
      require('../notifications').alert(`ibkr.request_timeout:${e.type}`,
        `IBKR did not answer a ${what} request for ${mask(accountId)} within ${Math.round(e.timeoutMs / 1000)} s.`, 'warning');
    }
  });
}

let policyInitialized = false;

function watchClockDrift(supervisor) {
  const clockDrift = require('../broker/clock-drift');
  // On main nothing points the policy at config/ (H1.5 makes that the
  // default); harmless once H1 is merged.
  const policy = require('../safety/trading-mode-policy');
  if (!policyInitialized) {
    policy.init(require('path').join(__dirname, '..', '..', 'config'));
    policyInitialized = true;
  }
  clockDrift.configure({ warnThresholdMs: 2000, alertThresholdMs: 5000 }); // IBKR time has 1 s resolution
  clockDrift.watchSupervisor(supervisor, {
    onDrift: (r) => {
      const detail = `Local clock ${Math.abs(Math.round(r.driftMs / 1000))} s ${r.direction === 'local_ahead' ? 'ahead of' : 'behind'} IBKR server time`;
      try {
        require('../safety/trading-mode-policy').applyPolicy({
          detectorId: 'system_clock_drift',
          detail,
          clearCondition: 'Clock back within 2 s of IBKR server time (checked every 30 s)',
          sourceModule: 'broker/clock-drift'
        });
      } catch (err) {
        console.error('[H4] could not raise system_clock_drift:', err.message);
      }
      require('../notifications').alert('clock.drift', `${detail}. Check the Mac's time sync (System Settings > General > Date & Time).`, 'error');
    },
    onCleared: (r) => {
      try {
        require('../triage/enforcer').clearModeCause('system_clock_drift', {
          clearedBy: 'broker/clock-drift', reason: `drift back to ${r.driftMs} ms`
        });
      } catch (err) {
        console.error('[H4] could not clear system_clock_drift:', err.message);
      }
      require('../notifications').alert('clock.drift.cleared', `Clock back in step with IBKR (drift ${r.driftMs} ms).`, 'info');
    }
  });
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
    require('../notifications/uptime-alerts').stop();
    require('../notifications/telegram').stopPolling();
    require('../notifications/healthchecks').reset();
    require('../broker/gateway-probe').stop();
    require('../broker/request-tap').stopAll();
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
