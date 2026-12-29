'use strict';

/**
 * Session Handlers - Phase 1 TIER 1 + TIER 2 + Phase 3/4/4.5 Wiring
 *
 * Handlers for session lifecycle: open, close, warnings, and pre-open checks.
 *
 * Standing Constraints:
 * - #7: All times UTC via clock.js
 * - #11: Events table is append-only
 *
 * Phase 3 Addition:
 * - sessionOpen subscribes to watchlist symbols (historical backfill)
 * - Uses subscription-manager for bar data management
 *
 * Phase 4 Addition:
 * - sessionOpen starts session runners (real-time 5-second bars)
 * - Uses session-runner-registry for per-account runner management
 *
 * Phase 4.5 Addition:
 * - ALL SEVEN pipeline stages wired with REAL implementations
 * - MIDAS_NO_TRADE blocks at adapter boundary (no actual submission)
 * - Real order manager journals and generates client order IDs
 * - Safety: MIDAS_NO_TRADE rejects, journal cleanup, no orphaned reservations
 */

const clock = require('../../core/clock');
const db = require('../../core/db');
const eventLog = require('../../core/event-log');
const bell = require('../bell');
const resourceRegistry = require('../../core/resource-registry');
const systemKv = require('../../core/system-kv');
const subscriptionManager = require('../../data/subscription-manager');
const barStore = require('../../data/bar-store');
const { lookbackBars } = require('../../assay/strategy-context');
const { wireMarketDataHandlers, isWired } = require('../../startup/wire-event-handlers');
const sessionRunnerRegistry = require('../../trading/session-runner-registry');
const pipelineFactory = require('../../startup/pipeline-factory');
const orderManager = require('../../orders/order-manager');
const orderGateway = require('../../broker/order-gateway');
const accountSummary = require('../../broker/account-summary');

// Track which accounts have been initialized for subscriptions
const initializedAccounts = new Set();

// Accounts whose bar feed starts when IBKR connects
const awaitingConnection = new Set();

// While the market is open, runners that failed or went quiet are started again
const RETRY_INTERVAL_MS = 3 * 60 * 1000;
let retryTimer = null;

