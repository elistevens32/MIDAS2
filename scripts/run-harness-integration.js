#!/usr/bin/env node
'use strict';

/**
 * Harness Integration Test Runner - Phase 3
 *
 * Runs the control strategy harness integration tests:
 * - 3.1: Record MIDAS_NO_TRADE disable
 * - 3.2a: Smoke test (one cycle)
 * - 3.2b: Tight-stop scenario (10 cycles at 0.05%)
 * - 3.3: Stage 1 (continuous run)
 * - 3.5: Re-enable MIDAS_NO_TRADE
 *
 * Usage:
 *   node scripts/run-harness-integration.js smoke
 *   node scripts/run-harness-integration.js tight-stop
 *   node scripts/run-harness-integration.js stage1
 */

const path = require('path');

// Set up environment
process.env.NODE_ENV = process.env.NODE_ENV || 'development';

// Load database
const db = require('../src/core/db');

// Initialize database connection
const dbPath = process.env.MIDAS_DB_PATH || path.join(__dirname, '..', 'data', 'midas.db');
db.initDb({ path: dbPath });

const { getRunner, resetRunner } = require('../src/control/harness-runner');
const clock = require('../src/core/clock');

const ACTOR = 'integration-test';

/**
 * Record control action in database.
 */
function recordControlAction(action, target, previousState, newState, reason) {
  const database = db.getDb();

  try {
    database.prepare(`
      INSERT INTO control_actions (timestamp, actor, action, target, previous_state, new_state, reason, result)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'success')
    `).run(Date.now(), ACTOR, action, target, previousState, newState, reason);

    console.log(`[Control] Recorded: ${action} ${target}`);
  } catch (err) {
    console.error(`[Control] Failed to record action:`, err.message);
  }
}

/**
 * 3.1: Record MIDAS_NO_TRADE disable.
 */
function recordNoTradeDisable() {
  console.log('\n=== 3.1: Recording MIDAS_NO_TRADE Disable ===\n');

  const currentValue = process.env.MIDAS_NO_TRADE;

  recordControlAction(
    'disable-no-trade',
    'MIDAS_NO_TRADE',
    currentValue || 'true',
    'false',
    'Phase 3 integration testing - allowing paper trading for harness validation'
  );

  // Set for this session
  process.env.MIDAS_NO_TRADE = 'false';

  console.log('MIDAS_NO_TRADE disabled for this session');
  console.log('Note: .env file not modified - change is session-scoped\n');

  return true;
}

/**
 * 3.2a: Run smoke test (one cycle).
 */
async function runSmokeTest() {
  console.log('\n=== 3.2a: Smoke Test (One Cycle) ===\n');

  resetRunner();
  const runner = getRunner({
    instanceId: 'harness-SPY',
    accountId: process.env.IBKR_PAPER_ACCOUNT_ID || 'DUT059793',
    symbol: 'SPY',
    quantity: 1
  });

  // Start harness
  const startResult = runner.start({
    seed: `smoke-${Date.now()}`,
    cooldownMs: 1000, // Fast cooldown for testing
    flipEveryN: 5,
    stateTimeoutMs: 60000
  });

  console.log('Harness started:', startResult.seed);

  try {
    // Run one cycle
    const result = await runner.runOneCycle();

    console.log('\n--- Smoke Test Result ---');
    console.log('Success:', result.success);
    console.log('Outcome:', result.outcome);
    console.log('Evaluations:', result.evaluations);

    if (result.success) {
      console.log('\n✓ SMOKE TEST PASSED');

      // Get cycle record for check verification
      const database = db.getDb();
      const cycle = database.prepare(`
        SELECT * FROM control_cycles WHERE instance_id = ?
        ORDER BY id DESC LIMIT 1
      `).get('harness-SPY');

      if (cycle) {
        console.log('\nCycle record:');
        console.log('  Direction:', cycle.direction);
        console.log('  Outcome:', cycle.outcome);
        console.log('  Checks passed:', cycle.checks_passed);
        console.log('  Checks failed:', cycle.checks_failed);
      }

      recordControlAction(
        'smoke-test',
        'harness',
        null,
        'passed',
        `One cycle completed: ${result.outcome}`
      );

      return true;
    } else {
      console.log('\n✗ SMOKE TEST FAILED');
      console.log('Error:', result.error);

      recordControlAction(
        'smoke-test',
        'harness',
        null,
        'failed',
        result.error
      );

      return false;
    }
  } finally {
    runner.stop('smoke-test-complete');
  }
}

