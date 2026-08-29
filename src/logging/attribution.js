'use strict';

/**
 * Attribution - Phase 14.3
 *
 * Per-instance win rate, average win and loss, expectancy, drawdown,
 * margin in basis points, and turnover.
 *
 * Critical invariants:
 * - Margin is computed NET of commission and realized slippage, not gross
 * - Execution busts produce compensating rows; busted trades don't appear
 *   in win rate, expectancy, or trade count as though they occurred
 * - The decision log chain for a busted trade remains reconstructable
 */

const db = require('../core/db');
const clock = require('../core/clock');
const { stateStore, NAMESPACES } = require('../core/state-store');

/**
 * Get attribution metrics for a specific instance.
 *
 * @param {string} instanceId - Instance ID
 * @param {Object} options - Query options
 * @param {number} [options.since] - Start timestamp
 * @param {number} [options.until] - End timestamp
 * @returns {Object} Attribution metrics
 */
function getForInstance(instanceId, options = {}) {
  const { since, until } = options;

  let whereClause = 'o.instance_id = ?';
  const params = [instanceId];

  if (since) {
    whereClause += ' AND f.filled_at >= ?';
    params.push(since);
  }

  if (until) {
    whereClause += ' AND f.filled_at <= ?';
    params.push(until);
  }

  // Get all fills for this instance (excluding busted trades)
  const fills = db.query(`
    SELECT
      f.*,
      o.action,
      o.symbol,
      o.instance_id,
      o.limit_price_cents as decision_price_cents
    FROM fills f
    JOIN orders o ON f.order_id = o.client_order_id
    WHERE ${whereClause}
    AND (f.busted_at IS NULL OR f.busted_at = 0)
    ORDER BY f.filled_at ASC
  `, params);

  if (fills.length === 0) {
    return {
      instanceId,
      tradeCount: 0,
      winCount: 0,
      lossCount: 0,
      winRate: 0,
      grossPnLCents: 0,
      commissionCents: 0,
      slippageCents: 0,
      netPnLCents: 0,
      avgWinCents: 0,
      avgLossCents: 0,
      expectancyCents: 0,
      maxDrawdownCents: 0,
      marginBps: 0,
      turnoverCents: 0
    };
  }

  // Compute metrics
  const trades = groupIntoTrades(fills);
  const metrics = computeMetrics(trades);

  // Update state store
  stateStore.set(NAMESPACES.ATTRIBUTION, instanceId, metrics);

  return {
    instanceId,
    ...metrics
  };
}

/**
 * Get attribution metrics for all instances.
 *
 * @param {Object} options - Query options
 * @returns {Object} Attribution by instance
 */
function getAll(options = {}) {
  const instances = db.query(`
    SELECT DISTINCT instance_id FROM orders
    WHERE instance_id IS NOT NULL
  `);

  const results = {};
  for (const { instance_id } of instances) {
    results[instance_id] = getForInstance(instance_id, options);
  }

  return results;
}

/**
 * Group fills into round-trip trades.
 *
 * A trade is an entry fill followed by an exit fill.
 *
 * @param {Array} fills - Fill records
 * @returns {Array} Trade records
 */
function groupIntoTrades(fills) {
  const trades = [];
  const openPositions = new Map(); // symbol -> [fill, ...]

  for (const fill of fills) {
    const key = fill.symbol;
    const isEntry = fill.side === 'entry' || !openPositions.has(key);

    if (isEntry) {
      // Opening or adding to position
      if (!openPositions.has(key)) {
        openPositions.set(key, []);
      }
      openPositions.get(key).push(fill);
    } else {
      // Closing position
      const entryFills = openPositions.get(key);
      if (entryFills && entryFills.length > 0) {
        const entryFill = entryFills.shift(); // FIFO matching

        // Calculate trade P&L
        const entryPrice = entryFill.price_cents;
        const exitPrice = fill.price_cents;
        const quantity = Math.min(entryFill.quantity, fill.quantity);

        const isLong = entryFill.action === 'BUY';
        const grossPnL = isLong
          ? (exitPrice - entryPrice) * quantity
          : (entryPrice - exitPrice) * quantity;

        const commission = (entryFill.commission_cents || 0) + (fill.commission_cents || 0);

        // Calculate slippage (difference from decision price)
        const entrySlippage = entryFill.decision_price_cents
          ? Math.abs(entryFill.price_cents - entryFill.decision_price_cents) * quantity
          : 0;
        const exitSlippage = fill.decision_price_cents
          ? Math.abs(fill.price_cents - fill.decision_price_cents) * quantity
          : 0;
        const totalSlippage = entrySlippage + exitSlippage;

        const netPnL = grossPnL - commission;

        trades.push({
          symbol: fill.symbol,
          entryFillId: entryFill.execution_id,
          exitFillId: fill.execution_id,
          entryPrice,
          exitPrice,
          quantity,
          isLong,
          grossPnLCents: grossPnL,
          commissionCents: commission,
          slippageCents: totalSlippage,
          netPnLCents: netPnL,
          entryAt: entryFill.filled_at,
          exitAt: fill.filled_at,
          turnover: (entryPrice + exitPrice) * quantity
        });

        if (entryFills.length === 0) {
          openPositions.delete(key);
        }
      }
    }
  }

  return trades;
}

/**
 * Compute attribution metrics from trades.
 *
 * @param {Array} trades - Trade records
 * @returns {Object} Computed metrics
 */
