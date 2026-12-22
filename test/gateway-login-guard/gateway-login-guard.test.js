'use strict';

/**
 * deploy/gateway-login-guard.sh
 *
 * Runs the guard against a fake "Gateway" script (never IBC, never IBKR) and
 * checks that repeated/failed logins are stopped:
 * - stops the launched process at the first failed-login line (stdout or IBC log)
 * - ignores failure lines already in the IBC log before launch
 * - writes a lockout that blocks relaunch until `clear`
 * - enforces minimum interval, 24h launch cap, and single running instance
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, spawn } = require('child_process');

const GUARD = path.join(__dirname, '..', '..', 'deploy', 'gateway-login-guard.sh');
const EXIT_REFUSED = 75;
const EXIT_LOGIN_FAILED = 76;

describe('gateway-login-guard.sh', function () {
  this.timeout(30000);

  let tmp, stateDir, logDir, fakeName, fakePath, env;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-guard-'));
    stateDir = path.join(tmp, 'state');
    logDir = path.join(tmp, 'logs');
    fs.mkdirSync(logDir);
    fakeName = `fake-ibc-gw-${process.pid}-${Date.now()}.sh`;
    fakePath = path.join(tmp, fakeName);
    // Fake gateway: optional line to stdout, optional line to the IBC log,
    // then stay alive (like a running Gateway) for $3 seconds.
    fs.writeFileSync(fakePath, [
      '#!/bin/bash',
      '[ -n "$1" ] && echo "$1"',
      '[ -n "$2" ] && echo "$2" >> "$IBC_LOG_DIR/ibc-3.24.2_GATEWAY-10.45_Test.txt"',
      // $4: listen on this port (like Gateway's API port) while alive
      'if [ -n "$4" ]; then exec python3 -c "import socket,time; s=socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind((\'127.0.0.1\', $4)); s.listen(); time.sleep(${3:-0})"; fi',
      'sleep "${3:-0}"',
      'exit 0',
      '',
    ].join('\n'), { mode: 0o755 });
    env = {
      ...process.env,
      MIDAS_GATEWAY_GUARD_DIR: stateDir,
      IBC_LOG_DIR: logDir,
      GUARD_MIN_INTERVAL_SEC: '0',
      GUARD_MAX_LAUNCHES_24H: '10',
      GUARD_POLL_SEC: '1',
      GUARD_PROCESS_PATTERN: fakeName,
    };
  });

  afterEach(() => {
    spawnSync('pkill', ['-KILL', '-f', fakeName]);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  function guard(args, extraEnv = {}) {
    return spawnSync(GUARD, args, { env: { ...env, ...extraEnv }, encoding: 'utf8', timeout: 25000 });
  }
  function launch(stdoutLine = '', logLine = '', aliveSec = 0, extraEnv = {}, listenPort = '') {
    return guard(['launch', '--', fakePath, stdoutLine, logLine, String(aliveSec), String(listenPort)], extraEnv);
  }
  const freePort = () => 41000 + Math.floor(Math.random() * 8000);
  const lockoutExists = () => fs.existsSync(path.join(stateDir, 'LOCKOUT'));

  it('passes through a clean run and records the launch', () => {
    const r = launch('IBC: Login attempt: 1', '', 0);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.ok(!lockoutExists());
    const launches = fs.readFileSync(path.join(stateDir, 'launches.log'), 'utf8').trim().split('\n');
    assert.strictEqual(launches.length, 1);
  });

  it('stops Gateway at "Too many failed login attempts" on stdout and locks out', () => {
    const start = Date.now();
    const r = launch('IBC: Too many failed login attempts. Please wait 1 minutes', '', 20);
    assert.strictEqual(r.status, EXIT_LOGIN_FAILED, r.stdout + r.stderr);
    assert.ok(Date.now() - start < 15000, 'should stop well before the fake exits on its own');
    assert.ok(lockoutExists());
    assert.strictEqual(spawnSync('pgrep', ['-f', fakeName]).status, 1, 'fake gateway still running');
  });

  it('stops Gateway when the IBC log shows a re-login attempt', () => {
    const r = launch('', '2026-12-20 21:28:27:476 IBC: Login attempt: 2', 20);
    assert.strictEqual(r.status, EXIT_LOGIN_FAILED, r.stdout + r.stderr);
    assert.ok(lockoutExists());
  });

  it('lets "Login attempt: 1" through but stops on a two-digit attempt number', () => {
    let r = launch('IBC: Login attempt: 1', '', 0);
    assert.strictEqual(r.status, 0, r.stdout);
    r = launch('', 'IBC: Login attempt: 12', 0);
    assert.strictEqual(r.status, EXIT_LOGIN_FAILED, r.stdout);
  });

  it('ignores failure lines already in the IBC log before launch', () => {
    fs.writeFileSync(path.join(logDir, 'ibc-3.24.2_GATEWAY-10.45_Test.txt'),
      'IBC: Too many failed login attempts.\nIBC: Login attempt: 5\n');
    const r = launch('', 'IBC: Login attempt: 1', 0);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.ok(!lockoutExists());
  });

  it('refuses to launch while locked out, and allows again after clear', () => {
    launch('IBC: Too many failed login attempts', '', 20);
    let r = launch('', '', 0);
    assert.strictEqual(r.status, EXIT_REFUSED);
    assert.match(r.stdout, /lockout/i);
    assert.strictEqual(guard(['check']).status, EXIT_REFUSED);
    assert.strictEqual(guard(['clear']).status, 0);
    r = launch('', '', 0);
    assert.strictEqual(r.status, 0, r.stdout);
  });

  it('enforces the minimum interval between launches', () => {
    assert.strictEqual(launch().status, 0);
    const r = launch('', '', 0, { GUARD_MIN_INTERVAL_SEC: '600' });
    assert.strictEqual(r.status, EXIT_REFUSED);
    assert.match(r.stdout, /minimum 600s/);
  });

  it('enforces the 24h launch cap, ignoring launches older than 24h', () => {
    fs.mkdirSync(stateDir, { recursive: true });
    const nowSec = Math.floor(Date.now() / 1000);
    const old = nowSec - 90000;
    fs.writeFileSync(path.join(stateDir, 'launches.log'),
      [old, old, nowSec - 3000, nowSec - 2000].join('\n') + '\n');
    let r = launch('', '', 0, { GUARD_MAX_LAUNCHES_24H: '3' });
    assert.strictEqual(r.status, 0, r.stdout);
    r = launch('', '', 0, { GUARD_MAX_LAUNCHES_24H: '3' });
    assert.strictEqual(r.status, EXIT_REFUSED);
    assert.match(r.stdout, /launches in the last 24h/);
  });

  it('refuses to launch a second Gateway while one is running', async () => {
    const first = spawn(fakePath, ['', '', '10'], { env, stdio: 'ignore' });
    await new Promise((res) => setTimeout(res, 300));
    try {
      const r = launch('', '', 0);
      assert.strictEqual(r.status, EXIT_REFUSED);
      assert.match(r.stdout, /already running/);
    } finally {
      first.kill('SIGKILL');
    }
  });

  it('stops at the IBKR Lite "free trading" dialog (exit 78) without a lockout', () => {
    const start = Date.now();
    const r = launch('API support is not available for accounts that support free trading.', '', 20);
    assert.strictEqual(r.status, 78, r.stdout + r.stderr);
    assert.ok(Date.now() - start < 15000, 'should stop at once, not wait for the port timeout');
    assert.ok(!lockoutExists(), 'the login worked: no lockout');
    assert.strictEqual(spawnSync('pgrep', ['-f', fakeName]).status, 1, 'fake Gateway was stopped');
  });

  it('does not count a launch whose API port came up toward the 24h cap', () => {
    const port = freePort();
    const capEnv = { GUARD_API_PORT: String(port), GUARD_LOGIN_TIMEOUT_SEC: '5', GUARD_MAX_LAUNCHES_24H: '1' };
    let r = launch('', '', 2, capEnv, port);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const lines = fs.readFileSync(path.join(stateDir, 'launches.log'), 'utf8').trim().split('\n');
    assert.strictEqual(lines.length, 2);
    assert.match(lines[1], /^\d+ ok$/);
    // Cap of 1, but the only launch succeeded: another is allowed.
    r = launch('', '', 2, capEnv, port);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(guard(['status'], capEnv).stdout, /unsuccessful launches in last 24h: 0 \(limit 1\); successful: 2/);
  });

  it('wait-time reports when the interval and cap allow the next launch', () => {
    fs.mkdirSync(stateDir, { recursive: true });
    const nowSec = Math.floor(Date.now() / 1000);
    const log = path.join(stateDir, 'launches.log');
    assert.strictEqual(guard(['wait-time']).stdout.trim(), '0');
    fs.writeFileSync(log, `${nowSec - 100}\n`);
    let w = Number(guard(['wait-time'], { GUARD_MIN_INTERVAL_SEC: '600' }).stdout.trim());
    assert.ok(w >= 495 && w <= 500, `interval wait ${w}`);
    // Cap 2: two unsuccessful launches, the oldest 20h ago -> about 4h to wait.
    fs.writeFileSync(log, `${nowSec - 72000}\n${nowSec - 3600}\n`);
    w = Number(guard(['wait-time'], { GUARD_MAX_LAUNCHES_24H: '2' }).stdout.trim());
    assert.ok(w >= 14390 && w <= 14400, `cap wait ${w}`);
    // The same two, but the older one succeeded: no cap wait.
    fs.writeFileSync(log, `${nowSec - 72000}\n${nowSec - 72000} ok\n${nowSec - 3600}\n`);
    assert.strictEqual(guard(['wait-time'], { GUARD_MAX_LAUNCHES_24H: '2' }).stdout.trim(), '0');
    fs.writeFileSync(path.join(stateDir, 'LOCKOUT'), 'test\n');
    assert.strictEqual(guard(['wait-time']).stdout.trim(), 'locked');
  });

  it('stops a Gateway whose API port never comes up (stuck), without a lockout', () => {
    const port = freePort();
    const r = launch('', '', 20, { GUARD_API_PORT: String(port), GUARD_LOGIN_TIMEOUT_SEC: '2' });
    assert.strictEqual(r.status, 77);
    assert.match(r.stdout, /STUCK: API port/);
    assert.ok(!lockoutExists(), 'stuck is not a failed login: no lockout');
    assert.ok(fs.readFileSync(path.join(stateDir, 'stuck.log'), 'utf8').includes(`port ${port}`));
    assert.strictEqual(spawnSync('pgrep', ['-f', fakeName]).status, 1, 'fake Gateway was stopped');
  });

  it('lets a Gateway run when its API port comes up', () => {
    const port = freePort();
    const r = launch('', '', 4, { GUARD_API_PORT: String(port), GUARD_LOGIN_TIMEOUT_SEC: '3' }, port);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, new RegExp(`API port ${port} is listening`));
  });

  it('refuses to launch when something already listens on the API port', async () => {
    const port = freePort();
    const holder = spawn('python3', ['-c',
      `import socket,time; s=socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind(('127.0.0.1', ${port})); s.listen(); time.sleep(15)`],
      { stdio: 'ignore' });
    await new Promise((res) => setTimeout(res, 600));
    try {
      const r = launch('', '', 0, { GUARD_API_PORT: String(port) });
      assert.strictEqual(r.status, EXIT_REFUSED);
      assert.match(r.stdout, /already listens on API port/);
    } finally {
      holder.kill('SIGKILL');
    }
  });
});