/**
 * 3.2b: Run tight-stop scenario.
 */
async function runTightStopScenario() {
  console.log('\n=== 3.2b: Tight-Stop Scenario (0.05% stop) ===\n');

  resetRunner();
  const runner = getRunner({
    instanceId: 'harness-SPY',
    accountId: process.env.IBKR_PAPER_ACCOUNT_ID || 'DUT059793',
    symbol: 'SPY',
    quantity: 1
  });

  // Start harness with tight stops
  const startResult = runner.start({
    seed: `tight-stop-${Date.now()}`,
    cooldownMs: 1000, // Fast cooldown
    flipEveryN: 5,
    stateTimeoutMs: 60000,
    stopOffsetPercent: 0.0005 // 0.05% - very tight
  });

  console.log('Harness started with 0.05% stop offset');
  console.log('Seed:', startResult.seed);

  try {
    // Run 10 cycles
    const result = await runner.runCycles(10);

    console.log('\n--- Tight-Stop Results ---');
    console.log('Total cycles:', result.totalCycles);
    console.log('Successful:', result.successful);
    console.log('Outcomes:', result.outcomes);

    // Verify all outcomes are stopped_out (not entry_failed)
    const hasEntryFailed = result.outcomes['entry_failed'] > 0;
    const hasStoppedOut = result.outcomes['stopped_out'] > 0 || result.outcomes['completed'] > 0;

    if (!hasEntryFailed && result.successful > 0) {
      console.log('\n✓ TIGHT-STOP SCENARIO PASSED');
      console.log('  No entry_failed outcomes - entryFilled persists correctly');

      recordControlAction(
        'tight-stop-test',
        'harness',
        null,
        'passed',
        `${result.totalCycles} cycles, outcomes: ${JSON.stringify(result.outcomes)}`
      );

      return true;
    } else {
      console.log('\n✗ TIGHT-STOP SCENARIO FAILED');
      if (hasEntryFailed) {
        console.log('  entry_failed detected - entryFilled NOT persisting!');
      }

      recordControlAction(
        'tight-stop-test',
        'harness',
        null,
        'failed',
        `entry_failed detected: ${result.outcomes['entry_failed']}`
      );

      return false;
    }
  } finally {
    // Reset stop offset back to 2%
    runner.stopOffsetPercent = 0.02;
    runner.stop('tight-stop-complete');
    console.log('\nStop offset reset to 2%');
  }
}

/**
 * 3.3: Run Stage 1 (continuous).
 */
async function runStage1(durationMinutes = 60) {
  console.log(`\n=== 3.3: Stage 1 (${durationMinutes} minutes) ===\n`);

  resetRunner();
  const runner = getRunner({
    instanceId: 'harness-SPY',
    accountId: process.env.IBKR_PAPER_ACCOUNT_ID || 'DUT059793',
    symbol: 'SPY',
    quantity: 1
  });

  // Start harness with production settings
  const startResult = runner.start({
    seed: `stage1-${Date.now()}`,
    cooldownMs: 15000, // 15 second cooldown
    flipEveryN: 5,
    stateTimeoutMs: 300000, // 5 minute timeout
    stopOffsetPercent: 0.02, // 2%
    targetOffsetPercent: 0.04 // 4%
  });

  console.log('Harness started for Stage 1');
  console.log('Seed:', startResult.seed);
  console.log('Expected cycles/hour: ~45');
  console.log(`Running for ${durationMinutes} minutes...\n`);

  const startTime = Date.now();
  const endTime = startTime + (durationMinutes * 60 * 1000);
  const barInterval = 5000; // 5 seconds

  let totalEvaluations = 0;
  let cyclesCompleted = 0;

  const outcomes = {};

  try {
    while (Date.now() < endTime) {
      // Evaluate on bar
      const result = runner.evaluate({ barTimestamp: clock.now() });
      totalEvaluations++;

      // Track cycle completion
      if (result.phase === 'IDLE' && runner._state.lastOutcome) {
        const outcome = runner._state.lastOutcome;
        outcomes[outcome] = (outcomes[outcome] || 0) + 1;
        cyclesCompleted = runner._state.cycleNumber;
      }

      // Progress update every 60 seconds
      if (totalEvaluations % 12 === 0) {
        const elapsed = Math.floor((Date.now() - startTime) / 60000);
        console.log(`[${elapsed}min] Cycles: ${cyclesCompleted}, Phase: ${result.phase}, Outcomes: ${JSON.stringify(outcomes)}`);
      }

      // Wait for next bar
      await new Promise(resolve => setTimeout(resolve, barInterval));
    }

    console.log('\n--- Stage 1 Complete ---');
    console.log('Duration:', Math.floor((Date.now() - startTime) / 60000), 'minutes');
    console.log('Total evaluations:', totalEvaluations);
    console.log('Cycles completed:', cyclesCompleted);
    console.log('Outcomes:', outcomes);

    recordControlAction(
      'stage1',
      'harness',
      null,
      'completed',
      `${cyclesCompleted} cycles in ${durationMinutes} minutes`
    );

    return {
      success: true,
      cyclesCompleted,
      outcomes,
      totalEvaluations
    };

  } finally {
    runner.stop('stage1-complete');
  }
}

