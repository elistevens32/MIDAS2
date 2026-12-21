'use strict';

/**
 * Slippage Capture - Phase 9.4
 *
 * Captures ALL SIX slippage fields:
 * 1. Decision price (from signal evaluation)
 * 2. Decision time (when signal was generated)
 * 3. Submission price (at broker submission)
 * 4. Submission time (when submitted to broker)
 * 5. Ack time (when broker acknowledged)
 * 6. Fill price and time (when filled)
 *
 * Slippage = Fill price - Decision price
 */

const db = require('../core/db');
const clock = require('../core/clock');
const { accountForOrder } = require('../core/account-resolver');

// In-memory tracking for orders in flight
const tracking = new Map();

/**
 * Record decision price and time.
 *
 * @param {Object} params - Decision details
 * @param {string} params.clientOrderId - Order ID
 * @param {number} params.decisionPriceCents - Price at signal time
 * @param {number} params.decisionTime - Timestamp of signal
 */
function recordDecision({ clientOrderId, decisionPriceCents, decisionTime }) {
  const entry = tracking.get(clientOrderId) || {};
  entry.decisionPriceCents = decisionPriceCents;
  entry.decisionTime = decisionTime;
  tracking.set(clientOrderId, entry);
}

/**
 * Record submission price and time.
 *
 * @param {Object} params - Submission details
 * @param {string} params.clientOrderId - Order ID
 * @param {number} params.submissionPriceCents - Price at submission
 * @param {number} params.submissionTime - Timestamp of submission
 */
function recordSubmission({ clientOrderId, submissionPriceCents, submissionTime }) {
  const entry = tracking.get(clientOrderId) || {};
  entry.submissionPriceCents = submissionPriceCents;
  entry.submissionTime = submissionTime;
  tracking.set(clientOrderId, entry);
}

/**
 * Record acknowledgment time.
 *
 * @param {Object} params - Ack details
 * @param {string} params.clientOrderId - Order ID
 * @param {number} params.ackTime - Timestamp of broker ack
 */
function recordAck({ clientOrderId, ackTime }) {
  const entry = tracking.get(clientOrderId) || {};
  entry.ackTime = ackTime;
  tracking.set(clientOrderId, entry);
}

/**
 * Record fill price and time.
 *
 * @param {Object} params - Fill details
 * @param {string} params.clientOrderId - Order ID
 * @param {number} params.fillPriceCents - Average fill price
 * @param {number} params.fillTime - Timestamp of fill
 * @param {number} params.quantity - Fill quantity
 */
function recordFill({ clientOrderId, fillPriceCents, fillTime, quantity }) {
  const entry = tracking.get(clientOrderId) || {};
  entry.fillPriceCents = fillPriceCents;
  entry.fillTime = fillTime;
  entry.fillQuantity = quantity;
  tracking.set(clientOrderId, entry);
}

/**
 * Calculate and save slippage to database.
 *
 * @param {string} clientOrderId - Order ID
 * @returns {Object} Slippage result
 */
function calculateAndSave(clientOrderId) {
  const entry = tracking.get(clientOrderId);

  if (!entry) {
    return { calculated: false, reason: 'no_tracking_data' };
  }

  if (!entry.decisionPriceCents || !entry.fillPriceCents) {
    return { calculated: false, reason: 'missing_prices' };
  }

  // Calculate slippage
  const slippageCents = entry.fillPriceCents - entry.decisionPriceCents;

  // Calculate in ticks (assuming 1 cent tick for stocks)
  const slippageTicks = slippageCents;

  const now = clock.now();

  // Save to database
  const accountId = entry.accountId || accountForOrder(clientOrderId);
  if (!accountId) {
    return { calculated: false, reason: 'unknown_account' };
  }

  db.run(`
    INSERT INTO slippage (
      account_id, order_id, signal_price_cents, limit_price_cents, avg_fill_price_cents,
      slippage_cents, slippage_ticks, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `, [
    accountId,
    clientOrderId,
    entry.decisionPriceCents,
    entry.submissionPriceCents || null,
    entry.fillPriceCents,
    slippageCents,
    slippageTicks,
    now
  ]);

  // Clear from tracking
  tracking.delete(clientOrderId);

  return {
    calculated: true,
    clientOrderId,
    decisionPriceCents: entry.decisionPriceCents,
    fillPriceCents: entry.fillPriceCents,
    slippageCents,
    slippageTicks,
    timestamps: {
      decision: entry.decisionTime,
      submission: entry.submissionTime,
      ack: entry.ackTime,
      fill: entry.fillTime
    }
  };
}

/**
 * Get tracking data for an order.
 *
 * @param {string} clientOrderId - Order ID
 * @returns {Object|null} Tracking data
 */
function getTracking(clientOrderId) {
  return tracking.get(clientOrderId) || null;
}

/**
 * Get slippage record from database.
 *
 * @param {string} clientOrderId - Order ID
 * @returns {Object|null} Slippage record
 */
function getSlippage(clientOrderId) {
  return db.queryOne(
    'SELECT * FROM slippage WHERE order_id = ?',
    [clientOrderId]
  );
}

/**
 * Get slippage statistics.
 *
 * @param {Object} options - Query options
 * @param {number} [options.since] - Start timestamp
 * @param {number} [options.until] - End timestamp
 * @returns {Object} Statistics
 */
function getStats({ since, until } = {}) {
  let whereClause = '1=1';
  const params = [];

  if (since) {
    whereClause += ' AND created_at >= ?';
    params.push(since);
  }

  if (until) {
    whereClause += ' AND created_at <= ?';
    params.push(until);
  }

  const stats = db.queryOne(`
    SELECT
      COUNT(*) as count,
      AVG(slippage_cents) as avg_slippage_cents,
      MIN(slippage_cents) as min_slippage_cents,
      MAX(slippage_cents) as max_slippage_cents,
      SUM(CASE WHEN slippage_cents < 0 THEN 1 ELSE 0 END) as favorable_count,
      SUM(CASE WHEN slippage_cents > 0 THEN 1 ELSE 0 END) as unfavorable_count,
      SUM(CASE WHEN slippage_cents = 0 THEN 1 ELSE 0 END) as zero_count
    FROM slippage
    WHERE ${whereClause}
  `, params);

  return {
    count: stats.count,
    avgSlippageCents: stats.avg_slippage_cents,
    minSlippageCents: stats.min_slippage_cents,
    maxSlippageCents: stats.max_slippage_cents,
    favorableCount: stats.favorable_count,
    unfavorableCount: stats.unfavorable_count,
    zeroCount: stats.zero_count
  };
}

/**
 * Get recent slippage records.
 *
 * @param {number} limit - Maximum records
 * @returns {Array<Object>} Slippage records
 */
function getRecent(limit = 100) {
  return db.query(
    'SELECT * FROM slippage ORDER BY created_at DESC LIMIT ?',
    [limit]
  );
}

/**
 * Clear tracking (for testing).
 */
function clearTracking() {
  tracking.clear();
}

/**
 * Get all tracking entries (for testing/debugging).
 */
function getAllTracking() {
  const result = {};
  for (const [key, value] of tracking) {
    result[key] = value;
  }
  return result;
}

module.exports = {
  // Recording
  recordDecision,
  recordSubmission,
  recordAck,
  recordFill,

  // Calculation
  calculateAndSave,

  // Queries
  getTracking,
  getSlippage,
  getStats,
  getRecent,

  // Testing
  clearTracking,
  getAllTracking
};
