'use strict';

/**
 * Control Strategy Diagnostic Page Routes - Phase 5.1-5.9
 *
 * API endpoints for:
 * - 5.1: Page shell and SSE
 * - 5.2: Harness control (via /controls/harness/*)
 * - 5.3: Cycle table data
 * - 5.4: Pipeline funnel with dropouts
 * - 5.5: Order lifecycle intervals (slippage timestamps)
 * - 5.6: Snapshot age at decision time
 * - 5.7: Tripwire verification via reqAllOpenOrders
 * - 5.8: P&L delta calculation verification
 * - 5.9: Cycle drill-down data
 */

const express = require('express');
const router = express.Router();

// Database access
let db;
try {
  db = require('../src/core/db');
} catch (e) {
  // Database not available - endpoints will return mock data
  db = null;
}

// =============================================================================
// Helper Functions
// =============================================================================

/**
 * Calculate percentile from sorted array
 */
function percentile(sortedArr, p) {
  if (!sortedArr || sortedArr.length === 0) return null;
  const index = Math.ceil((p / 100) * sortedArr.length) - 1;
  return sortedArr[Math.max(0, Math.min(index, sortedArr.length - 1))];
}

/**
 * Format cents to dollars
 */
function centsToDollars(cents) {
  if (cents === null || cents === undefined) return null;
  return (cents / 100).toFixed(2);
}

/**
 * Format timestamp to HH:MM:SS.mmm
 */
function formatTime(timestamp) {
  if (!timestamp) return '--';
  const d = new Date(timestamp);
  return d.toISOString().substr(11, 12);
}

// =============================================================================
// 5.1 Page Shell
// =============================================================================

/**
 * GET /control-strategy
 * Renders the main diagnostic page
 */
router.get('/', (req, res) => {
  res.render('pages/control-strategy', {
    title: 'MIDAS - Control Strategy Diagnostic',
    user: req.user
  });
});

// =============================================================================
// 5.3 Cycle Table Data
// =============================================================================

/**
 * GET /control-strategy/api/cycles
 * Returns all cycles for the table with filters
 */
router.get('/api/cycles', (req, res) => {
  try {
    const database = db ? db.getDb() : null;

    if (!database) {
      return res.json({
        cycles: [],
        stats: { total: 0, completed: 0, stopped_out: 0, failed: 0, timeout: 0, session_end: 0 },
        holdDurations: []
      });
    }

    // Query cycles
    const cycles = database.prepare(`
      SELECT
        cycle_number, instance_id, account_id, direction, seed,
        intended_hold_ms, actual_hold_ms, opened_at, closed_at,
        intended_qty, filled_qty, entry_order_id, exit_order_id,
        entry_decision_price_cents, entry_fill_price_cents,
        exit_decision_price_cents, exit_fill_price_cents,
        snapshot_age_ms, tripwires_armed, tripwires_disarmed,
        recon_open_result, recon_flat_result,
        expected_pnl_cents, recorded_pnl_cents, commission_cents,
        evaluations_count, signals_count, orders_count,
        checks_passed, checks_failed, outcome, failure_stage,
        entry_filled, stuck_in_phase, flip_leg, pending_qty_at_check,
        created_at
      FROM control_cycles
      ORDER BY cycle_number DESC
      LIMIT 500
    `).all();

    // Parse check counts
    const parsedCycles = cycles.map(c => {
      let passedCount = 0;
      let failedCount = 0;
      try {
        const passed = c.checks_passed ? JSON.parse(c.checks_passed) : [];
        const failed = c.checks_failed ? JSON.parse(c.checks_failed) : [];
        passedCount = passed.length;
        failedCount = failed.length;
      } catch (e) { /* invalid JSON */ }

      return {
        cycleNumber: c.cycle_number,
        instanceId: c.instance_id,
        accountId: c.account_id,
        direction: c.direction,
        seed: c.seed,
        intendedHoldMs: c.intended_hold_ms,
        actualHoldMs: c.actual_hold_ms,
        openedAt: c.opened_at,
        closedAt: c.closed_at,
        intendedQty: c.intended_qty,
        filledQty: c.filled_qty,
        entryOrderId: c.entry_order_id,
        exitOrderId: c.exit_order_id,
        entryDecisionPriceCents: c.entry_decision_price_cents,
        entryFillPriceCents: c.entry_fill_price_cents,
        exitDecisionPriceCents: c.exit_decision_price_cents,
        exitFillPriceCents: c.exit_fill_price_cents,
        snapshotAgeMs: c.snapshot_age_ms,
        tripwiresArmed: c.tripwires_armed,
        tripwiresDisarmed: c.tripwires_disarmed,
        reconOpenResult: c.recon_open_result,
        reconFlatResult: c.recon_flat_result,
        expectedPnlCents: c.expected_pnl_cents,
        recordedPnlCents: c.recorded_pnl_cents,
        commissionCents: c.commission_cents,
        evaluationsCount: c.evaluations_count,
        signalsCount: c.signals_count,
        ordersCount: c.orders_count,
        checksPassed: passedCount,
        checksFailed: failedCount,
        outcome: c.outcome,
        failureStage: c.failure_stage,
        entryFilled: c.entry_filled,
        stuckInPhase: c.stuck_in_phase,
        flipLeg: c.flip_leg,
        pendingQtyAtCheck: c.pending_qty_at_check,
        createdAt: c.created_at
      };
    });

    // Calculate stats
    const stats = {
      total: cycles.length,
      completed: cycles.filter(c => c.outcome === 'completed').length,
      stopped_out: cycles.filter(c => c.outcome === 'stopped_out').length,
      failed: cycles.filter(c => c.outcome === 'failed').length,
      timeout: cycles.filter(c => c.outcome === 'timeout').length,
      session_end: cycles.filter(c => c.outcome === 'session_end').length,
      entry_failed: cycles.filter(c => c.outcome === 'entry_failed').length,
      interrupted: cycles.filter(c => c.outcome === 'interrupted').length,
      in_progress: cycles.filter(c => c.outcome === 'in_progress').length
    };

    // Hold duration distribution
    const holdDurations = cycles
      .filter(c => c.actual_hold_ms)
      .map(c => c.actual_hold_ms);

    res.json({
      cycles: parsedCycles,
      stats,
      holdDurations
    });
  } catch (err) {
    console.error('Error fetching cycles:', err);
    res.status(500).json({ error: err.message });
  }
});

