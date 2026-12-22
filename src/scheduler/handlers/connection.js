'use strict';

/**
 * Connection Handlers - Phase 1 TIER 1 + TIER 2
 *
 * Handlers for connection health, heartbeat, Gateway lifecycle, and credentials.
 *
 * Standing Constraints:
 * - #7: All times UTC via clock.js
 * - #11: Events table is append-only
 */

const clock = require('../../core/clock');
const eventLog = require('../../core/event-log');
const systemKv = require('../../core/system-kv');

/** True when the system_state 'connection_status' record says connected/ready. */
function isConnectionStatusUp() {
  const state = systemKv.get('connection_status');
  return !!state && (state.status === 'connected' || state.status === 'ready');
}

/**
 * Heartbeat - proves scheduler is firing.
 *
 * Simplest possible handler. If this runs, the tick loop works.
 */
async function heartbeat(context) {
  const { timestamp } = context;

  // Log to events table (append-only per Standing Constraint #11)
  eventLog.logEvent('heartbeat', 'scheduler', {
    timestamp,
    tickNumber: context.tickNumber
  });

  console.log(`[HEARTBEAT] tick=${context.tickNumber} at ${new Date(timestamp).toISOString()}`);
}

/**
 * Connection Health - check broker connection state.
 *
 * Reads current connection status and logs if unhealthy.
 * Does NOT attempt reconnection (that's ConnectionSupervisor's job).
 */
async function connectionHealth(context) {
  const { timestamp } = context;

  // Connection status record (system_state 'connection_status').
  const state = systemKv.get('connection_status');
  let status = 'unknown';
  if (state !== null) {
    status = (state && typeof state === 'object') ? (state.status || 'unknown') : 'parse_error';
  }

  // Log health check
  eventLog.logEvent('connection_health_check', 'scheduler', {
    timestamp,
    status,
    healthy: status === 'connected' || status === 'ready'
  });

  if (status !== 'connected' && status !== 'ready' && status !== 'unknown') {
    console.warn(`[CONNECTION_HEALTH] Unhealthy: ${status}`);
  }
}

// connection_status is written by every connection supervisor on each state
// change (src/broker/connection-status.js, H4.10); isConnectionStatusUp() reads it.
const CHECK_SPAN_MS = 5 * 60 * 1000; // these tasks run every 5 minutes

/**
 * Gateway Restart Pending - the daily restart starts within 5 minutes.
 *
 * H4.6: IBC restarts Gateway at AutoRestartTime in LOCAL time (23:45 on this
 * Mac), so the task runs every 5 minutes and asks broker/restart-window
 * whether a window starts before the next run (the old fixed 23:40 UTC cron
 * was 7 hours off and ignored daylight saving time).
 */
async function gatewayRestartPending(context) {
  const { timestamp } = context;
  const restartWindow = require('../../broker/restart-window');
  if (restartWindow.getWindowStatus(timestamp).inWindow) return;
  const ahead = restartWindow.getWindowStatus(timestamp + CHECK_SPAN_MS);
  if (!ahead.inWindow || ahead.type !== restartWindow.WINDOW_TYPE.DAILY) return;

  console.log(`[GATEWAY] Daily restart at ${new Date(ahead.windowStart).toLocaleTimeString()} (window until ${new Date(ahead.windowEnd).toLocaleTimeString()})`);
  eventLog.logEvent('gateway_restart_pending', 'scheduler', {
    timestamp,
    windowStart: ahead.windowStart,
    windowEnd: ahead.windowEnd
  });
}

/**
 * Gateway Restart Verify - a restart window ended within the last 5 minutes.
 *
 * Records whether Gateway came back. The alert for a Gateway that did not
 * return is sent by the alert policy (src/notifications/alert-policy.js),
 * which watches the connection continuously; this task does not send a
 * second one.
 */
async function gatewayRestartVerify(context) {
  const { timestamp } = context;
  const restartWindow = require('../../broker/restart-window');
  const before = restartWindow.getWindowStatus(timestamp - CHECK_SPAN_MS);
  if (!before.inWindow || before.windowEnd > timestamp) return;

  const connected = isConnectionStatusUp();
  if (!connected) {
    console.error(`[GATEWAY] Did not return from the ${before.type} restart`);
    eventLog.logEvent('gateway_restart_failed', 'scheduler', { timestamp, windowType: before.type, connected: false });
  } else {
    console.log(`[GATEWAY] Returned from the ${before.type} restart`);
    eventLog.logEvent('gateway_restart_verified', 'scheduler', { timestamp, windowType: before.type, connected: true });
  }
}

