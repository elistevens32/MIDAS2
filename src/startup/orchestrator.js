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
 * 9. Run initial reconciliation (requires connection)
 * 10. Enable trading gate (NOT in this phase - MIDAS_NO_TRADE=true)
 */

const { stateStore, NAMESPACES } = require('../core/state-store');
const accountRegistry = require('../core/account-registry');
const adapterRegistry = require('../broker/adapter-registry');
const { createIBKRProvider } = require('../broker/ibkr-session-provider');
const { wireMarketDataHandlers } = require('./wire-event-handlers');
const bell = require('../scheduler/bell');
const { startScheduler, stopScheduler } = require('./start-scheduler');
const tradingModes = require('../safety/trading-modes');
const clock = require('../core/clock');

// Connection timeout
const CONNECTION_TIMEOUT_MS = 30000;

// Track startup state
let startupComplete = false;
let startupError = null;

/**
 * Check if system is in a Gateway restart window.
 *
 * Gateway restarts:
 * - Daily: 23:45-23:50 ET (brief credential refresh)
 * - Sunday: 12:00-17:00 ET (cold restart requiring 2FA)
 *
 * @returns {Object} Window status
 */
function isInRestartWindow() {
  const now = clock.now();
  const date = clock.toDate(now);

  // Get hour and minute in ET (approximate - assumes EST, adjust for EDT)
  const utcHour = date.getUTCHours();
  const utcMinute = date.getUTCMinutes();
  const dayOfWeek = date.getUTCDay(); // 0 = Sunday

  // Convert to ET (assume EST = UTC-5, EDT = UTC-4)
  // For safety, use the more conservative EST offset
  const etHour = (utcHour - 5 + 24) % 24;
  const etMinute = utcMinute;

  // Daily restart window: 23:45-23:50 ET
  if (etHour === 23 && etMinute >= 45 && etMinute < 50) {
    return {
      inWindow: true,
      type: 'daily_restart',
      endsAt: now + (50 - etMinute) * 60 * 1000
    };
  }

  // Sunday cold restart: 12:00-17:00 ET
  if (dayOfWeek === 0 && etHour >= 12 && etHour < 17) {
    return {
      inWindow: true,
      type: 'sunday_cold_restart',
      endsAt: now + ((17 - etHour) * 60 - etMinute) * 60 * 1000
    };
  }

  return { inWindow: false };
}

/**
 * Main startup sequence.
 *
 * @param {Object} [options] - Startup options
 * @param {string[]} [options.accounts] - Specific account IDs (all enabled if omitted)
 * @returns {Promise<void>}
 */
async function startup(options = {}) {
  console.log('[STARTUP] MIDAS V2 starting...');

  try {
    // ═══════════════════════════════════════════════════════════
    // STEP 1: Load and Validate Config
    // ═══════════════════════════════════════════════════════════
    // Config is already loaded by require() at module level
    // MIDAS_NO_TRADE must be true
    if (process.env.MIDAS_NO_TRADE !== 'true') {
      throw new Error('MIDAS_NO_TRADE must be true during MODULE_HOOKUP phase');
    }
    console.log('[STARTUP] Step 1: Config validated (MIDAS_NO_TRADE=true)');

    // ═══════════════════════════════════════════════════════════
    // STEP 2-3: Database and State Store
    // ═══════════════════════════════════════════════════════════
    // Database is initialized by app.js before Express starts
    // State store is already a singleton - just verify it's available
    stateStore.set(NAMESPACES.GATEWAY, 'startup_phase', 'initializing');
    console.log('[STARTUP] Step 2-3: Database and state store ready');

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

    const connectionPromises = [];

    for (const account of accounts) {
      try {
        // Wire market data handlers for this account
        wireMarketDataHandlers(account.id);

        // Get adapter (creates supervisor on demand)
        const adapter = adapterRegistry.getAdapter(account.id);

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

        tradingModes.raiseCause({
          causeKey: 'startup:gateway_restart',
          mode: 'reduce_only',
          sourceModule: 'orchestrator',
          detail: `Gateway restart in progress (${restartWindow.type})`,
          clearCondition: 'Gateway returns from restart'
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

          tradingModes.raiseCause({
            causeKey: 'startup:dialog_blocked',
            mode: 'reduce_only',
            sourceModule: 'orchestrator',
            detail: 'Gateway connected at TCP level but API not ready. Check AcceptNonBrokerageAccountWarning.',
            clearCondition: 'Dismiss Gateway dialog and reconnect'
          });
        } else {
          // Genuine connection failure
          console.warn('[STARTUP] Step 5: No connections ready within 30s, continuing degraded');

          stateStore.update(NAMESPACES.GATEWAY, {
            status: 'no_connections',
            diagnostic: 'No IBKR connections ready at startup'
          });

          tradingModes.raiseCause({
            causeKey: 'startup:no_connections',
            mode: 'reduce_only',
            sourceModule: 'orchestrator',
            detail: 'No IBKR connections ready at startup',
            clearCondition: 'At least one connection reaches ready'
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
    // STEP 9: Initial Reconciliation
    // ═══════════════════════════════════════════════════════════
    // Skip reconciliation during MODULE_HOOKUP - we're in observation mode
    if (atLeastOneReady) {
      console.log('[STARTUP] Step 9: Reconciliation skipped (MIDAS_NO_TRADE=true)');
    } else {
      console.log('[STARTUP] Step 9: Reconciliation skipped (no connections)');
    }

    // ═══════════════════════════════════════════════════════════
    // STEP 10: Trading Gate (NOT enabled in this phase)
    // ═══════════════════════════════════════════════════════════
    // Trading gate stays DOWN throughout MODULE_HOOKUP
    console.log('[STARTUP] Step 10: Trading gate remains DOWN (MIDAS_NO_TRADE=true)');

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
  startup,
  shutdown,
  getStatus,
  isInRestartWindow
};
