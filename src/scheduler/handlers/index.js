'use strict';

/**
 * Task Handler Registry - Phase 1
 *
 * Central registry for all scheduled task handlers.
 * Handlers are implemented in tiers for safe rollout.
 *
 * TIER 1: Prove the wiring works (9 handlers)
 * TIER 2: Remaining handlers (after TIER 1 verified)
 */

const connection = require('./connection');
const session = require('./session');
const reconciliation = require('./reconciliation');

/**
 * TIER 1 handlers - implement and test first.
 *
 * These prove the scheduler wiring is correct before
 * adding the remaining 24 handlers.
 */
const tier1 = {
  // Connection handlers
  'heartbeat': connection.heartbeat,
  'connection_health': connection.connectionHealth,

  // Gateway lifecycle (v1.6)
  'gateway_restart_pending': connection.gatewayRestartPending,
  'gateway_restart_verify': connection.gatewayRestartVerify,
  'cold_restart_pending': connection.coldRestartPending,

  // Session handlers
  'session_open': session.sessionOpen,
  'session_close': session.sessionClose,
  'preopen_check': session.preopenCheck,

  // Reconciliation handlers
  'reconcile_positions': reconciliation.positions
};

/**
 * TIER 2 handlers - implement after TIER 1 verified.
 *
 * Placeholder until Phase 1.7 (after TIER 1 gate passes).
 */
const tier2 = {
  // Will include:
  // - reconcile_orders
  // - reconcile_cash
  // - data_backfill
  // - stale_data_check
  // - calendar_refresh
  // - database_vacuum
  // - log_rotation
  // - etc. (24 total)
};

/**
 * All handlers combined.
 */
const handlers = { ...tier1, ...tier2 };

/**
 * Get handler count by tier.
 */
function getStats() {
  return {
    tier1Count: Object.keys(tier1).length,
    tier2Count: Object.keys(tier2).length,
    totalCount: Object.keys(handlers).length
  };
}

module.exports = {
  handlers,
  tier1,
  tier2,
  getStats
};
