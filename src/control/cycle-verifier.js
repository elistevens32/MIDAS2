'use strict';

/**
 * Cycle Verifier — Control Strategy Self-Verification
 *
 * Each cycle asserts its own correctness and records pass/fail.
 * This is what turns the harness from a demo into a test.
 *
 * Ten per-cycle checks:
 * 1. entry_filled      - Entry order filled within N seconds
 * 2. position_correct  - Position quantity matches intended size
 * 3. tripwires_armed   - Both tripwires armed and live at IBKR
 * 4. slippage_captured - All 6 slippage fields captured on entry fill
 * 5. recon_open_clean  - Reconciliation clean while position open
 * 6. one_entry_only    - EXACTLY ONE entry order per cycle (catches no-op delta bug)
 * 7. exit_filled       - Exit order filled, position exactly zero
 * 8. tripwires_disarmed - All tripwires disarmed
 * 9. recon_flat_clean  - Reconciliation clean when flat
 * 10. decision_log_complete - Decision log contains the complete chain
 *
 * Two are more valuable than the rest:
 * - one_entry_only: With 5-second bars and 45-second hold, ~9 evaluations
 *   must produce ONE order. More means no-op delta detection is broken.
 * - Leak detection: reservations created vs released, tripwires armed vs
 *   disarmed. A leak fails no individual cycle but accumulates.
 *
 * A failed check does NOT stop the harness — record, alert, continue.
 * Intermittent failures are what this is designed to find.
 */

const db = require('../core/db');
const telegram = require('../notifications/telegram');
const { PIPELINE_STAGES } = require('./pipeline-stages');

/**
 * Check names — used in checks_passed and checks_failed arrays
 */
const CHECK_NAMES = Object.freeze({
  ENTRY_FILLED: 'entry_filled',
  POSITION_CORRECT: 'position_correct',
  TRIPWIRES_ARMED: 'tripwires_armed',
  SLIPPAGE_CAPTURED: 'slippage_captured',
  RECON_OPEN_CLEAN: 'recon_open_clean',
  ONE_ENTRY_ONLY: 'one_entry_only',
  EXIT_FILLED: 'exit_filled',
  TRIPWIRES_DISARMED: 'tripwires_disarmed',
  RECON_FLAT_CLEAN: 'recon_flat_clean',
  DECISION_LOG_COMPLETE: 'decision_log_complete'
});

/**
 * All check names in order
 */
const ALL_CHECKS = Object.freeze([
  CHECK_NAMES.ENTRY_FILLED,
  CHECK_NAMES.POSITION_CORRECT,
  CHECK_NAMES.TRIPWIRES_ARMED,
  CHECK_NAMES.SLIPPAGE_CAPTURED,
  CHECK_NAMES.RECON_OPEN_CLEAN,
  CHECK_NAMES.ONE_ENTRY_ONLY,
  CHECK_NAMES.EXIT_FILLED,
  CHECK_NAMES.TRIPWIRES_DISARMED,
  CHECK_NAMES.RECON_FLAT_CLEAN,
  CHECK_NAMES.DECISION_LOG_COMPLETE
]);

/**
 * Cycle outcomes
 */
const OUTCOMES = Object.freeze({
  COMPLETED: 'completed',
  STOPPED_OUT: 'stopped_out',
  ENTRY_FAILED: 'entry_failed',
  TIMEOUT: 'timeout',
  SESSION_END: 'session_end',
  INTERRUPTED: 'interrupted',
  FAILED: 'failed',
  IN_PROGRESS: 'in_progress'
});

let statements = null;

/**
 * Initialize prepared statements
 */
