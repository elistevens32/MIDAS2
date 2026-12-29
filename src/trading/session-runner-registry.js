'use strict';

/**
 * Session Runner Registry - Phase 4
 *
 * One SessionRunner per enabled account.
 *
 * Phase 4: Bars WITHOUT pipeline (pipeline: null is safe)
 * Phase 4.5: Full pipeline with MIDAS_NO_TRADE guard
 *
 * Key responsibilities:
 * - Create and manage SessionRunner instances per account
 * - Handle session_open (start runners)
 * - Handle session_close (stop runners)
 * - Deferred start when connection not ready at market open
 * - Start again, during the session, a runner that failed or went quiet
 */

const clock = require('../core/clock');
const db = require('../core/db');
const { SessionRunner, SessionState } = require('./session-runner');
const { MarketDataGate } = require('./market-data-gate');
const { SnapshotQuoteManager } = require('./snapshot-quote');

// Triage enforcer for mode cause management
let enforcer = null;
try {
  enforcer = require('../triage/enforcer');
} catch (err) {
  // Enforcer may not be available in tests
}

// Session runners keyed by account ID
const sessionRunners = new Map();

// Track deferred starts per account
const deferredStarts = new Map();

// Configuration
const DEFERRED_TIMEOUT_MS = 2 * 60 * 60 * 1000; // 2 hours

// A running runner with no 5-second bar for this long is started again
const STALLED_MS = 2 * 60 * 1000;

/**
 * Get watchlist for an account from database.
 *
 * @param {string} accountId - Account ID
 * @returns {Array} Watchlist entries with symbol and conId
 */
function getWatchlist(accountId) {
  try {
    const watchlist = db.query(`
      SELECT symbol, con_id as conId
      FROM watchlist
      WHERE account_id = ? AND enabled = 1
    `, [accountId]);

    return watchlist;
  } catch (err) {
    console.warn(`[SessionRunnerRegistry] Error fetching watchlist for ${accountId}:`, err.message);
    return [];
  }
}

/**
 * Create session runners for all enabled accounts.
 *
 * Phase 4: pipeline: null (bars only, no evaluation)
 * Phase 4.5: Will wire full pipeline
 *
 * @param {Array} accounts - List of enabled accounts
 * @param {Object} options - Configuration options
 * @param {Object} options.pipeline - Pipeline instance (null for Phase 4)
 * @param {Map} options.pipelinesByAccount - accountId -> pipelines of that account's instances
 * @param {Object} options.orderManager - Order manager instance (null for Phase 4)
 */
function createSessionRunners(accounts, options = {}) {
  const { pipeline = null, orderManager = null, pipelinesByAccount = null } = options;

  for (const account of accounts) {
    const accountId = account.id;

    // Skip placeholder account
    if (accountId === 'MIGRATION_PLACEHOLDER') continue;

    const watchlist = getWatchlist(accountId);

    if (watchlist.length === 0) {
      console.log(`[SessionRunnerRegistry] No watchlist for ${accountId}, skipping runner`);
      continue;
    }

    const runner = new SessionRunner({
      accountId,
      symbols: watchlist,
      barSizeSeconds: 5
    });

    // Initialize with components
    // Phase 4: pipeline and orderManager are null
    // Phase 4.5: Will pass real implementations
    runner.init({
      marketDataGate: new MarketDataGate({ accountId }),
      snapshotManager: new SnapshotQuoteManager({ accountId }),
      // A runner only evaluates pipelines whose instance belongs to its account.
      pipelines: pipelinesByAccount ? (pipelinesByAccount.get(accountId) || []) : (pipeline ? [pipeline] : []),
      orderManager
    });

    sessionRunners.set(accountId, runner);
    console.log(`[SessionRunnerRegistry] Created runner for ${accountId} with ${watchlist.length} symbols`);
  }

  console.log(`[SessionRunnerRegistry] Created ${sessionRunners.size} session runners`);
}

/**
 * Start ALL session runners on market open.
 *
 * Connection-aware with deferred retry.
 * If a Gateway isn't ready at 09:30, DEFER and retry when ready.
 *
 * @param {Function} getAdapter - Function to get adapter for account
 * @param {Object} options - Options for trading modes (if available)
 */
async function handleSessionOpen(getAdapter, options = {}) {
  console.log(`[SessionRunnerRegistry] Session open - starting ${sessionRunners.size} runners`);

  for (const [accountId] of sessionRunners) {
    await startRunnerFor(accountId, getAdapter, options);
  }
}

