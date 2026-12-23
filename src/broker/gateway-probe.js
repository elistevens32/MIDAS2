'use strict';

/**
 * Gateway probe (Hookup Plan V2, H4.5; design from IBKR_CONNECT_PLAN phase 1).
 *
 * Every 5 minutes, per enabled PAPER account, decide which of these is true
 * and record it in gateway_probes:
 *
 *   healthy          Gateway is up and logged in. If MIDAS's own connection
 *                    is ready that is proof enough (method 'passive', no
 *                    extra connection); otherwise a short connection on the
 *                    probe client id must complete the API handshake
 *                    (nextValidId + managedAccounts).
 *   unreachable      nothing listens on the API port and no Gateway is
 *                    logging in (Gateway down or restarting).
 *   unauthenticated  a person is needed: a Gateway process has been running
 *                    without its API port for longer than the login grace
 *                    time (login / 2FA push waiting), or the login guard
 *                    locked out after a failed login, or the launcher
 *                    reports a Gateway stuck without its port.
 *   timeout          the port accepts the connection but the handshake never
 *                    completes: a Gateway dialog is blocking the API.
 *
 * The port is checked with lsof first (no connection, so Gateway logs no
 * client); a connection is made only when the port listens and MIDAS is not
 * connected. Client id: CLIENT_ID_BANDS.probe.defaults.service (202), apart
 * from verify-gateway.js (200). Paper only: live accounts are never probed.
 *
 * Results feed the alert policy (2FA needed -> alert) and the health page.
 */

const clock = require('../core/clock');
const { CLIENT_ID_BANDS } = require('../../config/client-id-bands');

const INTERVAL_MS = 5 * 60 * 1000;
const LOGIN_GRACE_MS = 5 * 60 * 1000;
const CONNECT_TIMEOUT_MS = 10 * 1000;
const RETENTION_MS = 14 * 24 * 60 * 60 * 1000;
const PROBE_CLIENT_ID = CLIENT_ID_BANDS.probe.defaults.service;

/**
 * Real handshake probe with @stoqey/ib. Never used by tests.
 * @returns {Promise<{result: 'healthy'|'timeout'|'refused', accounts?: string[], serverVersion?: string, latencyMs: number, detail?: string}>}
 */
function connectProbe(host, port, clientId, timeoutMs) {
  const { IBApi, EventName } = require('@stoqey/ib');
  const started = Date.now();
  return new Promise((resolve) => {
    const ib = new IBApi({ host, port, clientId });
    let tcp = false;
    let nextValidId = false;
    let accounts = null;
    let serverVersion = null;
    let done = false;

    const finish = (result, detail) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { ib.disconnect(); } catch (e) { /* ignore */ }
      ib.removeAllListeners && ib.removeAllListeners();
      resolve({ result, accounts: accounts || [], serverVersion, latencyMs: Date.now() - started, detail });
    };
    const timer = setTimeout(() => finish(tcp ? 'timeout' : 'refused',
      tcp ? 'connected, but no API handshake (a Gateway dialog may be blocking the API)' : 'no connection'), timeoutMs);

    ib.on(EventName.connected, () => { tcp = true; });
    ib.on(EventName.server, (version) => { tcp = true; serverVersion = String(version); });
    ib.on(EventName.nextValidId, () => { nextValidId = true; if (accounts) finish('healthy'); });
    ib.on(EventName.managedAccounts, (list) => {
      accounts = String(list || '').split(',').map(s => s.trim()).filter(Boolean);
      if (nextValidId) finish('healthy');
    });
    ib.on(EventName.error, (err, code) => {
      if (code === 502 || code === 504) finish('refused', `IBKR ${code}`);
      if (code === 326) finish('timeout', 'probe client id already in use (326)');
    });
    try {
      ib.connect();
    } catch (err) {
      finish('refused', err.message);
    }
  });
}

class GatewayProbe {
  /**
   * @param {object} options
   * @param {Array<{id: string, type: string, gatewayHost?: string, gatewayPort?: number}>} options.accounts
   * @param {object} [options.deps] - isPortListening(port), isGatewayProcessRunning(),
   *   launcherStatus(), isSupervisorReady(accountId), connect(host, port, clientId, timeoutMs),
   *   record(row), onResult(accountId, probe), now()
   */
  constructor({ accounts, deps = {}, intervalMs = INTERVAL_MS, loginGraceMs = LOGIN_GRACE_MS, connectTimeoutMs = CONNECT_TIMEOUT_MS }) {
    this.accounts = (accounts || []).filter(a => a.type === 'paper');
    const launcher = () => require('./gateway-launcher');
    this.deps = {
      isPortListening: (port) => launcher()._probes.isPortListening(port),
      isGatewayProcessRunning: () => launcher()._probes.isGatewayProcessRunning(),
      launcherStatus: () => launcher().getStatus(),
      isSupervisorReady: () => false,
      connect: connectProbe,
      record: recordProbe,
      onResult: () => {},
      now: () => clock.now(),
      ...deps
    };
    this.intervalMs = intervalMs;
    this.loginGraceMs = loginGraceMs;
    this.connectTimeoutMs = connectTimeoutMs;
    this.processWithoutPortSince = new Map();
    this.timer = null;
    this.running = false;
    this.latest = new Map();
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.probeAll().catch(err => console.error('[GatewayProbe]', err.message)), this.intervalMs);
    if (this.timer.unref) this.timer.unref();
    // First probe shortly after startup, once the supervisor had a chance to connect
    const first = setTimeout(() => this.probeAll().catch(() => {}), Math.min(60 * 1000, this.intervalMs));
    if (first.unref) first.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async probeAll() {
    if (this.running) return [];
    this.running = true;
    try {
      const out = [];
      for (const account of this.accounts) out.push(await this.probeAccount(account));
      return out;
    } finally {
      this.running = false;
    }
  }

