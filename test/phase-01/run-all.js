'use strict';

/**
 * Phase 1 Test Runner
 *
 * Runs all Phase 1 tests in sequence.
 */

const configTests = require('./config.test');
const dbTests = require('./db.test');
const migrationsTests = require('./migrations.test');
const constraintsTests = require('./constraints.test');
const indexesTests = require('./indexes.test');

async function runAll() {
  console.log('╔════════════════════════════════════════════════════════════╗');
  console.log('║                    PHASE 1 TEST SUITE                       ║');
  console.log('║         Config, Database, Migrations, Constraints           ║');
  console.log('╚════════════════════════════════════════════════════════════╝');

  const results = [];

  // Run each test suite
  const suites = [
    { name: 'Config Loader', runner: configTests.runTests },
    { name: 'Database Module', runner: dbTests.runTests },
    { name: 'Migration Runner', runner: migrationsTests.runTests },
    { name: 'CHECK Constraints', runner: constraintsTests.runTests },
    { name: 'Partial Indexes', runner: indexesTests.runTests },
  ];

  for (const suite of suites) {
    try {
      await suite.runner();
      results.push({ name: suite.name, success: true });
    } catch (err) {
      results.push({ name: suite.name, success: false, error: err.message });
    }
  }

  // Summary
  console.log('\n╔════════════════════════════════════════════════════════════╗');
  console.log('║                        SUMMARY                              ║');
  console.log('╚════════════════════════════════════════════════════════════╝\n');

  let allPassed = true;
  for (const result of results) {
    if (result.success) {
      console.log(`  ✓ ${result.name}`);
    } else {
      console.log(`  ✗ ${result.name}: ${result.error}`);
      allPassed = false;
    }
  }

  console.log('');

  if (!allPassed) {
    process.exit(1);
  }
}

runAll().catch(err => {
  console.error('Test runner failed:', err);
  process.exit(1);
});