/**
 * Start a runner for a specific account.
 *
 * @param {string} accountId - Account ID
 * @param {Function} getAdapter - Function to get adapter for account
 * @param {Object} options - Options
 */
async function startRunnerFor(accountId, getAdapter, options = {}) {
  const runner = sessionRunners.get(accountId);
  if (!runner) {
    console.error(`[SessionRunnerRegistry] No runner for ${accountId}`);
    return;
  }

  let adapter;
  try {
    adapter = getAdapter(accountId);
  } catch (err) {
    console.error(`[SessionRunnerRegistry] Cannot get adapter for ${accountId}:`, err.message);
    return;
  }

  // Check if connection is ready
  if (!adapter.isConnected || !adapter.isConnected()) {
    console.warn(`[SessionRunnerRegistry] ${accountId} not connected, deferring start`);

    // Raise mode cause (scope/tier from registry SCHED-003)
    if (enforcer) {
      try {
        enforcer.raiseModeCause('session_deferred', {
          resource: accountId,
          detail: `Connection not ready at market open for ${accountId}`
        });
      } catch (err) {
        console.error(`[SessionRunnerRegistry] Failed to raise mode cause:`, err.message);
      }
    }

    // Register deferred start (one-time)
    if (!deferredStarts.has(accountId) && adapter.supervisor) {
      const entry = { timeout: null, registered: clock.now() };
      deferredStarts.set(accountId, entry);
      adapter.supervisor.once('ready', async () => {
        if (deferredStarts.get(accountId) !== entry) return; // the session closed meanwhile
        console.log(`[SessionRunnerRegistry] ${accountId} now ready, starting deferred session`);

        // Clear mode cause
        if (enforcer) {
          try {
            enforcer.clearModeCause('session_deferred', {
              resource: accountId,
              clearedBy: 'session-runner-registry',
              reason: 'Connection reached ready'
            });
          } catch (err) {
            console.error(`[SessionRunnerRegistry] Failed to clear mode cause:`, err.message);
          }
        }

        // Start the runner
        await startRunnerFor(accountId, getAdapter, options);

        // Clear deferred tracking
        const deferred = deferredStarts.get(accountId);
        if (deferred && deferred.timeout) {
          clearTimeout(deferred.timeout);
        }
        deferredStarts.delete(accountId);
      });

      // Set timeout alert
      entry.timeout = setTimeout(() => {
        if (deferredStarts.has(accountId)) {
          console.error(`[SessionRunnerRegistry] ALERT: ${accountId} still deferred after 2 hours`);

          // Escalate to session_never_started (scope/tier from registry SCHED-004)
          if (enforcer) {
            try {
              enforcer.raiseModeCause('session_never_started', {
                resource: accountId,
                detail: `Account ${accountId} never connected after market open`
              });
            } catch (err) {
              console.error(`[SessionRunnerRegistry] Failed to raise mode cause:`, err.message);
            }
          }
        }
      }, DEFERRED_TIMEOUT_MS);
    }

    return;
  }

  // Connection ready - start runner
  const api = adapter.getApi();

  if (!api) {
    console.error(`[SessionRunnerRegistry] No API available for ${accountId}`);
    return;
  }

  try {
    const result = await runner.start({
      requestRealTimeBars: (reqId, contract, endDateTime, barSize, whatToShow, useRTH) => {
        api.reqRealTimeBars(reqId, contract, barSize, whatToShow, useRTH, []);
      },
      requestMktData: (reqId, contract, genericTickList, snapshot, regulatorySnapshot) => {
        api.reqMktData(reqId, contract, genericTickList, snapshot, regulatorySnapshot);
      },
      requestMarketDataType: (type) => {
        api.reqMarketDataType(type);
      },
      cancelRealTimeBars: (reqId) => api.cancelRealTimeBars(reqId),
      cancelMktData: (reqId) => api.cancelMktData(reqId)
    });

    if (result.started) {
      console.log(`[SessionRunnerRegistry] Started runner for ${accountId}`);
      clearSessionCauses(accountId);
    } else {
      console.error(`[SessionRunnerRegistry] Failed to start runner for ${accountId}: ${result.reason}`);
    }
  } catch (err) {
    console.error(`[SessionRunnerRegistry] Error starting runner for ${accountId}:`, err.message);
  }
}

/**
 * A started session ends both "it did not start" causes. They live in the
 * database, so one from an earlier day or an earlier run of MIDAS would
 * otherwise block entries forever.
 */
