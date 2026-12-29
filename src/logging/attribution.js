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

const EMPTY_METRICS = Object.freeze({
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
  currentDrawdownCents: 0,
  marginBps: 0,
  turnoverCents: 0
});

/**
 * Load an instance's fills (busted fills excluded), oldest first.
 * The direction comes from the order (orders.action), never from fills.side,
 * which holds whatever IBKR sent (BOT/SLD) or the action.
 */
function loadFills(instanceId) {
  return db.query(`
    SELECT
      f.execution_id, f.order_id, f.quantity, f.price_cents, f.commission_cents,
      f.filled_at, f.is_entry, f.realized_pnl_cents,
      o.action, o.instance_id,
      COALESCE(f.symbol, o.symbol) AS symbol,
      COALESCE(f.con_id, o.con_id) AS con_id,
      o.decision_price_cents,
      o.client_order_id,
      i.sec_type, i.multiplier
    FROM fills f
    JOIN orders o ON f.order_id = o.id
    LEFT JOIN instruments i ON i.con_id = COALESCE(f.con_id, o.con_id)
    WHERE o.instance_id = ?
      AND (f.busted_at IS NULL OR f.busted_at = 0)
    ORDER BY f.filled_at ASC, f.id ASC
  `, [instanceId]);
}

/**
 * Build the instance ledger: closed round trips, any open round trip, and
 * totals over every fill. Every commission cent lands in exactly one round
 * trip (closed or open), so totals.commissionCents equals the sum of the
 * fills' commission_cents.
 *
 * @param {Array} fills - rows from loadFills (or the same shape)
 * @returns {{ trades: Array, open: Array, totals: Object }}
 */
