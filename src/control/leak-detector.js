'use strict';

/**
 * Leak Detector — Control Strategy Verification
 *
 * Tracks reservations created vs released, tripwires armed vs disarmed.
 * A leak fails no individual cycle — it accumulates until trading is
 * blocked or stale orders sit at the broker.
 *
 * These are the two most valuable aggregate checks:
 * - Reservation leak: exposure ledger fills up, eventually blocking trades
 * - Tripwire leak: stale stop/target orders at IBKR, wrong position gets stopped
 *
 * Runs across the session, not per-cycle.
 */

const db = require('../core/db');
const clock = require('../core/clock');
const telegram = require('../notifications/telegram');

/**
 * Session-level counters
 */
let sessionCounters = {
  reservationsCreated: 0,
  reservationsReleased: 0,
  tripwiresArmed: 0,
  tripwiresDisarmed: 0,
  sessionStart: null
};

// What the session covers: one harness instance (and run) from sessionStart.
// No instanceId = every instance (the original behaviour).
let sessionScope = { instanceId: null, runId: null };

/**
 * Alert thresholds
 */
const THRESHOLDS = {
  // Alert if more than N reservations are unreleased
  reservationLeakThreshold: 5,
  // Alert if more than N tripwires are unarmed
  tripwireLeakThreshold: 2,
  // How often to check (ms)
  checkIntervalMs: 60000
};

let checkInterval = null;

const WORKING_STATUSES = ['pending', 'submitted', 'presubmitted', 'chasing', 'unknown'];

/**
 * Leaks visible in the database for a scope.
 *
 * - reservations: exposure_reservations never released
 * - tripwires: tripwires neither fired nor disarmed
 * - protective orders (final check only): stop/target orders still working
 *   for the instance, from any run. During a run a working stop is normal (a
 *   position is open); at the end of a run one left working is a stale order
 *   at the broker.
 *
 * @param {Object} scope - { instanceId?, since?, final? }
 * @returns {{ reservations: number, tripwires: number, protectiveOrders: number|null, protectiveOrderIds: string[] }}
 */
function checkScope({ instanceId = null, since = 0, final = false } = {}) {
  const out = { reservations: 0, tripwires: 0, protectiveOrders: final ? 0 : null, protectiveOrderIds: [] };
  const inst = instanceId ? ' AND instance_id = ?' : '';
  const args = (extra) => (instanceId ? [since || 0, instanceId, ...extra] : [since || 0, ...extra]);

  try {
    out.reservations = db.queryOne(`
      SELECT COUNT(*) AS count FROM exposure_reservations
      WHERE released_at IS NULL AND created_at >= ?${inst}
    `, args([])).count;
  } catch {
    // Table may not exist
  }

  try {
    out.tripwires = db.queryOne(`
      SELECT COUNT(*) AS count FROM tripwires
      WHERE disarmed_at IS NULL AND fired_at IS NULL AND armed_at >= ?${inst}
    `, args([])).count;
  } catch {
    // Table may not exist
  }

  if (final) {
    // Not limited by `since`: a stop/target still working when the run ends
    // is a stale order at the broker whichever run placed it.
    try {
      const rows = db.query(`
        SELECT client_order_id FROM orders
        WHERE is_protective = 1
          AND status IN (${WORKING_STATUSES.map(() => '?').join(',')})${inst}
      `, instanceId ? [...WORKING_STATUSES, instanceId] : WORKING_STATUSES);
      out.protectiveOrders = rows.length;
      out.protectiveOrderIds = rows.map(r => r.client_order_id);
    } catch {
      // Table may not exist
    }
  }

  return out;
}

/**
 * Start leak detection for a session
 */
function startSession(options = {}) {
  sessionCounters = {
    reservationsCreated: 0,
    reservationsReleased: 0,
    tripwiresArmed: 0,
    tripwiresDisarmed: 0,
    sessionStart: options.since || clock.now()
  };
  sessionScope = { instanceId: options.instanceId || null, runId: options.runId || null };

  // Start periodic check
  if (checkInterval) {
    clearInterval(checkInterval);
  }
  checkInterval = setInterval(() => checkForLeaks(), THRESHOLDS.checkIntervalMs);
  if (checkInterval.unref) checkInterval.unref();

  console.log('[LeakDetector] Session started', sessionScope);
}

/**
 * Is a session running (optionally: for this instance)?
 */
function isActive(instanceId) {
  if (!sessionCounters.sessionStart || !checkInterval) return false;
  return !instanceId || sessionScope.instanceId === instanceId;
}

function getScope() {
  return { ...sessionScope, since: sessionCounters.sessionStart };
}

/**
 * Stop leak detection
 */
function stopSession() {
  if (checkInterval) {
    clearInterval(checkInterval);
    checkInterval = null;
  }

  // Final check (includes protective orders left working)
  const leaks = checkForLeaks({ final: true });
  leaks.scope = getScope();

  console.log('[LeakDetector] Session stopped', {
    ...sessionCounters,
    leaks
  });

  sessionCounters.sessionStart = null;
  return leaks;
}

/**
 * Record a reservation created
 */
function recordReservationCreated() {
  sessionCounters.reservationsCreated++;
}

/**
 * Record a reservation released
 */
function recordReservationReleased() {
  sessionCounters.reservationsReleased++;
}

/**
 * Record tripwires armed (usually 2: stop + target)
 */
function recordTripwiresArmed(count = 2) {
  sessionCounters.tripwiresArmed += count;
}

/**
 * Record tripwires disarmed
 */
function recordTripwiresDisarmed(count = 2) {
  sessionCounters.tripwiresDisarmed += count;
}

