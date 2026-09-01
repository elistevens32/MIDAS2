'use strict';

/**
 * Account Repository - Phase 1
 *
 * Provides account-scoped database access. All queries on account-scoped
 * tables MUST go through this repository to ensure account isolation.
 *
 * CRITICAL DESIGN DECISIONS:
 * 1. The raw database handle is NOT exported - only repository factory
 * 2. Every method injects the account filter automatically
 * 3. No method exists that queries a scoped table without account filter
 * 4. A test importing the raw handle fails at module resolution
 *
 * Usage:
 *   const repo = accountRepository.forAccount('DU1234567');
 *   const positions = repo.getOpenPositions();  // Only for DU1234567
 */

const db = require('./db');
const accountRegistry = require('./account-registry');
const clock = require('./clock');

/**
 * Error thrown when repository operation fails.
 */
class RepositoryError extends Error {
  constructor(message, code, accountId) {
    super(message);
    this.name = 'RepositoryError';
    this.code = code;
    this.accountId = accountId;
  }
}

/**
 * Create an account-scoped repository.
 *
 * @param {string} accountId - Account ID
 * @returns {Object} Account-scoped repository
 */
function forAccount(accountId) {
  // Validate account exists
  const account = accountRegistry.requireAccount(accountId);

  // Get database handle (internal only)
  const database = db.getDb();

  return {
    accountId,
    account,

    // =========================================================================
    // POSITIONS
    // =========================================================================

    /**
     * Get all open positions for this account.
     */
    getOpenPositions() {
      return database.prepare(`
        SELECT * FROM positions
        WHERE account_id = ? AND closed_at IS NULL
      `).all(accountId);
    },

    /**
     * Get position by instance and symbol.
     */
    getPosition(instanceId, symbol) {
      return database.prepare(`
        SELECT * FROM positions
        WHERE account_id = ? AND instance_id = ? AND symbol = ?
      `).get(accountId, instanceId, symbol);
    },

    /**
     * Get all positions (open and closed).
     */
    getAllPositions(limit = 100) {
      return database.prepare(`
        SELECT * FROM positions
        WHERE account_id = ?
        ORDER BY opened_at DESC
        LIMIT ?
      `).all(accountId, limit);
    },

    // =========================================================================
    // ORDERS
    // =========================================================================

    /**
     * Get active orders for this account.
     */
    getActiveOrders() {
      return database.prepare(`
        SELECT * FROM orders
        WHERE account_id = ? AND status NOT IN ('filled', 'cancelled', 'rejected')
        ORDER BY last_updated DESC
      `).all(accountId);
    },

    /**
     * Get order by ID.
     */
    getOrder(orderId) {
      return database.prepare(`
        SELECT * FROM orders
        WHERE account_id = ? AND id = ?
      `).get(accountId, orderId);
    },

    /**
     * Get order by client order ID.
     */
    getOrderByClientId(clientOrderId) {
      return database.prepare(`
        SELECT * FROM orders
        WHERE account_id = ? AND client_order_id = ?
      `).get(accountId, clientOrderId);
    },

    /**
     * Get recent orders.
     */
    getRecentOrders(limit = 50) {
      return database.prepare(`
        SELECT * FROM orders
        WHERE account_id = ?
        ORDER BY last_updated DESC
        LIMIT ?
      `).all(accountId, limit);
    },

    // =========================================================================
    // FILLS
    // =========================================================================

    /**
     * Get fills for today.
     */
    getTodaysFills() {
      const startOfDay = clock.toDate();
      startOfDay.setHours(0, 0, 0, 0);

      return database.prepare(`
        SELECT * FROM fills
        WHERE account_id = ? AND timestamp >= ?
        ORDER BY timestamp DESC
      `).all(accountId, startOfDay.getTime());
    },

    /**
     * Get fills for an order.
     */
    getFillsForOrder(orderId) {
      return database.prepare(`
        SELECT * FROM fills
        WHERE account_id = ? AND order_id = ?
        ORDER BY timestamp DESC
      `).all(accountId, orderId);
    },

    /**
     * Get recent fills.
     */
    getRecentFills(limit = 100) {
      return database.prepare(`
        SELECT * FROM fills
        WHERE account_id = ?
        ORDER BY timestamp DESC
        LIMIT ?
      `).all(accountId, limit);
    },

    /**
     * Get sum of commissions (for migration validation).
     */
    getSumCommission() {
      const result = database.prepare(`
        SELECT COALESCE(SUM(commission_cents), 0) as total
        FROM fills
        WHERE account_id = ?
      `).get(accountId);
      return result.total;
    },

    // =========================================================================
    // SIGNALS
    // =========================================================================

    /**
     * Get recent signals.
     */
    getRecentSignals(limit = 50) {
      return database.prepare(`
        SELECT * FROM signals
        WHERE account_id = ?
        ORDER BY created_at DESC
        LIMIT ?
      `).all(accountId, limit);
    },

    /**
     * Get signal by ID.
     */
    getSignal(signalId) {
      return database.prepare(`
        SELECT * FROM signals
        WHERE account_id = ? AND id = ?
      `).get(accountId, signalId);
    },

    // =========================================================================
    // STRATEGY INSTANCES
    // =========================================================================

    /**
     * Get all strategy instances for this account.
     */
    getStrategyInstances() {
      return database.prepare(`
        SELECT * FROM strategy_instances
        WHERE account_id = ?
        ORDER BY created_at DESC
      `).all(accountId);
    },

    /**
     * Get enabled strategy instances.
     */
    getEnabledInstances() {
      return database.prepare(`
        SELECT * FROM strategy_instances
        WHERE account_id = ? AND enabled = 1
        ORDER BY created_at DESC
      `).all(accountId);
    },

    /**
     * Get strategy instance by ID.
     */
    getInstance(instanceId) {
      return database.prepare(`
        SELECT * FROM strategy_instances
        WHERE account_id = ? AND id = ?
      `).get(accountId, instanceId);
    },

    /**
     * Get promotable instances.
     */
    getPromotableInstances() {
      return database.prepare(`
        SELECT * FROM strategy_instances
        WHERE account_id = ? AND promotable = 1 AND promoted_at IS NULL
        ORDER BY created_at DESC
      `).all(accountId);
    },

    // =========================================================================
    // TRIPWIRES
    // =========================================================================

    /**
     * Get active tripwires.
     */
    getActiveTripwires() {
      return database.prepare(`
        SELECT * FROM tripwires
        WHERE account_id = ? AND fired_at IS NULL AND disarmed_at IS NULL
      `).all(accountId);
    },

    /**
     * Get tripwires for a position.
     */
    getTripwiresForPosition(positionId) {
      return database.prepare(`
        SELECT * FROM tripwires
        WHERE account_id = ? AND position_id = ?
      `).all(accountId, positionId);
    },

    // =========================================================================
    // RECONCILIATION
    // =========================================================================

    /**
     * Get recent reconciliations.
     */
    getRecentReconciliations(limit = 10) {
      return database.prepare(`
        SELECT * FROM reconciliations
        WHERE account_id = ?
        ORDER BY started_at DESC
        LIMIT ?
      `).all(accountId, limit);
    },

    /**
     * Get unresolved breaks.
     */
    getUnresolvedBreaks() {
      return database.prepare(`
        SELECT * FROM reconciliation_breaks
        WHERE account_id = ? AND resolved_at IS NULL
        ORDER BY detected_at DESC
      `).all(accountId);
    },

    // =========================================================================
    // ACCOUNT SNAPSHOTS
    // =========================================================================

    /**
     * Get latest account snapshot.
     */
    getLatestSnapshot() {
      return database.prepare(`
        SELECT * FROM account_snapshots
        WHERE account_id = ?
        ORDER BY created_at DESC
        LIMIT 1
      `).get(accountId);
    },

    /**
     * Get account snapshots for a date range.
     */
    getSnapshots(startTime, endTime) {
      return database.prepare(`
        SELECT * FROM account_snapshots
        WHERE account_id = ? AND created_at >= ? AND created_at <= ?
        ORDER BY created_at ASC
      `).all(accountId, startTime, endTime);
    },

    // =========================================================================
    // DECISION LOG
    // =========================================================================

    /**
     * Get recent decisions.
     */
    getRecentDecisions(limit = 100) {
      return database.prepare(`
        SELECT * FROM decision_log
        WHERE account_id = ?
        ORDER BY tick_timestamp DESC
        LIMIT ?
      `).all(accountId, limit);
    },

    /**
     * Get decisions for an instance.
     */
    getDecisionsForInstance(instanceId, limit = 50) {
      return database.prepare(`
        SELECT * FROM decision_log
        WHERE account_id = ? AND instance_id = ?
        ORDER BY tick_timestamp DESC
        LIMIT ?
      `).all(accountId, instanceId, limit);
    },

    // =========================================================================
    // RULE BLOCKS
    // =========================================================================

    /**
     * Get recent rule blocks (vetoed signals).
     */
    getRecentRuleBlocks(limit = 50) {
      return database.prepare(`
        SELECT * FROM rule_blocks
        WHERE account_id = ?
        ORDER BY timestamp DESC
        LIMIT ?
      `).all(accountId, limit);
    },

    // =========================================================================
    // EXPOSURE RESERVATIONS
    // =========================================================================

    /**
     * Get active reservations.
     */
    getActiveReservations() {
      return database.prepare(`
        SELECT * FROM exposure_reservations
        WHERE account_id = ? AND released_at IS NULL
      `).all(accountId);
    },

    /**
     * Get total reserved exposure.
     */
    getTotalReservedExposure() {
      const result = database.prepare(`
        SELECT COALESCE(SUM(notional_cents), 0) as total
        FROM exposure_reservations
        WHERE account_id = ? AND released_at IS NULL
      `).get(accountId);
      return result.total;
    },

    // =========================================================================
    // MODE CAUSES
    // =========================================================================

    /**
     * Get active mode causes for this account.
     */
    getActiveModeCauses() {
      return database.prepare(`
        SELECT * FROM mode_causes
        WHERE (account_id = ? OR account_id IS NULL) AND cleared_at IS NULL
        ORDER BY raised_at DESC
      `).all(accountId);
    },

    /**
     * Get account-specific mode causes.
     */
    getAccountModeCauses() {
      return database.prepare(`
        SELECT * FROM mode_causes
        WHERE account_id = ? AND cleared_at IS NULL
        ORDER BY raised_at DESC
      `).all(accountId);
    },

    // =========================================================================
    // AGGREGATIONS (for validation)
    // =========================================================================

    /**
     * Get sum of position quantities by symbol (for migration validation).
     */
    getPositionQuantitiesBySymbol() {
      return database.prepare(`
        SELECT symbol, SUM(quantity) as total_quantity
        FROM positions
        WHERE account_id = ?
        GROUP BY symbol
      `).all(accountId);
    },

    /**
     * Count rows in a table for this account.
     */
    countRows(tableName) {
      // Whitelist of allowed tables to prevent SQL injection
      const allowedTables = [
        'positions', 'orders', 'fills', 'signals', 'strategy_instances',
        'position_history', 'slippage', 'order_journal', 'tripwires',
        'reconciliations', 'reconciliation_breaks', 'expected_position_changes',
        'account_snapshots', 'decision_log', 'rule_blocks', 'exposure_reservations'
      ];

      if (!allowedTables.includes(tableName)) {
        throw new RepositoryError(
          `Invalid table name: ${tableName}`,
          'INVALID_TABLE',
          accountId
        );
      }

      const result = database.prepare(`
        SELECT COUNT(*) as count FROM ${tableName} WHERE account_id = ?
      `).get(accountId);
      return result.count;
    }
  };
}