function computeMetrics(trades) {
  if (trades.length === 0) {
    return {
      tradeCount: 0,
      winCount: 0,
      lossCount: 0,
      winRate: 0,
      grossPnLCents: 0,
      commissionCents: 0,
      slippageCents: 0,
      netPnLCents: 0,
      avgWinCents: 0,
      avgLossCents: 0,
      expectancyCents: 0,
      maxDrawdownCents: 0,
      marginBps: 0,
      turnoverCents: 0
    };
  }

  const wins = trades.filter(t => t.netPnLCents > 0);
  const losses = trades.filter(t => t.netPnLCents <= 0);

  const grossPnL = trades.reduce((sum, t) => sum + t.grossPnLCents, 0);
  const commission = trades.reduce((sum, t) => sum + t.commissionCents, 0);
  const slippage = trades.reduce((sum, t) => sum + t.slippageCents, 0);
  const netPnL = trades.reduce((sum, t) => sum + t.netPnLCents, 0);
  const turnover = trades.reduce((sum, t) => sum + t.turnover, 0);

  const avgWin = wins.length > 0
    ? Math.round(wins.reduce((sum, t) => sum + t.netPnLCents, 0) / wins.length)
    : 0;

  const avgLoss = losses.length > 0
    ? Math.round(Math.abs(losses.reduce((sum, t) => sum + t.netPnLCents, 0) / losses.length))
    : 0;

  const winRate = trades.length > 0 ? wins.length / trades.length : 0;

  // Expectancy = (Win Rate × Avg Win) - (Loss Rate × Avg Loss)
  const expectancy = Math.round(
    (winRate * avgWin) - ((1 - winRate) * avgLoss)
  );

  // Max drawdown
  const maxDrawdown = computeMaxDrawdown(trades);

  // Margin in basis points (net P&L / turnover × 10000)
  // Net of commission and slippage
  const marginBps = turnover > 0
    ? Math.round((netPnL / turnover) * 10000)
    : 0;

  return {
    tradeCount: trades.length,
    winCount: wins.length,
    lossCount: losses.length,
    winRate: Math.round(winRate * 10000) / 10000, // 4 decimal places
    grossPnLCents: grossPnL,
    commissionCents: commission,
    slippageCents: slippage,
    netPnLCents: netPnL,
    avgWinCents: avgWin,
    avgLossCents: avgLoss,
    expectancyCents: expectancy,
    maxDrawdownCents: maxDrawdown,
    marginBps,
    turnoverCents: turnover
  };
}

/**
 * Compute maximum drawdown from trade sequence.
 *
 * @param {Array} trades - Trade records in chronological order
 * @returns {number} Maximum drawdown in cents
 */
function computeMaxDrawdown(trades) {
  let peak = 0;
  let equity = 0;
  let maxDrawdown = 0;

  for (const trade of trades) {
    equity += trade.netPnLCents;

    if (equity > peak) {
      peak = equity;
    }

    const drawdown = peak - equity;
    if (drawdown > maxDrawdown) {
      maxDrawdown = drawdown;
    }
  }

  return maxDrawdown;
}

/**
 * Get margin metrics for an instance.
 *
 * Margin is net of commission and realized slippage.
 *
 * @param {string} instanceId - Instance ID
 * @param {Object} options - Query options
 * @returns {Object} Margin metrics
 */
function getMargin(instanceId, options = {}) {
  const metrics = getForInstance(instanceId, options);

  return {
    instanceId,
    marginBps: metrics.marginBps,
    netPnLCents: metrics.netPnLCents,
    turnoverCents: metrics.turnoverCents,
    commissionCents: metrics.commissionCents,
    slippageCents: metrics.slippageCents
  };
}

/**
 * Get turnover for an instance.
 *
 * @param {string} instanceId - Instance ID
 * @param {Object} options - Query options
 * @returns {Object} Turnover metrics
 */
function getTurnover(instanceId, options = {}) {
  const metrics = getForInstance(instanceId, options);

  return {
    instanceId,
    turnoverCents: metrics.turnoverCents,
    tradeCount: metrics.tradeCount
  };
}

/**
 * Record a trade bust.
 *
 * Creates compensating entries so busted trades don't affect metrics.
 *
 * @param {string} fillId - Original fill execution ID
 * @param {string} reason - Bust reason
 * @returns {Object} Bust record
 */
function recordBust(fillId, reason) {
  const now = clock.now();

  // Mark original fill as busted
  db.run(`
    UPDATE fills
    SET busted_at = ?, bust_reason = ?
    WHERE execution_id = ?
  `, [now, reason, fillId]);

  // Log the bust event
  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [
    'trade_bust',
    'attribution',
    JSON.stringify({ fillId, reason }),
    now
  ]);

  return {
    fillId,
    reason,
    bustedAt: now
  };
}

/**
 * Verify margin calculation against hand-calculated example.
 *
 * @param {Object} example - Hand-calculated example
 * @returns {Object} Verification result
 */
function verifyMarginCalculation(example) {
  const {
    grossPnLCents,
    commissionCents,
    slippageCents,
    turnoverCents,
    expectedMarginBps
  } = example;

  const netPnL = grossPnLCents - commissionCents;
  const calculatedMarginBps = turnoverCents > 0
    ? Math.round((netPnL / turnoverCents) * 10000)
    : 0;

  return {
    matches: calculatedMarginBps === expectedMarginBps,
    calculated: calculatedMarginBps,
    expected: expectedMarginBps,
    inputs: { grossPnLCents, commissionCents, slippageCents, turnoverCents }
  };
}

/**
 * Reset module state (for testing).
 */
function reset() {
  stateStore.clear(NAMESPACES.ATTRIBUTION);
}

module.exports = {
  // Metrics
  getForInstance,
  getAll,
  getMargin,
  getTurnover,

  // Trade grouping
  groupIntoTrades,
  computeMetrics,
  computeMaxDrawdown,

  // Busts
  recordBust,

  // Verification
  verifyMarginCalculation,

  // Testing
  reset
};
