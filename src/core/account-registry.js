'use strict';

/**
 * Account Registry - Phase 1
 *
 * Central registry for all IBKR accounts. Provides:
 * - Account lookup by ID
 * - Account type validation (paper/live)
 * - Enabled account filtering
 * - Account existence verification
 *
 * CRITICAL: No adapter can be instantiated for a disabled account.
 * The MIGRATION_PLACEHOLDER account is always disabled.
 */

const db = require('./db');
const clock = require('./clock');

// Cache of accounts, refreshed on demand
let accountCache = null;
let cacheTimestamp = 0;
const CACHE_TTL_MS = 30000; // 30 seconds

/**
 * Account types
 */
const AccountType = {
  PAPER: 'paper',
  LIVE: 'live',
  UNASSIGNED: 'unassigned'
};

/**
 * Error thrown when account validation fails.
 */
class AccountError extends Error {
  constructor(message, code, accountId) {
    super(message);
    this.name = 'AccountError';
    this.code = code;
    this.accountId = accountId;
  }
}

/**
 * Refresh the account cache from the database.
 */
function refreshCache() {
  const database = db.getDb();
  const rows = database.prepare(`
    SELECT id, type, gateway_host, gateway_port, client_id,
           enabled, display_name, accent_colour, created_at
    FROM accounts
  `).all();

  accountCache = new Map();
  for (const row of rows) {
    accountCache.set(row.id, {
      id: row.id,
      type: row.type,
      gatewayHost: row.gateway_host,
      gatewayPort: row.gateway_port,
      clientId: row.client_id,
      enabled: row.enabled === 1,
      displayName: row.display_name,
      accentColour: row.accent_colour,
      createdAt: row.created_at
    });
  }

  cacheTimestamp = clock.now();
}

/**
 * Get the account cache, refreshing if stale.
 *
 * @returns {Map} Account cache
 */
function getCache() {
  if (!accountCache || (clock.now() - cacheTimestamp) > CACHE_TTL_MS) {
    refreshCache();
  }
  return accountCache;
}

/**
 * Get an account by ID.
 *
 * @param {string} accountId - Account ID
 * @returns {Object|null} Account or null if not found
 */
function getAccount(accountId) {
  const cache = getCache();
  return cache.get(accountId) || null;
}

/**
 * Get an account by ID, throwing if not found.
 *
 * @param {string} accountId - Account ID
 * @returns {Object} Account
 * @throws {AccountError} If account not found
 */
function requireAccount(accountId) {
  const account = getAccount(accountId);
  if (!account) {
    throw new AccountError(
      `Account not found: ${accountId}`,
      'ACCOUNT_NOT_FOUND',
      accountId
    );
  }
  return account;
}

/**
 * Check if an account exists.
 *
 * @param {string} accountId - Account ID
 * @returns {boolean} True if account exists
 */
function accountExists(accountId) {
  return getCache().has(accountId);
}

/**
 * Check if an account is enabled.
 *
 * @param {string} accountId - Account ID
 * @returns {boolean} True if account exists and is enabled
 */
function isAccountEnabled(accountId) {
  const account = getAccount(accountId);
  return account ? account.enabled : false;
}

/**
 * Require an account to be enabled.
 * CRITICAL: This prevents adapter instantiation for disabled accounts.
 *
 * @param {string} accountId - Account ID
 * @returns {Object} Account
 * @throws {AccountError} If account not found or disabled
 */
function requireEnabledAccount(accountId) {
  const account = requireAccount(accountId);

  if (!account.enabled) {
    throw new AccountError(
      `Account is disabled: ${accountId}`,
      'ACCOUNT_DISABLED',
      accountId
    );
  }

  return account;
}

/**
 * Get all accounts.
 *
 * @returns {Array} All accounts
 */
function getAllAccounts() {
  return Array.from(getCache().values());
}

/**
 * Get all enabled accounts.
 *
 * @returns {Array} Enabled accounts
 */
function getEnabledAccounts() {
  return getAllAccounts().filter(a => a.enabled);
}

/**
 * Get accounts by type.
 *
 * @param {string} type - Account type (paper/live/unassigned)
 * @returns {Array} Accounts of the specified type
 */
function getAccountsByType(type) {
  return getAllAccounts().filter(a => a.type === type);
}

/**
 * Get enabled accounts by type.
 *
 * @param {string} type - Account type (paper/live/unassigned)
 * @returns {Array} Enabled accounts of the specified type
 */
function getEnabledAccountsByType(type) {
  return getAllAccounts().filter(a => a.type === type && a.enabled);
}

/**
 * Get the paper account(s).
 *
 * @returns {Array} Paper accounts
 */
function getPaperAccounts() {
  return getAccountsByType(AccountType.PAPER);
}

/**
 * Get the live account(s).
 *
 * @returns {Array} Live accounts
 */
