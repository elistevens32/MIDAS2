'use strict';

/**
 * Hookup H3.5: the rules stage in the real signal pipeline.
 *
 * Real: signal-pipeline, context-builder, position-sizer, rules runtime /
 * stage / context / engine / exit-guard / circuit-breaker / recorder,
 * decision-log, Bell (with a fixture session provider), temp database with
 * all migrations. Faked: the strategy (fixed target), the risk gate (passes),
 * the intent/order builders and the order manager (record the submission).
 */

const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const migrations = require('../../src/core/migrations');
const hookup = require('../../src/core/hookup');
const bell = require('../../src/scheduler/bell');
const pipeline = require('../../src/pipeline/signal-pipeline');
const contextBuilder = require('../../src/pipeline/context-builder');
const positionSizer = require('../../src/risk/position-sizer');
const runtime = require('../../src/rules/runtime');
const rulesStage = require('../../src/rules/stage');
const rulesContext = require('../../src/rules/context');

const ROOT = path.join(__dirname, '..', '..');
const { SEEDED_ACCOUNT: ACCOUNT } = require('../helpers/seeded-account');
const INSTANCE = 'h3-rules-test';
const SPY = 756733;

// Tuesday 2026-12-22: regular session 14:30Z - 21:00Z
const OPEN = Date.UTC(2026, 11, 22, 14, 30);
const CLOSE = Date.UTC(2026, 11, 22, 21, 0);
const MIDDAY = Date.UTC(2026, 11, 22, 17, 0);
const LAST_10_MIN = Date.UTC(2026, 11, 22, 20, 50);

let position = 0;
let target = 1;
let submissions = [];

const fixtureProvider = {
  getSession: () => ({ open: OPEN, close: CLOSE, isHalfDay: false, isHoliday: false }),
  getHolidays: () => []
};

function initPipeline() {
  pipeline.init({
    instanceId: INSTANCE,
    contextBuilder,
    signalSource: { evaluate: () => ({ normalizedTarget: target, reason: 'test' }) },
    rulesStage,
    riskGate: { check: () => ({ passed: true, checks: [] }) },
    positionSizer,
    intentTranslator: { translate: (ctx, sizing) => ({ action: sizing.deltaShares > 0 ? 'BUY' : 'SELL', quantity: Math.abs(sizing.deltaShares) }) },
    orderBuilder: { build: (ctx, intent) => [{ clientOrderId: `o-${submissions.length + 1}`, ...intent }] },
    orderManager: { submit: (orders) => { submissions.push(orders); return { submitted: true, clientOrderId: orders[0].clientOrderId }; } }
  });
}

function run(at) {
  clock.setTestTime(at);
  return pipeline.evaluate({ symbol: 'SPY', conId: SPY, barTimestamp: at - 5000, bar: { close: 500 } });
}

function lastDecision() {
  return db.queryOne('SELECT outcome, rule_verdicts FROM decision_log ORDER BY id DESC LIMIT 1');
}

