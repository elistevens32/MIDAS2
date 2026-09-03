'use strict';

/**
 * Session Handlers - Phase 1 TIER 1 + TIER 2
 *
 * Handlers for session lifecycle: open, close, warnings, and pre-open checks.
 *
 * Standing Constraints:
 * - #7: All times UTC via clock.js
 * - #11: Events table is append-only
 */

const clock = require('../../core/clock');
const db = require('../../core/db');
const eventLog = require('../../core/event-log');

/**
 * Session Open - start bar subscriptions per account.
 *
 * Called at market open (09:30 ET / 14:30 UTC during EST).
 * This handler signals that trading sessions should begin.
 *
 * IMPORTANT: This does NOT enable trading (MIDAS_NO_TRADE remains active).
 * It only starts bar subscriptions for observation.
 */
async function sessionOpen(context) {
  const { timestamp } = context;

  console.log('[SESSION] Market open - starting bar subscriptions');

  // Log the session open event
  eventLog.logEvent('session_open', 'scheduler', {
    timestamp,
    action: 'bar_subscriptions_starting'
  });

  // Update system state
  db.run(`
    INSERT OR REPLACE INTO system_state (key, value, updated_at)
    VALUES (?, ?, ?)
  `, [
    'session_status',
    JSON.stringify({ status: 'open', openedAt: timestamp }),
    timestamp
  ]);

  // Future: iterate accounts and start session runners
  // const accounts = db.query('SELECT id FROM accounts WHERE enabled = 1');
  // for (const account of accounts) {
  //   await sessionRunnerRegistry.start(account.id);
  // }
}

/**
 * Session Close - stop bar subscriptions, trigger reconciliation.
 *
 * Called at market close (16:00 ET / 21:00 UTC during EST).
 * This handler signals that trading sessions should end.
 */
async function sessionClose(context) {
  const { timestamp } = context;

  console.log('[SESSION] Market close - stopping bar subscriptions');

  // Log the session close event
  eventLog.logEvent('session_close', 'scheduler', {
    timestamp,
    action: 'bar_subscriptions_stopping'
  });

  // Update system state
  db.run(`
    INSERT OR REPLACE INTO system_state (key, value, updated_at)
    VALUES (?, ?, ?)
  `, [
    'session_status',
    JSON.stringify({ status: 'closed', closedAt: timestamp }),
    timestamp
  ]);

  // Future: iterate accounts and stop session runners
  // const accounts = db.query('SELECT id FROM accounts WHERE enabled = 1');
  // for (const account of accounts) {
  //   await sessionRunnerRegistry.stop(account.id);
  // }

  // Future: trigger end-of-day reconciliation
  // await reconciliation.runEndOfDay();
}

/**
 * Preopen Check - pre-market readiness confirmation.
 *
 * Called 15-30 minutes before market open.
 * Verifies that all systems are ready for trading.
 */
async function preopenCheck(context) {
  const { timestamp } = context;

  const checks = {
    timestamp,
    connectionReady: false,
    dataFeedReady: false,
    accountsLoaded: false,
    strategiesEnabled: false
  };

  // Check connection status
  const connState = db.queryOne(
    'SELECT value FROM system_state WHERE key = ?',
    ['connection_status']
  );
  if (connState) {
    try {
      const parsed = JSON.parse(connState.value);
      checks.connectionReady = parsed.status === 'connected' || parsed.status === 'ready';
    } catch (e) {
      // Leave as false
    }
  }

  // Check if any accounts are enabled
  const accounts = db.query('SELECT COUNT(*) as count FROM accounts WHERE enabled = 1');
  checks.accountsLoaded = accounts[0]?.count > 0;

  // Check if any strategies are enabled (for observation, not trading)
  const strategies = db.query('SELECT COUNT(*) as count FROM strategy_instances WHERE enabled = 1');
  checks.strategiesEnabled = strategies[0]?.count > 0;

  // Determine overall readiness
  const ready = checks.connectionReady && checks.accountsLoaded;

  console.log(`[PREOPEN] Readiness check: ${ready ? 'READY' : 'NOT READY'}`);
  console.log(`[PREOPEN] Connection: ${checks.connectionReady}, Accounts: ${checks.accountsLoaded}`);

  // Log the check
  eventLog.logEvent('preopen_check', 'scheduler', {
    ...checks,
    ready
  });

  // Update system state
  db.run(`
    INSERT OR REPLACE INTO system_state (key, value, updated_at)
    VALUES (?, ?, ?)
  `, [
    'preopen_check',
    JSON.stringify({ ...checks, ready }),
    timestamp
  ]);

  if (!ready) {
    console.warn('[PREOPEN] System is NOT ready for market open');
    // Future: raise mode cause or send alert
  }
}

/**
 * Session Close Warning - 30 minute warning before market close.
 *
 * Called at close-30m. Allows strategies to prepare for close.
 * TIER 2 handler.
 */
async function sessionCloseWarning(context) {
  const { timestamp } = context;

  console.log('[SESSION] Market close in 30 minutes');

  eventLog.logEvent('session_close_warning', 'scheduler', {
    timestamp,
    minutesToClose: 30
  });

  // Update system state
  db.run(`
    INSERT OR REPLACE INTO system_state (key, value, updated_at)
    VALUES (?, ?, ?)
  `, [
    'session_close_warning',
    JSON.stringify({ warned: true, warnedAt: timestamp }),
    timestamp
  ]);

  // Future: notify session runners to begin wind-down
  // Future: stop new entries, allow only exits
}

module.exports = {
  sessionOpen,
  sessionClose,
  sessionCloseWarning,
  preopenCheck
};
