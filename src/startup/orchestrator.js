'use strict';

/**
 * Startup Orchestrator - Phase 5
 *
 * Single entry point that wires everything together following the
 * documented 10-step startup sequence.
 *
 * CRITICAL DESIGN:
 * - Express starts FIRST and unconditionally (in app.js)
 * - Orchestrator runs AFTER Express is serving
 * - Orchestrator failure is CONTAINED - does not crash Express
 * - Health Dashboard remains reachable during/after failures
 *
 * Startup Sequence:
 * 1. Load and validate config        - FAIL FAST
 * 2. Open database, run migrations   - FAIL FAST (done in app.js)
 * 3. Initialize State Store          - FAIL FAST
 * 4. Start ConnectionSupervisor per account - Non-blocking
 * 5. Wait for >=1 connection ready OR timeout
 * 6. Wire session-provider into Bell
 * 7. Start scheduler (phase emission begins)
 * 8. Emit phase:initial
 * 9. Crash recovery, then reconciliation (requires connection)
 * 10. Enable trading gate (NOT in this phase - MIDAS_NO_TRADE=true)
 */

const { stateStore, NAMESPACES } = require('../core/state-store');
const accountRegistry = require('../core/account-registry');
const adapterRegistry = require('../broker/adapter-registry');
const { createIBKRProvider } = require('../broker/ibkr-session-provider');
const { wireMarketDataHandlers } = require('./wire-event-handlers');
const bell = require('../scheduler/bell');
const { startScheduler, stopScheduler } = require('./start-scheduler');
const enforcer = require('../triage/enforcer');
const clock = require('../core/clock');

// Connection timeout
const CONNECTION_TIMEOUT_MS = 30000;

// Track startup state
let startupComplete = false;
let startupError = null;

/**
 * Check if system is in a Gateway restart window.
 *
 * H4.6: delegates to broker/restart-window, which knows that IBC restarts
 * Gateway at local time (daily 23:45, Sunday cold restart with 2FA). The old
 * copy here assumed fixed ET offsets.
 *
 * @returns {Object} { inWindow, type: 'daily_restart'|'sunday_cold_restart', endsAt }
 */
function isInRestartWindow() {
  const restartWindow = require('../broker/restart-window');
  const w = restartWindow.getWindowStatus(clock.now());
  if (!w.inWindow) return { inWindow: false };
  return {
    inWindow: true,
    type: w.type === restartWindow.WINDOW_TYPE.COLD ? 'sunday_cold_restart' : 'daily_restart',
    endsAt: w.windowEnd
  };
}

/**
 * Main startup sequence.
 *
 * @param {Object} [options] - Startup options
 * @param {string[]} [options.accounts] - Specific account IDs (all enabled if omitted)
 * @returns {Promise<void>}
 */
/**
 * Clear the startup "no IBKR connection" cause once an account is ready.
 * Raised in Step 5 when no connection is ready within 30 s; before this,
 * nothing cleared it, so a slow Gateway at one start blocked entries for
 * every later start too (the cause row persists in the database).
 */
function clearStartupGatewayUnavailable(accountId) {
  try {
    const r = enforcer.clearModeCause('gateway_unavailable', {
      resource: 'startup',
      clearedBy: 'orchestrator',
      reason: `IBKR connection ready (${accountId})`
    });
    if (r && r.wasCleared) console.log(`[STARTUP] Cleared gateway_unavailable (startup): ${accountId} connected`);
    return r;
  } catch (err) {
    console.error(`[STARTUP] Could not clear gateway_unavailable: ${err.message}`);
    return null;
  }
}

