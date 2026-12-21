#!/usr/bin/env node
'use strict';

/**
 * Harness Integration Test Runner - Phase 2.5
 *
 * REWRIT for Phase 2.5: This script DOES NOT DRIVE EXECUTION.
 *
 * The Control Strategy is a normal instance evaluated by session-runner.js.
 * This script only:
 * 1. Configures the instance (smoke, tight-stop, stage1 are CONFIG, not modes)
 * 2. Enables the instance
 * 3. Observes results by polling control_cycles
 *
 * REQUIRES: MIDAS server running with session-runner active.
 *
 * Usage:
 *   node scripts/run-harness-integration.js smoke
 *   node scripts/run-harness-integration.js tight-stop
 *   node scripts/run-harness-integration.js stage1 [minutes]
 *   node scripts/run-harness-integration.js status
 *   node scripts/run-harness-integration.js stop
 */

const path = require('path');

// Set up environment
process.env.NODE_ENV = process.env.NODE_ENV || 'development';

// Load database
const db = require('../src/core/db');

// Initialize database connection
const dbPath = process.env.MIDAS_DB_PATH || path.join(__dirname, '..', 'data', 'midas.db');
db.initDb({ path: dbPath });

const harnessCli = require('../src/control/harness-cli');
const clock = require('../src/core/clock');

const ACTOR = 'integration-test';
const POLL_INTERVAL_MS = 5000;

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
 * Wait for cycles to complete by polling control_cycles.
 *
 * @param {number} targetCycles - Number of cycles to wait for
 * @param {number} startCycleNumber - Starting cycle number
 * @param {number} timeoutMs - Maximum wait time
 * @returns {Object} Result
 */
async function waitForCycles(targetCycles, startCycleNumber, timeoutMs) {
  const startTime = Date.now();
  let lastReported = startCycleNumber;

  while (Date.now() - startTime < timeoutMs) {
    const cycles = harnessCli.getCycles({ limit: targetCycles + 5 });
    const newCycles = cycles.filter(c => c.cycle_number > startCycleNumber);

    if (newCycles.length > lastReported - startCycleNumber) {
      const latest = newCycles[0];
      console.log(`  Cycle ${latest.cycle_number}: ${latest.outcome}`);
      lastReported = latest.cycle_number;
    }

    if (newCycles.length >= targetCycles) {
      return {
        success: true,
        cycles: newCycles,
        elapsed: Date.now() - startTime
      };
    }

    await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS));
  }

  return {
    success: false,
    error: 'Timeout waiting for cycles',
    cyclesCompleted: harnessCli.getCycles({ limit: 1 })[0]?.cycle_number - startCycleNumber || 0
  };
}

/**
 * Smoke test configuration.
 *
 * Enables the instance with fast settings, waits for ONE cycle.
 */
async function runSmokeTest() {
  console.log('\n=== Smoke Test (One Cycle) ===\n');
  console.log('NOTE: Requires MIDAS server running with session-runner active.\n');

  const status = harnessCli.getStatus();
  const startCycleNumber = status.harnessState?.cycleNumber || 0;

  // Initialize with smoke test config
  harnessCli.initializeState({
    seed: `smoke-${Date.now()}`,
    runId: `smoke-${Date.now()}`,
    cooldownMs: 1000  // Fast cooldown for smoke test
  });

  // Enable the instance
  harnessCli.enable();

  recordControlAction('smoke-test-start', 'harness', 'disabled', 'enabled',
    'Smoke test - waiting for 1 cycle');

  console.log('Instance enabled. Waiting for session-runner to evaluate...');
  console.log('(Cycles should appear as bars close)\n');

  // Wait for 1 cycle (timeout after 5 minutes)
  const result = await waitForCycles(1, startCycleNumber, 5 * 60 * 1000);

  // Disable after test
  harnessCli.disable('smoke-test-complete');

  if (result.success) {
    const cycle = result.cycles[0];
    console.log('\n--- Smoke Test Result ---');
    console.log('Success:', true);
    console.log('Outcome:', cycle.outcome);
    console.log('Direction:', cycle.direction);
    console.log('Checks passed:', cycle.checksPassed?.length || 0);
    console.log('Checks failed:', cycle.checksFailed?.length || 0);

    if (cycle.checksFailed?.length > 0) {
      console.log('Failed checks:', cycle.checksFailed);
    }

    recordControlAction('smoke-test', 'harness', null, 'passed',
      `One cycle completed: ${cycle.outcome}`);

    console.log('\n✓ SMOKE TEST PASSED\n');
    return true;
  } else {
    console.log('\n✗ SMOKE TEST FAILED');
    console.log('Error:', result.error);

    recordControlAction('smoke-test', 'harness', null, 'failed', result.error);
    return false;
  }
}

