'use strict';

/**
 * Gateway launcher: MIDAS keeps the paper IB Gateway running (added 2026-12-22).
 *
 * Every CHECK_INTERVAL_MS it looks at the paper API port. If nothing listens
 * there and no Gateway/guard is already running, it starts the guarded
 * launcher (deploy/start-gateway-macos.sh -> gateway-login-guard.sh -> IBC),
 * detached, so Gateway keeps running if MIDAS restarts.
 *
 * The login guard makes every login decision: lockout after a failed login,
 * 10 minutes between launches, 4 launches per 24h, and stopping a Gateway
 * whose API port never comes up (blocking dialog, 2FA not approved). This
 * module only reacts to the guard's exit code:
 *   76 (failed login)  -> stop launching; a person must fix it and run `clear`
 *   75 (refused)       -> lockout file present: stop; otherwise retry later
 *   77 (stuck) / other -> retry later (the guard enforces the limits)
 *
 * Weekly 2FA: if the push is not approved in time the guard stops Gateway as
 * stuck; the next launch (>= 10 minutes later) sends a fresh push.
 *
 * Paper only. Off unless MIDAS_GATEWAY_AUTOSTART=true.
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

const CHECK_INTERVAL_MS = 30 * 1000;
const RETRY_DELAY_MS = 2 * 60 * 1000;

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
   *   isGatewayProcessRunning, lockoutExists, spawnLauncher, setStatus, now
   * @param {number} [options.checkIntervalMs]
   * @param {number} [options.retryDelayMs]
   */
  constructor({ port, launcherPath, deps = {}, checkIntervalMs = CHECK_INTERVAL_MS, retryDelayMs = RETRY_DELAY_MS }) {
    this.port = port;
    this.launcherPath = launcherPath || defaultLauncherPath();
    this.checkIntervalMs = checkIntervalMs;
    this.retryDelayMs = retryDelayMs;
    this.deps = {
      isPortListening,
      isGatewayProcessRunning,
      lockoutExists,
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
    this.lastExitCode = null;
  }

  _set(state, detail) {
    if (state !== this.state) {
      const msg = `[GatewayLauncher] ${state}${detail ? `: ${detail}` : ''}`;
      if (state === 'locked_out') console.error(msg); else console.log(msg);
    }
    this.state = state;
    this.deps.setStatus({
      state, detail: detail || null, port: this.port, launches: this.launches,
      lastExitCode: this.lastExitCode, updatedAt: this.deps.now()
    });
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
      this._set('running', `API port ${this.port} is listening`);
      return 'running';
    }

    if (this.child) {
      this._set('starting', 'Gateway launched, waiting for login / API port');
      return 'waiting';
    }

    if (d.isGatewayProcessRunning()) {
      this._set('starting', 'a Gateway/guard process is running (login, restart or 2FA in progress)');
      return 'waiting';
    }

    if (d.lockoutExists()) {
      this._set('locked_out', 'login guard lockout: fix the login, then run deploy/gateway-login-guard.sh clear');
      return 'locked_out';
    }

    if (d.now() < this.nextAttemptAt) {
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
    this.nextAttemptAt = d.now() + this.retryDelayMs;

    if (code === EXIT_LOGIN_FAILED || (code === EXIT_REFUSED && d.lockoutExists())) {
      this._set('locked_out', 'login failed; the guard locked out. Fix the login, then run deploy/gateway-login-guard.sh clear');
    } else if (code === EXIT_REFUSED) {
      this._set('waiting_to_retry', 'guard refused the launch (interval, daily cap or already running); will retry');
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
  if (String(process.env.MIDAS_GATEWAY_AUTOSTART || '').toLowerCase() !== 'true') {
    console.log('[GatewayLauncher] off (MIDAS_GATEWAY_AUTOSTART is not true)');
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
  return instance ? { state: instance.state, port: instance.port, launches: instance.launches, lastExitCode: instance.lastExitCode } : { state: 'off' };
}

module.exports = {
  GatewayLauncher,
  startForAccounts,
  stop,
  getStatus,
  EXIT_REFUSED,
  EXIT_LOGIN_FAILED,
  EXIT_STUCK
};
