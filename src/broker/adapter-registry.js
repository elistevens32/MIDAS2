'use strict';

/**
 * Adapter Registry - Phase 2
 *
 * Central registry that resolves adapters by account ID. Each account has
 * exactly one adapter instance. The registry enforces:
 *
 * - One adapter per account
 * - No adapter for disabled accounts
 * - No adapter for the placeholder account
 * - Client ID collision detection at startup
 * - Live adapter blocked when IBKR_LIVE_ENABLED=false
 *
 * CRITICAL DESIGN DECISIONS:
 * 1. Adapters are created on demand, not at startup
 * 2. An unregistered account returns a clear error, not undefined
 * 3. The test adapter is only instantiated in test mode
 * 4. MIDAS_FORCE_ALL_PAPER overrides all account routing
 */

const accountRegistry = require('../core/account-registry');

// Adapter instances keyed by account ID
const adapters = new Map();

// Connection supervisors keyed by account ID
const supervisors = new Map();

// Whether the registry has been initialized
let initialized = false;

/**
 * Error thrown when adapter resolution fails.
 */
class AdapterError extends Error {
  constructor(message, code, accountId) {
    super(message);
    this.name = 'AdapterError';
    this.code = code;
    this.accountId = accountId;
  }
}

/**
 * Check if live trading is enabled.
 *
 * @returns {boolean} True if live trading is allowed
 */
function isLiveEnabled() {
  return process.env.IBKR_LIVE_ENABLED === 'true';
}

/**
 * Check if force-all-paper mode is active.
 *
 * @returns {boolean} True if all instances should route to paper
 */
function isForceAllPaper() {
  return process.env.MIDAS_FORCE_ALL_PAPER === 'true';
}

/**
 * Detect client ID collisions across all configured accounts.
 * CRITICAL: Must be called at startup before any adapters are created.
 *
 * @throws {AdapterError} If client ID collision detected
 */
function detectClientIdCollisions() {
  const accounts = accountRegistry.getEnabledAccounts();
  const clientIds = new Map();

  for (const account of accounts) {
    if (account.clientId == null) continue;

    const existing = clientIds.get(account.clientId);
    if (existing) {
      throw new AdapterError(
        `Client ID collision: accounts ${existing} and ${account.id} both use client_id ${account.clientId}`,
        'CLIENT_ID_COLLISION',
        account.id
      );
    }

    clientIds.set(account.clientId, account.id);
  }
}

/**
 * Initialize the adapter registry.
 * Must be called once at startup.
 *
 * @throws {AdapterError} If initialization fails
 */
function init() {
  if (initialized) {
    return;
  }

  // Detect client ID collisions
  detectClientIdCollisions();

  initialized = true;
  console.log('[AdapterRegistry] Initialized');
}

/**
 * Get an adapter for an account.
 *
 * @param {string} accountId - Account ID
 * @returns {Object} Adapter instance
 * @throws {AdapterError} If adapter cannot be resolved
 */
function getAdapter(accountId) {
  if (!initialized) {
    throw new AdapterError(
      'Adapter registry not initialized',
      'NOT_INITIALIZED',
      accountId
    );
  }

  // Check if already created
  if (adapters.has(accountId)) {
    return adapters.get(accountId);
  }

  // Validate account exists and is enabled
  const account = accountRegistry.getAccount(accountId);

  if (!account) {
    throw new AdapterError(
      `Account not found: ${accountId}`,
      'ACCOUNT_NOT_FOUND',
      accountId
    );
  }

  // Block placeholder account
  if (accountId === 'MIGRATION_PLACEHOLDER') {
    throw new AdapterError(
      'Cannot create adapter for MIGRATION_PLACEHOLDER account',
      'PLACEHOLDER_BLOCKED',
      accountId
    );
  }

  // Block disabled accounts
  if (!account.enabled) {
    throw new AdapterError(
      `Account is disabled: ${accountId}`,
      'ACCOUNT_DISABLED',
      accountId
    );
  }

  // Block live accounts when IBKR_LIVE_ENABLED=false
  if (account.type === 'live' && !isLiveEnabled()) {
    throw new AdapterError(
      `Live trading is disabled (IBKR_LIVE_ENABLED=false): ${accountId}`,
      'LIVE_DISABLED',
      accountId
    );
  }

  // Block test accounts in production
  if (account.type === 'test' && process.env.NODE_ENV === 'production') {
    throw new AdapterError(
      `Test adapter not allowed in production: ${accountId}`,
      'TEST_NOT_ALLOWED',
      accountId
    );
  }

  // Create the adapter
  const adapter = createAdapter(account);
  adapters.set(accountId, adapter);

  return adapter;
}

/**
 * Create an adapter for an account.
 *
 * @param {Object} account - Account configuration
 * @returns {Object} Adapter instance
 */
