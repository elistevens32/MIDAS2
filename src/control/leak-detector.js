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
let statements = null;

/**
 * Initialize prepared statements
 */
function initStatements() {
  if (statements) return;

  const database = db.getDb();

  statements = {
    getReservationCount: database.prepare(`
      SELECT COUNT(*) as count FROM exposure_reservations
      WHERE released_at IS NULL
    `),

    getTripwireCount: database.prepare(`
      SELECT COUNT(*) as count FROM tripwires
      WHERE disarmed_at IS NULL
    `),

    getSessionStats: database.prepare(`
      SELECT
        SUM(tripwires_armed) as total_armed,
        SUM(tripwires_disarmed) as total_disarmed,
        COUNT(*) as cycle_count
      FROM control_cycles
      WHERE created_at >= ?
    `)
  };
}

/**
 * Start leak detection for a session
 */
function startSession() {
  sessionCounters = {
    reservationsCreated: 0,
    reservationsReleased: 0,
    tripwiresArmed: 0,
    tripwiresDisarmed: 0,
    sessionStart: Date.now()
  };

  // Start periodic check
  if (checkInterval) {
    clearInterval(checkInterval);
  }
  checkInterval = setInterval(checkForLeaks, THRESHOLDS.checkIntervalMs);

  console.log('[LeakDetector] Session started');
}

/**
 * Stop leak detection
 */
function stopSession() {
  if (checkInterval) {
    clearInterval(checkInterval);
    checkInterval = null;
  }

  // Final check
  const leaks = checkForLeaks();

  console.log('[LeakDetector] Session stopped', {
    ...sessionCounters,
    leaks
  });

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
 * Check for leaks and alert if found
 * Returns { reservationLeak, tripwireLeak }
 */
function checkForLeaks() {
  initStatements();

  const leaks = {
    reservationLeak: 0,
    tripwireLeak: 0,
    timestamp: Date.now()
  };

  // Check unreleased reservations from counter
  const reservationDelta = sessionCounters.reservationsCreated -
    sessionCounters.reservationsReleased;
  if (reservationDelta > 0) {
    leaks.reservationLeak = reservationDelta;
  }

  // Also check database directly
  try {
    const dbReservations = statements.getReservationCount.get();
    if (dbReservations.count > leaks.reservationLeak) {
      leaks.reservationLeak = dbReservations.count;
    }
  } catch {
    // Table may not exist
  }

  // Check unarmed tripwires from counter
  const tripwireDelta = sessionCounters.tripwiresArmed -
    sessionCounters.tripwiresDisarmed;
  if (tripwireDelta > 0) {
    leaks.tripwireLeak = tripwireDelta;
  }

  // Also check database directly
  try {
    const dbTripwires = statements.getTripwireCount.get();
    if (dbTripwires.count > leaks.tripwireLeak) {
      leaks.tripwireLeak = dbTripwires.count;
    }
  } catch {
    // Table may not exist
  }

  // Alert if thresholds exceeded
  if (leaks.reservationLeak >= THRESHOLDS.reservationLeakThreshold) {
    alertReservationLeak(leaks.reservationLeak);
  }

  if (leaks.tripwireLeak >= THRESHOLDS.tripwireLeakThreshold) {
    alertTripwireLeak(leaks.tripwireLeak);
  }

  return leaks;
}

/**
 * Get current leak status
 */
function getStatus() {
  const leaks = checkForLeaks();

  return {
    ...sessionCounters,
    ...leaks,
    sessionDurationMs: sessionCounters.sessionStart
      ? Date.now() - sessionCounters.sessionStart
      : 0
  };
}

/**
 * Get aggregate stats from database
 */
function getAggregateStats() {
  initStatements();

  if (!sessionCounters.sessionStart) {
    return null;
  }

  try {
    const stats = statements.getSessionStats.get(sessionCounters.sessionStart);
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
  getStatus,
  getAggregateStats,
  reset,
  THRESHOLDS
};