/**
 * Check for leaks and alert if found.
 * Session counters (record* calls) and the database are both checked; the
 * larger count wins. Database checks cover the session's scope.
 *
 * @param {Object} [options] - { final }: also count protective orders still working
 * @returns {{ reservationLeak, tripwireLeak, protectiveOrderLeak, protectiveOrderIds, timestamp }}
 */
function checkForLeaks(options = {}) {
  const final = !!options.final;
  const leaks = {
    reservationLeak: 0,
    tripwireLeak: 0,
    protectiveOrderLeak: final ? 0 : null,
    protectiveOrderIds: [],
    timestamp: clock.now()
  };

  const reservationDelta = sessionCounters.reservationsCreated - sessionCounters.reservationsReleased;
  if (reservationDelta > 0) leaks.reservationLeak = reservationDelta;

  const tripwireDelta = sessionCounters.tripwiresArmed - sessionCounters.tripwiresDisarmed;
  if (tripwireDelta > 0) leaks.tripwireLeak = tripwireDelta;

  const dbLeaks = checkScope({
    instanceId: sessionScope.instanceId,
    since: sessionCounters.sessionStart || 0,
    final
  });
  leaks.reservationLeak = Math.max(leaks.reservationLeak, dbLeaks.reservations);
  leaks.tripwireLeak = Math.max(leaks.tripwireLeak, dbLeaks.tripwires);
  if (final) {
    leaks.protectiveOrderLeak = dbLeaks.protectiveOrders;
    leaks.protectiveOrderIds = dbLeaks.protectiveOrderIds;
  }

  // Alert if thresholds exceeded
  if (leaks.reservationLeak >= THRESHOLDS.reservationLeakThreshold) {
    alertReservationLeak(leaks.reservationLeak);
  }

  if (leaks.tripwireLeak >= THRESHOLDS.tripwireLeakThreshold) {
    alertTripwireLeak(leaks.tripwireLeak);
  }

  if (final && leaks.protectiveOrderLeak > 0) {
    console.error('[LeakDetector] Protective orders still working at end of session:', leaks.protectiveOrderIds);
  }

  return leaks;
}

/**
 * Total leaks in a result (0 = clean).
 */
function totalLeaks(leaks) {
  return (leaks.reservationLeak || 0) + (leaks.tripwireLeak || 0) + (leaks.protectiveOrderLeak || 0);
}

/**
 * Get current leak status
 */
function getStatus() {
  const leaks = checkForLeaks();

  return {
    ...sessionCounters,
    ...leaks,
    scope: getScope(),
    active: isActive(),
    sessionDurationMs: sessionCounters.sessionStart
      ? clock.now() - sessionCounters.sessionStart
      : 0
  };
}

/**
 * Get aggregate stats from database
 */
function getAggregateStats() {
  if (!sessionCounters.sessionStart) {
    return null;
  }

  try {
    const inst = sessionScope.instanceId ? ' AND instance_id = ?' : '';
    const stats = db.queryOne(`
      SELECT
        SUM(tripwires_armed) as total_armed,
        SUM(tripwires_disarmed) as total_disarmed,
        COUNT(*) as cycle_count
      FROM control_cycles
      WHERE created_at >= ?${inst}
    `, sessionScope.instanceId ? [sessionCounters.sessionStart, sessionScope.instanceId] : [sessionCounters.sessionStart]);
    return {
      totalArmed: stats.total_armed || 0,
      totalDisarmed: stats.total_disarmed || 0,
      cycleCount: stats.cycle_count || 0,
      leakFromDb: (stats.total_armed || 0) - (stats.total_disarmed || 0)
    };
  } catch {
    return null;
  }
}

/**
 * Alert on reservation leak
 */
function alertReservationLeak(count) {
  const message = [
    'RESERVATION LEAK DETECTED',
    `Unreleased reservations: ${count}`,
    `Session created: ${sessionCounters.reservationsCreated}`,
    `Session released: ${sessionCounters.reservationsReleased}`,
    'This will eventually block trading'
  ].join('\n');

  telegram.send(message, { priority: 'high' }).catch(err => {
    console.error('Failed to send reservation leak alert:', err.message);
  });

  console.error('[LeakDetector] Reservation leak:', count);
}

/**
 * Alert on tripwire leak
 */
function alertTripwireLeak(count) {
  const message = [
    'TRIPWIRE LEAK DETECTED',
    `Unarmed tripwires: ${count}`,
    `Session armed: ${sessionCounters.tripwiresArmed}`,
    `Session disarmed: ${sessionCounters.tripwiresDisarmed}`,
    'Stale orders may exist at broker'
  ].join('\n');

  telegram.send(message, { priority: 'high' }).catch(err => {
    console.error('Failed to send tripwire leak alert:', err.message);
  });

  console.error('[LeakDetector] Tripwire leak:', count);
}

/**
 * Reset counters (for testing)
 */
function reset() {
  sessionCounters = {
    reservationsCreated: 0,
    reservationsReleased: 0,
    tripwiresArmed: 0,
    tripwiresDisarmed: 0,
    sessionStart: null
  };
  sessionScope = { instanceId: null, runId: null };

  if (checkInterval) {
    clearInterval(checkInterval);
    checkInterval = null;
  }
}

module.exports = {
  startSession,
  stopSession,
  recordReservationCreated,
  recordReservationReleased,
  recordTripwiresArmed,
  recordTripwiresDisarmed,
  checkForLeaks,
  checkScope,
  totalLeaks,
  isActive,
  getScope,
  getStatus,
  getAggregateStats,
  reset,
  THRESHOLDS
};
