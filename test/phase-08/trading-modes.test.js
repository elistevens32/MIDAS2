'use strict';

/**
 * Trading Modes tests for Phase 8.
 *
 * Tests the four modes (normal, reduce_only, wind_down, flatten),
 * causes as a set, clearing with reason, and persistence.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const migrations = require('../../src/core/migrations');
const tradingModes = require('../../src/safety/trading-modes');
// raiseCause/clearCause were removed from trading-modes (now enforcer.raiseModeCause);
// tests set up arbitrary causes through this helper.
const modeCauses = require('../helpers/mode-causes');
const tradingModePolicy = require('../../src/safety/trading-mode-policy');

const migrationsDir = path.join(__dirname, '../../migrations');

let testDbPath;
let testDbDir;

function setup() {
  testDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'midas-test-'));
  testDbPath = path.join(testDbDir, 'test.db');

  db.resetDb();
  db.initDb({ path: testDbPath, walMode: true });
  migrations.migrateUp(migrationsDir);
  clock.setTestTime(1700000000000); // Fixed test time
}

function cleanup() {
  db.closeDb();
  clock.resetToLive();
  if (testDbDir && fs.existsSync(testDbDir)) {
    fs.rmSync(testDbDir, { recursive: true, force: true });
  }
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// ===========================================================================
// Trading Modes - Basic Mode Queries
// ===========================================================================

test('getCurrentMode returns normal when no causes active', () => {
  const mode = tradingModes.getCurrentMode();
  assert.strictEqual(mode, 'normal');
});

test('getActiveCauses returns empty array when no causes', () => {
  const causes = tradingModes.getActiveCauses();
  assert.strictEqual(causes.length, 0);
});

// ===========================================================================
// Mode Ordering
// ===========================================================================

test('modes are ordered: normal < reduce_only < wind_down < flatten', () => {
  assert.ok(tradingModes.compareModes('normal', 'reduce_only') < 0);
  assert.ok(tradingModes.compareModes('reduce_only', 'wind_down') < 0);
  assert.ok(tradingModes.compareModes('wind_down', 'flatten') < 0);

  assert.ok(tradingModes.compareModes('reduce_only', 'normal') > 0);
  assert.ok(tradingModes.compareModes('wind_down', 'reduce_only') > 0);
  assert.ok(tradingModes.compareModes('flatten', 'wind_down') > 0);

  assert.strictEqual(tradingModes.compareModes('normal', 'normal'), 0);
});

test('isMoreRestrictive correctly identifies more restrictive modes', () => {
  assert.ok(tradingModes.isMoreRestrictive('reduce_only', 'normal'));
  assert.ok(tradingModes.isMoreRestrictive('wind_down', 'reduce_only'));
  assert.ok(tradingModes.isMoreRestrictive('flatten', 'wind_down'));

  assert.ok(!tradingModes.isMoreRestrictive('normal', 'reduce_only'));
  assert.ok(!tradingModes.isMoreRestrictive('normal', 'normal'));
});

// ===========================================================================
// Raising Causes
// ===========================================================================

test('raiseCause creates a new cause and changes mode', () => {
  assert.strictEqual(tradingModes.getCurrentMode(), 'normal');

  const result = modeCauses.raiseCause({
    causeKey: 'test:stale_data',
    mode: 'reduce_only',
    sourceModule: 'data-feed',
    detail: 'No market data for 60 seconds',
    clearCondition: 'Market data resumes'
  });

  assert.strictEqual(result.wasRaised, true);
  assert.ok(result.cause.id);
  assert.strictEqual(result.cause.causeKey, 'test:stale_data');
  assert.strictEqual(result.cause.mode, 'reduce_only');

  assert.strictEqual(tradingModes.getCurrentMode(), 'reduce_only');
});

test('raiseCause is idempotent - raising same cause twice does not duplicate', () => {
  const result1 = modeCauses.raiseCause({
    causeKey: 'test:connection_lost',
    mode: 'reduce_only',
    sourceModule: 'broker',
    detail: 'Connection lost',
    clearCondition: 'Connection restored'
  });

  assert.strictEqual(result1.wasRaised, true);

  const result2 = modeCauses.raiseCause({
    causeKey: 'test:connection_lost',
    mode: 'reduce_only',
    sourceModule: 'broker',
    detail: 'Connection lost again',
    clearCondition: 'Connection restored'
  });

  assert.strictEqual(result2.wasRaised, false);
  assert.strictEqual(result2.alreadyActive, true);

  // Only one cause should be active
  const causes = tradingModes.getActiveCauses();
  assert.strictEqual(causes.length, 1);
});

test('raiseCause validates required parameters', () => {
  assert.throws(() => {
    modeCauses.raiseCause({});
  }, /causeKey is required/);

  assert.throws(() => {
    modeCauses.raiseCause({ causeKey: 'test' });
  }, /Invalid mode/);

  assert.throws(() => {
    modeCauses.raiseCause({ causeKey: 'test', mode: 'reduce_only' });
  }, /sourceModule is required/);

  assert.throws(() => {
    modeCauses.raiseCause({
      causeKey: 'test',
      mode: 'reduce_only',
      sourceModule: 'test'
    });
  }, /clearCondition is required/);
});

test('raiseCause rejects invalid modes', () => {
  assert.throws(() => {
    modeCauses.raiseCause({
      causeKey: 'test',
      mode: 'flatten', // flatten is not a valid cause mode
      sourceModule: 'test',
      clearCondition: 'test'
    });
  }, /Invalid mode: flatten/);

  assert.throws(() => {
    modeCauses.raiseCause({
      causeKey: 'test',
      mode: 'normal', // normal is not a valid cause mode
      sourceModule: 'test',
      clearCondition: 'test'
    });
  }, /Invalid mode: normal/);
});

// ===========================================================================
// Mode as a SET of causes - CRITICAL TEST
// ===========================================================================

test('mode is a SET of causes - clearing one with another active leaves system restricted', () => {
  // Start in normal mode
  assert.strictEqual(tradingModes.getCurrentMode(), 'normal');

  // Raise first cause
  modeCauses.raiseCause({
    causeKey: 'test:cause_1',
    mode: 'reduce_only',
    sourceModule: 'detector_1',
    detail: 'First cause',
    clearCondition: 'First condition clears'
  });

  assert.strictEqual(tradingModes.getCurrentMode(), 'reduce_only');

  // Raise second cause
  modeCauses.raiseCause({
    causeKey: 'test:cause_2',
    mode: 'reduce_only',
    sourceModule: 'detector_2',
    detail: 'Second cause',
    clearCondition: 'Second condition clears'
  });

  assert.strictEqual(tradingModes.getCurrentMode(), 'reduce_only');
  assert.strictEqual(tradingModes.getActiveCauses().length, 2);

  // Clear first cause
  modeCauses.clearCause({
    causeKey: 'test:cause_1',
    clearedBy: 'operator:test',
    reason: 'First condition resolved'
  });

  // MODE SHOULD STILL BE RESTRICTED because second cause is still active
  assert.strictEqual(tradingModes.getCurrentMode(), 'reduce_only');
  assert.strictEqual(tradingModes.getActiveCauses().length, 1);

  // Clear second cause
  modeCauses.clearCause({
    causeKey: 'test:cause_2',
    clearedBy: 'operator:test',
    reason: 'Second condition resolved'
  });

  // Now should be back to normal
  assert.strictEqual(tradingModes.getCurrentMode(), 'normal');
  assert.strictEqual(tradingModes.getActiveCauses().length, 0);
});

test('effective mode is the most restrictive among active causes', () => {
  // Raise a reduce_only cause
  modeCauses.raiseCause({
    causeKey: 'test:reduce_only_cause',
    mode: 'reduce_only',
    sourceModule: 'detector_1',
    detail: 'Reduce only cause',
    clearCondition: 'Condition clears'
  });

  assert.strictEqual(tradingModes.getCurrentMode(), 'reduce_only');

  // Raise a wind_down cause - should escalate
  modeCauses.raiseCause({
    causeKey: 'test:wind_down_cause',
    mode: 'wind_down',
    sourceModule: 'detector_2',
    detail: 'Wind down cause',
    clearCondition: 'Condition clears'
  });

  assert.strictEqual(tradingModes.getCurrentMode(), 'wind_down');

  // Clear wind_down cause - should drop to reduce_only
  modeCauses.clearCause({
    causeKey: 'test:wind_down_cause',
    clearedBy: 'operator:test',
    reason: 'Resolved'
  });

  assert.strictEqual(tradingModes.getCurrentMode(), 'reduce_only');
});

// ===========================================================================
// Clearing Causes
// ===========================================================================

test('clearCause requires reason', () => {
  modeCauses.raiseCause({
    causeKey: 'test:cause',
    mode: 'reduce_only',
    sourceModule: 'test',
    detail: 'Test',
    clearCondition: 'Test'
  });

  assert.throws(() => {
    modeCauses.clearCause({
      causeKey: 'test:cause',
      clearedBy: 'operator:test'
      // Missing reason
    });
  }, /reason is required/);
});

test('clearCause requires clearedBy', () => {
  modeCauses.raiseCause({
    causeKey: 'test:cause',
    mode: 'reduce_only',
    sourceModule: 'test',
    detail: 'Test',
    clearCondition: 'Test'
  });

  assert.throws(() => {
    modeCauses.clearCause({
      causeKey: 'test:cause',
      reason: 'Test reason'
      // Missing clearedBy
    });
  }, /clearedBy is required/);
});

test('clearCause records reason in database', () => {
  modeCauses.raiseCause({
    causeKey: 'test:cause',
    mode: 'reduce_only',
    sourceModule: 'test',
    detail: 'Test',
    clearCondition: 'Test'
  });

  modeCauses.clearCause({
    causeKey: 'test:cause',
    clearedBy: 'operator:john',
    reason: 'Issue resolved after restart'
  });

  const causes = tradingModes.getCauses({ activeOnly: false });
  const clearedCause = causes.find(c => c.cause_key === 'test:cause');

  assert.ok(clearedCause);
  assert.strictEqual(clearedCause.cleared_by, 'operator:john');
  assert.strictEqual(clearedCause.clear_reason, 'Issue resolved after restart');
  assert.ok(clearedCause.cleared_at);
});

test('clearCause returns restriction decreased flag', () => {
  modeCauses.raiseCause({
    causeKey: 'test:cause',
    mode: 'reduce_only',
    sourceModule: 'test',
    detail: 'Test',
    clearCondition: 'Test'
  });

  const result = modeCauses.clearCause({
    causeKey: 'test:cause',
    clearedBy: 'operator:test',
    reason: 'Resolved'
  });

  assert.strictEqual(result.wasCleared, true);
  assert.strictEqual(result.modeBefore, 'reduce_only');
  assert.strictEqual(result.modeAfter, 'normal');
  assert.strictEqual(result.restrictionDecreased, true);
});

test('clearCause on non-existent cause returns notFound', () => {
  const result = modeCauses.clearCause({
    causeKey: 'test:nonexistent',
    clearedBy: 'operator:test',
    reason: 'Test'
  });

  assert.strictEqual(result.wasCleared, false);
  assert.strictEqual(result.notFound, true);
});

test('clearCause on already cleared cause returns alreadyCleared', () => {
  modeCauses.raiseCause({
    causeKey: 'test:cause',
    mode: 'reduce_only',
    sourceModule: 'test',
    detail: 'Test',
    clearCondition: 'Test'
  });

  modeCauses.clearCause({
    causeKey: 'test:cause',
    clearedBy: 'operator:test',
    reason: 'First clear'
  });

  const result = modeCauses.clearCause({
    causeKey: 'test:cause',
    clearedBy: 'operator:test',
    reason: 'Second clear'
  });

  assert.strictEqual(result.wasCleared, false);
  assert.strictEqual(result.alreadyCleared, true);
});

// ===========================================================================
// clearAllCauses
// ===========================================================================

test('clearAllCauses requires operator prefix', () => {
  modeCauses.raiseCause({
    causeKey: 'test:cause',
    mode: 'reduce_only',
    sourceModule: 'test',
    detail: 'Test',
    clearCondition: 'Test'
  });

  assert.throws(() => {
    tradingModes.clearAllCauses({
      clearedBy: 'system:auto',
      reason: 'Test'
    });
  }, /requires operator: prefix/);
});

test('clearAllCauses clears all active causes', () => {
  modeCauses.raiseCause({
    causeKey: 'test:cause_1',
    mode: 'reduce_only',
    sourceModule: 'test',
    detail: 'Test 1',
    clearCondition: 'Test'
  });

  modeCauses.raiseCause({
    causeKey: 'test:cause_2',
    mode: 'wind_down',
    sourceModule: 'test',
    detail: 'Test 2',
    clearCondition: 'Test'
  });

  assert.strictEqual(tradingModes.getActiveCauses().length, 2);

  const result = tradingModes.clearAllCauses({
    clearedBy: 'operator:admin',
    reason: 'Emergency clear for maintenance'
  });

  assert.strictEqual(result.cleared, 2);
  assert.strictEqual(result.modeBefore, 'wind_down');
  assert.strictEqual(result.modeAfter, 'normal');
  assert.strictEqual(tradingModes.getActiveCauses().length, 0);
});

// ===========================================================================
// Action Allowed Checks
// ===========================================================================

test('isActionAllowed: opens allowed in normal mode', () => {
  const result = tradingModes.isActionAllowed('open');
  assert.strictEqual(result.allowed, true);
  assert.strictEqual(result.mode, 'normal');
});

test('isActionAllowed: closes ALWAYS allowed - Standing Constraint 18', () => {
  // Test in normal mode
  assert.strictEqual(tradingModes.isActionAllowed('close').allowed, true);

  // Test in reduce_only mode
  modeCauses.raiseCause({
    causeKey: 'test:reduce_only',
    mode: 'reduce_only',
    sourceModule: 'test',
    detail: 'Test',
    clearCondition: 'Test'
  });
  assert.strictEqual(tradingModes.isActionAllowed('close').allowed, true);

  // Test in wind_down mode
  modeCauses.raiseCause({
    causeKey: 'test:wind_down',
    mode: 'wind_down',
    sourceModule: 'test',
    detail: 'Test',
    clearCondition: 'Test'
  });
  assert.strictEqual(tradingModes.isActionAllowed('close').allowed, true);

  // Even 'exit' synonym works
  assert.strictEqual(tradingModes.isActionAllowed('exit').allowed, true);
});

test('isActionAllowed: opens blocked in reduce_only mode', () => {
  modeCauses.raiseCause({
    causeKey: 'test:cause',
    mode: 'reduce_only',
    sourceModule: 'test',
    detail: 'Test',
    clearCondition: 'Test'
  });

  const result = tradingModes.isActionAllowed('open');
  assert.strictEqual(result.allowed, false);
  assert.strictEqual(result.mode, 'reduce_only');
  assert.ok(result.reason.includes('reduce_only'));
});

test('isActionAllowed: opens blocked in wind_down mode', () => {
  modeCauses.raiseCause({
    causeKey: 'test:cause',
    mode: 'wind_down',
    sourceModule: 'test',
    detail: 'Test',
    clearCondition: 'Test'
  });

  const result = tradingModes.isActionAllowed('open');
  assert.strictEqual(result.allowed, false);
  assert.strictEqual(result.mode, 'wind_down');
});

test('isActionAllowed: entry synonym works', () => {
  const result = tradingModes.isActionAllowed('entry');
  assert.strictEqual(result.allowed, true);

  modeCauses.raiseCause({
    causeKey: 'test:cause',
    mode: 'reduce_only',
    sourceModule: 'test',
    detail: 'Test',
    clearCondition: 'Test'
  });

  const result2 = tradingModes.isActionAllowed('entry');
  assert.strictEqual(result2.allowed, false);
});

// ===========================================================================
// Management Allowed
// ===========================================================================

test('isManagementAllowed: allowed in normal, reduce_only, wind_down', () => {
  assert.strictEqual(tradingModes.isManagementAllowed().allowed, true);

  modeCauses.raiseCause({
    causeKey: 'test:reduce',
    mode: 'reduce_only',
    sourceModule: 'test',
    detail: 'Test',
    clearCondition: 'Test'
  });
  assert.strictEqual(tradingModes.isManagementAllowed().allowed, true);

  modeCauses.raiseCause({
    causeKey: 'test:wind',
    mode: 'wind_down',
    sourceModule: 'test',
    detail: 'Test',
    clearCondition: 'Test'
  });
  assert.strictEqual(tradingModes.isManagementAllowed().allowed, true);
});

// ===========================================================================
// Mode Status for Display
// ===========================================================================

test('getModeStatus returns complete status object', () => {
  const status = tradingModes.getModeStatus();

  assert.strictEqual(status.mode, 'normal');
  assert.strictEqual(status.isRestricted, false);
  assert.strictEqual(status.canOpen, true);
  assert.strictEqual(status.canClose, true);
  assert.strictEqual(status.canManage, true);
  assert.deepStrictEqual(status.activeCauses, []);
});

test('getModeStatus shows active causes', () => {
  modeCauses.raiseCause({
    causeKey: 'test:stale_data',
    mode: 'reduce_only',
    sourceModule: 'data-feed',
    detail: 'No data for 60s',
    clearCondition: 'Data resumes'
  });

  const status = tradingModes.getModeStatus();

  assert.strictEqual(status.mode, 'reduce_only');
  assert.strictEqual(status.isRestricted, true);
  assert.strictEqual(status.canOpen, false);
  assert.strictEqual(status.canClose, true);
  assert.strictEqual(status.activeCauses.length, 1);
  assert.strictEqual(status.activeCauses[0].key, 'test:stale_data');
  assert.strictEqual(status.activeCauses[0].detail, 'No data for 60s');
});

// ===========================================================================
// Mode Persistence Across Restart
// ===========================================================================

test('mode persists across database reconnect (simulated restart)', () => {
  // Raise a cause
  modeCauses.raiseCause({
    causeKey: 'test:persistent_cause',
    mode: 'reduce_only',
    sourceModule: 'test',
    detail: 'This should persist',
    clearCondition: 'Manual clear'
  });

  assert.strictEqual(tradingModes.getCurrentMode(), 'reduce_only');

  // Close and reopen database (simulate restart)
  const dbPath = testDbPath;
  db.closeDb();
  db.initDb({ path: dbPath, walMode: true });

  // Mode should still be reduce_only
  assert.strictEqual(tradingModes.getCurrentMode(), 'reduce_only');
  assert.strictEqual(tradingModes.getActiveCauses().length, 1);
});

// ===========================================================================
// Mode History
// ===========================================================================

test('getModeHistory returns mode change events', () => {
  modeCauses.raiseCause({
    causeKey: 'test:cause',
    mode: 'reduce_only',
    sourceModule: 'test',
    detail: 'Test',
    clearCondition: 'Test'
  });

  modeCauses.clearCause({
    causeKey: 'test:cause',
    clearedBy: 'operator:test',
    reason: 'Resolved'
  });

  const history = tradingModes.getModeHistory();

  assert.ok(history.length >= 1);
  assert.strictEqual(history[0].type, 'mode_change');
  assert.ok(history[0].detail);
});

// ===========================================================================
// Trading Mode Policy Tests
// ===========================================================================

test('getDefaultPolicies returns expected defaults', () => {
  const defaults = tradingModePolicy.getDefaultPolicies();

  // Only two should default to reduce_only
  assert.strictEqual(defaults.stale_market_data, 'reduce_only');
  assert.strictEqual(defaults.genuine_reconciliation_break, 'reduce_only');

  // All others should be alert
  assert.strictEqual(defaults.connection_lost, 'alert');
  assert.strictEqual(defaults.naked_position, 'alert');
  assert.strictEqual(defaults.kill_switch_failed, 'alert');
});

test('getResponse returns default when no config loaded', () => {
  tradingModePolicy.reloadPolicies();

  assert.strictEqual(
    tradingModePolicy.getResponse('stale_market_data'),
    'reduce_only'
  );
  assert.strictEqual(
    tradingModePolicy.getResponse('connection_lost'),
    'alert'
  );
  assert.strictEqual(
    tradingModePolicy.getResponse('unknown_detector'),
    'alert'
  );
});

test('applyPolicy with alert does not raise cause', () => {
  tradingModePolicy.reloadPolicies();

  const result = tradingModePolicy.applyPolicy({
    detectorId: 'connection_lost',
    detail: 'Connection lost to broker',
    clearCondition: 'Connection restored'
  });

  assert.strictEqual(result.response, 'alert');
  assert.strictEqual(result.causeRaised, false);
  assert.strictEqual(tradingModes.getCurrentMode(), 'normal');
});

test('applyPolicy with reduce_only raises cause', () => {
  tradingModePolicy.reloadPolicies();

  const result = tradingModePolicy.applyPolicy({
    detectorId: 'stale_market_data',
    detail: 'No market data for 60 seconds',
    clearCondition: 'Market data resumes'
  });

  assert.strictEqual(result.response, 'reduce_only');
  assert.strictEqual(result.causeRaised, true);
  assert.strictEqual(tradingModes.getCurrentMode(), 'reduce_only');
});

test('willTriggerModeChange identifies mode-changing detectors', () => {
  tradingModePolicy.reloadPolicies();

  assert.strictEqual(
    tradingModePolicy.willTriggerModeChange('stale_market_data'),
    true
  );
  assert.strictEqual(
    tradingModePolicy.willTriggerModeChange('genuine_reconciliation_break'),
    true
  );
  assert.strictEqual(
    tradingModePolicy.willTriggerModeChange('connection_lost'),
    false
  );
});

// ===========================================================================
// Re-raising cleared causes
// ===========================================================================

test('raiseCause can reactivate a previously cleared cause', () => {
  // Raise
  modeCauses.raiseCause({
    causeKey: 'test:reactivate',
    mode: 'reduce_only',
    sourceModule: 'test',
    detail: 'First activation',
    clearCondition: 'Clear'
  });

  // Clear
  modeCauses.clearCause({
    causeKey: 'test:reactivate',
    clearedBy: 'operator:test',
    reason: 'Cleared'
  });

  assert.strictEqual(tradingModes.getCurrentMode(), 'normal');

  // Raise again
  const result = modeCauses.raiseCause({
    causeKey: 'test:reactivate',
    mode: 'reduce_only',
    sourceModule: 'test',
    detail: 'Second activation',
    clearCondition: 'Clear'
  });

  assert.strictEqual(result.wasRaised, true);
  assert.strictEqual(result.reactivated, true);
  assert.strictEqual(tradingModes.getCurrentMode(), 'reduce_only');
});

// ===========================================================================
// Run tests
// ===========================================================================

async function runTests() {
  console.log('\n=== Trading Modes Tests (Phase 8) ===\n');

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
        console.log(`    ${err.stack.split('\n').slice(1, 3).join('\n    ')}`);
      }
      failed++;
    } finally {
      cleanup();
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
