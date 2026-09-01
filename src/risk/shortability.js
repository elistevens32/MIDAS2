'use strict';

/**
 * Shortability Check - Phase 12.4
 *
 * Pre-trade checks for short entries:
 * 1. Locate check - shares available to borrow
 * 2. SSR status - Reg SHO short sale restriction
 *
 * An SSR rejection is handled gracefully and NOT retried.
 * SSR lasts until the next day's close.
 */

const db = require('../core/db');
const clock = require('../core/clock');

// Hard-to-borrow threshold (annual fee)
const HTB_THRESHOLD = 0.10; // 10% annual

// SSR cache (persists for the day)
let ssrCache = new Map();
let ssrCacheDate = null;

// Shortable cache
let shortableCache = new Map();

/**
 * Check if a short entry is allowed.
 *
 * @param {string} symbol - Symbol
 * @param {number} quantity - Quantity to short
 * @returns {Object} Check result
 */
function check(symbol, quantity) {
  // 1. Check shortable status
  const shortable = isShortable(symbol);
  if (!shortable.allowed) {
    return {
      allowed: false,
      reason: 'not_shortable',
      detail: shortable.reason
    };
  }

  // 2. Check SSR status
  const ssr = checkSSR(symbol);
  if (ssr.active) {
    return {
      allowed: false,
      reason: 'ssr_active',
      ssrEndsAt: ssr.endsAt,
      detail: 'Short sale restricted (SSR) - do not retry'
    };
  }

  // 3. Check available shares (if we have locate info)
  const locate = getLocateInfo(symbol);
  if (locate && locate.availableShares < quantity) {
    return {
      allowed: false,
      reason: 'insufficient_shares',
      available: locate.availableShares,
      requested: quantity
    };
  }

  // 4. Check borrow fee and flag HTB
  const borrowFee = locate ? locate.borrowFeeAnnual : null;
  const isHtb = borrowFee !== null && borrowFee > HTB_THRESHOLD;

  return {
    allowed: true,
    borrowFeeAnnual: borrowFee,
    isHardToBorrow: isHtb,
    locateId: locate ? locate.locateId : null
  };
}

/**
 * Check if symbol is shortable.
 *
 * @param {string} symbol - Symbol
 * @returns {Object} Shortable status
 */
function isShortable(symbol) {
  // Check cache first
  if (shortableCache.has(symbol)) {
    return shortableCache.get(symbol);
  }

  // Check instruments table
  const instrument = db.queryOne(`
    SELECT shortable FROM instruments WHERE symbol = ?
  `, [symbol]);

  const result = {
    allowed: instrument ? instrument.shortable === 1 : true, // Default to true if unknown
    reason: instrument?.shortable === 0 ? 'Marked non-shortable' : null
  };

  shortableCache.set(symbol, result);
  return result;
}

/**
 * Check SSR (Reg SHO short sale restriction) status.
 *
 * After a 10% intraday drop from previous close, short sales are
 * restricted to at-or-above the bid for the remainder of that day
 * and the next full trading day.
 *
 * @param {string} symbol - Symbol
 * @returns {Object} SSR status
 */
function checkSSR(symbol) {
  const now = clock.now();
  const today = clock.toDate(now).toISOString().split('T')[0];

  // Clear stale cache
  if (ssrCacheDate !== today) {
    ssrCache.clear();
    ssrCacheDate = today;
  }

  // Check cache
  if (ssrCache.has(symbol)) {
    return ssrCache.get(symbol);
  }

  // Check database for SSR events
  const ssr = db.queryOne(`
    SELECT * FROM market_events
    WHERE type = 'ssr' AND name = ?
    AND date >= DATE(?, '-1 day')
    ORDER BY date DESC
    LIMIT 1
  `, [symbol, today]);

  let result;
  if (ssr) {
    // SSR lasts until next day close
    const ssrDate = clock.toDate(ssr.date);
    const nextDayClose = clock.toDate(ssrDate);
    nextDayClose.setDate(nextDayClose.getDate() + 1);
    nextDayClose.setHours(16, 0, 0, 0); // 4 PM

    result = {
      active: now < nextDayClose.getTime(),
      triggeredAt: ssr.date,
      endsAt: nextDayClose.toISOString()
    };
  } else {
    result = { active: false };
  }

  ssrCache.set(symbol, result);
  return result;
}

/**
 * Record SSR trigger for a symbol.
 *
 * @param {string} symbol - Symbol
 */
function recordSSRTrigger(symbol) {
  const now = clock.now();
  const today = clock.toDate(now).toISOString().split('T')[0];

  db.run(`
    INSERT OR REPLACE INTO market_events (date, type, name, event_time, source, fetched_at)
    VALUES (?, 'ssr', ?, ?, 'detected', ?)
  `, [today, symbol, clock.toDate(now).toISOString(), now]);

  // Clear cache for this symbol
  ssrCache.delete(symbol);
}

/**
 * Get locate info for a symbol.
 *
 * In production, this would come from broker API.
 * For now, returns cached data if available.
 *
 * @param {string} symbol - Symbol
 * @returns {Object|null} Locate info
 */
function getLocateInfo(symbol) {
  // Check for recent shortability data
  const instrument = db.queryOne(`
    SELECT * FROM instruments WHERE symbol = ?
  `, [symbol]);

  if (!instrument) {
    return null;
  }

  // Simulated locate info based on instrument data
  return {
    symbol,
    availableShares: instrument.shortable ? 100000 : 0,
    borrowFeeAnnual: 0.005, // 0.5% default
    locateId: `loc-${symbol}-${clock.now()}`
  };
}

/**
 * Update shortability info.
 *
 * @param {string} symbol - Symbol
 * @param {Object} info - Shortability info
 */
function updateShortability(symbol, info) {
  const now = clock.now();

  db.run(`
    UPDATE instruments
    SET shortable = ?, last_updated = ?
    WHERE symbol = ?
  `, [info.shortable ? 1 : 0, now, symbol]);

  // Update cache
  shortableCache.set(symbol, {
    allowed: info.shortable,
    reason: info.shortable ? null : info.reason
  });
}

/**
 * Handle short rejection from broker.
 *
 * @param {Object} rejection - Rejection details
 * @returns {Object} Handling result
 */
function handleRejection(rejection) {
  if (rejection.reason === 'SHORT_SALE_RESTRICTED' ||
      rejection.reason === 'SSR') {
    // SSR - do not retry
    recordSSRTrigger(rejection.symbol);
    return {
      retry: false,
      reason: 'ssr_active',
      message: 'Short rejected due to SSR - do not retry'
    };
  }

  if (rejection.reason === 'NO_SHARES_AVAILABLE' ||
      rejection.reason === 'LOCATE_REQUIRED') {
    // Shares not available - may be retryable later
    updateShortability(rejection.symbol, { shortable: false, reason: rejection.reason });
    return {
      retry: false,
      reason: 'no_shares',
      message: 'No shares available for shorting'
    };
  }

  // Unknown rejection - log and don't retry
  return {
    retry: false,
    reason: 'unknown',
    message: rejection.message
  };
}

/**
 * Clear caches (for testing or daily reset).
 */
function clearCaches() {
  ssrCache.clear();
  ssrCacheDate = null;
  shortableCache.clear();
}

/**
 * Reset module state (for testing).
 */
function reset() {
  clearCaches();
}

module.exports = {
  check,
  isShortable,
  checkSSR,
  recordSSRTrigger,
  getLocateInfo,
  updateShortability,
  handleRejection,
  clearCaches,
  reset,
  HTB_THRESHOLD
};
