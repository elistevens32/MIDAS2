#!/usr/bin/env node
'use strict';

/**
 * Scenario Runner - Phase 17.4
 *
 * Runs the eleven scenarios and reports results.
 *
 * Usage:
 *   node scripts/run-scenario.js                 # Run all scenarios
 *   node scripts/run-scenario.js --scenario 1   # Run specific scenario
 *   node scripts/run-scenario.js --list          # List available scenarios
 *   node scripts/run-scenario.js --verbose       # Verbose output
 */

const { ScenarioDriver, runScenarios } = require('../src/control/control-scenario');
const { ELEVEN_SCENARIOS, SCENARIO_METADATA } = require('../src/control/scenarios/eleven-scenarios');

// Parse command line arguments
const args = process.argv.slice(2);
const options = {
  scenario: null,
  list: false,
  verbose: false
};

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--scenario' && args[i + 1]) {
    options.scenario = parseInt(args[i + 1], 10);
    i++;
  } else if (args[i] === '--list') {
    options.list = true;
  } else if (args[i] === '--verbose' || args[i] === '-v') {
    options.verbose = true;
  } else if (args[i] === '--help' || args[i] === '-h') {
    printHelp();
    process.exit(0);
  }
}

function printHelp() {
  console.log(`
Scenario Runner - Phase 17.4

Usage:
  node scripts/run-scenario.js [options]

Options:
  --scenario <n>   Run specific scenario (1-11)
  --list           List available scenarios
  --verbose, -v    Verbose output with step details
  --help, -h       Show this help
`);
}

function listScenarios() {
  console.log('\n=== THE ELEVEN SCENARIOS ===\n');

  for (const scenario of ELEVEN_SCENARIOS) {
    const meta = SCENARIO_METADATA[scenario.id];
    console.log(`  ${String(meta.number).padStart(2, ' ')}. ${scenario.name}`);
    console.log(`      ID: ${scenario.id}`);
    console.log(`      ${meta.summary}`);
    console.log();
  }
}

function runSingleScenario(scenarioNum, verbose) {
  const scenario = ELEVEN_SCENARIOS[scenarioNum - 1];

  if (!scenario) {
    console.error(`Error: Scenario ${scenarioNum} not found. Valid range: 1-11`);
    process.exit(1);
  }

  const meta = SCENARIO_METADATA[scenario.id];
  console.log(`\n=== RUNNING SCENARIO ${meta.number}: ${scenario.name} ===\n`);
  console.log(`Description: ${scenario.description}`);
  console.log(`Category: ${scenario.category}`);
  console.log(`Tags: ${scenario.tags.join(', ')}`);
  console.log();

  const driver = new ScenarioDriver({
    onStep: verbose ? (result) => {
      const status = result.error ? 'FAIL' : 'OK';
      console.log(`  Step ${result.stepIndex + 1}: ${result.step.action} - ${status}`);
      if (result.error) {
        console.log(`    Error: ${result.error.message}`);
      }
    } : null
  });

  driver.load(scenario);
  const report = driver.run();

  console.log('\n--- Results ---');
  console.log(`Steps: ${report.summary.completedSteps}/${report.summary.totalSteps}`);
  console.log(`Assertions: ${report.summary.passedAssertions} passed, ${report.summary.failedAssertions} failed`);
  console.log(`Status: ${report.summary.success ? 'PASS ✓' : 'FAIL ✗'}`);

  if (report.summary.failedAssertions > 0 || verbose) {
    console.log('\n--- Assertions ---');
    for (const assertion of report.assertions) {
      const icon = assertion.passed ? '✓' : '✗';
      console.log(`  ${icon} ${assertion.path}: expected ${JSON.stringify(assertion.expected)}, got ${JSON.stringify(assertion.actual)}`);
    }
  }

  if (verbose) {
    console.log('\n--- Final State ---');
    console.log(JSON.stringify(report.finalState, null, 2));
  }

  return report.summary.success;
}

function runAllScenarios(verbose) {
  console.log('\n╔══════════════════════════════════════════════════════════════╗');
  console.log('║            THE ELEVEN SCENARIOS - Phase 17.4                 ║');
  console.log('╚══════════════════════════════════════════════════════════════╝\n');

  const results = [];
  let passed = 0;
  let failed = 0;

  for (let i = 0; i < ELEVEN_SCENARIOS.length; i++) {
    const scenario = ELEVEN_SCENARIOS[i];
    const meta = SCENARIO_METADATA[scenario.id];

    process.stdout.write(`  ${String(meta.number).padStart(2, ' ')}. ${scenario.name.padEnd(45, ' ')}`);

    const driver = new ScenarioDriver();
    driver.load(scenario);
    const report = driver.run();

    if (report.summary.success) {
      console.log('PASS ✓');
      passed++;
    } else {
      console.log('FAIL ✗');
      failed++;

      if (verbose) {
        for (const assertion of report.assertions.filter(a => !a.passed)) {
          console.log(`       → ${assertion.path}: expected ${JSON.stringify(assertion.expected)}, got ${JSON.stringify(assertion.actual)}`);
        }
      }
    }

    results.push({
      number: meta.number,
      name: scenario.name,
      success: report.summary.success,
      report
    });
  }

  console.log('\n══════════════════════════════════════════════════════════════════');
  console.log(`  TOTAL: ${passed} passed, ${failed} failed`);
  console.log('══════════════════════════════════════════════════════════════════\n');

  if (failed === 0) {
    console.log('🎉 ALL ELEVEN SCENARIOS PASSED!\n');
  } else {
    console.log(`⚠️  ${failed} scenario(s) failed. See details above.\n`);
  }

  return failed === 0;
}

// Main execution
if (options.list) {
  listScenarios();
  process.exit(0);
}

let success;

if (options.scenario) {
  success = runSingleScenario(options.scenario, options.verbose);
} else {
  success = runAllScenarios(options.verbose);
}

process.exit(success ? 0 : 1);
