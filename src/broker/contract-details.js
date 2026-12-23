'use strict';

/**
 * Contract Details Fetcher - Phase 5.2
 *
 * Fetches contract details from IBKR via reqContractDetails.
 * Handles ambiguous resolution and failed lookups.
 *
 * Critical invariants:
 * - Ambiguous resolution (multiple contracts) refuses trading and logs
 * - Failed resolution refuses trading for that symbol; others continue
 * - Resolution happens once; downstream uses conId
 * - Daily refresh scheduled via scheduled tasks
 *
 * Standing Constraints applied:
 * - #27: Contract identity is con_id
 */

const db = require('../core/db');
const clock = require('../core/clock');
const instrumentSpec = require('./instrument-spec');
const contractRef = require('../core/contract-ref');

// Resolution results
const RESOLUTION = {
  SUCCESS: 'success',
  AMBIGUOUS: 'ambiguous',
  NOT_FOUND: 'not_found',
  ERROR: 'error'
};

// Track resolution attempts
const resolutionLog = [];

/**
 * Log a resolution attempt.
 *
 * @param {Object} entry - Resolution log entry
 */
function logResolution(entry) {
  const now = clock.now();
  resolutionLog.push({ ...entry, timestamp: now });

  // Also record in events table for persistence
  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [
    'contract_resolution',
    'contract-details',
    JSON.stringify(entry),
    now
  ]);
}

/**
 * Get recent resolution log entries.
 *
 * @param {number} [limit=100] - Maximum entries
 * @returns {Array<Object>} Recent resolution entries
 */
function getResolutionLog(limit = 100) {
  return resolutionLog.slice(-limit);
}

/**
 * Clear resolution log (for testing).
 */
function clearResolutionLog() {
  resolutionLog.length = 0;
}

/**
 * Process contract details from IBKR callback.
 *
 * Called when reqContractDetails returns results.
 *
 * @param {string} symbol - The symbol that was resolved
 * @param {Array<Object>} contracts - Array of contract details from IBKR
 * @returns {Object} Resolution result
 */
function processContractDetails(symbol, contracts) {
  // No contracts found
  if (!contracts || contracts.length === 0) {
    logResolution({
      symbol,
      result: RESOLUTION.NOT_FOUND,
      contractCount: 0,
      message: `No contracts found for symbol ${symbol}`
    });

    return {
      result: RESOLUTION.NOT_FOUND,
      symbol,
      error: `No contracts found for symbol ${symbol}`
    };
  }

  // Ambiguous - multiple contracts
  if (contracts.length > 1) {
    logResolution({
      symbol,
      result: RESOLUTION.AMBIGUOUS,
      contractCount: contracts.length,
      conIds: contracts.map(c => c.conId),
      message: `Ambiguous: ${contracts.length} contracts found for symbol ${symbol}`
    });

    return {
      result: RESOLUTION.AMBIGUOUS,
      symbol,
      contractCount: contracts.length,
      conIds: contracts.map(c => c.conId),
      error: `Symbol ${symbol} is ambiguous: ${contracts.length} contracts returned. Refusing for trading.`
    };
  }

  // Single contract - success
  const contract = contracts[0];

  // Stored through core/contract-ref, the one writer of the instruments
  // table for contract data (Hookup Plan H5.5). With liquidHours (the regular
  // session) the hours are kept as an object; the session provider reads both.
  const tradingHours = contract.liquidHours
    ? { liquidHours: contract.liquidHours, tradingHours: contract.tradingHours || null, timeZoneId: contract.timeZoneId || null }
    : (contract.tradingHours || null);
  const existed = contractRef.exists(contract.conId);
  contractRef.upsert({
    conId: contract.conId,
    symbol: symbol,
    secType: contract.secType || 'STK',
    exchange: contract.exchange || contract.primaryExchange,
    currency: contract.currency || 'USD',
    multiplier: Number(contract.multiplier) || 1,
    tickSizeCents: Math.max(1, Math.round((contract.minTick || 0.01) * 100)),
    marginRequirement: contract.marginRequirement ?? null,
    shortable: contract.shortable !== false,
    tradingHours
  });
  const upsertResult = { action: existed ? 'update' : 'insert' };

  logResolution({
    symbol,
    result: RESOLUTION.SUCCESS,
    conId: contract.conId,
    action: upsertResult.action,
    message: `Resolved ${symbol} to conId ${contract.conId}`
  });

  return {
    result: RESOLUTION.SUCCESS,
    symbol,
    conId: contract.conId,
    action: upsertResult.action
  };
}