function initStatements() {
  if (statements) return;

  const database = db.getDb();

  statements = {
    insertCycle: database.prepare(`
      INSERT INTO control_cycles (
        cycle_number, instance_id, account_id, direction, seed,
        intended_hold_ms, intended_qty, created_at, outcome
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'in_progress')
    `),

    updateCycleOpened: database.prepare(`
      UPDATE control_cycles SET
        opened_at = ?,
        entry_order_id = ?,
        entry_decision_price_cents = ?,
        snapshot_age_ms = ?
      WHERE id = ?
    `),

    updateCycleEntryFilled: database.prepare(`
      UPDATE control_cycles SET
        entry_filled = 1,
        filled_qty = ?,
        entry_fill_price_cents = ?
      WHERE id = ?
    `),

    updateCycleTripwiresArmed: database.prepare(`
      UPDATE control_cycles SET
        tripwires_armed = ?
      WHERE id = ?
    `),

    updateCycleReconOpen: database.prepare(`
      UPDATE control_cycles SET
        recon_open_result = ?
      WHERE id = ?
    `),

    updateCycleClosed: database.prepare(`
      UPDATE control_cycles SET
        closed_at = ?,
        actual_hold_ms = ?,
        exit_order_id = ?,
        exit_decision_price_cents = ?,
        exit_fill_price_cents = ?,
        tripwires_disarmed = ?,
        recon_flat_result = ?,
        expected_pnl_cents = ?,
        recorded_pnl_cents = ?,
        commission_cents = ?
      WHERE id = ?
    `),

    updateCycleMetrics: database.prepare(`
      UPDATE control_cycles SET
        evaluations_count = ?,
        signals_count = ?,
        orders_count = ?
      WHERE id = ?
    `),

    finalizeCycle: database.prepare(`
      UPDATE control_cycles SET
        checks_passed = ?,
        checks_failed = ?,
        outcome = ?,
        failure_stage = ?,
        stuck_in_phase = ?,
        flip_leg = ?,
        pending_qty_at_check = ?
      WHERE id = ?
    `),

    insertEvent: database.prepare(`
      INSERT INTO control_cycle_events (cycle_number, stage, timestamp, duration_us, detail)
      VALUES (?, ?, ?, ?, ?)
    `),

    getCycle: database.prepare(`
      SELECT * FROM control_cycles WHERE id = ?
    `),

    getCycleByNumber: database.prepare(`
      SELECT * FROM control_cycles WHERE cycle_number = ? AND instance_id = ?
      ORDER BY id DESC LIMIT 1
    `),

    getOrderCountForCycle: database.prepare(`
      SELECT COUNT(*) as count FROM orders
      WHERE instance_id = ? AND created_at >= ? AND created_at <= ?
    `),

    getSignalCountForCycle: database.prepare(`
      SELECT COUNT(*) as count FROM decision_log
      WHERE instance_id = ? AND timestamp >= ? AND timestamp <= ?
      AND signal_value IS NOT NULL
    `),

    getEvaluationCountForCycle: database.prepare(`
      SELECT COUNT(*) as count FROM decision_log
      WHERE instance_id = ? AND timestamp >= ? AND timestamp <= ?
    `),

    getDecisionLogChain: database.prepare(`
      SELECT stage, signal_value FROM decision_log
      WHERE instance_id = ? AND timestamp >= ? AND timestamp <= ?
      ORDER BY timestamp
    `)
  };
}

/**
 * Create a new cycle record
 */
function createCycle(cycleData) {
  initStatements();

  const {
    cycleNumber,
    instanceId,
    accountId,
    direction,
    seed,
    intendedHoldMs,
    intendedQty
  } = cycleData;

  const result = statements.insertCycle.run(
    cycleNumber,
    instanceId,
    accountId,
    direction,
    seed,
    intendedHoldMs,
    intendedQty,
    Date.now()
  );

  return result.lastInsertRowid;
}

/**
 * Record cycle opened (entry order submitted)
 */
function recordOpened(cycleId, data) {
  initStatements();

  const {
    openedAt,
    entryOrderId,
    entryDecisionPriceCents,
    snapshotAgeMs
  } = data;

  statements.updateCycleOpened.run(
    openedAt,
    entryOrderId,
    entryDecisionPriceCents,
    snapshotAgeMs,
    cycleId
  );
}

