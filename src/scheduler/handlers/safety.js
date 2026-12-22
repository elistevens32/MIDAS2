'use strict';

/**
 * Safety task handlers (Hookup Plan V2, H1): watchdog and wind-down.
 */

const WATCHDOG_REPEAT_MS = 30000;
let secondPass = null;

/**
 * watchdog_check: every minute, plus a second pass 30 s later, so the
 * watchdog runs every 30 s on a minute-resolution scheduler.
 */
async function watchdogCheck(context = {}) {
  const watchdogWiring = require('../../safety/watchdog-wiring');
  const result = await watchdogWiring.runOnce();
  if (!result.skipped && context.repeat !== false) {
    if (secondPass) clearTimeout(secondPass);
    secondPass = setTimeout(() => {
      secondPass = null;
      if (require('../../safety/shutdown').isShuttingDown()) return;
      watchdogWiring.runOnce().catch(err => console.error(`[WATCHDOG] second pass failed: ${err.message}`));
    }, WATCHDOG_REPEAT_MS);
    // Never keeps the process alive (shutdown, tests)
    if (secondPass.unref) secondPass.unref();
  }
  if (result.causesRaised && result.causesRaised.length > 0) {
    console.warn(`[WATCHDOG] ${result.causesRaised.map(c => c.detail).join('; ')}`);
  }
  return result;
}

/**
 * wind_down_start (close-15m): no new entries; force flatten at close-3m.
 */
async function windDownStart() {
  return require('../../safety/wind-down-wiring').startEndOfDay();
}

/**
 * wind_down_tick (every minute): complete when flat, force flatten when the
 * grace period has expired.
 */
async function windDownTick() {
  return require('../../safety/wind-down-wiring').tick();
}

module.exports = { watchdogCheck, windDownStart, windDownTick };
