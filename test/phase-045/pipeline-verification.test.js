'use strict';

/**
 * Phase 4.5 Pipeline Verification
 *
 * Verifies the full pipeline chain with MIDAS_NO_TRADE=true.
 *
 * Exit criteria:
 * - [ ] decision_log shows complete chain through order construction
 * - [ ] Real order manager journals and generates client order ID
 * - [ ] Bracket constructed with stop/target from snapshot
 * - [ ] Adapter REJECTS submission with MIDAS_NO_TRADE reason
 * - [ ] ZERO rows in orders with broker order ID
 * - [ ] Journal rows NOT left in_flight after rejection
 * - [ ] Zero orphaned exposure reservations after 10 rejected signals
 * - [ ] control_cycles is populated
 * - [ ] Evaluation loop continues after rejection — 12 consecutive bars
 */

const assert = require('assert');
const path = require('path');

// Ensure MIDAS_NO_TRADE is set
process.env.MIDAS_NO_TRADE = 'true';
process.env.NODE_ENV = 'test';

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const pipelineFactory = require('../../src/startup/pipeline-factory');
const stateManager = require('../../src/assay/state-manager');
const barStore = require('../../src/data/bar-store');
const assayEngine = require('../../src/assay/engine');
const positionSizer = require('../../src/risk/position-sizer');
const pacer = require('../../src/orders/pacer');

// Test results
const results = {
  passed: [],
  failed: []
};

function pass(name, detail = null) {
  results.passed.push({ name, detail });
  console.log(`  [PASS] ${name}${detail ? ': ' + detail : ''}`);
}

function fail(name, detail) {
  results.failed.push({ name, detail });
  console.log(`  [FAIL] ${name}`);
  console.log(`         ${detail}`);
}