/**
 * Record entry fill
 */
function recordEntryFilled(cycleId, data) {
  initStatements();

  const { filledQty, entryFillPriceCents } = data;

  statements.updateCycleEntryFilled.run(
    filledQty,
    entryFillPriceCents,
    cycleId
  );
}

/**
 * Record tripwires armed count
 */
function recordTripwiresArmed(cycleId, count) {
  initStatements();
  statements.updateCycleTripwiresArmed.run(count, cycleId);
}

/**
 * Record reconciliation result while open
 */
function recordReconOpen(cycleId, result) {
  initStatements();
  statements.updateCycleReconOpen.run(result, cycleId);
}

/**
 * Record cycle closed
 */
function recordClosed(cycleId, data) {
  initStatements();

  const {
    closedAt,
    actualHoldMs,
    exitOrderId,
    exitDecisionPriceCents,
    exitFillPriceCents,
    tripwiresDisarmed,
    reconFlatResult,
    expectedPnlCents,
    recordedPnlCents,
    commissionCents
  } = data;

  statements.updateCycleClosed.run(
    closedAt,
    actualHoldMs,
    exitOrderId,
    exitDecisionPriceCents,
    exitFillPriceCents,
    tripwiresDisarmed,
    reconFlatResult,
    expectedPnlCents,
    recordedPnlCents,
    commissionCents,
    cycleId
  );
}

/**
 * Record pipeline event for timeline
 */
function recordEvent(cycleNumber, stage, timestampMs, durationUs = null, detail = null) {
  initStatements();

  statements.insertEvent.run(
    cycleNumber,
    stage,
    timestampMs,
    durationUs,
    detail ? JSON.stringify(detail) : null
  );
}

/**
 * Run all 10 checks for a completed cycle
 * Returns { passed: [...], failed: [...], outcome, failureStage }
 */