// One entry fill earlier today (the order row itself is not needed here)
function addEntryFillToday() {
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.run(`INSERT INTO fills (account_id, order_id, execution_id, instance_id, symbol, con_id, quantity, price_cents, filled_at, is_entry)
            VALUES (?, 'ord-1', 'exec-1', ?, 'SPY', ?, 10, 50000, ?, 1)`, [ACCOUNT, INSTANCE, SPY, MIDDAY - 3600000]);
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

function writeRule(dir, name, body) {
  fs.writeFileSync(path.join(dir, name), body);
}

describe('H3.5 rules stage in the signal pipeline', () => {
  let dbPath;
  const saved = { error: console.error, warn: console.warn, log: console.log };

  before(() => {
    dbPath = path.join(os.tmpdir(), `midas-h3-pipe-${Date.now()}-${process.pid}.db`);
    db.initDb({ path: dbPath });
    migrations.migrateUp(path.join(ROOT, 'migrations'));
    db.run(`INSERT INTO strategy_instances (id, strategy_name, category, account_id, symbols, timeframes, params, enabled, created_at)
            VALUES (?, 'test-strategy', 'dayTrade', ?, '["SPY"]', '["1m"]', '{"quantity":10}', 1, 0)`, [INSTANCE, ACCOUNT]);
    bell.injectProvider(fixtureProvider);
    contextBuilder.setPositionTracker({ getPosition: () => ({ quantity: position, avgCostCents: 50000, unrealizedPnlCents: 0 }) });
    contextBuilder.setPendingSource({ getPendingQuantity: () => 0 });
    contextBuilder.setAccountState({ getEquityForSizing: () => ({ equityCents: 100000000, isValid: true }) });
    console.error = () => {}; console.warn = () => {}; console.log = () => {};
  });

  after(() => {
    console.error = saved.error; console.warn = saved.warn; console.log = saved.log;
    delete process.env.MIDAS_HOOKUP_H3_RULES;
    hookup._reset();
    clock.resetToLive();
    bell.clearProvider();
    contextBuilder.reset();
    pipeline.reset();
    runtime.reset();
    rulesContext.reset();
    try { db.closeDb && db.closeDb(); } catch (e) { /* ignore */ }
    try { fs.unlinkSync(dbPath); } catch (e) { /* ignore */ }
  });

  beforeEach(() => {
    delete process.env.MIDAS_HOOKUP_H3_RULES;
    hookup._reset();
    runtime.reset();
    runtime.load({ onAlert: () => {} });
    rulesContext.reset();
    position = 0;
    target = 1;
    submissions = [];
    db.run('DELETE FROM fills');
    initPipeline();
  });

  it('an entry mid-session passes the rules and is submitted; the evaluation is recorded', () => {
    const before = db.queryOne('SELECT COUNT(*) AS n FROM rule_evaluations').n;
    const r = run(MIDDAY);
    assert.strictEqual(r.outcome, 'orders_submitted');
    assert.strictEqual(r.stages.rules.ran, true);
    assert.strictEqual(r.stages.rules.permitted, true);
    assert.strictEqual(r.stages.rules.targetPosition, 10);
    assert.ok(r.stages.rules.result.passingRules.includes('session-phase'));
    assert.strictEqual(submissions.length, 1);
    assert.strictEqual(db.queryOne('SELECT COUNT(*) AS n FROM rule_evaluations').n, before + 1);
    assert.ok(lastDecision().rule_verdicts);
  });

  it('the session-phase rule vetoes an entry in the last 15 minutes (and time-to-close agrees)', () => {
    const r = run(LAST_10_MIN);
    assert.strictEqual(r.outcome, 'blocked_by_rules');
    assert.strictEqual(submissions.length, 0);
    const ids = r.stages.rules.result.vetoingRules.map(v => v.id).sort();
    assert.deepStrictEqual(ids, ['session-phase', 'time-to-close']);
    const d = lastDecision();
    assert.strictEqual(d.outcome, 'blocked_by_rules');
    assert.match(d.rule_verdicts, /blocked_session_phase/);
    const block = db.queryOne('SELECT vetoing_rules_json, passing_rules_json FROM rule_blocks ORDER BY id DESC LIMIT 1');
    assert.match(block.vetoing_rules_json, /session-phase/);
    assert.match(block.passing_rules_json, /data-quality/); // in-scope rules that passed are recorded too
  });

  it('an exit in the last 15 minutes is never blocked', () => {
    position = 10;
    target = 0;
    const r = run(LAST_10_MIN);
    assert.strictEqual(r.outcome, 'orders_submitted');
    assert.strictEqual(r.stages.rules.permitted, true);
    assert.strictEqual(submissions[0][0].action, 'SELL');
  });

  it('an increase in the last 15 minutes is vetoed', () => {
    position = 5;
    target = 1; // capped at 10 shares: an increase of 5
    const r = run(LAST_10_MIN);
    assert.strictEqual(r.outcome, 'blocked_by_rules');
  });

  it('a hold is not evaluated or recorded', () => {
    position = 10;
    const before = db.queryOne('SELECT COUNT(*) AS n FROM rule_evaluations').n;
    const r = run(MIDDAY);
    assert.strictEqual(r.stages.rules.ran, false);
    assert.strictEqual(r.stages.rules.skipped, 'no_change');
    assert.strictEqual(db.queryOne('SELECT COUNT(*) AS n FROM rule_evaluations').n, before);
  });

  it('a log-only rule records its veto but does not block', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'midas-h3-cfg-'));
    fs.writeFileSync(path.join(dir, 'rules.yaml'), [
      'instances:',
      `  ${INSTANCE}:`,
      '    daily-trade-limit: { mode: log_only, parameters: { maxTrades: 1 } }'
    ].join('\n'));
    runtime.reset();
    runtime.load({ configDir: dir, onAlert: () => {} });
    addEntryFillToday();
    const r = run(MIDDAY);
    assert.strictEqual(r.outcome, 'orders_submitted');
    assert.deepStrictEqual(r.stages.rules.result.logOnlyVetoes.map(v => v.id), ['daily-trade-limit']);
  });

  it('the same daily limit in enforce mode blocks the entry', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'midas-h3-cfg-'));
    fs.writeFileSync(path.join(dir, 'rules.yaml'), `instances:\n  ${INSTANCE}:\n    daily-trade-limit: { parameters: { maxTrades: 1 } }\n`);
    runtime.reset();
    runtime.load({ configDir: dir, onAlert: () => {} });
    addEntryFillToday();
    const r = run(MIDDAY);
    assert.strictEqual(r.outcome, 'blocked_by_rules');
    assert.strictEqual(r.stages.rules.result.vetoingRules[0].reason, 'daily_trade_limit_reached');
  });

  it('a rule that keeps throwing vetoes entries, is then disabled by its circuit breaker, and exits always pass', () => {
    const custom = fs.mkdtempSync(path.join(os.tmpdir(), 'midas-h3-rules-'));
    writeRule(custom, 'broken.js', `module.exports = {
      id: 'broken', version: '1.0.0', enabled: true,
      applies_to: { instances: ['*'] },
      evaluate(signal, context) { if (context && context.instanceId) throw new Error('boom'); return { veto: false }; }
    };`);
    const alerts = [];
    runtime.reset();
    runtime.load({ customDir: custom, onAlert: a => alerts.push(a) });

    // While the rule throws: an entry is vetoed (fail closed) ...
    position = 0; target = 1;
    let r = run(MIDDAY);
    assert.strictEqual(r.outcome, 'blocked_by_rules');
    assert.strictEqual(r.stages.rules.result.vetoingRules[0].reason, 'rule_threw_exception');
    // ... and an exit still goes through (exit guard)
    position = 10; target = 0;
    r = run(MIDDAY + 1000);
    assert.strictEqual(r.outcome, 'orders_submitted');
    assert.strictEqual(r.stages.rules.result.exitGuardApplied, true);

    // Keep failing until the breaker opens (5 consecutive failures)
    let opened = false;
    for (let i = 0; i < 10 && !opened; i++) {
      position = 0; target = 1;
      assert.strictEqual(run(MIDDAY + 2000 + i * 1000).outcome, 'blocked_by_rules');
      opened = alerts.some(a => a.type === 'circuit_opened' && a.ruleId === 'broken');
    }
    assert.ok(opened, 'circuit breaker opened');

    position = 0; target = 1;
    r = run(MIDDAY + 20000);
    assert.strictEqual(r.outcome, 'orders_submitted');
    assert.deepStrictEqual(r.stages.rules.result.skippedRules, [{ id: 'broken', reason: 'circuit_breaker_open' }]);
    assert.strictEqual(runtime.getStatus().rules.find(x => x.id === 'broken').circuit, 'open');
  });

  it('rules not ready (bad config): entries vetoed, exits pass', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'midas-h3-cfg-'));
    fs.writeFileSync(path.join(dir, 'rules.yaml'), 'rules:\n  nope: { enabled: true }\n');
    runtime.reset();
    runtime.load({ configDir: dir, onAlert: () => {} });
    const r = run(MIDDAY);
    assert.strictEqual(r.outcome, 'blocked_by_rules');
    assert.strictEqual(r.stages.rules.result.vetoingRules[0].reason, 'rules_not_ready');
    position = 10; target = 0;
    assert.strictEqual(run(MIDDAY + 1000).outcome, 'orders_submitted');
  });

  it('hookup.h3_rules=false skips the stage', () => {
    process.env.MIDAS_HOOKUP_H3_RULES = 'false';
    hookup._reset();
    const r = run(LAST_10_MIN);
    assert.strictEqual(r.outcome, 'orders_submitted');
    assert.strictEqual(r.stages.rules.skipped, 'hookup_off');
  });

  it('no session provider: session rules pass, the gap is listed', () => {
    bell.clearProvider();
    try {
      const r = run(LAST_10_MIN);
      assert.strictEqual(r.outcome, 'orders_submitted');
      assert.ok(r.stages.rules.missingContext.includes('session'));
    } finally {
      bell.injectProvider(fixtureProvider);
    }
  });

  it('New York time helpers', () => {
    assert.strictEqual(rulesContext.nyDate(Date.UTC(2026, 11, 23, 3, 0)), '2026-12-22');
    assert.strictEqual(rulesContext.nyToEpoch('2026-12-22', '09:30'), OPEN);
    assert.strictEqual(rulesContext.nyToEpoch('2026-07-01', '09:30'), Date.UTC(2026, 6, 1, 13, 30));
  });
});