/**
 * Tight-stop scenario configuration.
 *
 * Configures 0.05% stop offset and waits for 10 cycles.
 * Verifies no entry_failed outcomes (proves entryFilled persists).
 */
async function runTightStopScenario() {
  console.log('\n=== Tight-Stop Scenario (0.05% stop, 10 cycles) ===\n');
  console.log('NOTE: Requires MIDAS server running with session-runner active.\n');

  const status = harnessCli.getStatus();
  const startCycleNumber = status.harnessState?.cycleNumber || 0;

  // Initialize with tight-stop config
  harnessCli.initializeState({
    seed: `tight-stop-${Date.now()}`,
    runId: `tight-stop-${Date.now()}`,
    cooldownMs: 1000
  });

  // Enable with tight stop offset
  harnessCli.enable({
    stopOffsetPercent: 0.0005  // 0.05% - very tight
  });

  recordControlAction('tight-stop-start', 'harness', 'disabled', 'enabled',
    'Tight-stop scenario - 0.05% stop offset');

  console.log('Instance enabled with 0.05% stop offset.');
  console.log('Waiting for 10 cycles...\n');

  // Wait for 10 cycles (timeout after 30 minutes)
  const result = await waitForCycles(10, startCycleNumber, 30 * 60 * 1000);

  // Disable and restore normal config
  harnessCli.disable('tight-stop-complete');
  harnessCli.enable({ stopOffsetPercent: 0.02 });
  harnessCli.disable('config-restored');

  console.log('\n--- Tight-Stop Results ---');

  if (result.success) {
    const outcomes = {};
    for (const c of result.cycles) {
      outcomes[c.outcome] = (outcomes[c.outcome] || 0) + 1;
    }

    console.log('Cycles completed:', result.cycles.length);
    console.log('Outcomes:', outcomes);

    // Check for entry_failed - this should NOT happen if entryFilled persists
    const hasEntryFailed = outcomes['entry_failed'] > 0;

    if (!hasEntryFailed) {
      console.log('\n✓ TIGHT-STOP SCENARIO PASSED');
      console.log('  No entry_failed outcomes - entryFilled persists correctly');

      recordControlAction('tight-stop-test', 'harness', null, 'passed',
        `10 cycles, outcomes: ${JSON.stringify(outcomes)}`);
      return true;
    } else {
      console.log('\n✗ TIGHT-STOP SCENARIO FAILED');
      console.log('  entry_failed detected - entryFilled NOT persisting!');

      recordControlAction('tight-stop-test', 'harness', null, 'failed',
        `entry_failed detected: ${outcomes['entry_failed']}`);
      return false;
    }
  } else {
    console.log('Error:', result.error);
    console.log('Cycles before timeout:', result.cyclesCompleted);

    recordControlAction('tight-stop-test', 'harness', null, 'failed', result.error);
    return false;
  }
}

/**
 * Stage 1 configuration.
 *
 * Enables with production settings and monitors for specified duration.
 */
async function runStage1(durationMinutes = 60) {
  console.log(`\n=== Stage 1 (${durationMinutes} minutes) ===\n`);
  console.log('NOTE: Requires MIDAS server running with session-runner active.\n');

  const status = harnessCli.getStatus();
  const startCycleNumber = status.harnessState?.cycleNumber || 0;

  // Initialize with production settings
  harnessCli.initializeState({
    seed: `stage1-${Date.now()}`,
    runId: `stage1-${Date.now()}`,
    cooldownMs: 15000,          // 15 second cooldown
    stateTimeoutMs: 300000      // 5 minute timeout
  });

  // Enable with production config
  harnessCli.enable({
    stopOffsetPercent: 0.02,    // 2%
    targetOffsetPercent: 0.04   // 4%
  });

  recordControlAction('stage1-start', 'harness', 'disabled', 'enabled',
    `Stage 1 - ${durationMinutes} minute run`);

  console.log('Instance enabled with production settings.');
  console.log(`Monitoring for ${durationMinutes} minutes...`);
  console.log('Expected cycles/hour: ~45\n');

  const startTime = Date.now();
  const endTime = startTime + (durationMinutes * 60 * 1000);
  let lastCycleNumber = startCycleNumber;

  // Monitor loop - just observing, not driving
  while (Date.now() < endTime) {
    const cycles = harnessCli.getCycles({ limit: 5 });
    const currentCycleNumber = cycles[0]?.cycle_number || startCycleNumber;

    if (currentCycleNumber > lastCycleNumber) {
      const newCycles = cycles.filter(c => c.cycle_number > lastCycleNumber);
      for (const c of newCycles.reverse()) {
        console.log(`  Cycle ${c.cycle_number}: ${c.outcome}`);
      }
      lastCycleNumber = currentCycleNumber;
    }

    // Progress update every 5 minutes
    const elapsed = Math.floor((Date.now() - startTime) / 60000);
    if (elapsed > 0 && elapsed % 5 === 0) {
      const summary = harnessCli.getSummary();
      console.log(`[${elapsed}min] Total cycles: ${summary.totalCycles}, Outcomes: ${JSON.stringify(summary.byOutcome)}`);
    }

    await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS));
  }

  // Disable after run
  harnessCli.disable('stage1-complete');

  const summary = harnessCli.getSummary();
  const cyclesCompleted = (summary.totalCycles || 0) - startCycleNumber;

  console.log('\n--- Stage 1 Complete ---');
  console.log('Duration:', durationMinutes, 'minutes');
  console.log('Cycles completed:', cyclesCompleted);
  console.log('Outcomes:', summary.byOutcome);

  recordControlAction('stage1', 'harness', null, 'completed',
    `${cyclesCompleted} cycles in ${durationMinutes} minutes`);

  return {
    success: true,
    cyclesCompleted,
    outcomes: summary.byOutcome
  };
}