function buildLedger(fills) {
  const books = new Map(); // symbol -> { lots: [{ qty (signed), priceCents }], trade }
  const trades = [];
  const totals = {
    fillCount: 0,
    commissionCents: 0,
    realizedGrossCents: 0, // every closing match, including partial closes of an open round trip
    turnoverCents: 0,
    missingCommission: 0
  };

  for (const fill of fills) {
    const qty = Math.abs(Number(fill.quantity) || 0);
    if (qty === 0) continue;
    const sign = fill.action === 'SELL' ? -1 : 1;
    const price = fill.price_cents;
    // One option contract covers 100 shares; prices stay per share
    const multiplier = fill.multiplier || 1;
    const commission = fill.commission_cents == null ? 0 : fill.commission_cents;
    if (fill.commission_cents == null) totals.missingCommission++;

    totals.fillCount++;
    totals.commissionCents += commission;
    totals.turnoverCents += price * qty * multiplier;

    // Options on one underlying share its symbol but are separate contracts
    const key = fill.sec_type === 'OPT' ? `OPT:${fill.con_id}` : fill.symbol;
    if (!books.has(key)) books.set(key, { lots: [], trade: null });
    const book = books.get(key);

    // Adverse slippage against the decision price (positive = cost).
    // Forced closes (kill switch closeAllPositions, strategies-page flatten:
    // client ids MIDAS-flat-*) carry the average entry price as their
    // decision price, so their "slippage" would be the whole move since
    // entry. They are left out of slippage and the round trip is labelled.
    const forced = isForcedClose(fill);
    const slip = fill.decision_price_cents && !forced
      ? (price - fill.decision_price_cents) * qty * sign * multiplier
      : 0;

    // Closing part: FIFO against lots of the opposite sign.
    let remaining = qty;
    let gross = 0;
    while (remaining > 0 && book.lots.length > 0 && Math.sign(book.lots[0].qty) === -sign) {
      const lot = book.lots[0];
      const take = Math.min(remaining, Math.abs(lot.qty));
      gross += (price - lot.priceCents) * take * -sign * multiplier; // long lot (+) closed by SELL: (exit - entry)
      lot.qty += take * sign;
      remaining -= take;
      if (lot.qty === 0) book.lots.shift();
    }
    const closedQty = qty - remaining;
    // Split this fill's commission between the closing and opening parts by
    // quantity; the opening part takes the rounding remainder.
    const closeCommission = remaining === 0 ? commission : Math.round(commission * closedQty / qty);
    const openCommission = commission - closeCommission;
    totals.realizedGrossCents += gross;

    if (closedQty > 0) {
      const t = book.trade;
      t.grossPnLCents += gross;
      t.commissionCents += closeCommission;
      t.turnoverCents += price * closedQty * multiplier;
      t.slippageCents += Math.round(slip * closedQty / qty);
      t.exitFillIds.push(fill.execution_id);
      if (forced) t.forcedExit = true;
      // IBKR's realizedPNL (commissionReport) on a closing execution covers
      // its closing part, net of both commissions. NULL = not reported.
      if (fill.realized_pnl_cents == null) t.ibkrMissing = true;
      else t.ibkrRealizedCents += fill.realized_pnl_cents;
      t.exitQuantity += closedQty;
      t.exitNotionalCents += price * closedQty;
      if (book.lots.length === 0) {
        trades.push(finishTrade(t, fill.filled_at));
        book.trade = null;
      }
    }

    if (remaining > 0) {
      if (!book.trade) {
        book.trade = {
          symbol: fill.symbol,
          multiplier,
          isLong: sign > 0,
          entryAt: fill.filled_at,
          entryFillIds: [],
          exitFillIds: [],
          quantity: 0,
          entryNotionalCents: 0,
          exitQuantity: 0,
          exitNotionalCents: 0,
          grossPnLCents: 0,
          commissionCents: 0,
          slippageCents: 0,
          turnoverCents: 0,
          ibkrRealizedCents: 0,
          ibkrMissing: false,
          forcedExit: false
        };
      }
      const t = book.trade;
      book.lots.push({ qty: remaining * sign, priceCents: price });
      t.entryFillIds.push(fill.execution_id);
      t.quantity += remaining;
      t.entryNotionalCents += price * remaining;
      t.commissionCents += openCommission;
      t.turnoverCents += price * remaining * multiplier;
      t.slippageCents += slip - (closedQty > 0 ? Math.round(slip * closedQty / qty) : 0);
    }
  }

  const open = [];
  for (const book of books.values()) {
    if (!book.trade) continue;
    const quantity = book.lots.reduce((s, l) => s + l.qty, 0);
    open.push({
      ...book.trade,
      openQuantity: quantity,
      avgOpenPriceCents: Math.round(book.lots.reduce((s, l) => s + l.priceCents * Math.abs(l.qty), 0) / Math.abs(quantity))
    });
  }

  return { trades, open, totals };
}

function isForcedClose(fill) {
  return typeof fill.client_order_id === 'string' && fill.client_order_id.startsWith('MIDAS-flat-');
}

function finishTrade(t, exitAt) {
  return {
    symbol: t.symbol,
    multiplier: t.multiplier,
    isLong: t.isLong,
    quantity: t.quantity,
    entryPrice: Math.round(t.entryNotionalCents / t.quantity),
    exitPrice: Math.round(t.exitNotionalCents / t.exitQuantity),
    entryFillId: t.entryFillIds[0],
    exitFillId: t.exitFillIds[t.exitFillIds.length - 1],
    entryFillIds: t.entryFillIds,
    exitFillIds: t.exitFillIds,
    grossPnLCents: t.grossPnLCents,
    commissionCents: t.commissionCents,
    slippageCents: t.slippageCents,
    // Slippage is already inside the fill prices, so it is NOT subtracted
    // again here (that would count it twice).
    netPnLCents: t.grossPnLCents - t.commissionCents,
    // IBKR's own realized P&L for the round trip (null if any closing fill
    // has none) and the difference from netPnLCents (0 = agree to the cent).
    forcedExit: t.forcedExit, // closed by kill switch / flatten (no slippage counted for that fill)
    ibkrRealizedPnLCents: t.ibkrMissing ? null : t.ibkrRealizedCents,
    ibkrDeltaCents: t.ibkrMissing ? null : (t.grossPnLCents - t.commissionCents) - t.ibkrRealizedCents,
    entryAt: t.entryAt,
    exitAt,
    turnover: t.turnoverCents
  };
}

