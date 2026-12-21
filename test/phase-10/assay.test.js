'use strict';

/**
 * Phase 10 - Assay Tests
 *
 * Tests the strategy evaluation engine:
 * - Pure function strategies
 * - Async rejection at load
 * - Instance isolation
 * - Circuit breaker
 * - State management (64KB cap ERROR)
 * - Config freeze/unfreeze
 */

const path = require('path');
const fs = require('fs');
const os = require('os');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const migrations = require('../../src/core/migrations');

const strategyContext = require('../../src/assay/strategy-context');
const strategyLoader = require('../../src/assay/strategy-loader');
const strategyEvaluator = require('../../src/assay/strategy-evaluator');
const circuitBreaker = require('../../src/assay/circuit-breaker');
const stateManager = require('../../src/assay/state-manager');
const configManager = require('../../src/assay/config-manager');
const engine = require('../../src/assay/engine');

let passCount = 0;
let failCount = 0;

function assert(condition, message) {
  if (condition) {
    passCount++;
    console.log(`  [PASS] ${message}`);
  } else {
    failCount++;
    console.log(`  [FAIL] ${message}`);
  }
}

function assertEqual(actual, expected, message) {
  if (actual === expected) {
    passCount++;
    console.log(`  [PASS] ${message}`);
  } else {
    failCount++;
    console.log(`  [FAIL] ${message} - expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function assertThrows(fn, errorContains, message) {
  let threw = false;
  let errorMsg = '';
  try {
    fn();
  } catch (err) {
    threw = true;
    errorMsg = err.message;
  }
  if (threw && errorMsg.includes(errorContains)) {
    passCount++;
    console.log(`  [PASS] ${message}`);
  } else if (threw) {
    failCount++;
    console.log(`  [FAIL] ${message} - wrong error: ${errorMsg}`);
  } else {
    failCount++;
    console.log(`  [FAIL] ${message} - did not throw`);
  }
}

// Test setup
let testDbPath;
const testStrategiesDir = path.join(__dirname, 'strategies');

function setup() {
  testDbPath = path.join(os.tmpdir(), `midas-test-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
  db.initDb({ path: testDbPath });
  const migrationsDir = path.join(__dirname, '../../migrations');
  migrations.migrateUp(migrationsDir);
  clock.resetToLive();

  // Insert test strategy instance
  db.run(`
    INSERT INTO strategy_instances (account_id, id, strategy_name, symbols, timeframes, category, params, enabled, created_at)
    VALUES ('paper', ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['test-instance-1', 'test-strategy', '["AAPL"]', '["1m"]', 'dayTrade', '{"foo":"bar"}', 1, clock.now()]);

  db.run(`
    INSERT INTO strategy_instances (account_id, id, strategy_name, symbols, timeframes, category, params, enabled, created_at)
    VALUES ('paper', ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['test-instance-2', 'throwing-strategy', '["MSFT"]', '["1m"]', 'dayTrade', '{}', 1, clock.now()]);
}

function teardown() {
  strategyContext.reset();
  strategyLoader.reset();
  strategyEvaluator.reset();
  circuitBreaker.reset();
  stateManager.reset();
  configManager.reset();
  engine.reset();

  db.closeDb();
  if (fs.existsSync(testDbPath)) fs.unlinkSync(testDbPath);
  const walPath = testDbPath + '-wal';
  const shmPath = testDbPath + '-shm';
  if (fs.existsSync(walPath)) fs.unlinkSync(walPath);
  if (fs.existsSync(shmPath)) fs.unlinkSync(shmPath);
}

console.log('\n=== Phase 10 - Assay Tests ===\n');

// ============================================
// Strategy Loader Tests
// ============================================

console.log('=== Strategy Loader Tests ===\n');

// Test 1: Load valid strategy
console.log('Test 1: Load valid strategy');
setup();
try {
  strategyLoader.setDirectory(testStrategiesDir);
  const strategy = strategyLoader.load('test-strategy');

  assert(strategy !== null, 'Strategy loaded');
  assert(typeof strategy.evaluate === 'function', 'Strategy has evaluate function');

  // Verify caching
  const cached = strategyLoader.load('test-strategy');
  assertEqual(strategy, cached, 'Same instance returned from cache');
} finally {
  teardown();
}

// Test 2: Async strategy REJECTED at load
console.log('\nTest 2: Async strategy REJECTED at load');
setup();
try {
  strategyLoader.setDirectory(testStrategiesDir);

  assertThrows(
    () => strategyLoader.load('async-strategy'),
    'ASYNC STRATEGY REJECTED',
    'Async strategy rejected with clear message'
  );
} finally {
  teardown();
}

// Test 3: Non-existent strategy
console.log('\nTest 3: Non-existent strategy throws');
setup();
try {
  strategyLoader.setDirectory(testStrategiesDir);

  assertThrows(
    () => strategyLoader.load('does-not-exist'),
    'Strategy not found',
    'Missing strategy throws error'
  );
} finally {
  teardown();
}

// ============================================
// Strategy Context Tests
// ============================================

console.log('\n=== Strategy Context Tests ===\n');

// Test 4: Context has all required fields
console.log('Test 4: Context has all required fields');
setup();
try {
  const timestamp = 1700000000000;
  const context = strategyContext.build({
    timestamp,
    instanceId: 'test-instance-1',
    symbol: 'AAPL',
    conId: 265598,
    instanceConfig: {
      instanceId: 'test-instance-1',
      timeframes: ['1m', '5m'],
      params: { entryThreshold: 5 }
    },
    lastEvaluationAt: timestamp - 60000
  });

  assertEqual(context.timestamp, timestamp, 'timestamp present');
  assertEqual(context.instanceId, 'test-instance-1', 'instanceId present');
  assert(context.bars !== undefined, 'bars present');
  assert(context.position !== undefined, 'position present');
  assert(context.state !== undefined, 'state present');
  assert(context.params !== undefined, 'params present');
  assert(context.session !== undefined, 'session present');
  assert(context.today !== undefined, 'today present');
  assert(context.events !== undefined, 'events present');
  assertEqual(context.lastEvaluationAt, timestamp - 60000, 'lastEvaluationAt present');
} finally {
  teardown();
}

// Test 5: Context is frozen (immutable)
console.log('\nTest 5: Context is frozen');
setup();
try {
  const context = strategyContext.build({
    timestamp: 1700000000000,
    instanceId: 'test-instance-1',
    symbol: 'AAPL',
    conId: 265598,
    instanceConfig: { instanceId: 'test-instance-1', timeframes: ['1m'], params: {} },
    lastEvaluationAt: null
  });

  assert(Object.isFrozen(context), 'Context is frozen');

  // Trying to modify should fail silently in non-strict mode or throw in strict
  let threw = false;
  try {
    context.timestamp = 999;
  } catch (e) {
    threw = true;
  }
  // In strict mode it throws, in non-strict it fails silently
  assert(context.timestamp === 1700000000000, 'Context unchanged after modification attempt');
} finally {
  teardown();
}

// Test 6: Session phase calculation
console.log('\nTest 6: Session phase included in context');
setup();
try {
  const context = strategyContext.build({
    timestamp: 1700000000000,
    instanceId: 'test-instance-1',
    symbol: 'AAPL',
    conId: 265598,
    instanceConfig: { instanceId: 'test-instance-1', timeframes: ['1m'], params: {} },
    lastEvaluationAt: null
  });

  assert(context.session.phase !== undefined, 'session.phase present');
  assert(typeof context.session.minutesFromOpen === 'number' || context.session.minutesFromOpen === null, 'minutesFromOpen present');
  assert(typeof context.session.minutesToClose === 'number' || context.session.minutesToClose === null, 'minutesToClose present');
} finally {
  teardown();
}

// ============================================
// Strategy Evaluator Tests
// ============================================

console.log('\n=== Strategy Evaluator Tests ===\n');

// Test 7: Successful evaluation returns targetPosition
console.log('Test 7: Successful evaluation');
setup();
try {
  strategyLoader.setDirectory(testStrategiesDir);

  const result = strategyEvaluator.evaluate({
    instanceId: 'test-instance-1',
    strategyName: 'test-strategy',
    symbol: 'AAPL',
    conId: 265598,
    timestamp: clock.now(),
    instanceConfig: {
      instanceId: 'test-instance-1',
      strategyName: 'test-strategy',
      timeframes: ['1m'],
      params: {}
    }
  });

  assertEqual(result.outcome, 'success', 'Outcome is success');
  assertEqual(result.targetPosition, 1.0, 'Target position is 1.0 (flat to long)');
  assert(result.nextState !== null, 'Next state returned');
  assert(typeof result.durationMs === 'number', 'Duration tracked');
} finally {
  teardown();
}

// Test 8: Throwing strategy records failure
console.log('\nTest 8: Throwing strategy records failure');
setup();
try {
  strategyLoader.setDirectory(testStrategiesDir);

  const result = strategyEvaluator.evaluate({
    instanceId: 'test-instance-2',
    strategyName: 'throwing-strategy',
    symbol: 'MSFT',
    conId: 123456,
    timestamp: clock.now(),
    instanceConfig: {
      instanceId: 'test-instance-2',
      strategyName: 'throwing-strategy',
      timeframes: ['1m'],
      params: {}
    }
  });

  assertEqual(result.outcome, 'evaluation_error', 'Outcome is evaluation_error');
  assert(result.error.includes('Strategy threw'), 'Error message captured');
  assertEqual(result.targetPosition, null, 'No target position on error');
} finally {
  teardown();
}

// Test 9: Instance isolation - one failing doesn't affect others
console.log('\nTest 9: Instance isolation');
setup();
try {
  strategyLoader.setDirectory(testStrategiesDir);

  // Evaluate failing strategy first
  const result1 = strategyEvaluator.evaluate({
    instanceId: 'test-instance-2',
    strategyName: 'throwing-strategy',
    symbol: 'MSFT',
    conId: 123456,
    timestamp: clock.now(),
    instanceConfig: {
      instanceId: 'test-instance-2',
      strategyName: 'throwing-strategy',
      timeframes: ['1m'],
      params: {}
    }
  });

  // Then evaluate working strategy
  const result2 = strategyEvaluator.evaluate({
    instanceId: 'test-instance-1',
    strategyName: 'test-strategy',
    symbol: 'AAPL',
    conId: 265598,
    timestamp: clock.now(),
    instanceConfig: {
      instanceId: 'test-instance-1',
      strategyName: 'test-strategy',
      timeframes: ['1m'],
      params: {}
    }
  });

  assertEqual(result1.outcome, 'evaluation_error', 'First instance failed');
  assertEqual(result2.outcome, 'success', 'Second instance succeeded (isolated)');
} finally {
  teardown();
}

// ============================================
// Circuit Breaker Tests
// ============================================

console.log('\n=== Circuit Breaker Tests ===\n');

// Test 10: Circuit starts closed
console.log('Test 10: Circuit starts closed');
setup();
try {
  const state = circuitBreaker.getState('new-instance');
  assertEqual(state.state, 'closed', 'New circuit is closed');
  assertEqual(state.consecutiveFailures, 0, 'No failures yet');
} finally {
  teardown();
}

// Test 11: Circuit trips after N failures
console.log('\nTest 11: Circuit trips after N consecutive failures');
setup();
try {
  circuitBreaker.configure({ failureThreshold: 3 });

  circuitBreaker.recordFailure('test-instance', 'Error 1');
  circuitBreaker.recordFailure('test-instance', 'Error 2');

  let state = circuitBreaker.getState('test-instance');
  assertEqual(state.state, 'closed', 'Still closed after 2 failures');
  assertEqual(state.consecutiveFailures, 2, '2 failures recorded');

  circuitBreaker.recordFailure('test-instance', 'Error 3');

  state = circuitBreaker.getState('test-instance');
  assertEqual(state.state, 'open', 'Circuit opens after 3 failures');
} finally {
  teardown();
}

// Test 12: Success resets failure count
console.log('\nTest 12: Success resets failure count');
setup();
try {
  circuitBreaker.configure({ failureThreshold: 3 });

  circuitBreaker.recordFailure('test-instance', 'Error 1');
  circuitBreaker.recordFailure('test-instance', 'Error 2');
  circuitBreaker.recordSuccess('test-instance');

  const state = circuitBreaker.getState('test-instance');
  assertEqual(state.consecutiveFailures, 0, 'Failures reset to 0');
  assertEqual(state.state, 'closed', 'Circuit remains closed');
} finally {
  teardown();
}

// Test 13: Manual reset closes circuit
console.log('\nTest 13: Manual reset closes circuit');
setup();
try {
  circuitBreaker.configure({ failureThreshold: 2 });

  circuitBreaker.recordFailure('test-instance', 'Error 1');
  circuitBreaker.recordFailure('test-instance', 'Error 2');

  let state = circuitBreaker.getState('test-instance');
  assertEqual(state.state, 'open', 'Circuit is open');

  circuitBreaker.manualReset('test-instance');

  state = circuitBreaker.getState('test-instance');
  assertEqual(state.state, 'closed', 'Circuit closed after manual reset');
  assertEqual(state.consecutiveFailures, 0, 'Failures reset');
} finally {
  teardown();
}

// ============================================
// State Manager Tests
// ============================================

console.log('\n=== State Manager Tests ===\n');

// Test 14: Save and load state
console.log('Test 14: Save and load state');
setup();
try {
  const testState = { barCount: 5, lastSignal: 1.0 };
  stateManager.saveState('test-instance-1', testState, clock.now());

  const loaded = stateManager.getState('test-instance-1');
  assertEqual(loaded.barCount, 5, 'State loaded correctly');
  assertEqual(loaded.lastSignal, 1.0, 'State values match');
} finally {
  teardown();
}

// Test 15: 64KB cap throws ERROR (not silent truncation)
console.log('\nTest 15: 64KB cap throws ERROR');
setup();
try {
  // Create state that exceeds 64KB
  const largeState = {
    data: 'x'.repeat(70000) // ~70KB of data
  };

  assertThrows(
    () => stateManager.saveState('test-instance-1', largeState, clock.now()),
    'STATE SIZE ERROR',
    '64KB cap throws error with STATE SIZE ERROR message'
  );
} finally {
  teardown();
}

// Test 16: State size check
console.log('\nTest 16: State size check');
setup();
try {
  const testState = { data: 'x'.repeat(55000) }; // ~55KB, which is >80% of 64KB
  stateManager.saveState('test-instance-1', testState, clock.now());

  const check = stateManager.checkStateSize('test-instance-1');
  assert(check.sizeBytes > 55000, 'Size bytes tracked');
  assertEqual(check.limitBytes, 64 * 1024, 'Limit is 64KB');
  assert(check.percentUsed > 0.8, 'Percent used calculated');
  assertEqual(check.nearLimit, true, 'Near limit flag set');
} finally {
  teardown();
}

// Test 17: State must be serializable
console.log('\nTest 17: State must be serializable');
setup();
try {
  const circularState = { a: 1 };
  circularState.self = circularState; // Circular reference

  assertThrows(
    () => stateManager.saveState('test-instance-1', circularState, clock.now()),
    'not serializable',
    'Non-serializable state throws'
  );
} finally {
  teardown();
}

// ============================================
// Config Manager Tests
// ============================================

console.log('\n=== Config Manager Tests ===\n');

// Test 18: Get config from database
console.log('Test 18: Get config from database');
setup();
try {
  const config = configManager.getConfig('test-instance-1');

  assertEqual(config.instanceId, 'test-instance-1', 'Instance ID matches');
  assertEqual(config.strategyName, 'test-strategy', 'Strategy name matches');
  assertEqual(config.enabled, true, 'Enabled flag correct');
  assert(config.params !== undefined, 'Params present');
} finally {
  teardown();
}

// Test 19: Freeze config preserves values
console.log('\nTest 19: Freeze config preserves values');
setup();
try {
  // Get initial config
  const original = configManager.getConfig('test-instance-1');

  // Freeze it
  configManager.freezeConfig('test-instance-1');

  // Update params in database
  configManager.updateParams('test-instance-1', { newParam: 'new value' });

  // Get config should return frozen version
  const frozen = configManager.getConfig('test-instance-1');

  assert(configManager.isConfigFrozen('test-instance-1'), 'Config is marked frozen');
  assertEqual(JSON.stringify(frozen.params), JSON.stringify(original.params), 'Frozen config unchanged');
} finally {
  teardown();
}

// Test 20: Unfreeze config allows updates
console.log('\nTest 20: Unfreeze config allows updates');
setup();
try {
  configManager.freezeConfig('test-instance-1');
  configManager.updateParams('test-instance-1', { updated: true });

  // Should still get frozen
  let config = configManager.getConfig('test-instance-1');
  assertEqual(config.params.updated, undefined, 'Frozen config does not have update');

  // Unfreeze
  configManager.unfreezeConfig('test-instance-1');

  // Should now get updated
  config = configManager.getConfig('test-instance-1');
  assertEqual(config.params.updated, true, 'Unfrozen config has update');
} finally {
  teardown();
}

// Test 21: Reload configs does not affect frozen
console.log('\nTest 21: Reload configs does not affect frozen');
setup();
try {
  configManager.freezeConfig('test-instance-1');
  const beforeReload = configManager.getConfig('test-instance-1');

  const result = configManager.reloadConfigs();

  const afterReload = configManager.getConfig('test-instance-1');
  assertEqual(result.frozenCount, 1, 'One frozen config reported');
  assertEqual(JSON.stringify(beforeReload), JSON.stringify(afterReload), 'Frozen config unchanged after reload');
} finally {
  teardown();
}

// ============================================
// Engine Tests
// ============================================

console.log('\n=== Engine Tests ===\n');

// Test 22: Engine requires initialization
console.log('Test 22: Engine requires initialization');
setup();
try {
  engine.reset(); // Ensure not initialized

  assertThrows(
    () => engine.evaluate({ instanceId: 'test' }),
    'not initialized',
    'Engine throws when not initialized'
  );
} finally {
  teardown();
}

// Test 23: Engine evaluate returns pipeline format
console.log('\nTest 23: Engine evaluate returns pipeline format');
setup();
try {
  engine.init({
    strategyDirectory: testStrategiesDir
  });

  const result = engine.evaluate({
    instanceId: 'test-instance-1',
    symbol: 'AAPL',
    conId: 265598,
    barTimestamp: clock.now(),
    position: { quantity: 0 }
  });

  assert(result.normalizedTarget !== undefined, 'normalizedTarget present');
  assert(result.reason !== undefined, 'reason present');
  assertEqual(result.source, 'assay-engine', 'source is assay-engine');
  assert(result.strategyName !== undefined, 'strategyName present');
} finally {
  teardown();
}

// Test 24: Engine handles disabled instance
console.log('\nTest 24: Engine handles disabled instance');
setup();
try {
  // Disable the instance
  configManager.disableInstance('test-instance-1');

  engine.init({
    strategyDirectory: testStrategiesDir
  });

  const result = engine.evaluate({
    instanceId: 'test-instance-1',
    symbol: 'AAPL',
    conId: 265598,
    barTimestamp: clock.now()
  });

  assertEqual(result.normalizedTarget, null, 'No target for disabled instance');
  assert(result.reason.includes('disabled'), 'Reason mentions disabled');
} finally {
  teardown();
}

// Test 25: Engine status
console.log('\nTest 25: Engine status');
setup();
try {
  engine.init({
    strategyDirectory: testStrategiesDir
  });

  // Load a strategy
  engine.preloadStrategy('test-strategy');

  const status = engine.getStatus();

  assertEqual(status.initialized, true, 'Engine initialized');
  assert(Array.isArray(status.loadedStrategies), 'Loaded strategies array');
  assert(status.loadedStrategies.includes('test-strategy'), 'Test strategy loaded');
} finally {
  teardown();
}

// ============================================
// Determinism Tests
// ============================================

console.log('\n=== Determinism Tests ===\n');

// Test 26: Same input produces identical output
console.log('Test 26: Determinism - same input produces identical output');
setup();
try {
  strategyLoader.setDirectory(testStrategiesDir);

  const params = {
    instanceId: 'test-instance-1',
    strategyName: 'stateful-strategy',
    symbol: 'AAPL',
    conId: 265598,
    timestamp: 1700000000000,
    instanceConfig: {
      instanceId: 'test-instance-1',
      strategyName: 'stateful-strategy',
      timeframes: ['1m'],
      params: { entryThreshold: 3 }
    }
  };

  const deterministicTest = strategyEvaluator.testDeterminism(params);

  assertEqual(deterministicTest.deterministic, true, 'Strategy is deterministic');
  assertEqual(deterministicTest.targetMatch, true, 'Target positions match');
  assertEqual(deterministicTest.stateMatch, true, 'Next states match');
  assertEqual(deterministicTest.outcomeMatch, true, 'Outcomes match');
} finally {
  teardown();
}

// ============================================
// Summary
// ============================================

console.log('\n=== Summary ===');
console.log(`Passed: ${passCount}`);
console.log(`Failed: ${failCount}`);

if (failCount > 0) {
  process.exit(1);
}