// Track if session runners have been created
let sessionRunnersCreated = false;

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
  systemKv.set('session_status', { status: 'open', openedAt: timestamp }, timestamp);

  // Get enabled accounts
  const accounts = db.query('SELECT id FROM accounts WHERE enabled = 1 AND id != ?', ['MIGRATION_PLACEHOLDER']);

  // Keep every enabled strategy's look-back in memory
  barStore.init({ maxLookbackBars: longestLookback() });

  let totalSubscriptions = 0;

  for (const account of accounts) {
    const accountId = account.id;

    try {
      // Initialize subscription infrastructure for this account if not already done
      await initializeAccountSubscriptions(accountId);

      totalSubscriptions += subscribeWatchlist(accountId);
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

  console.log(`[SESSION] Subscriptions complete - ${totalSubscriptions} new subscriptions across ${accounts.length} accounts`);

  // ═══════════════════════════════════════════════════════════════════════════
  // Phase 4.5: Start session runners with REAL pipeline
  // ALL SEVEN STAGES wired with real implementations.
  // MIDAS_NO_TRADE blocks at adapter boundary - no actual orders submitted.
  // ═══════════════════════════════════════════════════════════════════════════

  try {
    // Create session runners if not already created
    if (!sessionRunnersCreated) {
      // One pipeline per enabled instance (Hookup H7.1). A runner evaluates
      // only the instances of its own account, each on its own symbols.
      const pipelinesByAccount = new Map();
      for (const account of accounts) {
        const pipelines = Array.from(pipelineFactory.createPipelinesForAccount(account.id).values());
        pipelinesByAccount.set(account.id, pipelines);
        warnUnwatchedSymbols(account.id, pipelines);
      }
      if (!Array.from(pipelinesByAccount.values()).some(list => list.length > 0)) {
        console.warn('[SESSION] No enabled instances - runners will observe bars only');
      }

      sessionRunnerRegistry.createSessionRunners(accounts, {
        pipelinesByAccount,   // REAL pipelines with all 7 stages, only on their own account
        orderManager          // REAL order manager (orders blocked unless paper + MIDAS_NO_TRADE=false)
      });
      sessionRunnersCreated = true;
    }

    // Order path and equity feed per account (idempotent)
    for (const account of accounts) {
      prepareTradingForAccount(account.id);
    }

    // Start all session runners
    const adapterRegistry = require('../../broker/adapter-registry');
    await sessionRunnerRegistry.handleSessionOpen(
      (accountId) => adapterRegistry.getAdapter(accountId)
    );

    const runnerStatus = sessionRunnerRegistry.getStatus();
    console.log(`[SESSION] Session runners started: ${runnerStatus.runnerCount} runners`);

    eventLog.logEvent('session_runners_started', 'scheduler', {
      timestamp,
      runnerCount: runnerStatus.runnerCount,
      deferredCount: runnerStatus.deferredCount
    });

  } catch (err) {
    console.error(`[SESSION] Error starting session runners: ${err.message}`);
    eventLog.logEvent('session_runners_error', 'scheduler', {
      timestamp,
      error: err.message
    });
  }

  if (!retryTimer) {
    retryTimer = resourceRegistry.registerInterval('session-retry', () => {
      retrySession().catch(err => console.error(`[SESSION] Retry failed: ${err.message}`));
    }, RETRY_INTERVAL_MS);
  }

  console.log(`[SESSION] Market open complete`);
}

/**
 * Every few minutes from the open to the close: start failed or quiet runners
 * again, so live data that arrives late or a Gateway reconnect does not cost
 * the rest of the day. The 1-minute feed of those accounts is checked too.
 */
async function retrySession() {
  const now = clock.now();
  if (!MARKET_HOURS_PHASES.includes(bell.getPhase('SPY', now).phase)) return [];

  const adapterRegistry = require('../../broker/adapter-registry');
  const tried = await sessionRunnerRegistry.retryRunners((accountId) => adapterRegistry.getAdapter(accountId));
  for (const { accountId } of tried) subscribeWatchlist(accountId);
  if (tried.length > 0) eventLog.logEvent('session_runners_retried', 'scheduler', { timestamp: now, tried });
  return tried;
}

/**
 * Start (or restart) the 1-minute bar feed for an account's watchlist. When
 * IBKR is not connected yet, do it again as soon as it is.
 *
 * @returns {number} new subscriptions
 */
function subscribeWatchlist(accountId) {
  const watchlist = db.query('SELECT symbol, con_id FROM watchlist WHERE account_id = ? AND enabled = 1', [accountId]);
  if (watchlist.length === 0) {
    console.log(`[SESSION] No watchlist entries for account ${accountId}`);
    return 0;
  }

  let added = 0;
  for (const entry of watchlist) {
    try {
      const result = subscriptionManager.subscribe({
        symbol: entry.symbol,
        conId: entry.con_id,
        instanceId: `session:${accountId}`,
        lookbackDays: 5
      });
      console.log(`[SESSION] ${result.isNew ? 'Subscribed' : 'Already subscribed'} to ${entry.symbol} (reqId=${result.requestId}, ${result.state})`);
      if (result.isNew) added++;
    } catch (err) {
      console.error(`[SESSION] Failed to subscribe to ${entry.symbol}: ${err.message}`);
    }
  }

  if (!awaitingConnection.has(accountId)) {
    try {
      const adapter = require('../../broker/adapter-registry').getAdapter(accountId);
      if (adapter.supervisor && !adapter.isConnected()) {
        awaitingConnection.add(accountId);
        adapter.supervisor.once('ready', () => {
          awaitingConnection.delete(accountId);
          subscribeWatchlist(accountId);
        });
      }
    } catch (err) {
      console.warn(`[SESSION] ${accountId}: no adapter to wait for (${err.message})`);
    }
  }
  return added;
}

/** The longest params.lookbackBars of the enabled instances (default 500). */
function longestLookback() {
  return db.query('SELECT params FROM strategy_instances WHERE enabled = 1').reduce((max, row) => {
    try { return Math.max(max, lookbackBars(JSON.parse(row.params || '{}'))); } catch (err) { return max; }
  }, lookbackBars());
}

/**
 * An instance only gets bars for symbols on its account's watchlist. Say so
 * at the open, or a strategy would sit there silently and never trade.
 */
function warnUnwatchedSymbols(accountId, pipelines) {
  const watched = new Set(sessionRunnerRegistry.getWatchlist(accountId).map(w => w.symbol));
  for (const p of pipelines) {
    const missing = p.symbols.filter(sym => !watched.has(sym));
    if (p.symbols.length > 0 && missing.length === 0) continue;
    console.warn(`[SESSION] ${p.instanceId} gets no bars for: ${missing.join(', ') || 'anything (it lists no symbols)'}`);
    eventLog.logEvent('instance_symbols_not_watched', 'scheduler', { accountId, instanceId: p.instanceId, missing });
  }
}

/**
 * Make an account ready to trade: order gateway (adapter boundary), order
 * event wiring, and the account summary feed that supplies equity for sizing.
 * Safe to call repeatedly.
 *
 * @param {string} accountId
 */
function prepareTradingForAccount(accountId) {
  const adapterRegistry = require('../../broker/adapter-registry');
  const getApi = () => {
    try { return adapterRegistry.getAdapter(accountId).getApi(); } catch (err) { return null; }
  };
  try {
    const gw = orderGateway.getGateway(accountId, { getApi });
    gw.refresh(); // ask IBKR again for nextValidId and managed accounts
    orderManager.wireAccount(accountId);
    accountSummary.start(accountId, getApi);
    const readiness = gw.readiness();
    eventLog.logEvent('order_path_readiness', 'scheduler', { accountId, ...readiness });
    console.log(`[SESSION] Order path for ${require('../../broker/paper-guard').maskAccountId(accountId)}: ${readiness.ready ? 'READY' : 'NOT READY - ' + readiness.reason}`);
  } catch (err) {
    console.error(`[SESSION] Failed to prepare trading for ${accountId}: ${err.message}`);
  }
}

/**
 * End-of-day flatten (close-3m): cancel every working order and close every
 * MIDAS position on each enabled account, through the normal order path.
 *
 * Strategies are expected to be flat already (the Control harness force-closes
 * 5 minutes before the bell); this is the safety net. It never reports success
 * it did not see: an incomplete flatten raises kill_switch_failed (tier 3,
 * account scope -> wind_down) and logs what is left.
 */
async function endOfDayFlatten(context = {}) {
  const { timestamp } = context;
  const accounts = db.query('SELECT id FROM accounts WHERE enabled = 1 AND id != ?', ['MIGRATION_PLACEHOLDER']);
  const results = [];

  for (const { id: accountId } of accounts) {
    const open = require('../../positions/tracker').getAllPositions({ accountId });
    const working = orderManager.getWorkingOrders({ accountId });
    if (open.length === 0 && working.length === 0) {
      results.push({ accountId, success: true, nothingToDo: true });
      continue;
    }

    const result = await orderManager.flattenAccount(accountId, { reason: 'end_of_day' });
    results.push(result);

    if (!result.success) {
      console.error(`[SESSION] END-OF-DAY FLATTEN INCOMPLETE for ${accountId}: ${result.error}`);
      try {
        require('../../triage/enforcer').raiseModeCause('kill_switch_failed', {
          resource: accountId,
          detail: `End-of-day flatten incomplete: ${result.error}`
        });
      } catch (err) {
        console.error(`[SESSION] Could not raise kill_switch_failed: ${err.message}`);
      }
    }
  }

  eventLog.logEvent('end_of_day_flatten', 'scheduler', { timestamp, results });

  // An active wind-down (H1.4) ends once the accounts are flat.
  try {
    require('../../safety/wind-down-wiring').completeIfFlat('scheduler:end_of_day_flatten');
  } catch (err) {
    console.error(`[SESSION] Could not complete wind-down: ${err.message}`);
  }
  return results;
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

  // Subscription-manager talks to IBKR through this account's adapter. The API
  // object is looked up on every call: a reconnect replaces it. (This used to
  // run only when no adapter existed yet; startup always creates one first, so
  // the 1-minute bar feed never started.)
  const adapterRegistry = require('../../broker/adapter-registry');
  const requireApi = () => {
    const api = adapterRegistry.getAdapter(accountId).getApi();
    if (!api) throw new Error(`No IBKR API for ${accountId}`);
    return api;
  };
  subscriptionManager.init({
    requestHistoricalData: (p) => requireApi().reqHistoricalData(
      p.reqId, p.contract, p.endDateTime, p.durationStr, p.barSizeSetting,
      p.whatToShow, p.useRTH, p.formatDate, p.keepUpToDate
    ),
    cancelHistoricalData: (reqId) => requireApi().cancelHistoricalData(reqId)
  });

  initializedAccounts.add(accountId);
}

/**
 * Session Close - stop bar subscriptions, trigger reconciliation.
 *
 * Called at market close (16:00 ET / 21:00 UTC during EST).
 * This handler signals that trading sessions should end.
 *
 * Phase 4: Stops session runners for real-time bars.
 */
async function sessionClose(context) {
  const { timestamp } = context;

  console.log('[SESSION] Market close - stopping bar subscriptions');
  if (retryTimer) resourceRegistry.clearInterval(retryTimer);
  retryTimer = null;

  // Log the session close event
  eventLog.logEvent('session_close', 'scheduler', {
    timestamp,
    action: 'bar_subscriptions_stopping'
  });

  // Update system state
  systemKv.set('session_status', { status: 'closed', closedAt: timestamp }, timestamp);

  // ═══════════════════════════════════════════════════════════════════════════
  // Phase 4: Stop session runners
  // ═══════════════════════════════════════════════════════════════════════════

  try {
    const adapterRegistry = require('../../broker/adapter-registry');
    sessionRunnerRegistry.handleSessionClose(
      (accountId) => {
        try {
          return adapterRegistry.getAdapter(accountId);
        } catch (err) {
          return { getApi: () => null };
        }
      }
    );

    const runnerStatus = sessionRunnerRegistry.getStatus();
    console.log(`[SESSION] Session runners stopped`);

    eventLog.logEvent('session_runners_stopped', 'scheduler', {
      timestamp,
      runnerCount: runnerStatus.runnerCount
    });

  } catch (err) {
    console.error(`[SESSION] Error stopping session runners: ${err.message}`);
  }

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

  // H5.2: repair missing bars before the open. Not awaited (IBKR pacing can
  // take minutes); affected symbols are blocked (market_data_gap) at once.
  require('../../data/data-quality').repairGapsBeforeOpen(context)
    .catch(err => console.error(`[SESSION] Pre-open gap repair failed: ${err.message}`));

  const checks = {
    timestamp,
    connectionReady: false,
    dataFeedReady: false,
    accountsLoaded: false,
    strategiesEnabled: false
  };

  // Check connection status
  const connState = systemKv.get('connection_status');
  checks.connectionReady = !!connState && (connState.status === 'connected' || connState.status === 'ready');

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
  systemKv.set('preopen_check', { ...checks, ready }, timestamp);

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
  systemKv.set('session_close_warning', { warned: true, warnedAt: timestamp }, timestamp);

  // Future: notify session runners to begin wind-down
  // Future: stop new entries, allow only exits
}

const BELL_PHASES = bell.PHASES;

// Phases during which the session is open (from Bell).
const MARKET_HOURS_PHASES = [
  BELL_PHASES.OPENING_DRIVE,
  BELL_PHASES.MIDDAY,
  BELL_PHASES.POWER_HOUR,
  BELL_PHASES.CLOSE
];

/**
 * Minutes from `timestamp` to the session close, or null if unknown.
 * Accepts Bell's session ({ open, close }) or an explicit minutesToClose.
 */
function minutesToCloseOf(session, timestamp) {
  if (!session) return null;
  if (typeof session.minutesToClose === 'number') return session.minutesToClose;
  if (typeof session.close === 'number' && typeof timestamp === 'number') {
    return Math.floor((session.close - timestamp) / 60000);
  }
  return null;
}

/**
 * Handle missed transition recovery.
 *
 * Called on startup when phase:initial fires with missedTransition=true.
 * If we missed the session open transition and are now in market hours,
 * we need to start subscriptions and session runners.
 *
 * REQUIREMENTS:
 * - Idempotent: Running twice has no side effects (check if already started)
 * - Per-account scope: One account failing doesn't block others
 * - Late-session boundary: Don't start if < 30 min to close (no new cycles)
 *
 * @param {Object} context - Phase initial context
 * @param {boolean} context.missedTransition - Whether a transition was missed
 * @param {string} context.phase - Current phase
 * @param {Object} context.session - Session info with minutesToClose
 * @param {number} context.timestamp - Current timestamp
 */
async function handleMissedTransition(context) {
  const { missedTransition, phase, session, timestamp } = context;

  // Only act if we missed a transition
  if (!missedTransition) {
    console.log('[SESSION] No missed transition - no recovery needed');
    return;
  }

  // Only recover during market hours: Bell's in-session phases
  // (src/scheduler/bell.js PHASES). Until 2026-12-22 this listed
  // 'regularHours'/'closing', which Bell never emits, so a restart after
  // openingDrive never caught up (Hookup Plan H0.3).
  if (!MARKET_HOURS_PHASES.includes(phase)) {
    console.log(`[SESSION] Missed transition, but phase ${phase} is not market hours - no recovery`);
    return;
  }

  // Late-session boundary: Don't start new cycles if < 30 min to close.
  // Bell's session carries open/close times, not minutesToClose: derive it.
  const LATE_SESSION_THRESHOLD_MIN = 30;
  const minutesToClose = minutesToCloseOf(session, timestamp);
  if (minutesToClose !== null && minutesToClose < LATE_SESSION_THRESHOLD_MIN) {
    console.warn(`[SESSION] Missed transition but only ${minutesToClose} min to close - skipping recovery`);
    eventLog.logEvent('missed_transition_skipped', 'scheduler', {
      phase,
      reason: 'late_session',
      minutesToClose
    });
    return;
  }

  console.log('[SESSION] Missed transition recovery: Starting session open sequence');
  eventLog.logEvent('missed_transition_recovery', 'scheduler', {
    phase,
    minutesToClose,
    timestamp
  });

  // Call session open with idempotency (it checks initializedAccounts).
  // Through module.exports so tests can observe the call.
  await module.exports.sessionOpen({ timestamp });
}

module.exports = {
  sessionOpen,
  retrySession,
  endOfDayFlatten,
  prepareTradingForAccount,
  sessionClose,
  sessionCloseWarning,
  preopenCheck,
  handleMissedTransition,
  MARKET_HOURS_PHASES,
  minutesToCloseOf
};
