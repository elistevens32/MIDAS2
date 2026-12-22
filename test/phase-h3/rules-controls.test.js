'use strict';

/**
 * Hookup H3.6: Control Center rules endpoints (routes/controls.js) show the
 * real rules and toggle them. Temp database with all migrations.
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const os = require('os');
const express = require('express');

const db = require('../../src/core/db');
const migrations = require('../../src/core/migrations');
const runtime = require('../../src/rules/runtime');
const circuitBreaker = require('../../src/rules/circuit-breaker');

let server;
let base;
const saved = { log: console.log, warn: console.warn, error: console.error };

async function call(method, url, body) {
  const res = await fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, body: await res.json() };
}

describe('H3.6 Control Center rules endpoints', () => {
  before(async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'midas-h3-ctl-'));
    db.initDb({ path: path.join(tmp, 'c.db') });
    migrations.migrateUp(path.join(__dirname, '../../migrations'));
    console.log = () => {}; console.warn = () => {};
    runtime.reset();
    runtime.load({ onAlert: () => {} });
    const app = express();
    app.use(express.json());
    app.use('/control', require('../../routes/controls'));
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(() => new Promise(resolve => {
    console.log = saved.log; console.warn = saved.warn; console.error = saved.error;
    runtime.reset();
    server.close(resolve);
  }));

  it('GET /rules lists the loaded rules, not a hard-coded list', async () => {
    const r = await call('GET', '/control/rules');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.ready, true);
    const ids = r.body.rules.map(x => x.id).sort();
    assert.deepStrictEqual(ids, ['blackout', 'daily-trade-limit', 'data-quality', 'instance-drawdown',
      'loss-cooldown', 'session-phase', 'time-to-close']);
    const dd = r.body.rules.find(x => x.id === 'instance-drawdown');
    assert.strictEqual(dd.mode, 'log_only');
    assert.match(dd.description, /log only/);
    assert.strictEqual(r.body.rules.find(x => x.id === 'blackout').enabled, false);
    assert.strictEqual(typeof r.body.rules[0].vetoesToday, 'number');
  });

  it('counts vetoes recorded today', async () => {
    const now = Date.now();
    db.run(`INSERT INTO rule_evaluations (id, signal_id, instance_id, symbol, direction, normalized_target, timestamp, vetoed, rules_evaluated, created_at)
            VALUES (900, 's1', 'test-harness-SPY-paper', 'SPY', 'long', 1, ?, 1, 5, ?)`, [now, now]);
    const acct = db.queryOne('SELECT account_id FROM strategy_instances WHERE id = ?', ['test-harness-SPY-paper']).account_id;
    db.run(`INSERT INTO rule_blocks (id, account_id, eval_id, signal_id, instance_id, symbol, direction, normalized_target, timestamp,
              vetoing_rules_json, passing_rules_json, created_at)
            VALUES (900, ?, 900, 's1', 'test-harness-SPY-paper', 'SPY', 'long', 1, ?, '[]', '[]', ?)`, [acct, now, now]);
    db.run(`INSERT INTO rule_block_details (block_id, rule_id, rule_version, result, reason)
            VALUES (900, 'session-phase', '1.0.0', 'veto', 'blocked_session_phase')`);
    const r = await call('GET', '/control/rules');
    assert.strictEqual(r.body.rules.find(x => x.id === 'session-phase').vetoesToday, 1);
  });

  it('disabling needs confirmation; the toggle reaches the rules runtime and the audit log', async () => {
    let r = await call('POST', '/control/rule/time-to-close/toggle', { enabled: false });
    assert.strictEqual(r.status, 400);
    assert.strictEqual(runtime.isRuleEnabled('time-to-close'), true);

    r = await call('POST', '/control/rule/time-to-close/toggle', { enabled: false, confirmed: true, reason: 'test' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(runtime.isRuleEnabled('time-to-close'), false);
    const audit = db.queryOne("SELECT * FROM control_actions WHERE action = 'rule-toggle' ORDER BY id DESC LIMIT 1");
    assert.strictEqual(audit.target, 'time-to-close');
    assert.strictEqual(audit.previous_state, 'enabled');
    assert.strictEqual(audit.new_state, 'disabled');

    r = await call('POST', '/control/rule/time-to-close/toggle', { enabled: true });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(runtime.isRuleEnabled('time-to-close'), true);

    r = await call('GET', '/control/rules');
    assert.strictEqual(r.body.rules.find(x => x.id === 'time-to-close').toggle.enabled, true);
  });

  it('unknown rule and bad input are refused', async () => {
    assert.strictEqual((await call('POST', '/control/rule/nope/toggle', { enabled: true })).status, 404);
    assert.strictEqual((await call('POST', '/control/rule/blackout/toggle', { enabled: 'yes' })).status, 400);
  });

  it('circuit reset re-arms a rule its breaker disabled', async () => {
    circuitBreaker.manualOpen('data-quality', 'test');
    assert.strictEqual(circuitBreaker.isDisabled('data-quality'), true);
    const r = await call('POST', '/control/rule/data-quality/circuit-reset', {});
    assert.strictEqual(r.status, 200);
    assert.strictEqual(circuitBreaker.isDisabled('data-quality'), false);
    assert.strictEqual((await call('POST', '/control/rule/nope/circuit-reset', {})).status, 404);
  });
});
