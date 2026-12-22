'use strict';

/**
 * Wind-down wiring (Hookup Plan V2, H1.4).
 *
 * safety/wind-down holds the state (raises wind_down_active: mode wind_down,
 * no new entries, exits allowed). This file drives it:
 *
 *   wind_down_start (task, close-15m): initiate with a grace period that ends
 *     at close-3m, when end_of_day_flatten runs.
 *   Control Center "Wind down" button: initiate (default 30 min grace).
 *   wind_down_tick (task, every minute): complete once nothing is open or
 *     working; when the grace period has expired, force-flatten through the
 *     end-of-day flatten (one flatten code path), record it, complete if flat.
 *   end_of_day_flatten: completes an active wind-down once it leaves the
 *     accounts flat.
 *
 * If flattening fails, the wind-down stays active (entries stay blocked) and
 * end_of_day_flatten raises kill_switch_failed as before.
 *
 * Switch: hookup.h1_wind_down.
 */

const db = require('../core/db');
const hookup = require('../core/hookup');
const windDown = require('./wind-down');

const END_OF_DAY_GRACE_MS = 12 * 60 * 1000; // close-15m -> close-3m

function enabled() {
  return hookup.isEnabled('h1') && hookup.isEnabled('h1_wind_down');
}

function openWork() {
  const positions = db.queryOne(
    'SELECT COUNT(*) AS n FROM positions WHERE closed_at IS NULL AND quantity != 0'
  ).n;
  const working = db.queryOne(
    "SELECT COUNT(*) AS n FROM orders WHERE status IN ('pending', 'submitted', 'presubmitted', 'chasing', 'unknown')"
  ).n;
  return { positions, working };
}

/**
 * Start a wind-down. Already active: returns the existing state.
 */
function start({ initiatedBy, gracePeriodMs = windDown.DEFAULT_GRACE_PERIOD_MS }) {
  if (!enabled()) return { success: false, reason: 'hookup.h1_wind_down is off' };
  const r = windDown.initiate({ initiatedBy, gracePeriodMs });
  if (r.success) {
    const w = openWork();
    console.warn(`[WIND-DOWN] Started by ${initiatedBy}: no new entries; ${w.positions} position(s), ` +
      `${w.working} working order(s); force flatten in ${Math.round(gracePeriodMs / 60000)} min`);
  }
  return r;
}

/**
 * End-of-day wind-down (task wind_down_start).
 */
function startEndOfDay() {
  return start({ initiatedBy: 'scheduler:end_of_day', gracePeriodMs: END_OF_DAY_GRACE_MS });
}

function completeIfFlat(completedBy) {
  if (!windDown.isActive()) return { completed: false, reason: 'not_active' };
  const w = openWork();
  if (w.positions > 0 || w.working > 0) return { completed: false, ...w };
  windDown.complete({ completedBy });
  console.log(`[WIND-DOWN] Complete (${completedBy}): flat, no working orders`);
  return { completed: true };
}

/**
 * Task wind_down_tick.
 * @param {Object} [deps] - { flatten: async () => results } (tests)
 */
async function tick({ flatten } = {}) {
  if (!enabled()) return { skipped: true };
  if (!windDown.isActive()) return { active: false };

  const done = completeIfFlat('scheduler:wind_down_tick');
  if (done.completed) return { active: false, completed: true };

  if (!windDown.isGracePeriodExpired()) {
    return { active: true, remainingMs: windDown.getTimeRemaining(), ...openWork() };
  }

  const before = openWork();
  windDown.recordForceFlattened({ count: before.positions });
  const doFlatten = flatten || (() => require('../scheduler/handlers/session').endOfDayFlatten({ timestamp: Date.now(), source: 'wind_down' }));
  const results = await doFlatten();
  // endOfDayFlatten completes the wind-down itself when it leaves us flat
  if (windDown.isActive()) completeIfFlat('scheduler:wind_down_force_flatten');
  const active = windDown.isActive();
  return { active, forceFlattened: true, results, completed: !active };
}

module.exports = { start, startEndOfDay, tick, completeIfFlat, enabled, openWork, END_OF_DAY_GRACE_MS };