/**
 * Handle contract details error from IBKR.
 *
 * @param {string} symbol - The symbol that failed
 * @param {Error|string} error - The error
 * @returns {Object} Resolution result
 */
function handleContractDetailsError(symbol, error) {
  const errorMessage = error instanceof Error ? error.message : String(error);

  logResolution({
    symbol,
    result: RESOLUTION.ERROR,
    message: `Error resolving ${symbol}: ${errorMessage}`
  });

  return {
    result: RESOLUTION.ERROR,
    symbol,
    error: errorMessage
  };
}

/**
 * Build a contract object for reqContractDetails request.
 *
 * @param {Object} config - Symbol config from instruments.yaml
 * @returns {Object} Contract object for IBKR API
 */
function buildContractRequest(config) {
  return {
    symbol: config.symbol,
    secType: config.secType || 'STK',
    exchange: config.exchange || 'SMART',
    currency: config.currency || 'USD'
  };
}

/**
 * Get the conId for a symbol (if already resolved).
 *
 * @param {string} symbol - Symbol to look up
 * @returns {number|null} conId or null if not resolved
 */
function getConId(symbol) {
  const instrument = instrumentSpec.getBySymbol(symbol);
  return instrument ? instrument.con_id : null;
}

/**
 * Check if a symbol has been resolved.
 *
 * @param {string} symbol - Symbol to check
 * @returns {boolean} True if resolved
 */
function isResolved(symbol) {
  return getConId(symbol) !== null;
}

/**
 * Get resolution status for all configured symbols.
 *
 * @param {Array<Object>} configuredSymbols - Symbol configs from instruments.yaml
 * @returns {Object} Resolution status
 */
function getResolutionStatus(configuredSymbols) {
  const resolved = [];
  const pending = [];
  const failed = [];

  for (const config of configuredSymbols) {
    const instrument = instrumentSpec.getBySymbol(config.symbol);

    if (instrument) {
      resolved.push({
        symbol: config.symbol,
        conId: instrument.con_id,
        lastUpdated: instrument.last_updated
      });
    } else {
      // Check if we have a failure logged
      const failLog = resolutionLog.find(
        l => l.symbol === config.symbol &&
          (l.result === RESOLUTION.ERROR ||
           l.result === RESOLUTION.AMBIGUOUS ||
           l.result === RESOLUTION.NOT_FOUND)
      );

      if (failLog) {
        failed.push({
          symbol: config.symbol,
          result: failLog.result,
          message: failLog.message
        });
      } else {
        pending.push(config.symbol);
      }
    }
  }

  return {
    resolved,
    pending,
    failed,
    allResolved: pending.length === 0 && failed.length === 0,
    readyCount: resolved.length,
    totalCount: configuredSymbols.length
  };
}

/**
 * Check if refresh is needed (daily refresh).
 *
 * @param {number} maxAgeMs - Maximum age before refresh needed
 * @returns {Array<Object>} Instruments needing refresh
 */
function getRefreshNeeded(maxAgeMs = 24 * 60 * 60 * 1000) {
  return instrumentSpec.getStale(maxAgeMs);
}

/**
 * Mark instrument as needing refresh.
 * Used when trading hours data might be stale.
 *
 * @param {number} conId - Contract ID
 */
function markForRefresh(conId) {
  // Set last_updated to a long time ago
  db.run(
    'UPDATE instruments SET last_updated = 0 WHERE con_id = ?',
    [conId]
  );
}

module.exports = {
  // Resolution processing
  processContractDetails,
  handleContractDetailsError,
  buildContractRequest,

  // Resolution status
  getConId,
  isResolved,
  getResolutionStatus,

  // Refresh management
  getRefreshNeeded,
  markForRefresh,

  // Logging
  getResolutionLog,
  clearResolutionLog,
  logResolution,

  // Constants
  RESOLUTION
};