/**
 * Cold Restart Pending - the Sunday cold restart (2FA on the phone) starts
 * within 30 minutes. Runs every 5 minutes; sends one heads-up alert.
 */
async function coldRestartPending(context) {
  const { timestamp } = context;
  const restartWindow = require('../../broker/restart-window');
  const in30 = restartWindow.getWindowStatus(timestamp + 30 * 60 * 1000);
  const in25 = restartWindow.getWindowStatus(timestamp + 25 * 60 * 1000);
  // Fire once: the window starts between 25 and 30 minutes from now.
  if (!in30.inWindow || in30.type !== restartWindow.WINDOW_TYPE.COLD) return;
  if (in25.inWindow && in25.type === restartWindow.WINDOW_TYPE.COLD) return;

  const at = new Date(in30.windowStart).toLocaleTimeString();
  console.warn(`[GATEWAY] Sunday cold restart at ${at} - 2FA REQUIRED`);
  const notifications = require('../../notifications');
  const sent = notifications.alert('gateway.cold_restart_pending',
    `Gateway weekly cold restart at ${at}: approve the IBKR 2FA push on your phone.`, 'warning');

  eventLog.logEvent('cold_restart_pending', 'scheduler', {
    timestamp,
    windowStart: in30.windowStart,
    message: 'Sunday cold restart requires 2FA on phone',
    alertSent: sent.queued === true
  });

  systemKv.set('pending_cold_restart', { pending: true, alertedAt: timestamp, windowStart: in30.windowStart }, timestamp);
}

/**
 * Credential Window Start - weekly credential maintenance window begins.
 *
 * Called Sunday 6:00 AM UTC. IBKR requires weekly restart.
 * TIER 2 handler.
 */
async function credentialWindow(context) {
  const { timestamp } = context;

  console.log('[CREDENTIAL] Weekly maintenance window started');

  eventLog.logEvent('credential_window_start', 'scheduler', {
    timestamp,
    windowEnd: timestamp + (2 * 60 * 60 * 1000)  // 2 hour window
  });

  // Update system state
  systemKv.set('credential_window', {
      active: true,
      startedAt: timestamp,
      expectedEnd: timestamp + (2 * 60 * 60 * 1000)
    }, timestamp);

  // Future: raise informational mode cause
  // tradingModes.raiseCause({
  //   causeKey: 'credential:maintenance_window',
  //   mode: 'halt',
  //   sourceModule: 'scheduler',
  //   detail: 'Weekly credential maintenance window'
  // });
}

/**
 * Credential Window End - verify connection restored after maintenance.
 *
 * Called Sunday 8:00 AM UTC. Verifies Gateway reconnected after restart.
 * TIER 2 handler.
 *
 * catch_up_policy: reduce_only - missing this is a safety concern.
 */
async function credentialWindowEnd(context) {
  const { timestamp } = context;

  console.log('[CREDENTIAL] Maintenance window ending - verifying connection');

  // Query connection status
  const connected = isConnectionStatusUp();

  // Clear window state
  systemKv.set('credential_window', { active: false, endedAt: timestamp, connected }, timestamp);

  if (!connected) {
    console.error('[CREDENTIAL] Gateway NOT connected after maintenance window!');

    eventLog.logEvent('credential_window_failed', 'scheduler', {
      timestamp,
      connected: false,
      action: 'escalation_required'
    });

    // Future: raise halt mode cause
    // Future: send urgent alert
  } else {
    console.log('[CREDENTIAL] Gateway connected - maintenance window successful');

    eventLog.logEvent('credential_window_end', 'scheduler', {
      timestamp,
      connected: true
    });
  }
}

/**
 * Reset daily connection counters (disconnectsToday, error 326 count) on
 * every ConnectionSupervisor. Runs at session open minus 60 minutes
 * (config/scheduled-tasks.yaml, Hookup Plan H0.4).
 */
async function resetDailyCounters(context = {}) {
  const adapterRegistry = require('../../broker/adapter-registry');
  const supervisors = adapterRegistry.getAllSupervisors();
  const accounts = [];
  for (const [accountId, supervisor] of supervisors) {
    try {
      supervisor.resetDailyCounters();
      accounts.push(accountId);
    } catch (err) {
      console.error(`[CONNECTION] resetDailyCounters failed for ${accountId}: ${err.message}`);
    }
  }
  eventLog.logEvent('connection_daily_counters_reset', 'scheduler', {
    timestamp: context.timestamp,
    accounts: accounts.length
  });
  return { reset: accounts.length };
}

module.exports = {
  resetDailyCounters,
  heartbeat,
  connectionHealth,
  gatewayRestartPending,
  gatewayRestartVerify,
  coldRestartPending,
  credentialWindow,
  credentialWindowEnd
};
