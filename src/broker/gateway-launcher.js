'use strict';

/**
 * Gateway launcher: MIDAS keeps the paper IB Gateway running (added 2026-12-22).
 *
 * Every CHECK_INTERVAL_MS it looks at the paper API port. If nothing listens
 * there and no Gateway/guard is already running, it starts the guarded
 * launcher (deploy/start-gateway-macos.sh -> gateway-login-guard.sh -> IBC),
 * detached, so Gateway keeps running if MIDAS restarts.
 *
 * MIDAS is crippled without IBKR, so while it runs it keeps trying, as often
 * as the login guard allows. The guard makes every login decision: lockout
 * after a failed login, 10 minutes between launches, at most 4 UNSUCCESSFUL
 * launches per 24h (launches that logged in do not count), and stopping a
 * Gateway whose API port never comes up. Before each launch this module asks
 * the guard (`wait-time`) when a launch is allowed and sleeps until then,
 * instead of spawning launches the guard would refuse. Exit codes:
 *   76 (failed login)  -> stop launching; a person must fix it and run `clear`
 *   75 (refused)       -> lockout file present: stop; otherwise retry later
 *   77 (stuck)         -> retry when the guard allows
 *   78 (IBKR Lite)     -> retry after BLOCKED_RETRY_MS (fixed by IBKR overnight)
 *   other              -> Gateway exited (closed, crashed): relaunch
 *
 * Weekly 2FA: if the push is not approved in time the guard stops Gateway as
 * stuck; the next launch (>= 10 minutes later) sends a fresh push.
 *
 * A Gateway started by hand is never stopped from here; if it sits without
 * its API port for EXTERNAL_STUCK_MS the status says so (check its window).
 *
 * Paper only. On whenever an enabled paper account exists; set
 * MIDAS_GATEWAY_AUTOSTART=false to turn it off.
 *
 * Status is published in the state store (NAMESPACES.GATEWAY, 'launcher').
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const EXIT_REFUSED = 75;
const EXIT_LOGIN_FAILED = 76;
const EXIT_STUCK = 77;
const EXIT_ACCOUNT_BLOCKED = 78;

const CHECK_INTERVAL_MS = 30 * 1000;
const RETRY_DELAY_MS = 2 * 60 * 1000;
const BLOCKED_RETRY_MS = 60 * 60 * 1000;
const EXTERNAL_STUCK_MS = 10 * 60 * 1000;
// Margin after the guard's wait so the next attempt is not refused by a second.
const WAIT_MARGIN_MS = 5 * 1000;

const REPO_ROOT = path.join(__dirname, '..', '..');

function defaultLauncherPath() {
  return process.env.MIDAS_GATEWAY_LAUNCHER || path.join(REPO_ROOT, 'deploy', 'start-gateway-macos.sh');
}

function guardStateDir() {
  return process.env.MIDAS_GATEWAY_GUARD_DIR || path.join(os.homedir(), '.midas', 'gateway-guard');
}

// ─── Default system probes (replaced in tests) ─────────────────────────────

function isPortListening(port) {
  // Look at listening sockets; never connect (Gateway would log a client).
  let r = spawnSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8' });
  if (!r.error) return r.status === 0 && r.stdout.trim().length > 0;
  r = spawnSync('ss', ['-ltn', `sport = :${port}`], { encoding: 'utf8' });
  if (!r.error) return /LISTEN/.test(r.stdout);
  return false;
}

function isGatewayProcessRunning() {
  const pattern = 'gateway-login-guard\\.sh launch|ibcalpha\\.ibc\\.Ibc|ibcstart\\.sh|IB Gateway [0-9.]+(-[0-9]+)?\\.app/Contents/MacOS';
  const r = spawnSync('pgrep', ['-f', pattern]);
  return r.status === 0;
}

function lockoutExists() {
  return fs.existsSync(path.join(guardStateDir(), 'LOCKOUT'));
}

/**
 * Ask the guard how long until it allows a launch. Uses the same environment
 * as the launch, so the same limits apply.
 * @returns {number|'locked'|null} seconds (0 = now), 'locked', or null if unknown
 */