/**
 * Show current status.
 */
function showStatus() {
  console.log('\n=== Harness Status ===\n');

  const status = harnessCli.getStatus();

  if (!status.found) {
    console.log('Instance not found. Run migrations to create it.');
    return;
  }

  console.log('Instance ID:', status.instanceId);
  console.log('Enabled:', status.enabled);
  console.log('Circuit State:', status.circuitState);
  console.log('Params:', JSON.stringify(status.params, null, 2));

  if (status.harnessState) {
    console.log('\nHarness State:');
    console.log('  Phase:', status.harnessState.phase);
    console.log('  Cycle Number:', status.harnessState.cycleNumber);
    console.log('  Last Outcome:', status.harnessState.lastOutcome);
  }

  const summary = harnessCli.getSummary();
  console.log('\nSummary:');
  console.log('  Total Cycles:', summary.totalCycles);
  console.log('  By Outcome:', summary.byOutcome);

  console.log('\nRecent Cycles:');
  const cycles = harnessCli.getCycles({ limit: 5 });
  for (const c of cycles) {
    console.log(`  #${c.cycle_number}: ${c.direction} → ${c.outcome}`);
  }
  console.log('');
}

/**
 * Stop the harness.
 */
function stopHarness() {
  console.log('\n=== Stopping Harness ===\n');

  harnessCli.disable('manual-stop');

  recordControlAction('stop', 'harness', 'enabled', 'disabled', 'Manual stop');

  console.log('Harness disabled.\n');
}

/**
 * Print usage.
 */
function printUsage() {
  console.log(`
Usage: node scripts/run-harness-integration.js <command>

IMPORTANT: This script configures and observes. It does NOT drive execution.
           The MIDAS server with session-runner must be running.

Commands:
  smoke       Configure for smoke test, enable, wait for 1 cycle
  tight-stop  Configure 0.05% stop, enable, wait for 10 cycles
  stage1      Configure production settings, enable, monitor (default 60 min)
  assign-account [id]  Put the Control instance on the enabled paper (DU)
              account (paper-only guard enforced). Run once before smoke.
  enable      Enable the instance without waiting (do this before starting MIDAS)
  status      Show current harness status
  stop        Disable the harness instance

Examples:
  node scripts/run-harness-integration.js smoke
  node scripts/run-harness-integration.js tight-stop
  node scripts/run-harness-integration.js stage1 30    # 30 minutes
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
  console.log(' Phase 2.5: Integration Testing (Observation Mode)');
  console.log('='.repeat(60));
  console.log(`Started: ${new Date().toISOString()}`);

  let success = true;

  try {
    switch (command) {
      case 'smoke':
        success = await runSmokeTest();
        break;

      case 'tight-stop':
        success = await runTightStopScenario();
        break;

      case 'stage1': {
        const minutes = parseInt(process.argv[3]) || 60;
        const result = await runStage1(minutes);
        success = result.success;
        break;
      }

      case 'assign-account': {
        // Optional id; default = the one enabled paper (DU) account.
        const r = harnessCli.assignAccount(process.argv[3]);
        console.log(`Control instance ${r.instanceId} now on the paper account (was '${r.previous}').`);
        break;
      }

      case 'enable':
        // Enable only (no waiting). MIDAS picks the instance up at session
        // open / startup, so enable it BEFORE starting MIDAS.
        harnessCli.enable();
        recordControlAction('enable', 'harness', 'disabled', 'enabled', 'Manual enable');
        break;

      case 'status':
        showStatus();
        break;

      case 'stop':
        stopHarness();
        break;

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
