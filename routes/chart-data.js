'use strict';

/**
 * Chart Data Routes - Phase 16.1/16.2
 *
 * Bars from the bar store plus markers from fills.
 * Past bars that MIDAS did not capture come from IBKR (data/chart-history).
 * No other external API. No data leaving the system.
 *
 * Endpoints:
 * - GET /chart-data/bars/:symbol - Get candles for TradingView Lightweight Charts
 * - GET /chart-data/fills/:symbol - Get fills for markers
 * - GET /chart-data/timeframes - Get available timeframes
 */

const express = require('express');
const router = express.Router();
const barStore = require('../src/data/bar-store');
const chartHistory = require('../src/data/chart-history');
const positionTracker = require('../src/positions/tracker');
const db = require('../src/core/db');
const clock = require('../src/core/clock');

/**
 * Time of a bar or marker on the chart: unix seconds, or the date for daily
 * bars. With snap, a marker lands on the bar that contains it.
 */
function chartTime(ts, timeframe, { snap = false } = {}) {
  if (timeframe === '1d') {
    return snap
      ? new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(ts))
      : new Date(ts).toISOString().slice(0, 10);
  }
  const at = snap && barStore.TIMEFRAMES[timeframe] ? barStore.getBarOpenTime(ts, timeframe) : ts;
  return Math.floor(at / 1000);
}

/**
 * Get candle data for a symbol.
 *
 * Query params:
 * - timeframe: '1m', '5m', '15m', '30m', '1h', '1d' (default: '5m')
 * - count: Number of bars (default: 200, max: 1000)
 * - asOf: Timestamp to query as of (default: now)
 *
 * Returns TradingView Lightweight Charts format:
 * [{ time: unix_seconds, open, high, low, close, volume }, ...]
 */