  /**
   * Probe one account; records and reports the result.
   * @returns {object} probe row
   */
  async probeAccount(account) {
    const d = this.deps;
    const now = d.now();
    const host = account.gatewayHost || account.host || '127.0.0.1';
    const port = account.gatewayPort || account.port || 4002;
    let probe;

    if (d.isSupervisorReady(account.id)) {
      this.processWithoutPortSince.delete(account.id);
      probe = { outcome: 'healthy', method: 'passive', detail: 'MIDAS is connected' };
    } else if (!d.isPortListening(port)) {
      probe = this._portClosed(account, port, now);
    } else {
      this.processWithoutPortSince.delete(account.id);
      const r = await d.connect(host, port, PROBE_CLIENT_ID, this.connectTimeoutMs);
      if (r.result === 'healthy') {
        const returned = (r.accounts || []).join(',');
        probe = {
          outcome: 'healthy', method: 'connect', latency_ms: r.latencyMs, server_version: r.serverVersion || null,
          account_id_returned: returned || null,
          detail: returned && !r.accounts.includes(account.id) ? 'Gateway is logged in to a different account' : 'API handshake OK'
        };
      } else if (r.result === 'timeout') {
        probe = { outcome: 'timeout', method: 'connect', latency_ms: r.latencyMs, detail: r.detail || 'no API handshake' };
      } else {
        probe = { outcome: 'unreachable', method: 'connect', latency_ms: r.latencyMs, detail: r.detail || 'connection refused' };
      }
    }

    const row = { account_id: account.id, probed_at: now, latency_ms: null, account_id_returned: null, server_version: null, ...probe };
    this.latest.set(account.id, row);
    publish(row);
    try { d.record(row); } catch (err) { console.error('[GatewayProbe] could not record probe:', err.message); }
    try { d.onResult(account.id, { outcome: row.outcome, detail: row.detail, method: row.method }); } catch (err) {
      console.error('[GatewayProbe] onResult failed:', err.message);
    }
    return row;
  }

  _portClosed(account, port, now) {
    const d = this.deps;
    const launcher = d.launcherStatus() || {};
    if (launcher.state === 'locked_out') {
      return { outcome: 'unauthenticated', method: 'port_check', detail: launcher.detail || 'login guard locked out after a failed login' };
    }
    if (launcher.state === 'external_stuck') {
      return { outcome: 'unauthenticated', method: 'port_check', detail: launcher.detail || 'Gateway running without its API port' };
    }
    if (d.isGatewayProcessRunning()) {
      if (!this.processWithoutPortSince.has(account.id)) this.processWithoutPortSince.set(account.id, now);
      const waited = now - this.processWithoutPortSince.get(account.id);
      if (waited >= this.loginGraceMs) {
        return {
          outcome: 'unauthenticated', method: 'port_check',
          detail: `Gateway running but API port ${port} closed for ${Math.round(waited / 60000)} min: login or 2FA approval waiting`
        };
      }
      return { outcome: 'unreachable', method: 'port_check', detail: `Gateway starting (API port ${port} not open yet)` };
    }
    this.processWithoutPortSince.delete(account.id);
    return { outcome: 'unreachable', method: 'port_check', detail: `Gateway not running (nothing on port ${port})` };
  }
}

// ─── persistence ───────────────────────────────────────────────────────────

/** Latest probe per account in the state store, for the health page (H4.9). */
function publish(row) {
  try {
    const { stateStore, NAMESPACES } = require('../core/state-store');
    const probes = { ...(stateStore.get(NAMESPACES.GATEWAY, 'probes') || {}), [row.account_id]: row };
    stateStore.set(NAMESPACES.GATEWAY, 'probes', probes);
  } catch (err) { /* state store unavailable */ }
}

let lastPurge = 0;

function recordProbe(row) {
  const db = require('../core/db');
  db.run(`INSERT INTO gateway_probes (account_id, probed_at, outcome, method, latency_ms, account_id_returned, server_version, detail)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  [row.account_id, row.probed_at, row.outcome, row.method, row.latency_ms, row.account_id_returned, row.server_version, row.detail]);
  if (row.probed_at - lastPurge > 24 * 60 * 60 * 1000) {
    lastPurge = row.probed_at;
    db.run('DELETE FROM gateway_probes WHERE probed_at < ?', [row.probed_at - RETENTION_MS]);
  }
}

/**
 * Latest probe per account, from the database.
 * @returns {Array<object>}
 */
function getLatest() {
  const db = require('../core/db');
  try {
    return db.query(`
      SELECT p.* FROM gateway_probes p
      JOIN (SELECT account_id, MAX(probed_at) AS t FROM gateway_probes GROUP BY account_id) m
        ON m.account_id = p.account_id AND m.t = p.probed_at
      ORDER BY p.account_id`);
  } catch (err) {
    return [];
  }
}

// ─── service instance ──────────────────────────────────────────────────────

let instance = null;

/**
 * Start probing the enabled paper accounts.
 * @param {Array<object>} accounts
 * @param {object} [deps] - see GatewayProbe
 */
function startForAccounts(accounts, deps = {}) {
  if (instance) return instance;
  instance = new GatewayProbe({ accounts, deps });
  if (instance.accounts.length === 0) {
    instance = null;
    return null;
  }
  instance.start();
  return instance;
}

function stop() {
  if (instance) instance.stop();
  instance = null;
}

function getInstance() {
  return instance;
}

module.exports = {
  GatewayProbe,
  startForAccounts,
  stop,
  getInstance,
  getLatest,
  recordProbe,
  PROBE_CLIENT_ID,
  INTERVAL_MS,
  LOGIN_GRACE_MS
};
