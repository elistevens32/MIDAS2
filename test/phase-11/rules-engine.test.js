'use strict';

/**
 * Rules Engine Tests - Phase 11
 *
 * CRITICAL TESTS:
 * 1. ALL rules evaluated - NO short-circuit on first veto
 * 2. Order independence - same rules in reverse order = identical outcome
 * 3. NO RULE MAY BLOCK A MOVE TOWARD FLAT - framework-level guarantee
 * 4. Rule that throws = VETO (fail closed)
 * 5. DISABLED rule (circuit breaker) = SKIPPED, not veto
 * 6. Static validation reports ALL errors
 * 7. rule_blocks records in-scope rules that PASSED
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const engine = require('../../src/rules/engine');
const loader = require('../../src/rules/loader');
const validator = require('../../src/rules/validator');
const scoping = require('../../src/rules/scoping');
const exitGuard = require('../../src/rules/exit-guard');
const circuitBreaker = require('../../src/rules/circuit-breaker');

const TEST_DB_DIR = path.join(__dirname, 'fixtures');
const TEST_DB_PATH = path.join(TEST_DB_DIR, 'test-rules.db');

function setup() {
  if (!fs.existsSync(TEST_DB_DIR)) {
    fs.mkdirSync(TEST_DB_DIR, { recursive: true });
  }
  cleanup();
  db.initDb({ path: TEST_DB_PATH });

  // Create tables
  db.exec(`
    CREATE TABLE IF NOT EXISTS rule_evaluations (
      id INTEGER PRIMARY KEY,
      signal_id TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      symbol TEXT NOT NULL,
      direction TEXT NOT NULL,
      normalized_target REAL NOT NULL,
      timestamp INTEGER NOT NULL,
      vetoed INTEGER NOT NULL,
      rules_evaluated INTEGER NOT NULL,
      exit_guard_applied INTEGER NOT NULL DEFAULT 0,
      evaluation_ms REAL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS rule_blocks (
      id INTEGER PRIMARY KEY,
      eval_id INTEGER NOT NULL,
      signal_id TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      symbol TEXT NOT NULL,
      direction TEXT NOT NULL,
      normalized_target REAL NOT NULL,
      timestamp INTEGER NOT NULL,
      bar_open_time INTEGER,
      price_at_block INTEGER,
      vetoing_rules_json TEXT NOT NULL,
      passing_rules_json TEXT NOT NULL,
      skipped_rules_json TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS rule_block_details (
      id INTEGER PRIMARY KEY,
      block_id INTEGER NOT NULL,
      rule_id TEXT NOT NULL,
      rule_version TEXT NOT NULL,
      content_hash TEXT,
      result TEXT NOT NULL,
      reason TEXT,
      detail_json TEXT
    );
    CREATE TABLE IF NOT EXISTS rule_health (
      rule_id TEXT PRIMARY KEY,
      consecutive_failures INTEGER NOT NULL DEFAULT 0,
      total_failures INTEGER NOT NULL DEFAULT 0,
      total_successes INTEGER NOT NULL DEFAULT 0,
      circuit_state TEXT NOT NULL DEFAULT 'closed',
      last_failure_time INTEGER,
      recorded_at INTEGER NOT NULL
    );
  `);

  engine.reset();
  circuitBreaker.reset();
  clock.setTestTime(Date.UTC(2024, 0, 15, 14, 30, 0)); // 2:30 PM
}

function cleanup() {
  db.closeDb();
  [TEST_DB_PATH, TEST_DB_PATH + '-wal', TEST_DB_PATH + '-shm'].forEach(f => {
    if (fs.existsSync(f)) fs.unlinkSync(f);
  });
  clock.resetToLive();
}

function teardown() {
  cleanup();
}

// Helper: create a simple rule that always passes
function makePassingRule(id) {
  return {
    id,
    version: '1.0.0',
    enabled: true,
    evaluate: (signal, context, params) => ({ veto: false })
  };
}

// Helper: create a simple rule that always vetoes
function makeVetoingRule(id, reason = 'test_veto') {
  return {
    id,
    version: '1.0.0',
    enabled: true,
    evaluate: (signal, context, params) => ({
      veto: true,
      reason,
      detail: { ruleId: id }
    })
  };
}

// Helper: create a rule that throws
function makeThrowingRule(id) {
  return {
    id,
    version: '1.0.0',
    enabled: true,
    evaluate: (signal, context, params) => {
      throw new Error(`Rule ${id} intentionally threw`);
    }
  };
}

// Helper: create a context
function makeContext(overrides = {}) {
  return {
    instanceId: 'test-instance',
    category: 'dayTrade',
    symbol: 'AAPL',
    timestamp: clock.now(),
    position: { quantity: 0 },
    session: { phase: 'core', minutesToClose: 120 },
    ...overrides
  };
}

// Helper: create a signal
function makeSignal(targetPosition) {
  return { targetPosition };
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// ============================================================================
// CRITICAL: ALL Rules Evaluated - NO Short-Circuit
// ============================================================================

test('ALL RULES EVALUATED: with two vetoing rules, both appear in result', () => {
  const rules = [
    makeVetoingRule('rule-1', 'reason_1'),
    makeVetoingRule('rule-2', 'reason_2'),
    makePassingRule('rule-3')
  ];

  engine.init({ rules });

  const signal = makeSignal(100);
  const context = makeContext();

  const result = engine.evaluate(signal, context);

  assert.strictEqual(result.vetoed, true, 'Should be vetoed');
  assert.strictEqual(result.vetoingRules.length, 2, 'Both vetoing rules should appear');

  const vetoIds = result.vetoingRules.map(r => r.id);
  assert.ok(vetoIds.includes('rule-1'), 'rule-1 should be in vetoes');
  assert.ok(vetoIds.includes('rule-2'), 'rule-2 should be in vetoes');

  // Passing rule should be recorded
  assert.strictEqual(result.passingRules.length, 1);
  assert.strictEqual(result.passingRules[0].id, 'rule-3');
});

test('ALL RULES EVALUATED: three vetoing rules all appear', () => {
  const rules = [
    makeVetoingRule('a'),
    makeVetoingRule('b'),
    makeVetoingRule('c')
  ];

  engine.init({ rules });

  const result = engine.evaluate(makeSignal(100), makeContext());

  assert.strictEqual(result.vetoingRules.length, 3, 'All three vetoes should appear');
});

// ============================================================================
// CRITICAL: Order Independence
// ============================================================================

test('ORDER INDEPENDENCE: same rules in reverse order = identical outcome', () => {
  const rules = [
    makeVetoingRule('alpha', 'alpha_reason'),
    makePassingRule('beta'),
    makeVetoingRule('gamma', 'gamma_reason'),
    makePassingRule('delta')
  ];

  engine.init({ rules });

  const signal = makeSignal(100);
  const context = makeContext();

  const result = engine.verifyOrderIndependence(signal, context);

  assert.strictEqual(result.identical, true, 'Forward and reverse should be identical');
  assert.strictEqual(result.forwardVetoed, result.reverseVetoed, 'Veto outcome should match');
  assert.deepStrictEqual(
    result.forwardVetoIds.sort(),
    result.reverseVetoIds.sort(),
    'Same rules should veto'
  );
});

test('ORDER INDEPENDENCE: with all passing rules', () => {
  const rules = [
    makePassingRule('one'),
    makePassingRule('two'),
    makePassingRule('three')
  ];

  engine.init({ rules });

  const result = engine.verifyOrderIndependence(makeSignal(100), makeContext());

  assert.strictEqual(result.identical, true);
  assert.strictEqual(result.forwardVetoed, false);
  assert.strictEqual(result.reverseVetoed, false);
});

// ============================================================================
// CRITICAL: No Rule May Block Move Toward Flat
// ============================================================================

test('EXIT GUARD: vetoing rule cannot block full exit', () => {
  const rules = [
    makeVetoingRule('blocks-everything', 'always_veto')
  ];

  engine.init({ rules });

  // Context: currently holding 100 shares
  const context = makeContext({ position: { quantity: 100 } });
  // Signal: exit to flat
  const signal = makeSignal(0);

  const result = engine.evaluate(signal, context);

  assert.strictEqual(result.vetoed, false, 'Exit should NOT be vetoed');
  assert.strictEqual(result.exitGuardApplied, true, 'Exit guard should have applied');
  assert.strictEqual(result.exitGuardReason, 'exit_guard_override_full_exit');
});

test('EXIT GUARD: vetoing rule cannot block partial exit', () => {
  const rules = [
    makeVetoingRule('blocks-everything')
  ];

  engine.init({ rules });

  // Context: holding 100 shares
  const context = makeContext({ position: { quantity: 100 } });
  // Signal: reduce to 50 shares
  const signal = makeSignal(50);

  const result = engine.evaluate(signal, context);

  assert.strictEqual(result.vetoed, false, 'Partial exit should NOT be vetoed');
  assert.strictEqual(result.exitGuardApplied, true);
  assert.strictEqual(result.exitGuardReason, 'exit_guard_override_partial_exit');
});

test('EXIT GUARD: vetoing rule cannot block short cover', () => {
  const rules = [
    makeVetoingRule('blocks-everything')
  ];

  engine.init({ rules });

  // Context: short 100 shares
  const context = makeContext({ position: { quantity: -100 } });
  // Signal: cover to flat
  const signal = makeSignal(0);

  const result = engine.evaluate(signal, context);

  assert.strictEqual(result.vetoed, false, 'Short cover should NOT be vetoed');
  assert.strictEqual(result.exitGuardApplied, true);
});

test('EXIT GUARD: vetoing rule CAN block new entry', () => {
  const rules = [
    makeVetoingRule('blocks-entries')
  ];

  engine.init({ rules });

  // Context: flat
  const context = makeContext({ position: { quantity: 0 } });
  // Signal: enter long
  const signal = makeSignal(100);

  const result = engine.evaluate(signal, context);

  assert.strictEqual(result.vetoed, true, 'New entry CAN be vetoed');
  assert.strictEqual(result.exitGuardApplied, false, 'Exit guard should NOT apply to entries');
});

// ============================================================================
// CRITICAL: Rule That Throws = VETO (Fail Closed)
// ============================================================================

test('FAIL CLOSED: rule that throws results in veto', () => {
  const rules = [
    makeThrowingRule('throwing-rule'),
    makePassingRule('passing-rule')
  ];

  engine.init({ rules });

  const result = engine.evaluate(makeSignal(100), makeContext());

  assert.strictEqual(result.vetoed, true, 'Should be vetoed when rule throws');

  // The throwing rule should be in vetoingRules
  const throwingVeto = result.vetoingRules.find(r => r.id === 'throwing-rule');
  assert.ok(throwingVeto, 'Throwing rule should be in vetoes');
  assert.strictEqual(throwingVeto.reason, 'rule_threw_exception');

  // The passing rule should still be in passingRules
  assert.ok(result.passingRules.some(r => r.id === 'passing-rule'));
});

test('FAIL CLOSED: throwing rule + explicit veto = both recorded', () => {
  const rules = [
    makeThrowingRule('thrower'),
    makeVetoingRule('vetoer', 'explicit_veto')
  ];

  engine.init({ rules });

  const result = engine.evaluate(makeSignal(100), makeContext());

  assert.strictEqual(result.vetoingRules.length, 2, 'Both should veto');
});

// ============================================================================
// CRITICAL: Disabled Rule = SKIPPED, Not Veto
// ============================================================================

test('CIRCUIT BREAKER: disabled rule is skipped, not treated as veto', () => {
  const rules = [
    makeVetoingRule('will-be-disabled'),
    makePassingRule('stays-enabled')
  ];

  engine.init({ rules });

  // Disable the vetoing rule via circuit breaker
  for (let i = 0; i < 5; i++) {
    circuitBreaker.recordFailure('will-be-disabled', new Error('test'));
  }

  assert.strictEqual(circuitBreaker.isDisabled('will-be-disabled'), true);

  const result = engine.evaluate(makeSignal(100), makeContext());

  // Should NOT be vetoed because the vetoing rule is skipped
  assert.strictEqual(result.vetoed, false, 'Disabled rule should not veto');

  // Should be in skippedRules
  assert.ok(
    result.skippedRules.some(r => r.id === 'will-be-disabled'),
    'Disabled rule should be in skippedRules'
  );
  assert.strictEqual(
    result.skippedRules.find(r => r.id === 'will-be-disabled').reason,
    'circuit_breaker_open'
  );
});

test('CIRCUIT BREAKER: skipped rule vs vetoed rule distinction', () => {
  const rules = [
    makeVetoingRule('active-vetoer'),
    makeVetoingRule('disabled-vetoer'),
    makePassingRule('passer')
  ];

  engine.init({ rules });

  // Disable one vetoing rule
  for (let i = 0; i < 5; i++) {
    circuitBreaker.recordFailure('disabled-vetoer', new Error('test'));
  }

  const result = engine.evaluate(makeSignal(100), makeContext());

  // Should be vetoed by the active vetoer
  assert.strictEqual(result.vetoed, true);
  assert.strictEqual(result.vetoingRules.length, 1);
  assert.strictEqual(result.vetoingRules[0].id, 'active-vetoer');

  // Disabled should be skipped
  assert.ok(result.skippedRules.some(r => r.id === 'disabled-vetoer'));
});

// ============================================================================
// CRITICAL: Static Validation Reports ALL Errors
// ============================================================================

test('STATIC VALIDATION: reports all errors, not just first', () => {
  const rules = [
    { id: 'rule-1', version: '1.0.0', evaluate: () => ({ veto: false }) },
    { id: 'rule-1', version: '1.0.0', evaluate: () => ({ veto: false }) }, // Duplicate
    { id: 'rule-2', version: '1.0.0', evaluate: () => ({ veto: false }),
      applies_to: { symbols: ['INVALID_SYMBOL'] } },
    { id: 'rule-3', version: '1.0.0', evaluate: () => ({ veto: false }),
      applies_to: { categories: ['invalid_category'] } }
  ];

  const result = validator.validateRuleSet({
    rules,
    validInstances: [],
    validSymbols: ['AAPL', 'GOOG'],
    validCategories: ['dayTrade', 'swing', 'wheel']
  });

  assert.strictEqual(result.valid, false);

  // Should have multiple errors
  assert.ok(result.errors.length >= 3, `Should have at least 3 errors, got ${result.errors.length}`);

  // Should include duplicate ID error
  assert.ok(
    result.errors.some(e => e.includes('Duplicate')),
    'Should report duplicate ID'
  );

  // Should include invalid symbol error
  assert.ok(
    result.errors.some(e => e.includes('INVALID_SYMBOL')),
    'Should report invalid symbol'
  );

  // Should include invalid category error
  assert.ok(
    result.errors.some(e => e.includes('invalid_category')),
    'Should report invalid category'
  );
});

test('STATIC VALIDATION: duplicate rule ID refuses startup', () => {
  const rules = [
    { id: 'same-id', version: '1.0.0', evaluate: () => ({ veto: false }) },
    { id: 'same-id', version: '1.0.0', evaluate: () => ({ veto: false }) }
  ];

  const result = validator.validateRuleSet({ rules, validInstances: [], validSymbols: [] });

  assert.strictEqual(result.valid, false);
  assert.ok(result.errors.some(e => e.includes('Duplicate')));
});

// ============================================================================
// CRITICAL: rule_blocks Records Passing Rules
// ============================================================================

test('RECORDING: rule_blocks includes passing rules', () => {
  const rules = [
    makeVetoingRule('vetoer'),
    makePassingRule('passer-1'),
    makePassingRule('passer-2')
  ];

  engine.init({ rules });

  const result = engine.evaluate(makeSignal(100), makeContext());

  assert.strictEqual(result.vetoed, true);
  assert.strictEqual(result.passingRules.length, 2);

  const passingIds = result.passingRules.map(r => r.id);
  assert.ok(passingIds.includes('passer-1'));
  assert.ok(passingIds.includes('passer-2'));
});

// ============================================================================
// Scoping Tests
// ============================================================================

test('SCOPING: rule scoped to dayTrade does not evaluate against swing', () => {
  const rules = [
    {
      id: 'day-trade-only',
      version: '1.0.0',
      enabled: true,
      applies_to: { categories: ['dayTrade'] },
      evaluate: () => ({ veto: true, reason: 'should_not_fire' })
    }
  ];

  engine.init({ rules });

  // Context: swing category
  const context = makeContext({ category: 'swing' });

  const result = engine.evaluate(makeSignal(100), context);

  assert.strictEqual(result.vetoed, false, 'Rule should not apply to swing');
  assert.strictEqual(result.filteredRules.length, 1, 'Rule should be filtered');
  assert.strictEqual(result.filteredRules[0].id, 'day-trade-only');
});

test('SCOPING: rule scoped to specific symbol only fires for that symbol', () => {
  const rules = [
    {
      id: 'aapl-only',
      version: '1.0.0',
      enabled: true,
      applies_to: { symbols: ['AAPL'] },
      evaluate: () => ({ veto: true, reason: 'aapl_specific' })
    }
  ];

  engine.init({ rules });

  // For AAPL - should veto
  const aaplResult = engine.evaluate(makeSignal(100), makeContext({ symbol: 'AAPL' }));
  assert.strictEqual(aaplResult.vetoed, true);

  // For GOOG - should not apply
  const googResult = engine.evaluate(makeSignal(100), makeContext({ symbol: 'GOOG' }));
  assert.strictEqual(googResult.vetoed, false);
  assert.strictEqual(googResult.filteredRules.length, 1);
});

// ============================================================================
// Async Rule Rejection
// ============================================================================

test('ASYNC REJECTION: async rule is rejected at load', () => {
  const asyncRule = {
    id: 'async-rule',
    version: '1.0.0',
    evaluate: async (signal, context, params) => {
      return { veto: false };
    }
  };

  const errors = loader.validateRuleShape(asyncRule);

  assert.ok(errors.length > 0, 'Should have validation errors');
  assert.ok(
    errors.some(e => e.includes('async') || e.includes('synchronous')),
    'Should reject async'
  );
});

// ============================================================================
// Determinism
// ============================================================================

test('DETERMINISM: same signal and context twice = identical output', () => {
  const rules = [
    makeVetoingRule('deterministic-rule', 'consistent_reason'),
    makePassingRule('other-rule')
  ];

  engine.init({ rules });

  const signal = makeSignal(100);
  const context = makeContext();

  const result1 = engine.evaluate(signal, context);
  const result2 = engine.evaluate(signal, context);

  assert.strictEqual(result1.vetoed, result2.vetoed);
  assert.deepStrictEqual(
    result1.vetoingRules.map(r => r.id).sort(),
    result2.vetoingRules.map(r => r.id).sort()
  );
  assert.deepStrictEqual(
    result1.passingRules.map(r => r.id).sort(),
    result2.passingRules.map(r => r.id).sort()
  );
});

// ============================================================================
// Instance Drawdown Rule
// ============================================================================

test('INSTANCE DRAWDOWN: vetoes entry when drawdown exceeds limit', () => {
  const instanceDrawdownRule = require('../../rules/instance-drawdown');

  const signal = makeSignal(100); // New entry
  const context = makeContext({
    position: { quantity: 0 },
    instance: {
      attribution: { drawdown: 1500 },
      config: { max_drawdown: 1000 }
    }
  });

  const result = instanceDrawdownRule.evaluate(signal, context, {});

  assert.strictEqual(result.veto, true);
  assert.strictEqual(result.reason, 'instance_drawdown_exceeded');
  assert.strictEqual(result.detail.currentDrawdown, 1500);
  assert.strictEqual(result.detail.maxDrawdown, 1000);
});

test('INSTANCE DRAWDOWN: permits entry when below limit', () => {
  const instanceDrawdownRule = require('../../rules/instance-drawdown');

  const signal = makeSignal(100);
  const context = makeContext({
    position: { quantity: 0 },
    instance: {
      attribution: { drawdown: 500 },
      config: { max_drawdown: 1000 }
    }
  });

  const result = instanceDrawdownRule.evaluate(signal, context, {});

  assert.strictEqual(result.veto, false);
});

test('INSTANCE DRAWDOWN: still allows exit even when over limit', () => {
  // Test with a rule that vetoes EVERYTHING (including exits)
  // The exit guard should override it
  const vetoEverythingRule = {
    id: 'veto-everything',
    version: '1.0.0',
    enabled: true,
    evaluate: (signal, context, params) => ({
      veto: true,
      reason: 'blocks_everything'
    })
  };

  engine.init({ rules: [vetoEverythingRule] });

  // Holding a position AND over drawdown limit
  const context = makeContext({
    position: { quantity: 100 },
    instance: {
      attribution: { drawdown: 1500 },
      config: { max_drawdown: 1000 }
    }
  });

  // Exit signal
  const signal = makeSignal(0);

  const result = engine.evaluate(signal, context);

  assert.strictEqual(result.vetoed, false, 'Exit should be permitted');
  assert.strictEqual(result.exitGuardApplied, true, 'Exit guard should override');
});

// ============================================================================
// Test runner
// ============================================================================

async function runTests() {
  console.log('\n=== Rules Engine Tests (Phase 11) ===\n');

  let passed = 0;
  let failed = 0;

  for (const { name, fn } of tests) {
    setup();
    try {
      await fn();
      console.log(`  ✓ ${name}`);
      passed++;
    } catch (err) {
      console.log(`  ✗ ${name}`);
      console.log(`    ${err.message}`);
      if (err.stack) {
        const lines = err.stack.split('\n').slice(1, 3);
        lines.forEach(l => console.log(`    ${l.trim()}`));
      }
      failed++;
    } finally {
      teardown();
    }
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed\n`);

  if (failed > 0) {
    process.exit(1);
  }
}

if (require.main === module) {
  runTests();
}

module.exports = { runTests };