router.get('/bars/:symbol', (req, res) => {
  try {
    const { symbol } = req.params;
    const timeframe = req.query.timeframe || '5m';
    const count = Math.min(parseInt(req.query.count) || 200, 1000);
    const asOf = parseInt(req.query.asOf) || null;

    // Validate timeframe
    if (!barStore.TIMEFRAMES[timeframe]) {
      return res.status(400).json({
        error: `Invalid timeframe: ${timeframe}`,
        validTimeframes: Object.keys(barStore.TIMEFRAMES)
      });
    }

    // Stored bars, plus past bars from IBKR where MIDAS has none
    const { bars, history } = chartHistory.getBars({ symbol, timeframe, asOf, count });

    // Convert to TradingView format (prices from cents to dollars)
    const tvData = bars.map(bar => ({
      time: chartTime(bar.openTime, timeframe),
      open: bar.open / 100,   // Cents to dollars
      high: bar.high / 100,
      low: bar.low / 100,
      close: bar.close / 100,
      volume: bar.volume
    }));

    res.json({
      symbol,
      timeframe,
      count: tvData.length,
      history,
      bars: tvData
    });
  } catch (err) {
    console.error('Chart data error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Get fill data for markers.
 *
 * Query params:
 * - since: Start timestamp (default: 24h ago)
 * - until: End timestamp (default: now)
 * - instanceId: Filter by instance (optional)
 *
 * Returns markers for TradingView:
 * [{ time, position, color, shape, text, tooltip }, ...]
 */
router.get('/fills/:symbol', (req, res) => {
  try {
    const { symbol } = req.params;
    const now = clock.now();
    const since = parseInt(req.query.since) || now - (24 * 60 * 60 * 1000);
    const until = parseInt(req.query.until) || now;
    const instanceId = req.query.instanceId || null;

    // Query fills from database
    // fills.direction is the side of the execution, so take the action from
    // the order: a SELL that closes a long is an exit of a long.
    let query = `
      SELECT f.id, f.instance_id, f.quantity, f.price_cents, f.slippage_cents,
             COALESCE(f.timestamp, f.filled_at) AS at, f.signal_reason, f.is_entry,
             f.realized_pnl_cents, o.action, o.bracket_role
      FROM fills f
      JOIN orders o ON f.order_id = o.id
      WHERE COALESCE(f.symbol, o.symbol) = ?
        AND COALESCE(f.timestamp, f.filled_at) BETWEEN ? AND ?
        AND COALESCE(f.busted_at, 0) = 0
    `;
    const params = [symbol, since, until];

    if (instanceId) {
      query += ' AND COALESCE(f.instance_id, o.instance_id) = ?';
      params.push(instanceId);
    }

    const fills = db.query(`${query} ORDER BY at ASC, f.id ASC`, params);
    const usd = cents => (cents === null || cents === undefined ? null : cents / 100);

    const markers = fills.map(fill => {
      const buy = fill.action === 'BUY';
      const isEntry = fill.is_entry === 1;
      const direction = buy === isEntry ? 'long' : 'short';
      const how = fill.bracket_role === 'stop' ? ' (stop)' : fill.bracket_role === 'target' ? ' (target)' : '';
      const pnl = fill.realized_pnl_cents;

      return {
        time: chartTime(fill.at, req.query.timeframe, { snap: true }),
        position: buy ? 'belowBar' : 'aboveBar',
        color: buy ? (isEntry ? '#26a69a' : '#80cbc4') : (isEntry ? '#ef5350' : '#ef9a9a'),
        shape: buy ? 'arrowUp' : 'arrowDown',
        text: isEntry ? (direction === 'long' ? 'L' : 'S') : 'X',
        size: 2,
        // Extended data for the tooltip
        id: fill.id,
        instanceId: fill.instance_id,
        direction,
        quantity: fill.quantity,
        fillPrice: usd(fill.price_cents),
        slippage: usd(fill.slippage_cents),
        signalReason: fill.signal_reason,
        isEntry,
        tooltip: [
          `${buy ? 'BUY' : 'SELL'} ${fill.quantity} @ $${(fill.price_cents / 100).toFixed(2)}`,
          `${isEntry ? 'Opens' : 'Closes'} ${direction}${how}`,
          fill.instance_id,
          pnl === null || pnl === undefined ? null : `Net P&L: ${pnl < 0 ? '-' : ''}$${(Math.abs(pnl) / 100).toFixed(2)}`,
          fill.signal_reason ? `Reason: ${fill.signal_reason}` : null
        ].filter(Boolean).join('\n')
      };
    });

    res.json({
      symbol,
      since,
      until,
      count: markers.length,
      markers
    });
  } catch (err) {
    console.error('Fill data error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Get active positions for overlays.
 *
 * Returns position lines to draw on chart.
 */
router.get('/positions/:symbol', (req, res) => {
  try {
    const { symbol } = req.params;

    const orderManager = require('../src/orders/order-manager');
    const usd = cents => (cents ? cents / 100 : null);
    const overlays = positionTracker.getAllPositions().filter(p => p.symbol === symbol).map((pos) => {
      const protective = orderManager.getWorkingOrders({ instanceId: pos.instanceId, conId: pos.conId, protective: true });
      const leg = role => protective.find(o => o.bracket_role === role);
      return {
        instanceId: pos.instanceId,
        quantity: pos.quantity,
        avgPrice: usd(pos.avgEntryCents),
        side: pos.quantity > 0 ? 'long' : 'short',
        stopPrice: usd(leg('stop') && leg('stop').stop_price_cents),
        targetPrice: usd(leg('target') && leg('target').limit_price_cents)
      };
    });

    res.json({
      symbol,
      positions: overlays
    });
  } catch (err) {
    console.error('Position data error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Get available timeframes.
 */
router.get('/timeframes', (req, res) => {
  res.json({
    timeframes: Object.keys(barStore.TIMEFRAMES).map(tf => ({
      id: tf,
      minutes: barStore.TIMEFRAMES[tf],
      label: tf
    }))
  });
});

/**
 * Get available symbols.
 */
router.get('/symbols', (req, res) => {
  try {
    // Get distinct symbols from bars table
    const symbols = db.query(`
      SELECT DISTINCT symbol
      FROM bars
      ORDER BY symbol
    `);

    res.json({
      symbols: symbols.map(row => row.symbol)
    });
  } catch (err) {
    console.error('Symbols error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Get vetoed signals from rule_blocks for markers.
 *
 * Query params:
 * - since: Start timestamp (default: 24h ago)
 * - until: End timestamp (default: now)
 * - instanceId: Filter by instance (optional)
 *
 * Returns markers for vetoed signals:
 * [{ time, position, color, shape, text, tooltip, vetoingRules }, ...]
 */
router.get('/vetoed/:symbol', (req, res) => {
  try {
    const { symbol } = req.params;
    const now = clock.now();
    const since = parseInt(req.query.since) || now - (24 * 60 * 60 * 1000);
    const until = parseInt(req.query.until) || now;
    const instanceId = req.query.instanceId || null;

    // Check if rule_blocks table exists
    let tableExists = false;
    try {
      db.query(`SELECT 1 FROM rule_blocks LIMIT 1`);
      tableExists = true;
    } catch (e) {
      // Table doesn't exist yet
    }

    if (!tableExists) {
      return res.json({
        symbol,
        since,
        until,
        count: 0,
        markers: []
      });
    }

    // Query rule_blocks
    let query = `
      SELECT
        rb.id,
        rb.signal_id,
        rb.instance_id,
        rb.symbol,
        rb.direction,
        rb.normalized_target,
        rb.timestamp,
        rb.bar_open_time,
        rb.price_at_block,
        rb.vetoing_rules_json,
        rb.passing_rules_json
      FROM rule_blocks rb
      WHERE rb.symbol = ?
        AND rb.timestamp >= ?
        AND rb.timestamp <= ?
    `;
    const params = [symbol, since, until];

    if (instanceId) {
      query += ` AND rb.instance_id = ?`;
      params.push(instanceId);
    }

    query += ` ORDER BY rb.timestamp ASC`;

    const blocks = db.query(query, params);

    // Convert to markers
    const markers = blocks.map(block => {
      const isLong = block.direction === 'long';
      let vetoingRules = [];
      try {
        vetoingRules = JSON.parse(block.vetoing_rules_json || '[]');
      } catch (e) { /* ignore */ }

      // Build tooltip showing which rules vetoed
      const vetoRuleNames = vetoingRules.map(r => r.ruleId || r.rule_id || 'Unknown').join(', ');
      const tooltip = [
        `VETOED SIGNAL`,
        `Instance: ${block.instance_id}`,
        `Direction: ${block.direction}`,
        `Price: $${(block.price_at_block / 100).toFixed(2)}`,
        `Vetoed by: ${vetoRuleNames || 'Unknown rules'}`,
        block.normalized_target ? `Target: ${block.normalized_target}` : null
      ].filter(Boolean).join('\n');

      return {
        time: chartTime(block.timestamp, req.query.timeframe, { snap: true }),
        position: isLong ? 'belowBar' : 'aboveBar',
        color: '#9e9e9e', // Gray for vetoed signals
        shape: 'circle',
        text: 'V',
        size: 1,
        // Extended data
        id: block.id,
        signalId: block.signal_id,
        instanceId: block.instance_id,
        direction: block.direction,
        priceAtBlock: block.price_at_block / 100,
        vetoingRules,
        tooltip,
        isVetoed: true
      };
    });

    res.json({
      symbol,
      since,
      until,
      count: markers.length,
      markers
    });
  } catch (err) {
    console.error('Vetoed signals error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Get decision log entry for a specific fill or signal.
 */
router.get('/decision/:id', (req, res) => {
  try {
    const { id } = req.params;
    const type = req.query.type || 'fill'; // 'fill' or 'signal'

    if (type === 'fill') {
      // Get fill details
      const fill = db.queryOne(`
        SELECT
          f.*,
          o.stop_price_cents
        FROM fills f
        LEFT JOIN orders o ON f.order_id = o.id
        WHERE f.id = ?
      `, [id]);

      if (!fill) {
        return res.status(404).json({ error: 'Fill not found' });
      }

      // Get related decision log entry if available
      const decision = db.queryOne(`
        SELECT *
        FROM decision_log
        WHERE instance_id = ?
          AND tick_timestamp >= ? - 60000
          AND tick_timestamp <= ? + 60000
        ORDER BY ABS(tick_timestamp - ?)
        LIMIT 1
      `, [fill.instance_id, fill.timestamp, fill.timestamp, fill.timestamp]);

      res.json({
        type: 'fill',
        fill: {
          ...fill,
          fillPrice: fill.price_cents / 100,
          slippage: fill.slippage_cents ? fill.slippage_cents / 100 : 0,
          stopPrice: fill.stop_price_cents ? fill.stop_price_cents / 100 : null
        },
        decision
      });
    } else if (type === 'signal') {
      // Get rule block details
      const block = db.queryOne(`
        SELECT *
        FROM rule_blocks
        WHERE id = ?
      `, [id]);

      if (!block) {
        return res.status(404).json({ error: 'Signal block not found' });
      }

      // Get rule block details
      const details = db.query(`
        SELECT *
        FROM rule_block_details
        WHERE block_id = ?
      `, [id]);

      res.json({
        type: 'signal',
        block: {
          ...block,
          priceAtBlock: block.price_at_block / 100,
          vetoingRules: JSON.parse(block.vetoing_rules_json || '[]'),
          passingRules: JSON.parse(block.passing_rules_json || '[]')
        },
        details
      });
    } else {
      res.status(400).json({ error: 'Invalid type parameter' });
    }
  } catch (err) {
    console.error('Decision log error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
