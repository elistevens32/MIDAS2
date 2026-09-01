'use strict';

/**
 * Control Strategy Diagnostic Page Routes - Phase 5.5-5.9
 *
 * API endpoints for:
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

    try {
      const tripwires = require('../src/safety/tripwires');
      currentTripwires = tripwires.getArmedTripwires ? tripwires.getArmedTripwires() : [];
    } catch (e) {
      // Tripwires module not available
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
        recorded_pnl_cents,
        commission_final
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

      if (c.commission_final) {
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