/**
 * Closed round trips for an instance, oldest first.
 *
 * @param {string} instanceId
 * @param {Object} [options] - { since, until } filter on the trade's exit time
 */
function getTrades(instanceId, options = {}) {
  const { trades } = buildLedger(loadFills(instanceId));
  return filterByExit(trades, options);
}

function filterByExit(trades, { since, until } = {}) {
  return trades.filter(t => (!since || t.exitAt >= since) && (!until || t.exitAt <= until));
}

/**
 * Get attribution metrics for a specific instance.
 *
 * Round trips run flat to flat per symbol (a flip closes one and opens the
 * next). since/until select round trips by exit time; the ledger is always
 * built from the instance's full fill history so a window never starts in
 * the middle of a position.
 *
 * @param {string} instanceId - Instance ID
 * @param {Object} options - Query options
 * @param {number} [options.since] - Start timestamp (exit time)
 * @param {number} [options.until] - End timestamp (exit time)
 * @returns {Object} Attribution metrics
 */
function getForInstance(instanceId, options = {}) {
  const ledger = buildLedger(loadFills(instanceId));
  const windowed = options.since || options.until;
  const trades = filterByExit(ledger.trades, options);
  const metrics = trades.length ? computeMetrics(trades) : { ...EMPTY_METRICS };

  const result = {
    instanceId,
    ...metrics,
    openPositions: ledger.open.map(o => ({
      symbol: o.symbol,
      quantity: o.openQuantity,
      avgPriceCents: o.avgOpenPriceCents,
      openedAt: o.entryAt,
      commissionCents: o.commissionCents,
      realizedGrossCents: o.grossPnLCents
    })),
    totals: windowed ? null : ledger.totals
  };

  if (!windowed) stateStore.set(NAMESPACES.ATTRIBUTION, instanceId, result);
  return result;
}

/**
 * Drawdown for an instance on its closed-trade (net) equity curve.
 * Unrealized P&L of an open position is not included.
 *
 * @returns {{ instanceId, currentDrawdownCents, maxDrawdownCents, peakEquityCents, equityCents, tradeCount }}
 */
function getDrawdown(instanceId, options = {}) {
  const trades = getTrades(instanceId, options);
  const curve = drawdownCurve(trades);
  return { instanceId, ...curve, tradeCount: trades.length };
}

/**
 * The attribution object the instance-drawdown rule reads as
 * context.instance.attribution (rules/instance-drawdown.js). All values are
 * in cents; `drawdown` is the current drawdown from the equity peak.
 */
function getRuleAttribution(instanceId) {
  const d = getDrawdown(instanceId);
  return {
    drawdown: d.currentDrawdownCents,
    drawdownCents: d.currentDrawdownCents,
    maxDrawdownCents: d.maxDrawdownCents,
    equityCents: d.equityCents,
    peakEquityCents: d.peakEquityCents,
    tradeCount: d.tradeCount,
    asOf: clock.now()
  };
}

/**
 * Cross-check Control harness cycles against attribution (H6 exit check).
 *
 * The cycle verifier records, per cycle, gross realized P&L from the position
 * tracker and the commission on the cycle's fills. Attribution computes the
 * same round trip independently from fills. For each cycle with an entry
 * order, the round trip whose entry fills belong to that order is compared.
 *
 * @param {string} instanceId
 * @param {Object} [options] - { since } on control_cycles.created_at
 * @returns {{ instanceId, checked, matched, mismatched, unmatched, cycles: Array }}
 */