/**
 * Get a repository for the placeholder account (migration only).
 *
 * @returns {Object} Repository for placeholder account
 */
function forPlaceholder() {
  return forAccount('MIGRATION_PLACEHOLDER');
}

/**
 * Reassign all placeholder references to a target account.
 * Used in Phase 1.8 to move pre-migration data to the paper account.
 *
 * @param {string} targetAccountId - Target account ID
 * @returns {Object} Counts of reassigned rows per table
 */
function reassignPlaceholder(targetAccountId) {
  // Validate target account exists
  accountRegistry.requireAccount(targetAccountId);

  const database = db.getDb();

  const tables = [
    'strategy_instances',
    'signals',
    'orders',
    'fills',
    'positions',
    'position_history',
    'slippage',
    'order_journal',
    'exposure_reservations',
    'tripwires',
    'reconciliations',
    'reconciliation_breaks',
    'expected_position_changes',
    'account_snapshots',
    'decision_log',
    'rule_blocks'
  ];

  const counts = {};

  for (const table of tables) {
    try {
      const result = database.prepare(`
        UPDATE ${table}
        SET account_id = ?
        WHERE account_id = 'MIGRATION_PLACEHOLDER'
      `).run(targetAccountId);

      counts[table] = result.changes;
    } catch (err) {
      // Table might not have account_id column
      counts[table] = 0;
    }
  }

  return counts;
}

/**
 * Verify no placeholder references remain.
 *
 * @returns {boolean} True if no placeholder references exist
 * @throws {RepositoryError} If placeholder references exist
 */
function verifyNoPlaceholderReferences() {
  const count = accountRegistry.countPlaceholderReferences();

  if (count > 0) {
    throw new RepositoryError(
      `${count} rows still reference MIGRATION_PLACEHOLDER`,
      'PLACEHOLDER_REFERENCES_REMAIN',
      'MIGRATION_PLACEHOLDER'
    );
  }

  return true;
}

module.exports = {
  RepositoryError,
  forAccount,
  forPlaceholder,
  reassignPlaceholder,
  verifyNoPlaceholderReferences
};