/**
 * 3.5: Record MIDAS_NO_TRADE re-enable.
 */
function recordNoTradeEnable() {
  console.log('\n=== 3.5: Recording MIDAS_NO_TRADE Re-enable ===\n');

  recordControlAction(
    'enable-no-trade',
    'MIDAS_NO_TRADE',
    'false',
    'true',
    'Phase 3 integration testing complete - re-enabling trade block'
  );

  // Set for this session
  process.env.MIDAS_NO_TRADE = 'true';

  console.log('MIDAS_NO_TRADE re-enabled');
  console.log('Note: Update .env file manually if permanent change needed\n');

  return true;
}

/**
 * Print usage.
 */
function printUsage() {
  console.log(`
Usage: node scripts/run-harness-integration.js <command>

Commands:
  smoke       Run 3.2a smoke test (one cycle)
  tight-stop  Run 3.2b tight-stop scenario (10 cycles at 0.05%)
  stage1      Run 3.3 Stage 1 (1 hour continuous)
  all         Run all tests in sequence
  status      Show current harness status

Environment:
  MIDAS_NO_TRADE is currently: ${process.env.MIDAS_NO_TRADE || 'not set'}
`);
}

/**
 * Main entry point.
 */
async function main() {
  const command = process.argv[2];

  if (!command) {
    printUsage();
    process.exit(1);
  }

  console.log('='.repeat(60));
  console.log(' Phase 3: Integration Testing');
  console.log('='.repeat(60));
  console.log(`Started: ${new Date().toISOString()}`);
  console.log(`MIDAS_NO_TRADE: ${process.env.MIDAS_NO_TRADE || 'not set'}`);

  let success = true;

  try {
    switch (command) {
      case 'smoke':
        recordNoTradeDisable();
        success = await runSmokeTest();
        break;

      case 'tight-stop':
        recordNoTradeDisable();
        success = await runTightStopScenario();
        break;

      case 'stage1': {
        recordNoTradeDisable();
        const minutes = parseInt(process.argv[3]) || 60;
        const result = await runStage1(minutes);
        success = result.success;
        break;
      }

      case 'all':
        recordNoTradeDisable();

        // Smoke test
        success = await runSmokeTest();
        if (!success) {
          console.log('\n*** Smoke test failed - stopping ***');
          break;
        }

        // Tight-stop
        success = await runTightStopScenario();
        if (!success) {
          console.log('\n*** Tight-stop failed - stopping ***');
          break;
        }

        // Stage 1 (shorter for 'all')
        const result = await runStage1(10); // 10 minutes for 'all'
        success = result.success;

        recordNoTradeEnable();
        break;

      case 'status': {
        const runner = getRunner();
        runner.loadState();
        console.log('\nHarness Status:');
        console.log(JSON.stringify(runner.getStatus(), null, 2));
        break;
      }

      default:
        console.error(`Unknown command: ${command}`);
        printUsage();
        process.exit(1);
    }
  } catch (err) {
    console.error('\nFATAL ERROR:', err.message);
    console.error(err.stack);
    success = false;
  }

  console.log('\n' + '='.repeat(60));
  console.log(` Result: ${success ? 'SUCCESS' : 'FAILED'}`);
  console.log('='.repeat(60));

  process.exit(success ? 0 : 1);
}

main();
