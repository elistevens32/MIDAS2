'use strict';

/**
 * Session Handlers - Phase 1 TIER 1 + TIER 2 + Phase 3 Subscription Wiring
 *
 * Handlers for session lifecycle: open, close, warnings, and pre-open checks.
 *
 * Standing Constraints:
 * - #7: All times UTC via clock.js
 * - #11: Events table is append-only
 *
 * Phase 3 Addition:
 * - sessionOpen now subscribes to watchlist symbols
 * - Uses subscription-manager for bar data management
 * - MIDAS_NO_TRADE remains active (observation only)
 */

const clock = require('../../core/clock');
const db = require('../../core/db');
const eventLog = require('../../core/event-log');
const subscriptionManager = require('../../data/subscription-manager');
const { wireMarketDataHandlers, isWired } = require('../../startup/wire-event-handlers');

// Track which accounts have been initialized for subscriptions
const initializedAccounts = new Set();

/**
 * Session Open - start bar subscriptions per account.
 *
 * Called at market open (09:30 ET / 14:30 UTC during EST).
 * This handler signals that trading sessions should begin.
 *
 * IMPORTANT: This does NOT enable trading (MIDAS_NO_TRADE remains active).
 * It only starts bar subscriptions for observation.
 *
 * Phase 3 Addition:
 * - Subscribes to watchlist symbols for each enabled account
 * - Uses subscription-manager for bar data management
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

  // Get enabled accounts
  const accounts = db.query('SELECT id FROM accounts WHERE enabled = 1 AND id != ?', ['MIGRATION_PLACEHOLDER']);

  let totalSubscriptions = 0;

  for (const account of accounts) {
    const accountId = account.id;

    try {
      // Initialize subscription infrastructure for this account if not already done
      await initializeAccountSubscriptions(accountId);

      // Get watchlist for this account
      const watchlist = db.query(`
        SELECT symbol, con_id FROM watchlist
        WHERE account_id = ? AND enabled = 1
      `, [accountId]);

      if (watchlist.length === 0) {
        console.log(`[SESSION] No watchlist entries for account ${accountId}`);
        continue;
      }

      // Subscribe to each symbol
      for (const entry of watchlist) {
        try {
          const result = subscriptionManager.subscribe({
            symbol: entry.symbol,
            conId: entry.con_id,
            instanceId: `session:${accountId}`,
            lookbackDays: 5
          });

          if (result.isNew) {
            console.log(`[SESSION] Subscribed to ${entry.symbol} (reqId=${result.requestId})`);
            totalSubscriptions++;
          } else {
            console.log(`[SESSION] Already subscribed to ${entry.symbol}`);
          }
        } catch (err) {
          console.error(`[SESSION] Failed to subscribe to ${entry.symbol}: ${err.message}`);
        }
      }
    } catch (err) {
      console.error(`[SESSION] Failed to initialize subscriptions for ${accountId}: ${err.message}`);
    }
  }

  // Log subscription summary
  eventLog.logEvent('subscriptions_started', 'scheduler', {
    timestamp,
    totalSubscriptions,
    accountCount: accounts.length
  });

  console.log(`[SESSION] Market open complete - ${totalSubscriptions} new subscriptions across ${accounts.length} accounts`);
}

/**
 * Initialize subscription infrastructure for an account.
 *
 * This sets up:
 * - Market data event handlers (dispatcher -> subscription-manager)
 * - Subscription-manager API callbacks (if adapter available)
 *
 * @param {string} accountId - Account ID
 */
async function initializeAccountSubscriptions(accountId) {
  if (initializedAccounts.has(accountId)) {
    return;
  }

  // Wire market data handlers (dispatcher -> subscription-manager)
  if (!isWired(accountId)) {
    wireMarketDataHandlers(accountId);
  }

  // Try to initialize subscription-manager with API callbacks
  // This requires an active IBKR connection via adapter-registry
  try {
    const adapterRegistry = require('../../broker/adapter-registry');

    // Check if adapter registry is initialized
    if (!adapterRegistry.hasAdapter(accountId)) {
      // Try to get/create the adapter
      const adapter = adapterRegistry.getAdapter(accountId);
      const api = adapter.getApi();

      if (api) {
        // Initialize subscription-manager with IBKR API callbacks
        subscriptionManager.init({
          requestHistoricalData: (params) => {
            api.reqHistoricalData(
              params.reqId,
              params.contract,
              params.endDateTime,
              params.durationStr,
              params.barSizeSetting,
              params.whatToShow,
              params.useRTH,
              params.formatDate,
              params.keepUpToDate
            );
          },
          cancelHistoricalData: (reqId) => {
            api.cancelHistoricalData(reqId);
          }
        });

        console.log(`[SESSION] Subscription-manager initialized with API for ${accountId}`);
      } else {
        console.warn(`[SESSION] No API available for ${accountId} - subscriptions will be queued`);
      }
    }
  } catch (err) {
    // Adapter may not be available yet (e.g., connection not established)
    console.warn(`[SESSION] Could not initialize API callbacks for ${accountId}: ${err.message}`);
  }

  initializedAccounts.add(accountId);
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
