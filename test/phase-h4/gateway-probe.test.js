'use strict';

/**
 * H4.5 Gateway probe against fakes (never a real Gateway): healthy (passive
 * and by handshake), unreachable, unauthenticated (process without port past
 * the grace time, lockout), timeout (dialog); rows in gateway_probes; paper
 * only; a 2FA-needed probe reaches the alert policy.
 */

const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const { freshDb } = require('../helpers/h4-db');
const probeMod = require('../../src/broker/gateway-probe');
const { GatewayProbe, PROBE_CLIENT_ID } = probeMod;
const { AlertPolicy, PHASE } = require('../../src/notifications/alert-policy');

const PAPER = { id: 'DUR448597', type: 'paper', gatewayHost: '127.0.0.1', gatewayPort: 4002 };
const LIVE = { id: 'U15373914', type: 'live', gatewayHost: '127.0.0.1', gatewayPort: 4001 };

function fakeWorld(over = {}) {
  const w = {
    now: Date.UTC(2026, 11, 22, 10, 0),
    port: false, process: false, ready: false, launcher: { state: 'running' },
    connectResult: { result: 'healthy', accounts: ['DUR448597'], serverVersion: '178', latencyMs: 40 },
    connects: [], results: [], ...over
  };
  w.deps = {
    now: () => w.now,
    isPortListening: (port) => { assert.strictEqual(port, 4002); return w.port; },
    isGatewayProcessRunning: () => w.process,
    launcherStatus: () => w.launcher,
    isSupervisorReady: () => w.ready,
    connect: async (host, port, clientId) => { w.connects.push({ host, port, clientId }); return w.connectResult; },
    onResult: (id, p) => w.results.push({ id, ...p })
  };
  return w;
}

beforeEach(() => freshDb());

test('only paper accounts are probed', () => {
  const p = new GatewayProbe({ accounts: [PAPER, LIVE], deps: fakeWorld().deps });
  assert.deepStrictEqual(p.accounts.map(a => a.id), ['DUR448597']);
  assert.strictEqual(probeMod.startForAccounts([LIVE], fakeWorld().deps), null);
});

test('MIDAS connected: healthy without opening another connection', async () => {
  const w = fakeWorld({ ready: true, port: true });
  const row = await new GatewayProbe({ accounts: [PAPER], deps: w.deps }).probeAccount(PAPER);
  assert.strictEqual(row.outcome, 'healthy');
  assert.strictEqual(row.method, 'passive');
  assert.strictEqual(w.connects.length, 0);
});

test('port listening, MIDAS not connected: handshake on the probe client id', async () => {
  const w = fakeWorld({ port: true });
  const row = await new GatewayProbe({ accounts: [PAPER], deps: w.deps }).probeAccount(PAPER);
  assert.strictEqual(row.outcome, 'healthy');
  assert.strictEqual(row.method, 'connect');
  assert.deepStrictEqual(w.connects, [{ host: '127.0.0.1', port: 4002, clientId: PROBE_CLIENT_ID }]);
  assert.strictEqual(PROBE_CLIENT_ID, 202);
  const db = require('../../src/core/db');
  const stored = db.queryOne('SELECT * FROM gateway_probes');
  assert.strictEqual(stored.outcome, 'healthy');
  assert.strictEqual(stored.server_version, '178');
  assert.strictEqual(probeMod.getLatest()[0].account_id, 'DUR448597');
});

test('port accepts but no handshake: timeout (dialog)', async () => {
  const w = fakeWorld({ port: true, connectResult: { result: 'timeout', latencyMs: 10000, detail: 'no API handshake' } });
  const row = await new GatewayProbe({ accounts: [PAPER], deps: w.deps }).probeAccount(PAPER);
  assert.strictEqual(row.outcome, 'timeout');
});

test('nothing running: unreachable, no connection attempt', async () => {
  const w = fakeWorld();
  const row = await new GatewayProbe({ accounts: [PAPER], deps: w.deps }).probeAccount(PAPER);
  assert.strictEqual(row.outcome, 'unreachable');
  assert.match(row.detail, /not running/);
  assert.strictEqual(w.connects.length, 0);
});

test('Gateway process without API port: starting, then 2FA needed after the grace time', async () => {
  const w = fakeWorld({ process: true, launcher: { state: 'starting' } });
  const probe = new GatewayProbe({ accounts: [PAPER], deps: w.deps, loginGraceMs: 5 * 60000 });
  assert.strictEqual((await probe.probeAccount(PAPER)).outcome, 'unreachable');
  w.now += 4 * 60000;
  assert.strictEqual((await probe.probeAccount(PAPER)).outcome, 'unreachable');
  w.now += 2 * 60000;
  const row = await probe.probeAccount(PAPER);
  assert.strictEqual(row.outcome, 'unauthenticated');
  assert.match(row.detail, /2FA/);
  // port opens: back to healthy and the timer resets
  w.port = true;
  assert.strictEqual((await probe.probeAccount(PAPER)).outcome, 'healthy');
});

test('login guard lockout is unauthenticated at once', async () => {
  const w = fakeWorld({ launcher: { state: 'locked_out', detail: 'login failed' } });
  const row = await new GatewayProbe({ accounts: [PAPER], deps: w.deps }).probeAccount(PAPER);
  assert.strictEqual(row.outcome, 'unauthenticated');
});

test('probe results drive the alert policy: 2FA alert, then cleared', async () => {
  const sent = [];
  const policy = new AlertPolicy({ send: (k, t, s) => { sent.push({ k, s }); return { queued: true }; }, marketPhase: () => PHASE.OVERNIGHT });
  const w = fakeWorld({ process: true, launcher: { state: 'starting' } });
  w.deps.onResult = (id, p) => policy.onProbe(id, p, w.now);
  const probe = new GatewayProbe({ accounts: [PAPER], deps: w.deps, loginGraceMs: 0 });
  await probe.probeAccount(PAPER);
  assert.deepStrictEqual(sent, [{ k: 'gateway.2fa:DUR448597', s: 'error' }]);
  w.port = true; w.ready = true;
  await probe.probeAccount(PAPER);
  assert.strictEqual(sent[1].k, 'gateway.recovered:DUR448597');
});
