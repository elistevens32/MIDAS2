'use strict';

/**
 * Connection monitor (Hookup Plan V2, H4.2 / H4.6).
 *
 * Listens to each connection supervisor and:
 * - feeds the alert policy (notifications/alert-policy.js), which decides
 *   when a lost connection is worth a phone alert and sends the recovery;
 * - classifies every disconnect with broker/restart-window (expected nightly
 *   or Sunday restart vs real outage) and records it for the dashboard;
 * - keeps `connection_status` in system_state current. Scheduler handlers
 *   (connection health, restart verify, session checks) read that key, which
 *   nothing wrote before H4.
 *
 * Ticks every 30 s so delayed rules (5 min, 30 min, window overrun) fire.
 */

const clock = require('../core/clock');
const db = require('../core/db');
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

function writeConnectionStatus() {
  const accounts = {};
  for (const [id, state] of accountState) accounts[id] = state;
  const anyReady = [...accountState.values()].includes('ready');
  const status = anyReady ? 'ready' : (accountState.size ? 'disconnected' : 'unknown');
  try {
    const now = clock.now();
    db.run('INSERT OR REPLACE INTO system_state (key, value, updated_at) VALUES (?, ?, ?)',
      ['connection_status', JSON.stringify({ status, accounts, updatedAt: now }), now]);
  } catch (err) {
    // database not available (tests without db): status stays in memory
  }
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
    writeConnectionStatus();
    if (wasDown) {
      try { restartWindow.logReconnect({ accountId }); } catch (e) { /* no db */ }
    }
    policy.onReady(accountId, clock.now());
  });

  supervisor.on('disconnected', () => {
    const wasUp = accountState.get(accountId) !== 'disconnected';
    accountState.set(accountId, 'disconnected');
    if (wasUp) {
      writeConnectionStatus();
      try { restartWindow.logDisconnect({ accountId, timestamp: clock.now() }); } catch (e) { /* no db */ }
    }
    policy.onDisconnected(accountId, clock.now());
  });

  supervisor.on('reconnecting', (e) => {
    policy.onReconnecting(accountId, e && e.attempt, clock.now());
  });

  writeConnectionStatus();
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