function guardWaitSeconds() {
  const guard = process.env.MIDAS_GATEWAY_GUARD || path.join(REPO_ROOT, 'deploy', 'gateway-login-guard.sh');
  const r = spawnSync(guard, ['wait-time'], { encoding: 'utf8', env: process.env, timeout: 10000 });
  if (r.error || r.status !== 0) return null;
  const out = r.stdout.trim();
  if (out === 'locked') return 'locked';
  const n = Number(out);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function spawnLauncher(launcherPath) {
  const logDir = process.env.IBC_LOG_DIR || path.join(os.homedir(), 'ibc', 'logs');
  try { fs.mkdirSync(logDir, { recursive: true }); } catch (e) { /* ignore */ }
  const day = new Date().toISOString().slice(0, 10);
  const out = fs.openSync(path.join(logDir, `guard-${day}.out`), 'a');
  const child = spawn(launcherPath, [], {
    cwd: REPO_ROOT,
    detached: true,               // Gateway outlives a MIDAS restart
    stdio: ['ignore', out, out],
    env: process.env
  });
  fs.closeSync(out);
  child.unref();
  return child;
}

// ─── Launcher ──────────────────────────────────────────────────────────────

class GatewayLauncher {
  /**
   * @param {Object} options
   * @param {number} options.port - API port to keep alive (paper 4002)
   * @param {string} [options.launcherPath]
   * @param {Object} [options.deps] - test overrides: isPortListening,
   *   isGatewayProcessRunning, lockoutExists, guardWaitSeconds, spawnLauncher,
   *   setStatus, now
   * @param {number} [options.checkIntervalMs]
   * @param {number} [options.retryDelayMs]
   * @param {number} [options.blockedRetryMs]
   * @param {number} [options.externalStuckMs]
   */
  constructor({ port, launcherPath, deps = {}, checkIntervalMs = CHECK_INTERVAL_MS, retryDelayMs = RETRY_DELAY_MS,
    blockedRetryMs = BLOCKED_RETRY_MS, externalStuckMs = EXTERNAL_STUCK_MS }) {
    this.port = port;
    this.launcherPath = launcherPath || defaultLauncherPath();
    this.checkIntervalMs = checkIntervalMs;
    this.retryDelayMs = retryDelayMs;
    this.blockedRetryMs = blockedRetryMs;
    this.externalStuckMs = externalStuckMs;
    this.deps = {
      isPortListening,
      isGatewayProcessRunning,
      lockoutExists,
      guardWaitSeconds,
      spawnLauncher,
      setStatus: () => {},
      now: () => Date.now(),
      ...deps
    };
    this.child = null;
    this.timer = null;
    this.nextAttemptAt = 0;
    this.launches = 0;
    this.state = 'idle';
    this.detail = null;
    this.lastExitCode = null;
    this.externalSince = 0;
  }

  _set(state, detail) {
    if (state !== this.state || detail !== this.detail) {
      const msg = `[GatewayLauncher] ${state}${detail ? `: ${detail}` : ''}`;
      if (state === 'locked_out' || state === 'external_stuck') console.error(msg); else console.log(msg);
    }
    this.state = state;
    this.detail = detail || null;
    this.deps.setStatus(this.status());
  }

  status() {
    return {
      state: this.state, detail: this.detail, port: this.port, launches: this.launches,
      lastExitCode: this.lastExitCode,
      nextAttemptAt: this.nextAttemptAt > this.deps.now() ? new Date(this.nextAttemptAt).toISOString() : null,
      updatedAt: this.deps.now()
    };
  }

  _waitUntil(ms) {
    this.nextAttemptAt = Math.max(this.nextAttemptAt, ms);
  }

  start() {
    if (this.timer) return;
    this.check();
    this.timer = setInterval(() => this.check(), this.checkIntervalMs);
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One supervision step. Returns the action taken (for tests and logs). */
  check() {
    const d = this.deps;

    if (this.state === 'locked_out') {
      if (d.lockoutExists()) return 'locked_out';
      this._set('idle', 'lockout cleared');
    }

    if (d.isPortListening(this.port)) {
      this.externalSince = 0;
      this._set('running', `API port ${this.port} is listening`);
      return 'running';
    }

    if (this.child) {
      this._set('starting', 'Gateway launched, waiting for login / API port');
      return 'waiting';
    }

    if (d.isGatewayProcessRunning()) {
      // Started elsewhere (by hand, or a guard from before a MIDAS restart).
      if (!this.externalSince) this.externalSince = d.now();
      if (d.now() - this.externalSince >= this.externalStuckMs) {
        this._set('external_stuck', `a Gateway started outside MIDAS has had no API port ${this.port} for over ${Math.round(this.externalStuckMs / 60000)} min: ` +
          'check its window (login screen, dialog, 2FA). MIDAS does not stop it; close it and MIDAS will relaunch');
        return 'waiting';
      }
      this._set('starting', 'a Gateway/guard process is running (login, restart or 2FA in progress)');
      return 'waiting';
    }
    this.externalSince = 0;

    if (d.lockoutExists()) {
      this._set('locked_out', 'login guard lockout: fix the login, then run deploy/gateway-login-guard.sh clear');
      return 'locked_out';
    }

    if (d.now() < this.nextAttemptAt) {
      return 'backoff';
    }

    // Launch only when the guard would allow it (interval, 24h cap).
    const wait = d.guardWaitSeconds();
    if (wait === 'locked') {
      this._set('locked_out', 'login guard lockout: fix the login, then run deploy/gateway-login-guard.sh clear');
      return 'locked_out';
    }
    if (typeof wait === 'number' && wait > 0) {
      this._waitUntil(d.now() + wait * 1000 + WAIT_MARGIN_MS);
      this._set('waiting_to_retry', `login guard allows the next launch at ${new Date(this.nextAttemptAt).toLocaleString("en-US", { timeZoneName: "short" })}`);
      return 'backoff';
    }

    return this._launch();
  }

  _launch() {
    const d = this.deps;
    let child;
    try {
      child = d.spawnLauncher(this.launcherPath);
    } catch (err) {
      this.nextAttemptAt = d.now() + this.retryDelayMs;
      this._set('error', `could not start ${this.launcherPath}: ${err.message}`);
      return 'error';
    }
    this.child = child;
    this.launches++;
    this._set('starting', `launched ${path.basename(this.launcherPath)} (launch ${this.launches})`);
    child.on('exit', (code) => this._onExit(code));
    child.on('error', (err) => this._onExit(-1, err));
    return 'launched';
  }

  _onExit(code, err) {
    const d = this.deps;
    this.child = null;
    this.lastExitCode = code;
    this.nextAttemptAt = d.now() + (code === EXIT_ACCOUNT_BLOCKED ? this.blockedRetryMs : this.retryDelayMs);

    if (code === EXIT_LOGIN_FAILED || (code === EXIT_REFUSED && d.lockoutExists())) {
      this._set('locked_out', 'login failed; the guard locked out. Fix the login, then run deploy/gateway-login-guard.sh clear');
    } else if (code === EXIT_REFUSED) {
      this._set('waiting_to_retry', 'guard refused the launch (interval, daily cap or already running); will retry');
    } else if (code === EXIT_ACCOUNT_BLOCKED) {
      this._set('waiting_to_retry', 'IBKR says the account cannot use the API (IBKR Lite / "free trading"). ' +
        `Needs IBKR Pro (active after IBKR's overnight reset); will try again in ${Math.round(this.blockedRetryMs / 60000)} min`);
    } else if (code === EXIT_STUCK) {
      this._set('waiting_to_retry', 'Gateway stuck (API port never came up: dialog or 2FA not approved); will relaunch');
    } else {
      this._set('waiting_to_retry', `Gateway exited (code ${code}${err ? `, ${err.message}` : ''}); will relaunch`);
    }
  }
}

let instance = null;

/**
 * Start keeping the paper Gateway alive, if enabled. Safe to call once at startup.
 * @param {Array<Object>} accounts - enabled accounts (only paper ones are used)
 */
function startForAccounts(accounts) {
  if (String(process.env.MIDAS_GATEWAY_AUTOSTART || '').toLowerCase() === 'false') {
    console.log('[GatewayLauncher] off (MIDAS_GATEWAY_AUTOSTART=false)');
    return null;
  }
  const paper = accounts.find(a => a.type === 'paper');
  if (!paper) {
    console.log('[GatewayLauncher] off (no enabled paper account; never auto-starts live)');
    return null;
  }
  const port = paper.gatewayPort || 4002;
  if (port !== 4002 && !process.env.MIDAS_GATEWAY_LAUNCHER) {
    console.warn(`[GatewayLauncher] paper port is ${port}, but the default launcher watches 4002; set MIDAS_GATEWAY_LAUNCHER`);
  }
  const { stateStore, NAMESPACES } = require('../core/state-store');
  instance = new GatewayLauncher({
    port,
    deps: { setStatus: (s) => stateStore.set(NAMESPACES.GATEWAY, 'launcher', s) }
  });
  instance.start();
  return instance;
}

function stop() {
  if (instance) instance.stop();
}

function getStatus() {
  return instance ? instance.status() : { state: 'off' };
}

module.exports = {
  GatewayLauncher,
  startForAccounts,
  stop,
  getStatus,
  // H4.5: the gateway probe looks at the port and process the same way
  _probes: { isPortListening, isGatewayProcessRunning },
  EXIT_REFUSED,
  EXIT_LOGIN_FAILED,
  EXIT_STUCK,
  EXIT_ACCOUNT_BLOCKED
};