// =============================================================================
// 5.4 Pipeline Funnel Data
// =============================================================================

/**
 * GET /control-strategy/api/funnel
 * Returns pipeline stage counts for the funnel visualization
 */
router.get('/api/funnel', (req, res) => {
  try {
    const database = db ? db.getDb() : null;

    if (!database) {
      return res.json({
        evaluations: 0,
        context_built: 0,
        strategy_evaluated: 0,
        signal_produced: 0,
        passed_rules: 0,
        passed_risk_gate: 0,
        sized: 0,
        reserved: 0,
        intent_translated: 0,
        order_built: 0,
        bracket_validated: 0,
        journalled: 0,
        submitted: 0,
        acknowledged: 0,
        filled: 0,
        position_updated: 0,
        tripwires_armed: 0,
        exit_sequence: 0,
        tripwires_disarmed: 0,
        reconciled: 0
      });
    }

    // Get session start (last 8 hours)
    const sessionStart = Date.now() - (8 * 60 * 60 * 1000);

    // Count events by stage
    const stageCounts = database.prepare(`
      SELECT stage, COUNT(*) as count
      FROM control_cycle_events
      WHERE timestamp > ?
      GROUP BY stage
    `).all(sessionStart);

    // Build response object
    const stages = {
      evaluations: 0,
      context_built: 0,
      strategy_evaluated: 0,
      signal_produced: 0,
      passed_rules: 0,
      passed_risk_gate: 0,
      sized: 0,
      reserved: 0,
      intent_translated: 0,
      order_built: 0,
      bracket_validated: 0,
      journalled: 0,
      submitted: 0,
      acknowledged: 0,
      filled: 0,
      position_updated: 0,
      tripwires_armed: 0,
      exit_sequence: 0,
      tripwires_disarmed: 0,
      reconciled: 0
    };

    stageCounts.forEach(row => {
      if (stages.hasOwnProperty(row.stage)) {
        stages[row.stage] = row.count;
      }
    });

    // Calculate evaluations from cycles table
    const evalCount = database.prepare(`
      SELECT COALESCE(SUM(evaluations_count), 0) as total
      FROM control_cycles
      WHERE created_at > ?
    `).get(sessionStart);

    stages.evaluations = evalCount?.total || 0;

    // Calculate signal count
    const signalCount = database.prepare(`
      SELECT COALESCE(SUM(signals_count), 0) as total
      FROM control_cycles
      WHERE created_at > ?
    `).get(sessionStart);

    stages.signal_produced = signalCount?.total || 0;

    res.json(stages);
  } catch (err) {
    console.error('Error fetching funnel data:', err);
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /control-strategy/api/funnel/dropouts
 * Returns dropout details for a specific stage
 */
router.get('/api/funnel/dropouts', (req, res) => {
  try {
    const stage = req.query.stage;
    const database = db ? db.getDb() : null;

    if (!database || !stage) {
      return res.json({ dropouts: [] });
    }

    // Get session start (last 8 hours)
    const sessionStart = Date.now() - (8 * 60 * 60 * 1000);

    // Query dropouts for this stage
    // A dropout is when a cycle has an event at the previous stage but not at this stage
    const dropouts = database.prepare(`
      SELECT
        cce.cycle_number,
        cce.timestamp,
        cce.detail
      FROM control_cycle_events cce
      INNER JOIN control_cycles cc ON cce.cycle_number = cc.cycle_number
      WHERE cce.timestamp > ?
        AND cc.failure_stage = ?
      ORDER BY cce.timestamp DESC
      LIMIT 50
    `).all(sessionStart, stage);

    res.json({
      dropouts: dropouts.map(d => {
        let detail = '';
        let reason = '';
        try {
          if (d.detail) {
            const parsed = JSON.parse(d.detail);
            reason = parsed.reason || '';
            detail = parsed.detail || JSON.stringify(parsed);
          }
        } catch (e) {
          detail = d.detail || '';
        }
        return {
          cycleNumber: d.cycle_number,
          timestamp: d.timestamp,
          reason,
          detail
        };
      })
    });
  } catch (err) {
    console.error('Error fetching dropout details:', err);
    res.status(500).json({ error: err.message });
  }
});

// =============================================================================
// 5.5 Order Lifecycle Intervals
// =============================================================================

/**
 * GET /control-strategy/api/lifecycle
 * Returns order lifecycle intervals with p50/p99 aggregates
 */
router.get('/api/lifecycle', (req, res) => {
  try {
    const database = db ? db.getDb() : null;

    if (!database) {
      return res.json({
        samples: 0,
        intervals: {
          decisionSubmit: { p50: null, p99: null },
          submitAck: { p50: null, p99: null },
          ackFill: { p50: null, p99: null }
        },
        slippage: { avgCents: null, avgBps: null },
        totalLatency: { p50: null }
      });
    }

    // Query completed cycles with timing data
    const cycles = database.prepare(`
      SELECT
        entry_decision_at,
        entry_submit_at,
        entry_ack_at,
        entry_fill_at,
        entry_decision_price_cents,
        entry_fill_price_cents
      FROM control_cycles
      WHERE outcome = 'completed'
        AND entry_decision_at IS NOT NULL
        AND entry_submit_at IS NOT NULL
        AND entry_ack_at IS NOT NULL
        AND entry_fill_at IS NOT NULL
      ORDER BY cycle_number DESC
      LIMIT 1000
    `).all();

    if (cycles.length === 0) {
      return res.json({
        samples: 0,
        intervals: {
          decisionSubmit: { p50: null, p99: null },
          submitAck: { p50: null, p99: null },
          ackFill: { p50: null, p99: null }
        },
        slippage: { avgCents: null, avgBps: null },
        totalLatency: { p50: null }
      });
    }

    // Calculate intervals
    const decisionSubmit = cycles.map(c => c.entry_submit_at - c.entry_decision_at).sort((a, b) => a - b);
    const submitAck = cycles.map(c => c.entry_ack_at - c.entry_submit_at).sort((a, b) => a - b);
    const ackFill = cycles.map(c => c.entry_fill_at - c.entry_ack_at).sort((a, b) => a - b);
    const totalLatency = cycles.map(c => c.entry_fill_at - c.entry_decision_at).sort((a, b) => a - b);

    // Calculate slippage
    const slippages = cycles
      .filter(c => c.entry_decision_price_cents && c.entry_fill_price_cents)
      .map(c => ({
        cents: Math.abs(c.entry_fill_price_cents - c.entry_decision_price_cents),
        bps: Math.abs(c.entry_fill_price_cents - c.entry_decision_price_cents) / c.entry_decision_price_cents * 10000
      }));

    const avgSlippageCents = slippages.length > 0
      ? slippages.reduce((sum, s) => sum + s.cents, 0) / slippages.length
      : null;
    const avgSlippageBps = slippages.length > 0
      ? slippages.reduce((sum, s) => sum + s.bps, 0) / slippages.length
      : null;

    res.json({
      samples: cycles.length,
      intervals: {
        decisionSubmit: { p50: percentile(decisionSubmit, 50), p99: percentile(decisionSubmit, 99) },
        submitAck: { p50: percentile(submitAck, 50), p99: percentile(submitAck, 99) },
        ackFill: { p50: percentile(ackFill, 50), p99: percentile(ackFill, 99) }
      },
      slippage: {
        avgCents: avgSlippageCents ? avgSlippageCents.toFixed(1) : null,
        avgBps: avgSlippageBps ? avgSlippageBps.toFixed(2) : null
      },
      totalLatency: { p50: percentile(totalLatency, 50) }
    });
  } catch (err) {
    console.error('Error fetching lifecycle data:', err);
    res.status(500).json({ error: err.message });
  }
});

// =============================================================================
// 5.6 Snapshot Age
// =============================================================================

/**
 * GET /control-strategy/api/snapshot-age
 * Returns snapshot age statistics
 */
router.get('/api/snapshot-age', (req, res) => {
  try {
    const database = db ? db.getDb() : null;

    if (!database) {
      return res.json({
        samples: 0,
        distribution: { min: null, p50: null, p90: null, p99: null, max: null },
        overThreshold: { over1s: 0, over3s: 0 },
        recent: []
      });
    }

    // Query snapshot ages
    const cycles = database.prepare(`
      SELECT cycle_number, snapshot_age_ms
      FROM control_cycles
      WHERE snapshot_age_ms IS NOT NULL
      ORDER BY cycle_number DESC
      LIMIT 1000
    `).all();

    if (cycles.length === 0) {
      return res.json({
        samples: 0,
        distribution: { min: null, p50: null, p90: null, p99: null, max: null },
        overThreshold: { over1s: 0, over3s: 0 },
        recent: []
      });
    }

    const ages = cycles.map(c => c.snapshot_age_ms).sort((a, b) => a - b);

    res.json({
      samples: cycles.length,
      distribution: {
        min: ages[0],
        p50: percentile(ages, 50),
        p90: percentile(ages, 90),
        p99: percentile(ages, 99),
        max: ages[ages.length - 1]
      },
      overThreshold: {
        over1s: ages.filter(a => a > 1000).length,
        over3s: ages.filter(a => a > 3000).length
      },
      recent: cycles.slice(0, 50).map(c => ({
        cycle: c.cycle_number,
        age: c.snapshot_age_ms
      }))
    });
  } catch (err) {
    console.error('Error fetching snapshot age data:', err);
    res.status(500).json({ error: err.message });
  }
});

// =============================================================================
// 5.7 Tripwire Verification
// =============================================================================

/**
 * GET /control-strategy/api/tripwires
 * Returns current tripwire state and verification status
 */
router.get('/api/tripwires', (req, res) => {
  try {
    const database = db ? db.getDb() : null;

    // Get armed/disarmed counts from session
    let armedCount = 0;
    let disarmedCount = 0;

    if (database) {
      const sessionStart = Date.now() - (8 * 60 * 60 * 1000); // Last 8 hours

      const counts = database.prepare(`
        SELECT
          SUM(tripwires_armed) as armed,
          SUM(tripwires_disarmed) as disarmed
        FROM control_cycles
        WHERE created_at > ?
      `).get(sessionStart);

      armedCount = counts?.armed || 0;
      disarmedCount = counts?.disarmed || 0;
    }

    // Get current position and tripwires from tripwires module if available
    let currentTripwires = [];
    let midasPosition = null;
    let ibkrPosition = null;

    // Hookup H3.3: the armed tripwires come from the tripwire registry
    // (src/safety/tripwires never existed). ?instanceId= narrows the list.
    try {
      const registry = require('../src/tripwire/registry');
      currentTripwires = registry.getAllActive();
      if (req.query && req.query.instanceId) {
        currentTripwires = currentTripwires.filter(t => t.instanceId === req.query.instanceId);
      }
    } catch (e) {
      console.error('Error reading tripwire registry:', e.message);
    }

    res.json({
      tripwires: currentTripwires,
      midasPosition,
      ibkrPosition,
      sessionCounts: {
        armed: armedCount,
        disarmed: disarmedCount,
        leak: armedCount - disarmedCount
      },
      lastVerified: null // Will be set by frontend after reqAllOpenOrders
    });
  } catch (err) {
    console.error('Error fetching tripwire data:', err);
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /control-strategy/api/tripwires/verify
 * Triggers verification via reqAllOpenOrders
 */
router.post('/api/tripwires/verify', async (req, res) => {
  try {
    // This would trigger a reqAllOpenOrders call to IBKR
    // For now, return a placeholder response
    res.json({
      success: true,
      verified: [],
      missing: [],
      extra: [],
      timestamp: Date.now()
    });
  } catch (err) {
    console.error('Error verifying tripwires:', err);
    res.status(500).json({ error: err.message });
  }
});

// =============================================================================
// 5.8 P&L Delta
// =============================================================================

/**
 * GET /control-strategy/api/pnl-delta
 * Returns P&L verification data
 */
router.get('/api/pnl-delta', (req, res) => {
  try {
    const database = db ? db.getDb() : null;

    if (!database) {
      return res.json({
        verified: 0,
        totalExpected: 0,
        totalRecorded: 0,
        totalDelta: 0,
        commission: { expected: 0, actual: 0, delta: 0 },
        provisional: 0,
        final: 0,
        cycles: []
      });
    }

    // Query completed cycles with P&L data
    const cycles = database.prepare(`
      SELECT
        cycle_number,
        entry_fill_price_cents,
        exit_fill_price_cents,
        filled_qty,
        commission_cents,
        expected_pnl_cents,
        recorded_pnl_cents
      FROM control_cycles
      WHERE outcome = 'completed'
        AND expected_pnl_cents IS NOT NULL
        AND recorded_pnl_cents IS NOT NULL
      ORDER BY cycle_number DESC
      LIMIT 100
    `).all();

    // Calculate totals
    let totalExpected = 0;
    let totalRecorded = 0;
    let totalCommissionExpected = 0;
    let totalCommissionActual = 0;
    let provisional = 0;
    let final = 0;

    const recentCycles = cycles.slice(0, 20).map(c => {
      const expected = c.expected_pnl_cents || 0;
      const recorded = c.recorded_pnl_cents || 0;
      const delta = recorded - expected;

      totalExpected += expected;
      totalRecorded += recorded;
      totalCommissionActual += c.commission_cents || 0;

      // Calculate expected commission (simplified - $1 per trade)
      const expectedCommission = 100; // $1 in cents
      totalCommissionExpected += expectedCommission;

      // control_cycles has no commission_final column (the old query failed
      // on every call); a cycle's commission is final once it is recorded.
      if (c.commission_cents != null) {
        final++;
      } else {
        provisional++;
      }

      return {
        cycle: c.cycle_number,
        entry: centsToDollars(c.entry_fill_price_cents),
        exit: centsToDollars(c.exit_fill_price_cents),
        qty: c.filled_qty,
        commission: centsToDollars(c.commission_cents),
        expected: centsToDollars(expected),
        recorded: centsToDollars(recorded),
        delta: centsToDollars(delta),
        hasDelta: delta !== 0
      };
    });

    res.json({
      verified: cycles.length,
      totalExpected: centsToDollars(totalExpected),
      totalRecorded: centsToDollars(totalRecorded),
      totalDelta: centsToDollars(totalRecorded - totalExpected),
      hasDelta: totalRecorded !== totalExpected,
      commission: {
        expected: centsToDollars(totalCommissionExpected),
        actual: centsToDollars(totalCommissionActual),
        delta: centsToDollars(totalCommissionActual - totalCommissionExpected)
      },
      provisional,
      final,
      cycles: recentCycles
    });
  } catch (err) {
    console.error('Error fetching P&L delta data:', err);
    res.status(500).json({ error: err.message });
  }
});

// =============================================================================
// 5.9 Cycle Drill-Down
// =============================================================================

/**
 * GET /control-strategy/api/cycle/:cycleNumber
 * Returns detailed data for a single cycle
 */
router.get('/api/cycle/:cycleNumber', (req, res) => {
  try {
    const cycleNumber = parseInt(req.params.cycleNumber, 10);
    const database = db ? db.getDb() : null;

    if (!database) {
      return res.status(404).json({ error: 'Database not available' });
    }

    // Get cycle data
    const cycle = database.prepare(`
      SELECT * FROM control_cycles WHERE cycle_number = ?
    `).get(cycleNumber);

    if (!cycle) {
      return res.status(404).json({ error: 'Cycle not found' });
    }

    // Get cycle events
    const events = database.prepare(`
      SELECT * FROM control_cycle_events
      WHERE cycle_number = ?
      ORDER BY timestamp ASC
    `).all(cycleNumber);

    // Parse checks
    let checksPassed = [];
    let checksFailed = [];
    try {
      checksPassed = cycle.checks_passed ? JSON.parse(cycle.checks_passed) : [];
      checksFailed = cycle.checks_failed ? JSON.parse(cycle.checks_failed) : [];
    } catch (e) {
      // Invalid JSON
    }

    res.json({
      cycle: {
        number: cycle.cycle_number,
        instanceId: cycle.instance_id,
        direction: cycle.direction,
        outcome: cycle.outcome,
        seed: cycle.seed,
        intendedHoldMs: cycle.intended_hold_ms,
        actualHoldMs: cycle.actual_hold_ms,
        openedAt: cycle.opened_at,
        closedAt: cycle.closed_at,
        intendedQty: cycle.intended_qty,
        filledQty: cycle.filled_qty,
        snapshotAgeMs: cycle.snapshot_age_ms,
        tripwiresArmed: cycle.tripwires_armed,
        tripwiresDisarmed: cycle.tripwires_disarmed,
        failureStage: cycle.failure_stage,
        flipLeg: cycle.flip_leg
      },
      checks: {
        passed: checksPassed,
        failed: checksFailed,
        total: checksPassed.length + checksFailed.length
      },
      timeline: events.map(e => ({
        stage: e.stage,
        timestamp: e.timestamp,
        durationUs: e.duration_us,
        detail: e.detail
      })),
      // These would be populated from other tables
      decisions: [],
      ibkrMessages: [],
      orders: [],
      reconciliation: {
        open: cycle.recon_open_result,
        flat: cycle.recon_flat_result
      }
    });
  } catch (err) {
    console.error('Error fetching cycle details:', err);
    res.status(500).json({ error: err.message });
  }
});

// =============================================================================
// H6.3 Attribution check (logging/attribution, logging/query)
// =============================================================================

/**
 * GET /control-strategy/api/attribution?instanceId=&since=
 * Harness attribution summary, decision outcome counts, and the per-cycle
 * cross-check of control_cycles (cycle verifier) against attribution.
 * 503 when hookup.h6 is off.
 */
router.get('/api/attribution', (req, res) => {
  try {
    const hookup = require('../src/core/hookup');
    if (!hookup.isEnabled('h6')) return res.status(503).json({ error: 'hookup.h6 is off' });
    const attribution = require('../src/logging/attribution');
    const query = require('../src/logging/query');
    const harnessCli = require('../src/control/harness-cli');

    const instanceId = harnessCli.resolveInstanceId(req.query.instanceId || undefined);
    const since = parseInt(req.query.since, 10) || 0;
    res.json({
      instanceId,
      attribution: attribution.getForInstance(instanceId),
      outcomes: query.getOutcomeBreakdown({ instanceId, since: since || undefined }),
      cycleCheck: attribution.reconcileControlCycles(instanceId, { since })
    });
  } catch (err) {
    console.error('Error fetching attribution check:', err);
    res.status(500).json({ error: err.message });
  }
});

// =============================================================================
// SSE Endpoint for Live Updates
// =============================================================================

/**
 * GET /control-strategy/api/sse
 * Server-sent events for real-time panel updates
 */
router.get('/api/sse', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  // Send initial connection message
  res.write('event: connected\ndata: {"status":"connected"}\n\n');

  // Heartbeat every 30 seconds
  const heartbeat = setInterval(() => {
    res.write('event: heartbeat\ndata: {"time":' + Date.now() + '}\n\n');
  }, 30000);

  req.on('close', () => {
    clearInterval(heartbeat);
  });
});

module.exports = router;
