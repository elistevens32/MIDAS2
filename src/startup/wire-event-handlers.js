'use strict';

/**
 * Wire Event Handlers - Phase 2
 *
 * Wire MARKET DATA event handlers for an account.
 *
 * SCOPE LIMITATION:
 * - Connection events are handled by ConnectionSupervisor
 * - Order events are handled by SessionRunner
 * - This module ONLY wires market data routing to subscription-manager
 *
 * Uses per-account pattern: dispatcher.on(accountId, ...)
 *
 * Standing Constraints:
 * - #7: All times UTC via clock.js
 * - #11: Events table is append-only
 */

const { dispatcher, EventType } = require('../broker/event-dispatcher');
const subscriptionManager = require('../data/subscription-manager');
const eventLog = require('../core/event-log');

// Track wired accounts to prevent double-wiring
const wiredAccounts = new Set();

// Store handlers for cleanup
const accountHandlers = new Map();

/**
 * Wire market data event handlers for an account.
 *
 * MUST be called after ConnectionSupervisor has registered IBKR listeners.
 *
 * @param {string} accountId - Account ID
 */
function wireMarketDataHandlers(accountId) {
  if (wiredAccounts.has(accountId)) {
    console.log(`[WIRE] Market data handlers already wired for ${accountId}`);
    return;
  }

  // Create named handler functions (required by Outcome C)
  function handleHistoricalData(event) {
    const { reqId, bar } = event;
    subscriptionManager.handleBar({ reqId, bar });
  }

  function handleHistoricalDataUpdate(event) {
    // Live bar updates use the same handler as historical data
    const { reqId, bar } = event;
    subscriptionManager.handleBar({ reqId, bar });
  }

  function handleHistoricalDataEnd(event) {
    const { reqId } = event;
    subscriptionManager.handleHistoricalDataEnd(reqId);
  }

  function handleMarketDataError(event) {
    // Only handle data-related errors (reqId > 0)
    // Connection errors (reqId <= 0) are handled by ConnectionSupervisor
    const { reqId, code, error } = event;
    if (reqId > 0) {
      subscriptionManager.handleError({ reqId, code, message: error?.message || String(error) });
    }
  }

  // Register handlers with dispatcher
  dispatcher.on(accountId, EventType.HISTORICAL_DATA, handleHistoricalData);
  dispatcher.on(accountId, EventType.HISTORICAL_DATA_UPDATE, handleHistoricalDataUpdate);
  dispatcher.on(accountId, EventType.HISTORICAL_DATA_END, handleHistoricalDataEnd);
  dispatcher.on(accountId, EventType.ERROR, handleMarketDataError);

  // Store handlers for cleanup
  accountHandlers.set(accountId, {
    [EventType.HISTORICAL_DATA]: handleHistoricalData,
    [EventType.HISTORICAL_DATA_UPDATE]: handleHistoricalDataUpdate,
    [EventType.HISTORICAL_DATA_END]: handleHistoricalDataEnd,
    [EventType.ERROR]: handleMarketDataError
  });

  wiredAccounts.add(accountId);
  console.log(`[WIRE] Market data handlers wired for ${accountId}`);

  // Log to events table if database is available
  try {
    eventLog.logEvent('market_data_handlers_wired', 'startup', {
      accountId,
      handlers: ['historicalData', 'historicalDataUpdate', 'historicalDataEnd', 'error']
    });
  } catch (e) {
    // Database may not be initialized during testing
  }
}

/**
 * Unwire market data event handlers for an account.
 *
 * @param {string} accountId - Account ID
 */
function unwireMarketDataHandlers(accountId) {
  if (!wiredAccounts.has(accountId)) {
    return;
  }

  const handlers = accountHandlers.get(accountId);
  if (handlers) {
    // Remove each handler explicitly (never removeAllListeners per Outcome C)
    for (const [eventType, handler] of Object.entries(handlers)) {
      dispatcher.off(accountId, eventType, handler);
    }
    accountHandlers.delete(accountId);
  }

  wiredAccounts.delete(accountId);
  console.log(`[WIRE] Market data handlers unwired for ${accountId}`);
}

/**
 * Check if market data handlers are wired for an account.
 *
 * @param {string} accountId - Account ID
 * @returns {boolean} True if wired
 */
function isWired(accountId) {
  return wiredAccounts.has(accountId);
}

/**
 * Get count of wired accounts.
 *
 * @returns {number} Number of wired accounts
 */
function getWiredCount() {
  return wiredAccounts.size;
}

/**
 * Reset all wired handlers (for testing).
 */
function reset() {
  for (const accountId of wiredAccounts) {
    unwireMarketDataHandlers(accountId);
  }
}

module.exports = {
  wireMarketDataHandlers,
  unwireMarketDataHandlers,
  isWired,
  getWiredCount,
  reset
};