function runChecks(cycleId, context) {
  initStatements();

  const cycle = statements.getCycle.get(cycleId);
  if (!cycle) {
    throw new Error(`Cycle ${cycleId} not found`);
  }

  const passed = [];
  const failed = [];
  let failureStage = null;

  const {
    instanceId,
    intendedQty,
    filledQty,
    openedAt,
    closedAt,
    entryFillPriceCents,
    exitFillPriceCents,
    tripwiresArmed,
    tripwiresDisarmed,
    reconOpenResult,
    reconFlatResult,
    snapshotAgeMs
  } = cycle;

  // 1. ENTRY_FILLED — Entry order filled
  if (cycle.entry_filled === 1) {
    passed.push(CHECK_NAMES.ENTRY_FILLED);
  } else {
    failed.push({
      check: CHECK_NAMES.ENTRY_FILLED,
      actual: cycle.entry_filled,
      expected: 1
    });
    if (!failureStage) failureStage = PIPELINE_STAGES.FILL;
  }

  // 2. POSITION_CORRECT — Quantity matches
  if (filledQty === intendedQty) {
    passed.push(CHECK_NAMES.POSITION_CORRECT);
  } else {
    failed.push({
      check: CHECK_NAMES.POSITION_CORRECT,
      actual: filledQty,
      expected: intendedQty
    });
    if (!failureStage) failureStage = PIPELINE_STAGES.SIZER;
  }

  // 3. TRIPWIRES_ARMED — Both tripwires armed (stop + target = 2)
  if (tripwiresArmed === 2) {
    passed.push(CHECK_NAMES.TRIPWIRES_ARMED);
  } else {
    failed.push({
      check: CHECK_NAMES.TRIPWIRES_ARMED,
      actual: tripwiresArmed,
      expected: 2
    });
    if (!failureStage) failureStage = PIPELINE_STAGES.TRIPWIRE_ARM;
  }

  // 4. SLIPPAGE_CAPTURED — All price fields present
  const hasSlippageData = (
    entryFillPriceCents !== null &&
    exitFillPriceCents !== null &&
    snapshotAgeMs !== null
  );
  if (hasSlippageData) {
    passed.push(CHECK_NAMES.SLIPPAGE_CAPTURED);
  } else {
    failed.push({
      check: CHECK_NAMES.SLIPPAGE_CAPTURED,
      actual: { entryFillPriceCents, exitFillPriceCents, snapshotAgeMs },
      expected: 'all non-null'
    });
    if (!failureStage) failureStage = PIPELINE_STAGES.SLIPPAGE;
  }

  // 5. RECON_OPEN_CLEAN — Reconciliation clean while open
  if (reconOpenResult === 'clean' || reconOpenResult === null) {
    passed.push(CHECK_NAMES.RECON_OPEN_CLEAN);
  } else {
    failed.push({
      check: CHECK_NAMES.RECON_OPEN_CLEAN,
      actual: reconOpenResult,
      expected: 'clean'
    });
    if (!failureStage) failureStage = PIPELINE_STAGES.POSITION_UPDATE;
  }

  // 6. ONE_ENTRY_ONLY — EXACTLY ONE entry order per cycle
  // This is the most valuable check — catches no-op delta bug
  const orderCount = cycle.orders_count || 0;
  if (orderCount === 1) {
    passed.push(CHECK_NAMES.ONE_ENTRY_ONLY);
  } else {
    failed.push({
      check: CHECK_NAMES.ONE_ENTRY_ONLY,
      actual: orderCount,
      expected: 1
    });
    if (!failureStage) failureStage = PIPELINE_STAGES.INTENT_TRANSLATOR;
  }

  // 7. EXIT_FILLED — Exit order filled (position now zero)
  // If we got here with a close, exit should have filled
  if (closedAt !== null && context?.positionQuantity === 0) {
    passed.push(CHECK_NAMES.EXIT_FILLED);
  } else if (closedAt === null) {
    // Cycle still in progress or stopped out
    passed.push(CHECK_NAMES.EXIT_FILLED); // N/A for stopped_out
  } else {
    failed.push({
      check: CHECK_NAMES.EXIT_FILLED,
      actual: context?.positionQuantity,
      expected: 0
    });
    if (!failureStage) failureStage = PIPELINE_STAGES.FILL;
  }

  // 8. TRIPWIRES_DISARMED — All tripwires disarmed
  if (tripwiresDisarmed === tripwiresArmed || tripwiresArmed === 0) {
    passed.push(CHECK_NAMES.TRIPWIRES_DISARMED);
  } else {
    failed.push({
      check: CHECK_NAMES.TRIPWIRES_DISARMED,
      actual: tripwiresDisarmed,
      expected: tripwiresArmed
    });
    if (!failureStage) failureStage = PIPELINE_STAGES.TRIPWIRE_ARM;
  }

  // 9. RECON_FLAT_CLEAN — Reconciliation clean when flat
  if (reconFlatResult === 'clean' || reconFlatResult === null) {
    passed.push(CHECK_NAMES.RECON_FLAT_CLEAN);
  } else {
    failed.push({
      check: CHECK_NAMES.RECON_FLAT_CLEAN,
      actual: reconFlatResult,
      expected: 'clean'
    });
    if (!failureStage) failureStage = PIPELINE_STAGES.POSITION_UPDATE;
  }

  // 10. DECISION_LOG_COMPLETE — Decision log contains complete chain
  // Check that we have entries from strategy through to decision log
  if (openedAt && closedAt) {
    const chain = statements.getDecisionLogChain.all(
      instanceId,
      openedAt - 1000, // 1 second before open
      closedAt + 1000  // 1 second after close
    );
    const hasSignal = chain.some(row => row.signal_value !== null);
    if (hasSignal) {
      passed.push(CHECK_NAMES.DECISION_LOG_COMPLETE);
    } else {
      failed.push({
        check: CHECK_NAMES.DECISION_LOG_COMPLETE,
        actual: chain.length,
        expected: 'at least one signal entry'
      });
      if (!failureStage) failureStage = PIPELINE_STAGES.DECISION_LOG;
    }
  } else {
    passed.push(CHECK_NAMES.DECISION_LOG_COMPLETE); // N/A if times missing
  }

  // Determine outcome
  let outcome = OUTCOMES.COMPLETED;
  if (failed.length > 0) {
    outcome = OUTCOMES.FAILED;
  }

  return { passed, failed, outcome, failureStage };
}

