'use strict';

/**
 * Control Harness panel routes (routes/controls.js /harness/*), against a
 * fresh test database. Written 2026-12-22 when the ctrl-04-panel branch was
 * merged: its routes used a strategy_state/control_cycles layout that no
 * longer exists. Nothing here evaluates the strategy or talks to IBKR.
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const os = require('os');
const express = require('express');

const db = require('../../src/core/db');
const migrations = require('../../src/core/migrations');
const accountRegistry = require('../../src/core/account-registry');
const harnessCli = require('../../src/control/harness-cli');

const INSTANCE = 'test-harness-SPY-paper';
let server;
let base;

function freshDb() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'midas-hroutes-'));
  db.initDb({ path: path.join(tmp, 'h.db') });
  migrations.migrateUp(path.join(__dirname, '../../migrations'));
  db.run("UPDATE accounts SET enabled = 0 WHERE type = 'paper'");
  accountRegistry.invalidateCache();
  accountRegistry.createAccount({ id: 'DU0000011', type: 'paper', gatewayHost: '127.0.0.1', gatewayPort: 4002,
    clientId: 71, enabled: true, displayName: 'paper', accentColour: '#000' });
  accountRegistry.createAccount({ id: 'U0000022', type: 'live', gatewayHost: '127.0.0.1', gatewayPort: 4001,
    clientId: 72, enabled: false, displayName: 'live', accentColour: '#000' });
  accountRegistry.invalidateCache();
  harnessCli.assignAccount('DU0000011');
  db.run('UPDATE strategy_instances SET enabled = 0 WHERE id = ?', [INSTANCE]);
}

async function call(method, url, body) {
  const res = await fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, body: await res.json() };
}

function addCycle(n, runId, fields = {}) {
  const row = {
    cycle_number: n, instance_id: INSTANCE, account_id: 'DU0000011', direction: 'long',
    seed: 's', intended_hold_ms: 1000, outcome: 'completed', created_at: Date.now() - 60000,
    run_id: runId, ...fields
  };
  const cols = Object.keys(row);
  db.run(`INSERT INTO control_cycles (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`,
    cols.map(c => row[c]));
}

before(async () => {
  freshDb();
  const app = express();
  app.use(express.json());
  app.use('/control', require('../../routes/controls'));
  await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise(resolve => server.close(resolve)));

test('metrics before any run: stopped, no cycles', async () => {
  const r = await call('GET', '/control/harness/metrics');
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.instanceId, INSTANCE);
  assert.strictEqual(r.body.running, false);
  assert.strictEqual(r.body.metrics.totalCycles, 0);
  assert.ok(r.body.instances.some(i => i.id === INSTANCE));
});

test('start writes fresh state, enables the instance and logs the action', async () => {
  const r = await call('POST', '/control/harness/start', { seed: 'panel-test' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.seed, 'panel-test');
  assert.ok(r.body.runId);
  assert.strictEqual(db.queryOne('SELECT enabled FROM strategy_instances WHERE id = ?', [INSTANCE]).enabled, 1);
  const state = JSON.parse(db.queryOne('SELECT state FROM strategy_state WHERE instance_id = ?', [INSTANCE]).state);
  assert.strictEqual(state.phase, 'IDLE');
  assert.strictEqual(state.seed, 'panel-test');
  assert.ok(db.queryOne("SELECT 1 AS x FROM control_actions WHERE action = 'harness-start' AND target = ?", [INSTANCE]));

  const m = await call('GET', '/control/harness/metrics');
  assert.strictEqual(m.body.running, true);
  assert.strictEqual(m.body.currentCycle.seed, 'panel-test');
});

test('start refuses while a cycle is in progress', async () => {
  const row = db.queryOne('SELECT state FROM strategy_state WHERE instance_id = ?', [INSTANCE]);
  const state = { ...JSON.parse(row.state), phase: 'HOLDING', cycleNumber: 2 };
  db.run('UPDATE strategy_state SET state = ? WHERE instance_id = ?', [JSON.stringify(state), INSTANCE]);
  const r = await call('POST', '/control/harness/start', {});
  assert.strictEqual(r.status, 409);
  assert.strictEqual(r.body.phase, 'HOLDING');
});

test('metrics count only the current run and compute slippage', async () => {
  const runId = JSON.parse(db.queryOne('SELECT state FROM strategy_state WHERE instance_id = ?', [INSTANCE]).state).runId;
  addCycle(1, 'old-run', { outcome: 'entry_failed' });
  // long: bought 1 cent above a $500.00 decision (0.2 bps worse), sold at the decision price
  addCycle(1, runId, {
    actual_hold_ms: 5000, entry_decision_price_cents: 50000, entry_fill_price_cents: 50001,
    exit_decision_price_cents: 50100, exit_fill_price_cents: 50100,
    checks_passed: JSON.stringify(['orders_count']), checks_failed: '[]'
  });
  addCycle(2, runId, { outcome: 'entry_failed', checks_failed: JSON.stringify(['fill']) });
  addCycle(3, runId, { outcome: 'in_progress' });

  const r = await call('GET', '/control/harness/metrics');
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const m = r.body.metrics;
  assert.strictEqual(m.runId, runId);
  assert.strictEqual(m.totalCycles, 3);
  assert.strictEqual(m.passed, 1);
  assert.strictEqual(m.failed, 1);
  assert.strictEqual(m.inProgress, 1);
  assert.strictEqual(m.avgSlippageBps, 0.1); // (0.2 + 0) / 2
  assert.strictEqual(r.body.recentCycles.length, 3);
  assert.strictEqual(r.body.recentCycles[0].cycleNumber, 3);
  const c1 = r.body.recentCycles.find(c => c.cycleNumber === 1);
  assert.strictEqual(c1.holdDurationMs, 5000);
  assert.strictEqual(c1.passed, true);
  assert.strictEqual(r.body.recentCycles.find(c => c.cycleNumber === 2).passed, false);
});

test('stop disables the instance and reports an open position', async () => {
  db.run(`INSERT INTO positions (account_id, instance_id, symbol, con_id, quantity, avg_entry_cents, opened_at)
          VALUES ('DU0000011', ?, 'SPY', 756733, 1, 50000, ?)`, [INSTANCE, Date.now()]);
  const r = await call('POST', '/control/harness/stop', { reason: 'test' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(db.queryOne('SELECT enabled FROM strategy_instances WHERE id = ?', [INSTANCE]).enabled, 0);
  assert.strictEqual(r.body.openPositions.length, 1);
  assert.match(r.body.message, /flatten/i);
  const s = await call('GET', '/control/harness/status');
  assert.strictEqual(s.body.running, false);
  assert.strictEqual(s.body.enabled, false);
});

test('start refuses an instance on a live account', async () => {
  db.run('UPDATE strategy_instances SET account_id = ? WHERE id = ?', ['U0000022', INSTANCE]);
  try {
    const r = await call('POST', '/control/harness/start', {});
    assert.strictEqual(r.status, 400);
    assert.match(r.body.error, /not on a paper account/);
    assert.strictEqual(db.queryOne('SELECT enabled FROM strategy_instances WHERE id = ?', [INSTANCE]).enabled, 0);
  } finally {
    db.run('UPDATE strategy_instances SET account_id = ? WHERE id = ?', ['DU0000011', INSTANCE]);
  }
});

test('an explicit instanceId must be a test-harness instance', async () => {
  const r = await call('GET', '/control/harness/metrics?instanceId=no-such-instance');
  assert.strictEqual(r.status, 500);
  assert.match(r.body.error, /not found/);
});