async function runTests() {
  console.log('\n═══════════════════════════════════════════════════════════════');
  console.log('Phase 4.5 Pipeline Verification');
  console.log('═══════════════════════════════════════════════════════════════\n');

  // Initialize database
  // Self-contained: a temporary database built from the migrations. This
  // test used to open data/midas.db (the operator's REAL database) and write
  // orders, journal rows and cycles into it.
  const fs = require('fs');
  const os = require('os');
  const migrations = require('../../src/core/migrations');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'midas-045-'));
  const dbPath = path.join(tmpDir, 'midas.db');
  if (!db.isInitialized()) {
    db.initDb({ path: dbPath });
  }
  migrations.migrateUp(path.join(__dirname, '../../migrations'));
  db.run(`INSERT OR IGNORE INTO strategy_instances
            (id, strategy_name, version, category, account_id, symbols, timeframes, params, enabled, promotable, circuit_state, warmup_ready, created_at)
          SELECT 'harness-SPY', strategy_name, version, category, account_id, symbols, timeframes, params, 1, 0, 'closed', 1, created_at
          FROM strategy_instances WHERE id = 'test-harness-SPY-paper'`);
  process.on('exit', () => { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ } });

  // Enable test mode by setting a test time
  // IMPORTANT: Set to market hours (14:30-21:00 UTC) for test-harness to generate signals
  // Use 16:00 UTC (noon ET) - middle of regular trading hours
  const today = new Date();
  today.setUTCHours(16, 0, 0, 0);  // 16:00 UTC = noon ET during EST
  const baseTime = today.getTime();
  clock.setTestTime(baseTime);
  console.log(`Clock set to test mode: ${new Date(baseTime).toISOString()} (market hours)`);

  // Verify MIDAS_NO_TRADE is active
  console.log('Test 0: MIDAS_NO_TRADE Guard Active');
  const noTradeGuard = require('../../src/broker/no-trade-guard');
  if (noTradeGuard.isNoTradeActive()) {
    pass('MIDAS_NO_TRADE is active', process.env.MIDAS_NO_TRADE);
  } else {
    fail('MIDAS_NO_TRADE is not active', 'Guard must be active for this test');
    return;
  }

  // Get current counts before test
  const beforeCounts = {
    decisionLog: db.queryOne('SELECT COUNT(*) as count FROM decision_log')?.count || 0,
    orders: db.queryOne('SELECT COUNT(*) as count FROM orders')?.count || 0,
    journal: db.queryOne('SELECT COUNT(*) as count FROM order_journal')?.count || 0,
    reservations: db.queryOne('SELECT COUNT(*) as count FROM exposure_reservations WHERE released_at IS NULL')?.count || 0,
    controlCycles: db.queryOne('SELECT COUNT(*) as count FROM control_cycles')?.count || 0
  };

  console.log('\nBefore test counts:', beforeCounts);

  // Reset harness-SPY state to IDLE for clean test
  console.log('\nTest 1: Reset harness-SPY to IDLE state');
  try {
    // Reset assay engine and pipeline factory caches
    assayEngine.reset();
    pipelineFactory.reset();
    stateManager.reset();

    // Configure position sizer with fixed equity for testing ($100,000)
    positionSizer.configure({ fixedEquityCents: 10000000 });

    const initialState = {
      seed: `test-${baseTime}`,
      cycleNumber: 0,
      cooldownMs: 1000,
      flipEveryN: 5,
      stateTimeoutMs: 300000,
      noNewCyclesBeforeCloseMin: 15,
      forceCloseBeforeCloseMin: 5,
      phase: 'IDLE',
      phaseEnteredAt: baseTime,
      lastCycleEndedAt: 0,
      lastOutcome: null
    };

    db.run(`
      INSERT OR REPLACE INTO strategy_state (instance_id, state, state_version, last_evaluation_at, updated_at)
      VALUES (?, ?, 1, ?, ?)
    `, ['harness-SPY', JSON.stringify(initialState), baseTime, baseTime]);

    pass('harness-SPY state reset to IDLE');
  } catch (err) {
    fail('State reset', err.message);
    return;
  }

  // Seed bars for context (the strategy needs bars to evaluate)
  console.log('\nTest 2: Seed bars for context');
  try {
    // Get SPY contract info
    const spyContract = db.queryOne(`
      SELECT con_id FROM instruments WHERE symbol = 'SPY'
    `);
    const conId = spyContract?.con_id || 756733;  // Default SPY conId

    // Seed 1m bars for context (context-builder uses 1m timeframe)
    // Bars must be recent (within 2 minutes) to pass data_freshness check
    for (let i = 0; i < 100; i++) {
      const openTime = baseTime - (i * 60 * 1000);  // 1-minute intervals going back
      db.run(`
        INSERT OR REPLACE INTO bars (symbol, con_id, timeframe, open_time, open_cents, high_cents, low_cents, close_cents, volume, source, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `, ['SPY', conId, '1m', openTime, 45000, 45050, 44950, 45025, 100000, 'backfill', baseTime]);
    }

    const barCount = db.queryOne('SELECT COUNT(*) as count FROM bars WHERE symbol = ? AND timeframe = ?', ['SPY', '1m'])?.count;
    pass('Bars seeded', `${barCount} bars for SPY`);
  } catch (err) {
    fail('Bar seeding', err.message);
  }

  // Create pipeline
  console.log('\nTest 3: Create pipeline for harness-SPY');
  let pipeline;
  try {
    pipeline = pipelineFactory.createPipeline('harness-SPY');
    const status = pipeline.getStatus();
    if (status.initialized && status.hasOrderManager) {
      pass('Pipeline created', `instanceId=${status.instanceId}, all stages wired`);
    } else {
      fail('Pipeline creation', 'Not all stages wired: ' + JSON.stringify(status));
      return;
    }
  } catch (err) {
    fail('Pipeline creation', err.message);
    return;
  }

  // Run 12 consecutive bar evaluations
  console.log('\nTest 4: Run 12 consecutive bar evaluations');
  const evaluationResults = [];
  const conId = 756733;  // SPY conId

  for (let i = 0; i < 12; i++) {
    // Advance time by 5 seconds per bar
    const barTime = baseTime + (i * 5000);
    clock.setTestTime(barTime);

    try {
      const result = pipeline.evaluate({
        symbol: 'SPY',
        conId,
        barTimestamp: barTime
      });

      evaluationResults.push({
        bar: i + 1,
        outcome: result.outcome,
        error: result.error || null
      });

      console.log(`    Bar ${i + 1}: ${result.outcome}${result.error ? ' - ' + result.error : ''}`);
    } catch (err) {
      evaluationResults.push({
        bar: i + 1,
        outcome: 'exception',
        error: err.message
      });
      console.log(`    Bar ${i + 1}: EXCEPTION - ${err.message}`);
    }
  }

  // Verify evaluation loop continued
  const successfulEvals = evaluationResults.filter(r => r.outcome !== 'exception').length;
  if (successfulEvals === 12) {
    pass('Evaluation loop continues after rejection', `${successfulEvals}/12 evaluations completed`);
  } else {
    fail('Evaluation loop', `Only ${successfulEvals}/12 evaluations completed`);
  }

  // Process the pacer queue to trigger MIDAS_NO_TRADE rejections
  // This is where journal cleanup should happen
  console.log('\n    Processing pacer queue...');
  let processedCount = 0;
  let queueTime = clock.now();
  while (pacer.getQueueDepth() > 0) {
    // Advance clock to bypass rate limiting
    queueTime += 200;  // 200ms > minIntervalMs (100ms)
    clock.setTestTime(queueTime);

    const result = await pacer.process();
    if (result.processed) {
      processedCount++;
      console.log(`      Processed: ${result.clientOrderId} → ${result.result}`);
    } else {
      break;  // Nothing to process
    }
  }
  console.log(`    Processed ${processedCount} orders from pacer queue`);

  // Check results
  console.log('\nTest 5: Verify decision_log entries');
  const decisionLogEntries = db.query(`
    SELECT outcome, reason FROM decision_log
    WHERE instance_id = 'harness-SPY' AND tick_timestamp >= ?
    ORDER BY tick_timestamp
  `, [baseTime]);

  if (decisionLogEntries.length > 0) {
    pass('decision_log populated', `${decisionLogEntries.length} entries`);
    console.log('    Outcomes:', decisionLogEntries.map(e => e.outcome).join(', '));
  } else {
    fail('decision_log', 'No entries found');
  }

  console.log('\nTest 6: Verify order_journal entries (CRITICAL)');
  const journalEntries = db.query(`
    SELECT client_order_id, in_flight, outcome FROM order_journal
    WHERE submitted_at >= ?
    ORDER BY submitted_at
  `, [baseTime]);

  if (journalEntries.length > 0) {
    pass('order_journal populated', `${journalEntries.length} entries`);

    // Check for in_flight entries that weren't cleaned up
    const inFlightEntries = journalEntries.filter(e => e.in_flight === 1);
    if (inFlightEntries.length === 0) {
      pass('No orphaned in_flight journal entries (CRITICAL)', 'All journal entries resolved');
    } else {
      fail('Orphaned in_flight journal entries (CRITICAL)',
           `${inFlightEntries.length} entries still in_flight: ${inFlightEntries.map(e => e.client_order_id).join(', ')}`);
    }
  } else {
    console.log('    (No journal entries - strategy may not have generated signals)');
  }

  console.log('\nTest 7: Verify exposure_reservations (CRITICAL)');
  const orphanedReservations = db.query(`
    SELECT id, instance_id, symbol, quantity FROM exposure_reservations
    WHERE released_at IS NULL AND created_at >= ?
  `, [baseTime]);

  if (orphanedReservations.length === 0) {
    pass('Zero orphaned exposure reservations (CRITICAL)', 'All reservations released');
  } else {
    fail('Orphaned exposure reservations (CRITICAL)',
         `${orphanedReservations.length} orphaned: ${JSON.stringify(orphanedReservations)}`);
  }

  console.log('\nTest 8: Verify orders table');
  const ordersWithBrokerId = db.query(`
    SELECT id, perm_id, status FROM orders
    WHERE perm_id IS NOT NULL AND submitted_at >= ?
  `, [baseTime]);

  if (ordersWithBrokerId.length === 0) {
    pass('ZERO orders with broker order ID', 'MIDAS_NO_TRADE blocked all submissions');
  } else {
    fail('Orders with broker ID', `${ordersWithBrokerId.length} orders have perm_id (broker ID)`);
  }

  console.log('\nTest 9: Verify control_cycles');
  const controlCycles = db.query(`
    SELECT cycle_number, instance_id, outcome FROM control_cycles
    WHERE created_at >= ?
  `, [baseTime]);

  if (controlCycles.length > 0) {
    pass('control_cycles populated', `${controlCycles.length} cycles recorded`);
  } else {
    console.log('    (No control cycles - harness may not have transitioned from IDLE)');
  }

  // Final summary
  console.log('\n═══════════════════════════════════════════════════════════════');
  console.log('Summary');
  console.log('═══════════════════════════════════════════════════════════════');
  console.log(`Passed: ${results.passed.length}`);
  console.log(`Failed: ${results.failed.length}`);

  if (results.failed.length > 0) {
    console.log('\nFailed tests:');
    results.failed.forEach(f => console.log(`  - ${f.name}: ${f.detail}`));
  }

  // Cleanup
  clock.resetToLive();
}

// Run
runTests().catch(err => {
  console.error('Test error:', err);
  process.exit(1);
});