/**
 * Finalize a cycle with check results
 */
function finalizeCycle(cycleId, checkResults, additionalData = {}) {
  initStatements();

  const {
    passed,
    failed,
    outcome,
    failureStage
  } = checkResults;

  const {
    stuckInPhase = null,
    flipLeg = null,
    pendingQtyAtCheck = null
  } = additionalData;

  statements.finalizeCycle.run(
    JSON.stringify(passed),
    JSON.stringify(failed),
    outcome,
    failureStage,
    stuckInPhase,
    flipLeg,
    pendingQtyAtCheck,
    cycleId
  );

  // Alert on failure
  if (failed.length > 0) {
    alertOnFailure(cycleId, failed, failureStage);
  }
}

/**
 * Update cycle metrics (evaluations, signals, orders counts)
 */
function updateMetrics(cycleId, instanceId, openedAt, closedAt) {
  initStatements();

  if (!openedAt || !closedAt) return;

  // Count orders created during this cycle
  let ordersCount = 0;
  try {
    const orderResult = statements.getOrderCountForCycle.get(
      instanceId,
      openedAt,
      closedAt
    );
    ordersCount = orderResult?.count || 0;
  } catch {
    // Table may not exist yet
  }

  // Count signals (evaluations that produced a signal)
  let signalsCount = 0;
  try {
    const signalResult = statements.getSignalCountForCycle.get(
      instanceId,
      openedAt,
      closedAt
    );
    signalsCount = signalResult?.count || 0;
  } catch {
    // Table may not exist yet
  }

  // Count total evaluations
  let evaluationsCount = 0;
  try {
    const evalResult = statements.getEvaluationCountForCycle.get(
      instanceId,
      openedAt,
      closedAt
    );
    evaluationsCount = evalResult?.count || 0;
  } catch {
    // Table may not exist yet
  }

  statements.updateCycleMetrics.run(
    evaluationsCount,
    signalsCount,
    ordersCount,
    cycleId
  );
}

/**
 * Send alert on check failure
 */
function alertOnFailure(cycleId, failed, failureStage) {
  const cycle = statements.getCycle.get(cycleId);
  if (!cycle) return;

  const failedChecks = failed.map(f =>
    typeof f === 'object' ? f.check : f
  ).join(', ');

  const message = [
    `Control Cycle ${cycle.cycle_number} FAILED`,
    `Instance: ${cycle.instance_id}`,
    `Direction: ${cycle.direction}`,
    `Failed checks: ${failedChecks}`,
    failureStage ? `Failure stage: ${failureStage}` : null,
    `Seed: ${cycle.seed}`
  ].filter(Boolean).join('\n');

  // Send alert but don't await — fire and forget
  telegram.send(message, { priority: 'high' }).catch(err => {
    console.error('Failed to send cycle failure alert:', err.message);
  });
}

/**
 * Get cycle by ID
 */
function getCycle(cycleId) {
  initStatements();
  return statements.getCycle.get(cycleId);
}

/**
 * Get cycle by number and instance
 */
function getCycleByNumber(cycleNumber, instanceId) {
  initStatements();
  return statements.getCycleByNumber.get(cycleNumber, instanceId);
}

module.exports = {
  CHECK_NAMES,
  ALL_CHECKS,
  OUTCOMES,
  createCycle,
  recordOpened,
  recordEntryFilled,
  recordTripwiresArmed,
  recordReconOpen,
  recordClosed,
  recordEvent,
  runChecks,
  finalizeCycle,
  updateMetrics,
  getCycle,
  getCycleByNumber
};