async function startup(options = {}) {
  console.log('[STARTUP] MIDAS V2 starting...');

  try {
    // ═══════════════════════════════════════════════════════════
    // STEP 1: Load and Validate Config
    // ═══════════════════════════════════════════════════════════
    // Config is already loaded by require() at module level
    // MIDAS_NO_TRADE must be true
    // Trading gate. MIDAS_NO_TRADE=true (the default) blocks every order at
    // the adapter boundary. Paper trading is allowed ONLY when every enabled
    // account passes the paper-only guard (DU account, paper port, type
    // paper) and IBKR_LIVE_ENABLED is not true. Anything else refuses to start.
    const tradingEnabled = String(process.env.MIDAS_NO_TRADE || '').toLowerCase() !== 'true';
    if (tradingEnabled) {
      const paperGuard = require('../broker/paper-guard');
      const problems = [];
      for (const account of accountRegistry.getEnabledAccounts()) {
        const check = paperGuard.checkAccount(account);
        if (!check.ok) problems.push(`${paperGuard.maskAccountId(account.id)}: ${check.reasons.join('; ')}`);
      }
      if (problems.length > 0) {
        throw new Error(
          'MIDAS_NO_TRADE is not true, but paper trading requires every enabled account to be a paper account. ' +
          `Disable these accounts or set MIDAS_NO_TRADE=true: ${problems.join(' | ')}`
        );
      }
      console.warn('[STARTUP] Step 1: PAPER TRADING ENABLED (MIDAS_NO_TRADE is not true; all enabled accounts are paper)');
    } else {
      console.log('[STARTUP] Step 1: Config validated (MIDAS_NO_TRADE=true, orders blocked)');
    }

    // Trading-mode policy (H1.5): every detector raises its cause through it.
    // A policy the triage registry would not carry out is a config error.
    const tradingModePolicy = require('../safety/trading-mode-policy');
    tradingModePolicy.reloadPolicies();
    for (const p of tradingModePolicy.checkAgainstRegistry()) {
      console.error(`[STARTUP] trading-mode-policy.yaml: ${p.detectorId}: ${p.response} - ${p.problem}`);
    }

    // ═══════════════════════════════════════════════════════════
    // STEP 2-3: Database and State Store
    // ═══════════════════════════════════════════════════════════
    // Database is initialized by app.js before Express starts
    // State store is already a singleton - just verify it's available
    stateStore.set(NAMESPACES.GATEWAY, 'startup_phase', 'initializing');

    // Schema check (Hookup Plan H0.5): a pending migration, or an applied one
    // whose file changed, raises schema_not_current (reduce_only: no new
    // entries) until a later startup finds the schema current.
    const schema = require('../core/migration-check').enforceAtStartup();
    console.log(schema.ok
      ? `[STARTUP] Step 2-3: Database and state store ready (schema current: ${schema.files} migrations)`
      : '[STARTUP] Step 2-3: Database and state store ready, but the SCHEMA IS NOT CURRENT (entries blocked)');

    // Hookup H3.4: load and validate the rules (rules/ and the YAML in config/rules).
    // Not ready = the rules stage vetoes entries (exits always pass).
    if (require('../core/hookup').isEnabled('h3_rules')) {
      try {
        require('../rules/runtime').ensureLoaded();
      } catch (err) {
        console.error(`[STARTUP] Rules failed to load: ${err.message}`);
      }
    }
    // H4 (Hookup Plan V2): alerts and connection visibility. Off with hookup.h4=false.
    try { require('./h4-wiring').start(); } catch (err) { console.error('[STARTUP] H4 start failed (continuing):', err.message); }

    // ═══════════════════════════════════════════════════════════
    // STEP 4: Start ConnectionSupervisors (non-blocking)
    // ═══════════════════════════════════════════════════════════
    adapterRegistry.init();

    let accounts = accountRegistry.getEnabledAccounts();
    if (options.accounts) {
      accounts = accounts.filter(a => options.accounts.includes(a.id));
    }

    if (accounts.length === 0) {
      console.warn('[STARTUP] No enabled accounts found');
      stateStore.set(NAMESPACES.GATEWAY, 'status', 'no_accounts');
      return;
    }

    // Keep the paper Gateway running (MIDAS_GATEWAY_AUTOSTART=true): launch it
    // through the login guard if nothing listens on the paper port. Supervisors
    // below simply retry until it is up.
    require('../broker/gateway-launcher').startForAccounts(accounts);

    const connectionPromises = [];

    for (const account of accounts) {
      try {
        // Wire market data handlers for this account
        wireMarketDataHandlers(account.id);

        // Order path: the gateway must exist BEFORE connect so it sees
        // nextValidId and managedAccounts; order events are handled from the
        // first message on.
        require('../broker/order-gateway').getGateway(account.id);
        require('../orders/order-manager').wireAccount(account.id);

        // Entry gate (H1.10): no new positions until crash recovery and
        // reconciliation have passed for this account (exits always pass).
        require('./account-readiness').closeGate(account.id, 'startup: waiting for the IBKR connection');

        // Get adapter (creates supervisor on demand)
        const adapter = adapterRegistry.getAdapter(account.id);

        // IBKR 1100/1101/1102 and reconnects: trading mode, re-subscribe,
        // reconcile (Hookup Plan H0.2)
        require('../broker/connectivity-events').wireConnectivityEvents(account.id, adapter.supervisor);

        // Connect (non-blocking - supervisor handles reconnection)
        const connectPromise = adapter.connect().catch(err => {
          console.warn(`[STARTUP] ${account.id} initial connect failed, will retry:`, err.message);
          return null; // Don't reject the Promise.race
        });

        connectionPromises.push({
          accountId: account.id,
          promise: connectPromise,
          adapter
        });
      } catch (err) {
        console.error(`[STARTUP] Failed to create adapter for ${account.id}:`, err.message);
      }
    }

    console.log(`[STARTUP] Step 4: Started ${connectionPromises.length} connection supervisor(s)`);

    // H4: connection alerts, probe, clock drift, request tracking per supervisor
    try { require('./h4-wiring').attachSupervisors(connectionPromises); } catch (err) { console.error('[STARTUP] H4 attach failed (continuing):', err.message); }

    // Kill switch acts on the real order path from now on
    require('../safety/kill-switch-wiring').wire();

    // ═══════════════════════════════════════════════════════════
    // STEP 5: Wait for at least one connection ready (with timeout)
    // ═══════════════════════════════════════════════════════════
    let atLeastOneReady = false;

    const readyPromises = connectionPromises.map(({ accountId, adapter }) =>
      new Promise(resolve => {
        const supervisor = adapter.supervisor;
        supervisor.once('ready', () => {
          console.log(`[STARTUP] ${accountId} connected and ready`);
          resolve(accountId);
        });
      })
    );

    const timeoutPromise = new Promise(resolve =>
      setTimeout(() => resolve('timeout'), CONNECTION_TIMEOUT_MS)
    );

    const firstReady = await Promise.race([...readyPromises, timeoutPromise]);

    if (firstReady === 'timeout') {
      // Check if we're in a Gateway restart window
      const restartWindow = isInRestartWindow();

      if (restartWindow.inWindow) {
        console.log(`[STARTUP] Step 5: No connections ready - Gateway restart window active (${restartWindow.type})`);

        stateStore.update(NAMESPACES.GATEWAY, {
          status: 'scheduled_restart',
          restartType: restartWindow.type,
          expectedReturn: restartWindow.endsAt
        });

        // Use gateway_restart cause (CONN-035)
        enforcer.raiseModeCause('gateway_restart', {
          resource: 'startup',
          detail: `Gateway restart in progress (${restartWindow.type})`
        });
      } else {
        // Check for dialog-blocked condition
        // TCP connected but API not ready = likely blocking dialog
        const dialogBlocked = connectionPromises.some(({ adapter }) => {
          const supervisor = adapter.supervisor;
          return supervisor.isTcpConnected() && !supervisor.isReady();
        });

        if (dialogBlocked) {
          // This is the exact signature of AcceptNonBrokerageAccountWarning not set
          console.error('[STARTUP] Step 5: Connected to Gateway but readiness gate timed out.');
          console.error('[STARTUP] A Gateway dialog may be blocking API access.');
          console.error('[STARTUP] Check AcceptNonBrokerageAccountWarning in IBC config,');
          console.error('[STARTUP] and look at the Gateway window for a waiting dialog.');

          stateStore.update(NAMESPACES.GATEWAY, {
            status: 'dialog_blocked',
            diagnostic: 'TCP connected but API readiness never received. Check AcceptNonBrokerageAccountWarning.'
          });

          // Use startup_dialog_blocked cause (CONN-039)
          enforcer.raiseModeCause('startup_dialog_blocked', {
            detail: 'Gateway connected at TCP level but API not ready. Check AcceptNonBrokerageAccountWarning.'
          });
        } else {
          // Genuine connection failure
          console.warn('[STARTUP] Step 5: No connections ready within 30s, continuing degraded');

          stateStore.update(NAMESPACES.GATEWAY, {
            status: 'no_connections',
            diagnostic: 'No IBKR connections ready at startup'
          });

          // Use gateway_unavailable cause (CONN-005)
          enforcer.raiseModeCause('gateway_unavailable', {
            resource: 'startup',
            detail: 'No IBKR connections ready at startup'
          });
        }
      }
    } else {
      atLeastOneReady = true;
      stateStore.update(NAMESPACES.GATEWAY, {
        status: 'connected',
        firstReady: firstReady
      });
      console.log(`[STARTUP] Step 5: At least one connection ready (${firstReady})`);
      clearStartupGatewayUnavailable(firstReady);
    }

    // ═══════════════════════════════════════════════════════════
    // STEP 6: Wire session provider into Bell
    // ═══════════════════════════════════════════════════════════
    const sessionProvider = createIBKRProvider();
    bell.injectProvider(sessionProvider);
    console.log('[STARTUP] Step 6: Session provider injected into Bell');

    // ═══════════════════════════════════════════════════════════
    // STEP 7: Start Scheduler (phase emission begins)
    // ═══════════════════════════════════════════════════════════
    // CRITICAL: Bell MUST have provider before scheduler starts
    await startScheduler({ defaultSymbol: 'SPY' });
    console.log('[STARTUP] Step 7: Scheduler started');

    // ═══════════════════════════════════════════════════════════
    // STEP 8: Emit phase:initial
    // ═══════════════════════════════════════════════════════════
    // Handled by startScheduler() calling initPhaseTracking()
    console.log('[STARTUP] Step 8: phase:initial emitted');

    // ═══════════════════════════════════════════════════════════
    // STEP 9: Crash recovery, then reconciliation
    // ═══════════════════════════════════════════════════════════
    // For every READY account, and again on every later READY (reconnect
    // after a Gateway drop, or an account that connects after startup):
    //   a. crash recovery (H1.1): IBKR's open orders and today's executions
    //      are replayed into the order manager, then every in-flight journal
    //      entry is resolved against them; unresolvable ones are orphans.
    //   b. reconciliation: MIDAS's positions vs IBKR. Read-only: a genuine
    //      break puts that account in reduce_only; local state is unchanged.
    // See src/startup/account-readiness.js.
    const accountReadiness = require('./account-readiness');
    let reconciledNow = 0;
    for (const { accountId, adapter } of connectionPromises) {
      const supervisor = adapter.supervisor;
      supervisor.on('ready', () => {
        clearStartupGatewayUnavailable(accountId);
        if (!supervisor.ib) return;
        accountReadiness.prepareAccount(accountId, supervisor.ib, { trigger: 'reconnect' })
          .catch(err => console.error(`[STARTUP] ${accountId} readiness after reconnect failed: ${err.message}`));
      });
      if (supervisor.connectionManager.isReady() && supervisor.ib) {
        const r = await accountReadiness.prepareAccount(accountId, supervisor.ib, { trigger: 'startup' });
        reconciledNow++;
        if (r.recovery && !r.recovery.ok) {
          console.warn(`[STARTUP] ${accountId} crash recovery: ${r.recovery.orphans} orphan order(s)` +
            (r.recovery.error ? ` (${r.recovery.error})` : ''));
        }
        if (!r.reconciliation.ok) console.warn(`[STARTUP] ${accountId} reconciliation failed: ${r.reconciliation.error}`);
      }
    }
    console.log(reconciledNow > 0
      ? `[STARTUP] Step 9: Recovered and reconciled ${reconciledNow} account(s) with IBKR (others when they connect)`
      : '[STARTUP] Step 9: No account ready yet; each recovers and reconciles with IBKR when it connects');

    // ═══════════════════════════════════════════════════════════
    // STEP 10: Trading Gate
    // ═══════════════════════════════════════════════════════════
    // MIDAS_NO_TRADE=true blocks every order at the adapter boundary. Beyond
    // that, active mode causes (schema check, reconciliation, connectivity)
    // block new entries at the risk gate; report them here.
    const entryCheck = require('../safety/trading-modes').isActionAllowed('open');
    if (!tradingEnabled) {
      console.log('[STARTUP] Step 10: Trading gate remains DOWN (MIDAS_NO_TRADE=true)');
    } else if (!schema.ok) {
      console.error(`[STARTUP] Step 10: Trading gate DOWN for entries: database schema not current (mode ${entryCheck.mode})`);
    } else if (!entryCheck.allowed) {
      console.warn(`[STARTUP] Step 10: Trading gate DOWN for entries: mode ${entryCheck.mode} (${entryCheck.reason}); exits allowed`);
    } else {
      console.log('[STARTUP] Step 10: Trading gate UP for paper accounts (orders still checked at the adapter boundary)');
    }
    // Per-account entry gate (H1.10): opened by step 9 when it passed
    for (const { accountId } of connectionPromises) {
      const g = accountReadiness.getGate(accountId);
      console.log(`[STARTUP] Step 10: ${accountId} entries ${g.open ? 'OPEN' : 'CLOSED'} (${g.reason})`);
    }

    // ═══════════════════════════════════════════════════════════
    // STARTUP COMPLETE
    // ═══════════════════════════════════════════════════════════
    stateStore.set(NAMESPACES.GATEWAY, 'startup_phase', 'complete');
    startupComplete = true;

    console.log('[STARTUP] MIDAS V2 operational');
    console.log(`[STARTUP] Managing ${accounts.length} account(s)`);

  } catch (err) {
    startupError = err;
    stateStore.set(NAMESPACES.GATEWAY, 'startup_phase', 'failed');
    stateStore.set(NAMESPACES.GATEWAY, 'startup_error', err.message);
    throw err;
  }
}

/**
 * Graceful shutdown.
 */
async function shutdown() {
  console.log('[STARTUP] Shutting down...');

  try {
    // Stop scheduler
    stopScheduler();

    // H4: stop alert delivery, probe and Telegram polling
    require('./h4-wiring').stop();

    // Stop supervising Gateway (Gateway itself keeps running)
    require('../broker/gateway-launcher').stop();

    // Shutdown adapter registry (disconnects all supervisors)
    adapterRegistry.shutdown();

    console.log('[STARTUP] Shutdown complete');
  } catch (err) {
    console.error('[STARTUP] Shutdown error:', err.message);
  }
}

/**
 * Get startup status.
 *
 * @returns {Object} Status
 */
function getStatus() {
  return {
    complete: startupComplete,
    error: startupError ? startupError.message : null,
    gatewayState: stateStore.getAll(NAMESPACES.GATEWAY)
  };
}

module.exports = {
  clearStartupGatewayUnavailable,
  startup,
  shutdown,
  getStatus,
  isInRestartWindow
};
