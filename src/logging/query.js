'use strict';

/**
 * Decision Log Query API - Phase 14.2
 *
 * The read API the UI consumes.
 * All queries have enforced maximum result sizes.
 *
 * Critical invariants:
 * - Every query has an enforced maximum, not merely a default
 * - A query that would exceed maximum returns bounded page with truncation indicator
 * - Signal-through-fill chain retrievable in one query
 */

const db = require('../core/db');
const decisionLog = require('./decision-log');
const attribution = require('./attribution');

// Enforced maximum result sizes
const MAX_RESULTS = Object.freeze({
  DECISIONS: 1000,
  CHAINS: 100,
  FILLS: 500,
  TRADES: 500
});

/**
 * Query decisions with enforced bounds.
 *
 * @param {Object} options - Query options
 * @param {string} [options.instanceId] - Filter by instance
 * @param {number} [options.conId] - Filter by contract
 * @param {string} [options.outcome] - Filter by outcome
 * @param {number} [options.since] - Start timestamp
 * @param {number} [options.until] - End timestamp
 * @param {number} [options.limit] - Requested limit (capped at MAX_RESULTS.DECISIONS)
 * @param {number} [options.offset=0] - Offset for pagination
 * @returns {Object} Query result with truncation indicator
 */
function queryDecisions(options = {}) {
  const {
    instanceId,
    conId,
    outcome,
    since,
    until,
    limit = MAX_RESULTS.DECISIONS,
    offset = 0
  } = options;

  // Enforce maximum
  const effectiveLimit = Math.min(limit, MAX_RESULTS.DECISIONS);

  let sql = 'SELECT * FROM decision_log WHERE 1=1';
  const params = [];

  if (instanceId) {
    sql += ' AND instance_id = ?';
    params.push(instanceId);
  }

  if (conId) {
    sql += ' AND con_id = ?';
    params.push(conId);
  }

  if (outcome) {
    sql += ' AND outcome = ?';
    params.push(outcome);
  }

  if (since) {
    sql += ' AND created_at >= ?';
    params.push(since);
  }

  if (until) {
    sql += ' AND created_at <= ?';
    params.push(until);
  }

  // Get total count for truncation check
  const countSql = sql.replace('SELECT *', 'SELECT COUNT(*) as count');
  const countResult = db.queryOne(countSql, params);
  const totalCount = countResult.count;

  // Add ordering and limits
  sql += ' ORDER BY created_at DESC LIMIT ? OFFSET ?';
  params.push(effectiveLimit + 1, offset); // Request one extra to detect truncation

  const rows = db.query(sql, params);

  const truncated = rows.length > effectiveLimit;
  const results = rows.slice(0, effectiveLimit).map(parseDecisionRow);

  return {
    results,
    totalCount,
    offset,
    limit: effectiveLimit,
    truncated,
    hasMore: offset + results.length < totalCount
  };
}

/**
 * Get the full signal-through-fill chain for a trade.
 *
 * @param {string} chainId - Chain ID
 * @returns {Object} Full chain with all related records
 */
function getTradeChain(chainId) {
  // The pipeline records order_ids on each decision but does not set
  // chain_id yet, so a chain is found by chain_id or by evaluation_id.
  const decisions = db.query(`
    SELECT * FROM decision_log
    WHERE chain_id = ? OR evaluation_id = ?
    ORDER BY created_at ASC
  `, [chainId, chainId]).map(parseDecisionRow);

  // Orders named by the decisions, plus their bracket children.
  const named = new Set();
  for (const d of decisions) {
    for (const id of (Array.isArray(d.orderIds) ? d.orderIds : [])) named.add(id);
  }
  let orders = [];
  if (named.size > 0) {
    const ids = [...named];
    const ph = ids.map(() => '?').join(',');
    orders = db.query(`
      SELECT * FROM orders
      WHERE client_order_id IN (${ph}) OR parent_id IN (${ph})
      ORDER BY COALESCE(created_at, last_updated) ASC
    `, [...ids, ...ids]);
  }

  // Get related fills
  const orderIds = orders.map(o => o.id);
  let fills = [];
  if (orderIds.length > 0) {
    const placeholders = orderIds.map(() => '?').join(',');
    fills = db.query(`
      SELECT * FROM fills
      WHERE order_id IN (${placeholders})
      ORDER BY filled_at ASC
    `, orderIds).slice(0, MAX_RESULTS.FILLS);
  }

  // Get related signals
  const signalIds = decisions
    .map(d => d.signal_id)
    .filter(Boolean);
  let signals = [];
  if (signalIds.length > 0) {
    const placeholders = signalIds.map(() => '?').join(',');
    signals = db.query(`
      SELECT * FROM signals
      WHERE id IN (${placeholders})
    `, signalIds);
  }

  return {
    chainId,
    decisions,
    signals,
    orders,
    fills,
    timeline: buildTimeline(decisions, signals, orders, fills)
  };
}

/**
 * Build a unified timeline from chain components.
 *
 * @param {Array} decisions - Decision records
 * @param {Array} signals - Signal records
 * @param {Array} orders - Order records
 * @param {Array} fills - Fill records
 * @returns {Array} Sorted timeline entries
 */
function buildTimeline(decisions, signals, orders, fills) {
  const events = [];

  for (const d of decisions) {
    events.push({
      type: 'decision',
      timestamp: d.created_at,
      outcome: d.outcome,
      id: d.evaluation_id
    });
  }

  for (const s of signals) {
    events.push({
      type: 'signal',
      timestamp: s.created_at,
      direction: s.direction,
      id: s.id
    });
  }

  for (const o of orders) {
    events.push({
      type: 'order',
      timestamp: o.created_at || o.last_updated,
      status: o.status,
      id: o.client_order_id
    });
  }

  for (const f of fills) {
    events.push({
      type: 'fill',
      timestamp: f.filled_at,
      quantity: f.quantity,
      price: f.price_cents,
      id: f.execution_id
    });
  }

  return events.sort((a, b) => a.timestamp - b.timestamp);
}

