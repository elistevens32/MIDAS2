'use strict';

/**
 * Phase 7 Test Runner
 *
 * Runs all tests for the Bar Store phase.
 *
 * CRITICAL TESTS:
 * - THE LOOKAHEAD TEST: at 10:05 on 5m boundary, last 1h bar is 09:00-10:00
 * - Volume is SUMMED through aggregation, never averaged
 * - Pacing: never more than 60 requests in 10 minutes
 * - Multi-symbol sync: skip if ANY symbol lacks bar
 * - Warm-up protection: refuse purge that breaks instance requirements
 */

const barStoreTests = require('./bar-store.test');
const aggregatorTests = require('./aggregator.test');
const subscriptionManagerTests = require('./subscription-manager.test');
const backfillTests = require('./backfill.test');
const stalenessTests = require('./staleness.test');
const gapDetectorTests = require('./gap-detector.test');
const adjustmentDetectorTests = require('./adjustment-detector.test');
const retentionTests = require('./retention.test');

async function runAll() {
  console.log('╔══════════════════════════════════════════════════════════════╗');
  console.log('║              PHASE 7: BAR STORE TEST SUITE                   ║');
  console.log('╚══════════════════════════════════════════════════════════════╝');

  const startTime = Date.now();

  try {
    await barStoreTests.runTests();
    await aggregatorTests.runTests();
    await subscriptionManagerTests.runTests();
    await backfillTests.runTests();
    await stalenessTests.runTests();
    await gapDetectorTests.runTests();
    await adjustmentDetectorTests.runTests();
    await retentionTests.runTests();

    const elapsed = ((Date.now() - startTime) / 1000).toFixed(2);

    console.log('╔══════════════════════════════════════════════════════════════╗');
    console.log('║                    ALL TESTS PASSED                          ║');
    console.log(`║                    Time: ${elapsed}s                              ║`);
    console.log('╚══════════════════════════════════════════════════════════════╝');

  } catch (err) {
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(2);

    console.log('╔══════════════════════════════════════════════════════════════╗');
    console.log('║                    TESTS FAILED                              ║');
    console.log(`║                    Time: ${elapsed}s                              ║`);
    console.log('╚══════════════════════════════════════════════════════════════╝');
    console.error(err);
    process.exit(1);
  }
}

if (require.main === module) {
  runAll();
}

module.exports = { runAll };
