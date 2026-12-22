'use strict';

/**
 * Graceful shutdown wiring (Hookup Plan V2, H1.2).
 *
 * Replaces the bare SIGTERM/SIGINT handlers app.js had. On a signal,
 * safety/shutdown runs:
 *   1. cancelPending: stop the scheduler (no new evaluations or tasks). The
 *      order gateway refuses new entries from this moment (entry blocker
 *      'shutdown'); exits and cancels still go out.
 *   2. drain: wait (up to 30 s) until no order is in flight, i.e. sent to IBKR
 *      but not yet acknowledged. Working orders IBKR has acknowledged (GTC
 *      stops and targets) stay at IBKR on purpose: they protect positions
 *      while MIDAS is down, and crash recovery (H1.1) picks them up again.
 *   3. close: orchestrator.shutdown() (scheduler, Gateway supervision,
 *      IBKR connections), then the database.
 *   4. exit(0). A second signal, or an error, forces exit(1).
 *
 * Switch: hookup.h1 / h1_shutdown. When off, app.js keeps the old handlers.
 */

const db = require('../core/db');
const shutdown = require('./shutdown');
const orderGateway = require('../broker/order-gateway');

const BLOCKER = 'shutdown';

/** Orders sent to IBKR that IBKR has not acknowledged yet. */
function countUnacknowledged() {
  const row = db.queryOne(
    "SELECT COUNT(*) AS n FROM order_journal WHERE in_flight = 1 AND outcome IS NULL"
  );
  return row ? row.n : 0;
}

/**
 * @param {Object} options
 * @param {Function} options.stopIntake - stops new work (scheduler); may be async
 * @param {Function} options.closeConnections - async; disconnects IBKR etc.
 * @param {Function} [options.exit] - defaults to process.exit
 * @param {boolean} [options.installSignals=true]
 * @param {number} [options.drainTimeoutMs]
 */
function install({ stopIntake, closeConnections, exit = (code) => process.exit(code), installSignals = true, drainTimeoutMs, pollIntervalMs } = {}) {
  orderGateway.addEntryBlocker(BLOCKER, () => (shutdown.isShuttingDown() ? 'MIDAS is shutting down' : null));

  shutdown.init({
    drainTimeoutMs,
    pollIntervalMs,
    cancelPending: async () => {
      if (stopIntake) await stopIntake();
      return { cancelled: 0 };
    },
    getInFlightCount: async () => countUnacknowledged(),
    closeConnections: async () => {
      if (closeConnections) await closeConnections();
      try { db.closeDb(); } catch (err) { /* already closed */ }
    },
    onShutdownComplete: async () => exit(0)
  });

  if (installSignals) shutdown.installSignalHandlers();
  return { installed: true };
}

function uninstall() {
  orderGateway.removeEntryBlocker(BLOCKER);
  shutdown.reset();
}

module.exports = { install, uninstall, countUnacknowledged };
