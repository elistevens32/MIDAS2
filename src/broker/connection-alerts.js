'use strict';

/**
 * Connection monitor (Hookup Plan V2, H4.2 / H4.6).
 *
 * Listens to each connection supervisor and:
 * - feeds the alert policy (notifications/alert-policy.js), which decides
 *   when a lost connection is worth a phone alert and sends the recovery;
 * - classifies every disconnect with broker/restart-window (expected nightly
 *   or Sunday restart vs real outage) and records it for the dashboard;
 * (connection_status in system_state is written by the supervisor itself,
 *  through broker/connection-status.js, H4.10.)
 *
 * Ticks every 30 s so delayed rules (5 min, 30 min, window overrun) fire.
 */

const clock = require('../core/clock');
const restartWindow = require('./restart-window');
const { AlertPolicy } = require('../notifications/alert-policy');

const TICK_MS = 30 * 1000;

let policy = null;
let timer = null;
const supervisors = new Map();
const accountState = new Map(); // accountId -> 'ready' | 'disconnected' | 'connecting'

function maskAccount(id) {
  try {
    return require('./paper-guard').maskAccountId(id);
  } catch (e) {
    return id;
  }
}

/**
 * @param {object} [deps] - overrides for tests: send, acknowledge, marketPhase, now
 */
function init(deps = {}) {
  const notifications = require('../notifications');
  policy = new AlertPolicy({
    send: deps.send || ((key, text, severity) => notifications.alert(key, text, severity)),
    acknowledge: deps.acknowledge || ((key) => {
      try {
        notifications.acknowledge(key);
        notifications.router.clearEscalation(key);
      } catch (e) { /* not initialized */ }
    }),
    marketPhase: deps.marketPhase,
    now: deps.now || (() => clock.now()),
    restartWindow,
    maskAccount
  });
  return policy;
}

/**
 * Attach to one account's supervisor.
 */
function attach(accountId, supervisor) {
  if (!policy) init();
  if (supervisors.has(accountId)) return;
  supervisors.set(accountId, supervisor);
  accountState.set(accountId, supervisor.isReady && supervisor.isReady() ? 'ready' : 'connecting');

  supervisor.on('ready', () => {
    const wasDown = accountState.get(accountId) === 'disconnected';
    accountState.set(accountId, 'ready');
    if (wasDown) {
      try { restartWindow.logReconnect({ accountId }); } catch (e) { /* no db */ }
    }
    policy.onReady(accountId, clock.now());
  });

  supervisor.on('disconnected', () => {
    const wasUp = accountState.get(accountId) !== 'disconnected';
    accountState.set(accountId, 'disconnected');
    if (wasUp) {
      try { restartWindow.logDisconnect({ accountId, timestamp: clock.now() }); } catch (e) { /* no db */ }
    }
    policy.onDisconnected(accountId, clock.now());
  });

  supervisor.on('reconnecting', (e) => {
    policy.onReconnecting(accountId, e && e.attempt, clock.now());
  });

}

/**
 * Feed a gateway probe result (H4.5) into the policy.
 */
function onProbe(accountId, probe) {
  if (!policy) init();
  policy.onProbe(accountId, probe, clock.now());
}

function start() {
  if (timer) return;
  timer = setInterval(() => {
    try { policy && policy.evaluate(clock.now()); } catch (err) { console.error('[ConnectionAlerts] evaluate failed:', err.message); }
  }, TICK_MS);
  if (timer.unref) timer.unref();
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

function getPolicy() {
  return policy;
}

function getStatus() {
  const accounts = {};
  for (const [id, state] of accountState) accounts[id] = state;
  return { accounts, policy: policy ? policy.getStatus() : {} };
}

function reset() {
  stop();
  policy = null;
  supervisors.clear();
  accountState.clear();
}

module.exports = { init, attach, onProbe, start, stop, getPolicy, getStatus, reset };