function createAdapter(account) {
  // If force-all-paper is active, override to paper adapter
  if (isForceAllPaper() && account.type === 'live') {
    console.warn(`[AdapterRegistry] MIDAS_FORCE_ALL_PAPER active, using paper for ${account.id}`);
    // Get the paper account to use instead
    const paperAccounts = accountRegistry.getEnabledAccountsByType('paper');
    if (paperAccounts.length === 0) {
      throw new AdapterError(
        'MIDAS_FORCE_ALL_PAPER active but no paper account configured',
        'NO_PAPER_ACCOUNT',
        account.id
      );
    }
    account = paperAccounts[0];
  }

  // Create the appropriate adapter type
  switch (account.type) {
    case 'paper':
    case 'live':
      return createIBKRAdapter(account);

    case 'test':
      return createTestAdapter(account);

    default:
      throw new AdapterError(
        `Unknown account type: ${account.type}`,
        'UNKNOWN_TYPE',
        account.id
      );
  }
}

/**
 * Create an IBKR adapter for paper or live trading.
 *
 * @param {Object} account - Account configuration
 * @returns {Object} IBKR adapter instance
 */
function createIBKRAdapter(account) {
  // Get or create the connection supervisor for this account
  const { ConnectionSupervisor } = require('./connection-supervisor');

  let supervisor = supervisors.get(account.id);
  if (!supervisor) {
    supervisor = new ConnectionSupervisor(account);
    supervisors.set(account.id, supervisor);
  }

  // Return the adapter interface
  return {
    accountId: account.id,
    accountType: account.type,
    supervisor,

    /**
     * Connect to IBKR Gateway.
     */
    connect() {
      return supervisor.connect();
    },

    /**
     * Disconnect from IBKR Gateway.
     */
    disconnect() {
      return supervisor.disconnect();
    },

    /**
     * Check if connected.
     */
    isConnected() {
      return supervisor.isReady();
    },

    /**
     * Get connection status.
     */
    getStatus() {
      return supervisor.getStatus();
    },

    /**
     * Get the IBApi instance for direct API calls.
     * CRITICAL: Use with caution - prefer typed methods.
     */
    getApi() {
      return supervisor.getApi();
    }
  };
}

/**
 * Create a test adapter for isolation testing.
 *
 * @param {Object} account - Account configuration
 * @returns {Object} Test adapter instance
 */
function createTestAdapter(account) {
  const { TestAdapter } = require('./test-adapter');
  return new TestAdapter(account);
}

/**
 * Check if an adapter exists for an account.
 *
 * @param {string} accountId - Account ID
 * @returns {boolean} True if adapter exists
 */
function hasAdapter(accountId) {
  return adapters.has(accountId);
}

/**
 * Get all registered adapters.
 *
 * @returns {Map} Map of account ID to adapter
 */
function getAllAdapters() {
  return new Map(adapters);
}

/**
 * Get all connection supervisors.
 *
 * @returns {Map} Map of account ID to supervisor
 */
function getAllSupervisors() {
  return new Map(supervisors);
}

/**
 * Get the effective account for an instance.
 * Handles MIDAS_FORCE_ALL_PAPER override.
 *
 * @param {string} declaredAccountId - Account ID declared by the instance
 * @returns {string} Effective account ID
 */
function getEffectiveAccount(declaredAccountId) {
  if (isForceAllPaper()) {
    const account = accountRegistry.getAccount(declaredAccountId);
    if (account && account.type === 'live') {
      const paperAccounts = accountRegistry.getEnabledAccountsByType('paper');
      if (paperAccounts.length > 0) {
        return paperAccounts[0].id;
      }
    }
  }
  return declaredAccountId;
}

/**
 * Disconnect all adapters and clean up.
 */
function shutdown() {
  for (const [accountId, supervisor] of supervisors) {
    try {
      supervisor.disconnect();
    } catch (err) {
      console.error(`[AdapterRegistry] Error disconnecting ${accountId}:`, err.message);
    }
  }

  adapters.clear();
  supervisors.clear();
  initialized = false;

  console.log('[AdapterRegistry] Shutdown complete');
}

/**
 * Get registry status for health reporting.
 *
 * @returns {Object} Registry status
 */
function getRegistryStatus() {
  const status = {
    initialized,
    liveEnabled: isLiveEnabled(),
    forceAllPaper: isForceAllPaper(),
    adapters: [],
    supervisors: []
  };

  for (const [accountId, adapter] of adapters) {
    status.adapters.push({
      accountId,
      type: adapter.accountType,
      connected: adapter.isConnected ? adapter.isConnected() : false
    });
  }

  for (const [accountId, supervisor] of supervisors) {
    const supervisorStatus = supervisor.getStatus();
    status.supervisors.push({
      accountId,
      connected: supervisorStatus.isReady,
      reconnecting: supervisorStatus.reconnectAttempts > 0,
      disconnectsToday: supervisorStatus.disconnectsToday
    });
  }

  return status;
}

module.exports = {
  AdapterError,
  init,
  getAdapter,
  hasAdapter,
  getAllAdapters,
  getAllSupervisors,
  getEffectiveAccount,
  isLiveEnabled,
  isForceAllPaper,
  detectClientIdCollisions,
  getRegistryStatus,
  shutdown
};