function clearSessionCauses(accountId) {
  if (!enforcer) return;
  for (const cause of ['session_deferred', 'session_never_started']) {
    try {
      enforcer.clearModeCause(cause, {
        resource: accountId, clearedBy: 'session-runner-registry', reason: 'Session runner started'
      });
    } catch (err) {
      console.error(`[SessionRunnerRegistry] Failed to clear ${cause}: ${err.message}`);
    }
  }
}

/**
 * During market hours: start again every runner that failed (no live data yet,
 * no first bar) or that runs but gets no bars any more (Gateway reconnected).
 * Accounts that are not connected wait for the next call.
 *
 * @param {Function} getAdapter - Function to get adapter for account
 * @returns {Promise<Array>} [{ accountId, why, state }] of the runners tried
 */
async function retryRunners(getAdapter) {
  const tried = [];
  for (const [accountId, runner] of sessionRunners) {
    const quiet = runner.state === SessionState.RUNNING && clock.now() - runner.lastBarAt > STALLED_MS;
    if (runner.state !== SessionState.ERROR && !quiet) continue;

    let api = null;
    try {
      const adapter = getAdapter(accountId);
      if (adapter.isConnected()) api = adapter.getApi();
    } catch (err) {
      console.warn(`[SessionRunnerRegistry] Cannot get adapter for ${accountId}: ${err.message}`);
    }
    if (!api) continue;

    const why = quiet ? 'no 5-second bars' : 'start failed';
    console.warn(`[SessionRunnerRegistry] ${accountId}: starting the runner again (${why})`);
    if (quiet) {
      runner.stop({
        cancelRealTimeBars: (reqId) => api.cancelRealTimeBars(reqId),
        cancelMktData: (reqId) => api.cancelMktData(reqId)
      });
    }
    await startRunnerFor(accountId, getAdapter);
    tried.push({ accountId, why, state: runner.state });
  }
  return tried;
}

/**
 * Stop ALL session runners on market close.
 *
 * @param {Function} getAdapter - Function to get adapter for account
 */
function handleSessionClose(getAdapter) {
  console.log(`[SessionRunnerRegistry] Session close - stopping ${sessionRunners.size} runners`);

  for (const [accountId, runner] of sessionRunners) {
    let adapter;
    try {
      adapter = getAdapter(accountId);
    } catch (err) {
      console.warn(`[SessionRunnerRegistry] Cannot get adapter for ${accountId}:`, err.message);
      continue;
    }

    const api = adapter.getApi();

    const result = runner.stop({
      cancelRealTimeBars: api ? (reqId) => api.cancelRealTimeBars(reqId) : undefined,
      cancelMktData: api ? (reqId) => api.cancelMktData(reqId) : undefined
    });

    if (result.stopped) {
      console.log(`[SessionRunnerRegistry] Stopped runner for ${accountId}`, result.metrics);
    }
  }

  // Clear any deferred starts
  for (const [accountId, deferred] of deferredStarts) {
    if (deferred.timeout) {
      clearTimeout(deferred.timeout);
    }
  }
  deferredStarts.clear();
}

/**
 * Get runner for an account.
 *
 * @param {string} accountId - Account ID
 * @returns {SessionRunner|undefined} Runner instance
 */
function getRunner(accountId) {
  return sessionRunners.get(accountId);
}

/**
 * Get all runners.
 *
 * @returns {Map} Map of account ID to runner
 */
function getAllRunners() {
  return new Map(sessionRunners);
}

/**
 * Get registry status.
 *
 * @returns {Object} Registry status
 */
function getStatus() {
  const runners = [];
  for (const [accountId, runner] of sessionRunners) {
    runners.push({
      accountId,
      ...runner.getStatus()
    });
  }

  return {
    runnerCount: sessionRunners.size,
    deferredCount: deferredStarts.size,
    runners
  };
}

/**
 * Reset registry (for testing).
 */
function reset() {
  for (const [accountId, runner] of sessionRunners) {
    runner.reset();
  }
  sessionRunners.clear();

  for (const [accountId, deferred] of deferredStarts) {
    if (deferred.timeout) {
      clearTimeout(deferred.timeout);
    }
  }
  deferredStarts.clear();
}

module.exports = {
  createSessionRunners,
  handleSessionOpen,
  handleSessionClose,
  retryRunners,
  getRunner,
  getAllRunners,
  getStatus,
  reset,
  getWatchlist
};
