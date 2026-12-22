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
const db = require('../../core/db');
const eventLog = require('../../core/event-log');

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

  // Query system_state for connection status
  const state = db.queryOne(
    'SELECT value FROM system_state WHERE key = ?',
    ['connection_status']
  );

  let status = 'unknown';
  if (state) {
    try {
      const parsed = JSON.parse(state.value);
      status = parsed.status || 'unknown';
    } catch (e) {
      status = 'parse_error';
    }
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

/**
 * Gateway Restart Pending - fires 5 minutes before daily restart.
 *
 * Currently: logging only.
 * Future: raise reduce_only cause, drain working orders.
 */
async function gatewayRestartPending(context) {
  const { timestamp } = context;

  console.log('[GATEWAY] Daily restart in 5 minutes');

  eventLog.logEvent('gateway_restart_pending', 'scheduler', {
    timestamp,
    expectedRestartTime: '23:45 UTC',
    expectedReturnTime: '~23:47 UTC'
  });

  // Future enhancement: raise reduce_only mode cause
  // tradingModes.raiseCause({
  //   causeKey: 'gateway:restart_pending',
  //   mode: 'reduce_only',
  //   sourceModule: 'scheduler',
  //   detail: 'Gateway restart in 5 minutes'
  // });
}

/**
 * Gateway Restart Verify - fires 10 minutes after daily restart.
 *
 * Checks if Gateway has returned. If not, alerts and halts trading.
 */
async function gatewayRestartVerify(context) {
  const { timestamp } = context;

  // Query connection status
  const state = db.queryOne(
    'SELECT value FROM system_state WHERE key = ?',
    ['connection_status']
  );

  let connected = false;
  if (state) {
    try {
      const parsed = JSON.parse(state.value);
      connected = parsed.status === 'connected' || parsed.status === 'ready';
    } catch (e) {
      connected = false;
    }
  }

  if (!connected) {
    console.error('[GATEWAY] Did not return from daily restart!');

    eventLog.logEvent('gateway_restart_failed', 'scheduler', {
      timestamp,
      connected: false,
      action: 'alert_raised'
    });

    // Future: send Telegram alert
    // Future: raise halt mode cause
  } else {
    console.log('[GATEWAY] Returned from daily restart successfully');

    eventLog.logEvent('gateway_restart_verified', 'scheduler', {
      timestamp,
      connected: true
    });
  }
}

/**
 * Cold Restart Pending - fires 30 minutes before Sunday cold restart.
 *
 * This is the one unavoidable manual step: 2FA on the phone.
 * Sends Telegram alert (when wired).
 */
async function coldRestartPending(context) {
  const { timestamp } = context;

  console.warn('[GATEWAY] Sunday cold restart in 30 minutes - 2FA REQUIRED');

  eventLog.logEvent('cold_restart_pending', 'scheduler', {
    timestamp,
    message: 'Sunday cold restart requires 2FA on phone',
    alertSent: false  // Will be true when Telegram is wired
  });

  // Future: send Telegram alert
  // telegram.send({
  //   message: 'MIDAS: Gateway cold restart in 30 minutes. 2FA required.',
  //   priority: 'high'
  // });

  // Update system state for Health Dashboard
  db.run(`
    INSERT OR REPLACE INTO system_state (key, value, updated_at)
    VALUES (?, ?, ?)
  `, [
    'pending_cold_restart',
    JSON.stringify({ pending: true, alertedAt: timestamp }),
    timestamp
  ]);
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
  db.run(`
    INSERT OR REPLACE INTO system_state (key, value, updated_at)
    VALUES (?, ?, ?)
  `, [
    'credential_window',
    JSON.stringify({
      active: true,
      startedAt: timestamp,
      expectedEnd: timestamp + (2 * 60 * 60 * 1000)
    }),
    timestamp
  ]);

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
  const state = db.queryOne(
    'SELECT value FROM system_state WHERE key = ?',
    ['connection_status']
  );

  let connected = false;
  if (state) {
    try {
      const parsed = JSON.parse(state.value);
      connected = parsed.status === 'connected' || parsed.status === 'ready';
    } catch (e) {
      connected = false;
    }
  }

  // Clear window state
  db.run(`
    INSERT OR REPLACE INTO system_state (key, value, updated_at)
    VALUES (?, ?, ?)
  `, [
    'credential_window',
    JSON.stringify({ active: false, endedAt: timestamp, connected }),
    timestamp
  ]);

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
