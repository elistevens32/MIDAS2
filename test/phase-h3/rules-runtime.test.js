'use strict';

/**
 * Hookup H3.4: rules runtime (load rules/, apply config/rules/*.yaml,
 * validate, scope per instance). Temp database with all migrations.
 */

const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const db = require('../../src/core/db');
const migrations = require('../../src/core/migrations');
const runtime = require('../../src/rules/runtime');
const engine = require('../../src/rules/engine');

const ROOT = path.join(__dirname, '..', '..');

function tmpConfigDir(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'midas-rules-cfg-'));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  return dir;
}

const quiet = { onAlert: () => {} };

describe('H3.4 rules runtime', () => {
  let dbPath;
  const origError = console.error;
  const origWarn = console.warn;
  const origLog = console.log;

  before(() => {
    dbPath = path.join(os.tmpdir(), `midas-h3-runtime-${Date.now()}-${process.pid}.db`);
    db.initDb({ path: dbPath });
    migrations.migrateUp(path.join(ROOT, 'migrations'));
    console.error = () => {};
    console.warn = () => {};
    console.log = () => {};
  });

  after(() => {
    console.error = origError;
    console.warn = origWarn;
    console.log = origLog;
    runtime.reset();
    try { db.closeDb && db.closeDb(); } catch (e) { /* ignore */ }
    try { fs.unlinkSync(dbPath); } catch (e) { /* ignore */ }
  });

  beforeEach(() => runtime.reset());

  it('loads the seven built-in rules with the shipped config/rules', () => {
    const s = runtime.load(quiet);
    assert.deepStrictEqual(s.errors, []);
    assert.strictEqual(s.ready, true);
    const ids = s.rules.map(r => r.id).sort();
    assert.deepStrictEqual(ids, ['blackout', 'daily-trade-limit', 'data-quality', 'instance-drawdown',
      'loss-cooldown', 'session-phase', 'time-to-close']);
    const by = Object.fromEntries(s.rules.map(r => [r.id, r]));
    assert.strictEqual(by.blackout.enabled, false);
    assert.strictEqual(by['loss-cooldown'].enabled, false);
    assert.strictEqual(by['instance-drawdown'].mode, 'log_only');
    assert.deepStrictEqual(by['session-phase'].parameters.blockedPhases,
      ['pre_market', 'close', 'post_market', 'closed']);
    assert.strictEqual(runtime.getSessionSettings().closePhaseMinutes, 15);
    assert.strictEqual(engine.getRules().length, 7);
  });

  it('records a config snapshot per rule', () => {
    db.run('DELETE FROM rule_config_snapshots');
    runtime.load(quiet);
    const n = db.queryOne('SELECT COUNT(*) AS n FROM rule_config_snapshots').n;
    assert.strictEqual(n, 7);
  });

  it('reports every config error at once and is then not ready', () => {
    const dir = tmpConfigDir({
      'a.yaml': [
        'rules:',
        '  no-such-rule: { enabled: true }',
        '  daily-trade-limit:',
        '    mode: sometimes',
        '    parameters: { maxTrades: 1000, nope: 1 }',
        'instances:',
        '  test-harness-SPY-paper:',
        '    session-phase: { colour: red }',
        'bogus: 1'
      ].join('\n')
    });
    const s = runtime.load({ ...quiet, configDir: dir });
    assert.strictEqual(s.ready, false);
    const all = s.errors.join('\n');
    assert.match(all, /no-such-rule: no such rule/);
    assert.match(all, /'mode' must be one of/);
    assert.match(all, /maxTrades' value 1000 is above maximum 100/);
    assert.match(all, /unknown parameter 'nope'/);
    assert.match(all, /unknown key 'colour'/);
    assert.match(all, /unknown top-level key 'bogus'/);
  });

  it('an unknown instance in config is a warning, not an error', () => {
    const dir = tmpConfigDir({ 'a.yaml': 'instances:\n  renamed-instance:\n    blackout: { enabled: true }\n' });
    const s = runtime.load({ ...quiet, configDir: dir });
    assert.strictEqual(s.ready, true);
    assert.match(s.warnings.join('\n'), /renamed-instance/);
  });

  it('later files override earlier ones key by key', () => {
    const dir = tmpConfigDir({
      '10-base.yaml': 'rules:\n  blackout: { enabled: true, parameters: { minutesBefore: 10 } }\n',
      '20-local.yaml': 'rules:\n  blackout: { parameters: { minutesBefore: 5 } }\n'
    });
    const s = runtime.load({ ...quiet, configDir: dir });
    const b = s.rules.find(r => r.id === 'blackout');
    assert.strictEqual(b.enabled, true);
    assert.strictEqual(b.parameters.minutesBefore, 5);
  });

  it('per-strategy then per-instance overrides; the instance wins', () => {
    const dir = tmpConfigDir({
      'a.yaml': [
        'strategies:',
        '  test-harness:',
        '    daily-trade-limit: { mode: log_only, parameters: { maxTrades: 50 } }',
        '    time-to-close: { enabled: false }',
        'instances:',
        '  test-harness-SPY-paper:',
        '    daily-trade-limit: { parameters: { maxTrades: 3 } }',
        '    time-to-close: { enabled: true }'
      ].join('\n')
    });
    runtime.load({ ...quiet, configDir: dir });
    const eff = runtime.forInstance('test-harness-SPY-paper');
    const dtl = eff.rules.find(r => r.id === 'daily-trade-limit');
    assert.strictEqual(dtl.mode, 'log_only');
    assert.strictEqual(eff.paramOverrides['daily-trade-limit'].maxTrades, 3);
    assert.strictEqual(eff.rules.find(r => r.id === 'time-to-close').enabled, true);

    const other = runtime.forInstance('control-random-001');
    assert.strictEqual(other.rules.find(r => r.id === 'daily-trade-limit').mode, 'enforce');
  });

  it('the shipped config makes the daily trade limit log-only for the Control harness', () => {
    runtime.load(quiet);
    const eff = runtime.forInstance('test-harness-SPY-paper');
    assert.strictEqual(eff.rules.find(r => r.id === 'daily-trade-limit').mode, 'log_only');
  });

  it('a Control Center toggle overrides config (until restart)', () => {
    runtime.load(quiet);
    assert.strictEqual(runtime.isRuleEnabled('time-to-close'), true);
    const r = runtime.setRuleEnabled('time-to-close', false, { by: 'test' });
    assert.deepStrictEqual(r, { ok: true, previous: true });
    assert.strictEqual(runtime.isRuleEnabled('time-to-close'), false);
    assert.strictEqual(runtime.forInstance('control-random-001').rules.find(x => x.id === 'time-to-close').enabled, false);
    assert.strictEqual(runtime.getStatus().rules.find(x => x.id === 'time-to-close').toggle.by, 'test');
    assert.strictEqual(runtime.setRuleEnabled('nope', true).ok, false);
    assert.strictEqual(runtime.setRuleEnabled('time-to-close', 'yes').ok, false);
  });

  it('ensureLoaded loads once', () => {
    assert.strictEqual(runtime.ensureLoaded(quiet), true);
    runtime.setRuleEnabled('blackout', true, { by: 't' });
    runtime.ensureLoaded(quiet);
    assert.strictEqual(runtime.isRuleEnabled('blackout'), true);
  });
});
