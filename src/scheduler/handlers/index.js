'use strict';

/**
 * Task Handler Registry - Phase 1
 *
 * Central registry for all scheduled task handlers.
 * Handlers are implemented in tiers for safe rollout.
 *
 * TIER 1: Prove the wiring works (9 handlers)
 * TIER 2: Remaining handlers (23 handlers)
 */

const connection = require('./connection');
const session = require('./session');
const reconciliation = require('./reconciliation');
const health = require('./health');
const data = require('./data');
const backup = require('./backup');
const reporting = require('./reporting');
const notifications = require('./notifications');
const safety = require('./safety');

/**
 * TIER 1 handlers - implement and test first.
 *
 * These prove the scheduler wiring is correct before
 * adding the remaining handlers.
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
  'end_of_day_flatten': session.endOfDayFlatten,
  'preopen_check': session.preopenCheck,

  // Reconciliation handlers (compare with IBKR first: Hookup H1.7)
  'reconcile_positions': safety.reconcilePositions,

  // Safety handlers (Hookup Plan H1)
  'watchdog_check': safety.watchdogCheck,
  'chase_orders': safety.chaseOrders,
  'wind_down_start': safety.windDownStart,
  'wind_down_tick': safety.windDownTick
};

/**
 * TIER 2 handlers - implemented after TIER 1 verified.
 *
 * 22 additional handlers for complete scheduler functionality.
 */
const tier2 = {
  // Connection handlers (additions)
  'credential_window': connection.credentialWindow,
  'credential_window_end': connection.credentialWindowEnd,
  'connection_daily_reset': connection.resetDailyCounters,

  // Session handlers (additions)
  'session_close_warning': session.sessionCloseWarning,

  // Reconciliation handlers (additions)
  'post_session_reconcile': safety.postSessionReconcile,
  'reconcile_orders': safety.reconcileOrders,

  // Health handlers
  'healthcheck_ping': health.healthcheckPing,
  'system_metrics': health.systemMetrics,
  'account_snapshot': health.accountSnapshot,
  'memory_check': health.memoryCheck,
  'stale_data_check': health.staleDataCheck,

  // Data maintenance handlers
  'calendar_fetch': data.calendarFetch,
  'contract_refresh': data.contractRefresh,
  'bar_retention_cleanup': data.barRetentionCleanup,
  'journal_cleanup': data.journalCleanup,
  'notification_log_cleanup': data.notificationLogCleanup,

  // Backup handlers
  'database_backup': backup.databaseBackup,
  'backup_verify': backup.backupVerify,

  // Reporting handlers
  'daily_summary': reporting.dailySummary,
  'daily_report': reporting.dailyReport,
  'weekly_report': reporting.weeklyReport,
  'autonomy_metrics': reporting.autonomyMetrics,
  'decision_log_rollup': reporting.decisionLogRollup, // H6.2

  // Notification handlers
  'outbox_drain': notifications.outboxDrain,
  'escalation_check': notifications.escalationCheck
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