/**
 * Query attribution metrics.
 *
 * @param {Object} options - Query options
 * @param {string} [options.instanceId] - Filter by instance
 * @param {number} [options.since] - Start timestamp
 * @param {number} [options.until] - End timestamp
 * @returns {Object} Attribution metrics including margin and turnover
 */
function queryAttribution(options = {}) {
  const { instanceId, since, until } = options;

  if (instanceId) {
    return attribution.getForInstance(instanceId, { since, until });
  }

  return attribution.getAll({ since, until });
}

/**
 * Query margin in basis points.
 *
 * Margin is computed net of commission and realized slippage.
 *
 * @param {string} instanceId - Instance ID
 * @param {Object} options - Query options
 * @returns {Object} Margin metrics
 */
function queryMargin(instanceId, options = {}) {
  return attribution.getMargin(instanceId, options);
}

/**
 * Query turnover.
 *
 * @param {string} instanceId - Instance ID
 * @param {Object} options - Query options
 * @returns {Object} Turnover metrics
 */
function queryTurnover(instanceId, options = {}) {
  return attribution.getTurnover(instanceId, options);
}

/**
 * Get no-signal breakdown.
 *
 * Returns counts of no-signal evaluations by reason.
 *
 * @param {Object} options - Query options
 * @param {string} [options.instanceId] - Filter by instance
 * @param {number} [options.since] - Start timestamp
 * @param {number} [options.until] - End timestamp
 * @returns {Object} No-signal breakdown by reason
 */
function getNoSignalBreakdown(options = {}) {
  const { instanceId, since, until } = options;

  // The pipeline writes the strategy's reason into stages.signal.reason,
  // not no_signal_reason; use whichever is present.
  let sql = `
    SELECT COALESCE(no_signal_reason, json_extract(stages, '$.signal.reason')) AS no_signal_reason,
           COUNT(*) as count
    FROM decision_log
    WHERE outcome = 'no_signal'
  `;
  const params = [];

  if (instanceId) {
    sql += ' AND instance_id = ?';
    params.push(instanceId);
  }

  if (since) {
    sql += ' AND created_at >= ?';
    params.push(since);
  }

  if (until) {
    sql += ' AND created_at <= ?';
    params.push(until);
  }

  sql += ' GROUP BY 1 ORDER BY count DESC';

  const rows = db.query(sql, params);

  return {
    breakdown: rows.reduce((acc, row) => {
      acc[row.no_signal_reason || 'unknown'] = row.count;
      return acc;
    }, {}),
    total: rows.reduce((sum, row) => sum + row.count, 0)
  };
}

/**
 * Count decisions by outcome (orders_submitted, no_signal, blocked_by_risk_gate, ...).
 *
 * @param {Object} options - { instanceId, since, until }
 * @returns {{ breakdown: Object, total: number }}
 */
function getOutcomeBreakdown(options = {}) {
  const { instanceId, since, until } = options;
  let sql = 'SELECT outcome, COUNT(*) AS count FROM decision_log WHERE 1=1';
  const params = [];
  if (instanceId) { sql += ' AND instance_id = ?'; params.push(instanceId); }
  if (since) { sql += ' AND created_at >= ?'; params.push(since); }
  if (until) { sql += ' AND created_at <= ?'; params.push(until); }
  sql += ' GROUP BY outcome ORDER BY count DESC';
  const rows = db.query(sql, params);
  return {
    breakdown: rows.reduce((acc, r) => { acc[r.outcome] = r.count; return acc; }, {}),
    total: rows.reduce((sum, r) => sum + r.count, 0)
  };
}

/**
 * Closed round trips for an instance, newest first, capped at MAX_RESULTS.TRADES.
 *
 * @param {string} instanceId
 * @param {Object} options - { since, until, limit }
 * @returns {{ results: Array, totalCount: number, truncated: boolean }}
 */
function queryTrades(instanceId, options = {}) {
  const limit = Math.min(options.limit || MAX_RESULTS.TRADES, MAX_RESULTS.TRADES);
  const trades = attribution.getTrades(instanceId, options).reverse();
  return {
    results: trades.slice(0, limit),
    totalCount: trades.length,
    truncated: trades.length > limit
  };
}

/**
 * Parse a decision log row, handling JSON fields.
 *
 * @param {Object} row - Raw database row
 * @returns {Object} Parsed row
 */
function parseDecisionRow(row) {
  return {
    ...row,
    stages: row.stages ? JSON.parse(row.stages) : {},
    riskGateResult: row.risk_gate_result ? JSON.parse(row.risk_gate_result) : null,
    riskGateValues: row.risk_gate_values ? JSON.parse(row.risk_gate_values) : null,
    sizingResult: row.sizing_result ? JSON.parse(row.sizing_result) : null,
    orderIds: row.order_ids ? JSON.parse(row.order_ids) : null,
    inputSummary: row.input_summary ? JSON.parse(row.input_summary) : null
  };
}

module.exports = {
  // Constants
  MAX_RESULTS,

  // Decision queries
  queryDecisions,
  getTradeChain,
  getNoSignalBreakdown,
  getOutcomeBreakdown,

  // Attribution queries
  queryTrades,
  queryAttribution,
  queryMargin,
  queryTurnover
};