function getLiveAccounts() {
  return getAccountsByType(AccountType.LIVE);
}

/**
 * Check if an account is a paper account.
 *
 * @param {string} accountId - Account ID
 * @returns {boolean} True if paper account
 */
function isPaperAccount(accountId) {
  const account = getAccount(accountId);
  return account ? account.type === AccountType.PAPER : false;
}

/**
 * Check if an account is a live account.
 *
 * @param {string} accountId - Account ID
 * @returns {boolean} True if live account
 */
function isLiveAccount(accountId) {
  const account = getAccount(accountId);
  return account ? account.type === AccountType.LIVE : false;
}

/**
 * Validate that an account ID is not the migration placeholder.
 *
 * @param {string} accountId - Account ID
 * @throws {AccountError} If account is the placeholder
 */
function rejectPlaceholder(accountId) {
  if (accountId === 'MIGRATION_PLACEHOLDER') {
    throw new AccountError(
      'Operation not allowed on MIGRATION_PLACEHOLDER account',
      'PLACEHOLDER_REJECTED',
      accountId
    );
  }
}

/**
 * Create a new account.
 *
 * @param {Object} account - Account data
 * @returns {Object} Created account
 */
function createAccount(account) {
  const database = db.getDb();

  database.prepare(`
    INSERT INTO accounts (
      id, type, gateway_host, gateway_port, client_id,
      enabled, display_name, accent_colour, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    account.id,
    account.type,
    account.gatewayHost || null,
    account.gatewayPort || null,
    account.clientId || null,
    account.enabled ? 1 : 0,
    account.displayName,
    account.accentColour,
    account.createdAt || clock.now()
  );

  // Invalidate cache
  accountCache = null;

  return requireAccount(account.id);
}

/**
 * Update an account.
 *
 * @param {string} accountId - Account ID
 * @param {Object} updates - Fields to update
 * @returns {Object} Updated account
 */
function updateAccount(accountId, updates) {
  const database = db.getDb();

  const fields = [];
  const values = [];

  if (updates.type !== undefined) {
    fields.push('type = ?');
    values.push(updates.type);
  }
  if (updates.gatewayHost !== undefined) {
    fields.push('gateway_host = ?');
    values.push(updates.gatewayHost);
  }
  if (updates.gatewayPort !== undefined) {
    fields.push('gateway_port = ?');
    values.push(updates.gatewayPort);
  }
  if (updates.clientId !== undefined) {
    fields.push('client_id = ?');
    values.push(updates.clientId);
  }
  if (updates.enabled !== undefined) {
    fields.push('enabled = ?');
    values.push(updates.enabled ? 1 : 0);
  }
  if (updates.displayName !== undefined) {
    fields.push('display_name = ?');
    values.push(updates.displayName);
  }
  if (updates.accentColour !== undefined) {
    fields.push('accent_colour = ?');
    values.push(updates.accentColour);
  }

  if (fields.length === 0) {
    return requireAccount(accountId);
  }

  values.push(accountId);

  database.prepare(`
    UPDATE accounts SET ${fields.join(', ')} WHERE id = ?
  `).run(...values);

  // Invalidate cache
  accountCache = null;

  return requireAccount(accountId);
}

/**
 * Delete an account.
 * CRITICAL: This will fail if any data references the account.
 *
 * @param {string} accountId - Account ID
 */
function deleteAccount(accountId) {
  rejectPlaceholder(accountId);

  const database = db.getDb();
  database.prepare('DELETE FROM accounts WHERE id = ?').run(accountId);

  // Invalidate cache
  accountCache = null;
}

/**
 * Force cache refresh.
 */
function invalidateCache() {
  accountCache = null;
}

/**
 * Get count of rows referencing the placeholder account.
 * Used for migration validation.
 *
 * @returns {number} Count of placeholder references
 */
function countPlaceholderReferences() {
  const database = db.getDb();

  // Check all tables that have account_id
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

  let total = 0;
  for (const table of tables) {
    try {
      const result = database.prepare(`
        SELECT COUNT(*) as count FROM ${table} WHERE account_id = 'MIGRATION_PLACEHOLDER'
      `).get();
      total += result.count;
    } catch (err) {
      // Table might not exist or not have account_id column yet
    }
  }

  return total;
}

module.exports = {
  // Types
  AccountType,
  AccountError,

  // Lookup
  getAccount,
  requireAccount,
  accountExists,

  // Validation
  isAccountEnabled,
  requireEnabledAccount,
  isPaperAccount,
  isLiveAccount,
  rejectPlaceholder,

  // Collections
  getAllAccounts,
  getEnabledAccounts,
  getAccountsByType,
  getEnabledAccountsByType,
  getPaperAccounts,
  getLiveAccounts,

  // Mutations
  createAccount,
  updateAccount,
  deleteAccount,

  // Cache
  invalidateCache,

  // Migration helpers
  countPlaceholderReferences
};
