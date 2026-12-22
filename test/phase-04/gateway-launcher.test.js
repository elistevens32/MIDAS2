'use strict';

/**
 * Gateway launcher decisions (src/broker/gateway-launcher.js), with fake
 * probes and a fake launch process: nothing real is started.
 */

const { describe, it } = require('node:test');
const assert = require('assert');
const EventEmitter = require('events');

const { GatewayLauncher, startForAccounts, EXIT_REFUSED, EXIT_LOGIN_FAILED, EXIT_STUCK, EXIT_ACCOUNT_BLOCKED } =
  require('../../src/broker/gateway-launcher');

function setup(overrides = {}) {
  const world = {
    port: false, process: false, lockout: false, wait: 0, now: 1000,
    spawned: [], statuses: [], ...overrides
  };
  const launcher = new GatewayLauncher({
    port: 4002,
    launcherPath: '/fake/start-gateway-macos.sh',
    retryDelayMs: 60000,
    blockedRetryMs: 3600000,
    externalStuckMs: 600000,
    deps: {
      isPortListening: () => world.port,
      isGatewayProcessRunning: () => world.process,
      lockoutExists: () => world.lockout,
      guardWaitSeconds: () => world.wait,
      spawnLauncher: () => { const c = new EventEmitter(); world.spawned.push(c); return c; },
      setStatus: (s) => world.statuses.push(s),
      now: () => world.now
    }
  });
  return { launcher, world };
}

describe('GatewayLauncher', () => {
  it('launches when the port is down and nothing is running, only once while it starts', () => {
    const { launcher, world } = setup();
    assert.strictEqual(launcher.check(), 'launched');
    assert.strictEqual(launcher.check(), 'waiting');
    assert.strictEqual(world.spawned.length, 1);
    assert.strictEqual(launcher.state, 'starting');
  });

  it('does nothing while the API port is listening', () => {
    const { launcher, world } = setup({ port: true });
    assert.strictEqual(launcher.check(), 'running');
    assert.strictEqual(world.spawned.length, 0);
  });

  it('does not launch over a Gateway/guard started elsewhere (e.g. by hand)', () => {
    const { launcher, world } = setup({ process: true });
    assert.strictEqual(launcher.check(), 'waiting');
    assert.strictEqual(world.spawned.length, 0);
  });

  it('stops launching after a failed login (exit 76) until the lockout is cleared', () => {
    const { launcher, world } = setup();
    launcher.check();
    world.lockout = true;
    world.spawned[0].emit('exit', EXIT_LOGIN_FAILED);
    assert.strictEqual(launcher.state, 'locked_out');
    world.now += 10 * 60000;
    assert.strictEqual(launcher.check(), 'locked_out');
    assert.strictEqual(world.spawned.length, 1);

    world.lockout = false; // person ran `clear`
    assert.strictEqual(launcher.check(), 'launched');
    assert.strictEqual(world.spawned.length, 2);
  });

  it('relaunches a stuck Gateway (exit 77) after the retry delay, not before', () => {
    const { launcher, world } = setup();
    launcher.check();
    world.spawned[0].emit('exit', EXIT_STUCK);
    assert.strictEqual(launcher.state, 'waiting_to_retry');
    assert.strictEqual(launcher.check(), 'backoff');
    world.now += 60000;
    assert.strictEqual(launcher.check(), 'launched');
    assert.strictEqual(world.spawned.length, 2);
  });

  it('retries after the guard refuses (exit 75) when there is no lockout', () => {
    const { launcher, world } = setup();
    launcher.check();
    world.spawned[0].emit('exit', EXIT_REFUSED);
    assert.strictEqual(launcher.state, 'waiting_to_retry');
    world.now += 60000;
    assert.strictEqual(launcher.check(), 'launched');
  });

  it('relaunches after Gateway exits on its own (e.g. closed, 2FA timeout)', () => {
    const { launcher, world } = setup();
    launcher.check();
    world.spawned[0].emit('exit', 0);
    world.now += 60000;
    assert.strictEqual(launcher.check(), 'launched');
  });

  it('waits until the guard allows a launch instead of spawning one it would refuse', () => {
    const { launcher, world } = setup({ wait: 600 });
    assert.strictEqual(launcher.check(), 'backoff');
    assert.strictEqual(world.spawned.length, 0);
    assert.strictEqual(launcher.state, 'waiting_to_retry');
    assert.match(launcher.detail, /allows the next launch at/);
    assert.ok(launcher.status().nextAttemptAt);
    world.now += 300 * 1000;
    assert.strictEqual(launcher.check(), 'backoff');
    world.now += 306 * 1000;
    world.wait = 0;
    assert.strictEqual(launcher.check(), 'launched');
    assert.strictEqual(world.spawned.length, 1);
  });

  it('treats a guard lockout reported by wait-time as locked out', () => {
    const { launcher, world } = setup({ wait: 'locked' });
    assert.strictEqual(launcher.check(), 'locked_out');
    assert.strictEqual(world.spawned.length, 0);
  });

  it('still launches when the guard cannot report a wait (the guard decides)', () => {
    const { launcher } = setup({ wait: null });
    assert.strictEqual(launcher.check(), 'launched');
  });

  it('waits an hour after the IBKR Lite dialog (exit 78), without a lockout', () => {
    const { launcher, world } = setup();
    launcher.check();
    world.spawned[0].emit('exit', EXIT_ACCOUNT_BLOCKED);
    assert.strictEqual(launcher.state, 'waiting_to_retry');
    assert.match(launcher.detail, /IBKR Pro/);
    world.now += 59 * 60000;
    assert.strictEqual(launcher.check(), 'backoff');
    world.now += 2 * 60000;
    assert.strictEqual(launcher.check(), 'launched');
  });

  it('reports a Gateway started elsewhere that never opens its port, without stopping it', () => {
    const { launcher, world } = setup({ process: true });
    assert.strictEqual(launcher.check(), 'waiting');
    assert.strictEqual(launcher.state, 'starting');
    world.now += 600000;
    assert.strictEqual(launcher.check(), 'waiting');
    assert.strictEqual(launcher.state, 'external_stuck');
    assert.strictEqual(world.spawned.length, 0);
    world.process = false; // person closed it
    assert.strictEqual(launcher.check(), 'launched');
  });

  it('is on by default for a paper account, off with MIDAS_GATEWAY_AUTOSTART=false, never for live', () => {
    const saved = process.env.MIDAS_GATEWAY_AUTOSTART;
    try {
      process.env.MIDAS_GATEWAY_AUTOSTART = 'false';
      assert.strictEqual(startForAccounts([{ id: 'DUX', type: 'paper', gatewayPort: 4002 }]), null);
      delete process.env.MIDAS_GATEWAY_AUTOSTART;
      assert.strictEqual(startForAccounts([{ id: 'U1', type: 'live', gatewayPort: 4001 }]), null);
    } finally {
      if (saved === undefined) delete process.env.MIDAS_GATEWAY_AUTOSTART;
      else process.env.MIDAS_GATEWAY_AUTOSTART = saved;
    }
  });
});