function reconcileControlCycles(instanceId, options = {}) {
  const trades = getTrades(instanceId);
  const byEntryFill = new Map();
  for (const t of trades) for (const id of t.entryFillIds) byEntryFill.set(id, t);

  const cycles = db.query(`
    SELECT id, cycle_number, run_id, direction, outcome, entry_order_id,
           recorded_pnl_cents, commission_cents, created_at
    FROM control_cycles
    WHERE instance_id = ? AND created_at >= ? AND entry_order_id IS NOT NULL
    ORDER BY id
  `, [instanceId, options.since || 0]);

  const out = [];
  for (const c of cycles) {
    const fills = db.query(`
      SELECT f.execution_id FROM fills f JOIN orders o ON o.id = f.order_id
      WHERE o.client_order_id = ? AND (f.busted_at IS NULL OR f.busted_at = 0)
    `, [c.entry_order_id]);
    const trade = fills.map(f => byEntryFill.get(f.execution_id)).find(Boolean) || null;
    const row = {
      cycleId: c.id,
      cycleNumber: c.cycle_number,
      runId: c.run_id,
      direction: c.direction,
      outcome: c.outcome,
      recordedGrossCents: c.recorded_pnl_cents,
      recordedCommissionCents: c.commission_cents,
      attributionGrossCents: trade ? trade.grossPnLCents : null,
      attributionCommissionCents: trade ? trade.commissionCents : null,
      attributionNetCents: trade ? trade.netPnLCents : null,
      ibkrRealizedCents: trade ? trade.ibkrRealizedPnLCents : null,
      ibkrDeltaCents: trade ? trade.ibkrDeltaCents : null,
      status: 'unmatched'
    };
    if (trade) {
      row.status = trade.grossPnLCents === c.recorded_pnl_cents &&
        trade.commissionCents === c.commission_cents ? 'match' : 'mismatch';
    }
    out.push(row);
  }

  return {
    instanceId,
    checked: out.length,
    matched: out.filter(r => r.status === 'match').length,
    mismatched: out.filter(r => r.status === 'mismatch').length,
    unmatched: out.filter(r => r.status === 'unmatched').length,
    // vs IBKR's realizedPNL (H2.3 records it): cycles where it is known, and those off by any cent
    ibkrChecked: out.filter(r => r.ibkrDeltaCents != null).length,
    ibkrMismatched: out.filter(r => r.ibkrDeltaCents != null && r.ibkrDeltaCents !== 0).length,
    cycles: out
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
 * Group fills into round-trip trades (flat to flat, FIFO lots).
 * Fills need: action ('BUY'|'SELL'), symbol, quantity, price_cents,
 * commission_cents, filled_at, execution_id; decision_price_cents optional.
 *
 * @param {Array} fills - Fill records, oldest first
 * @returns {Array} Closed trades
 */
function groupIntoTrades(fills) {
  return buildLedger(fills).trades;
}

/**
 * Compute attribution metrics from trades.
 *
 * @param {Array} trades - Trade records
 * @returns {Object} Computed metrics
 */
function computeMetrics(trades) {
  if (trades.length === 0) return { ...EMPTY_METRICS };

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

  // Drawdown on the net equity curve
  const curve = drawdownCurve(trades);
  const maxDrawdown = curve.maxDrawdownCents;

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
    currentDrawdownCents: curve.currentDrawdownCents,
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
  return drawdownCurve(trades).maxDrawdownCents;
}

/**
 * Walk the net equity curve (starting at 0) and return max and current drawdown.
 */
function drawdownCurve(trades) {
  let peak = 0;
  let equity = 0;
  let maxDrawdown = 0;

  for (const trade of trades) {
    equity += trade.netPnLCents;
    if (equity > peak) peak = equity;
    const drawdown = peak - equity;
    if (drawdown > maxDrawdown) maxDrawdown = drawdown;
  }

  return {
    maxDrawdownCents: maxDrawdown,
    currentDrawdownCents: peak - equity,
    peakEquityCents: peak,
    equityCents: equity
  };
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

  // Control harness cross-check
  reconcileControlCycles,

  // Rules (H3 instance-drawdown reads this as context.instance.attribution)
  getDrawdown,
  getRuleAttribution,

  // Trade grouping
  getTrades,
  buildLedger,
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
