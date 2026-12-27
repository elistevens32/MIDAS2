'use strict';

/**
 * Strategy Dashboard Routes - Phase 3
 *
 * Routes for the Paper and Live strategy dashboards.
 * These dashboards show strategy instances scoped to each account.
 *
 * Routes:
 * - GET /strategies/paper - Paper account strategy dashboard
 * - GET /strategies/live - Live account strategy dashboard
 * - GET /strategies/api/paper/instances - Paper account instances (JSON)
 * - GET /strategies/api/live/instances - Live account instances (JSON)
 */

const express = require('express');
const router = express.Router();
const db = require('../src/core/db');
const clock = require('../src/core/clock');
const marketDay = require('../src/core/market-day');
const accountRegistry = require('../src/core/account-registry');
const adapterRegistry = require('../src/broker/adapter-registry');
const attribution = require('../src/logging/attribution');
const decisionQuery = require('../src/logging/query');
const hookup = require('../src/core/hookup');
const strategyOverview = require('../src/ui/strategy-overview');

/**
 * The account a dashboard shows: the enabled one. Disabled rows of the same
 * type stay in the database for history (e.g. a replaced paper account), and
 * taking the first row showed one of those, with no strategies.
 */
function dashboardAccount(accountType) {
  const accounts = accountRegistry.getAccountsByType(accountType);
  return accounts.find(a => a.enabled) || accounts[0] || null;
}

/**
 * Get strategy instances for an account type.
 *
 * @param {string} accountType - Account type (paper/live)
 * @returns {Object} Instances and account info
 */
function getInstancesForAccountType(accountType) {
  const account = dashboardAccount(accountType);

  if (!account) {
    return {
      configured: false,
      account: null,
      instances: [],
      message: `No ${accountType} account configured`
    };
  }

  // Check if adapter is available (for live, checks IBKR_LIVE_ENABLED)
  let adapterAvailable = true;
  let adapterError = null;

  if (accountType === 'live' && !adapterRegistry.isLiveEnabled()) {
    adapterAvailable = false;
    adapterError = 'Live trading is disabled (IBKR_LIVE_ENABLED=false)';
  }

  // Get instances for this account
  let instances = [];
  try {
    instances = db.query(`
      SELECT
        si.id,
        si.strategy_name,
        si.version,
        si.category,
        si.account_id,
        si.symbols,
        si.timeframes,
        si.enabled,
        si.promotable,
        si.promoted_at,
        si.circuit_state,
        si.warmup_ready,
        si.created_at
      FROM strategy_instances si
      WHERE si.account_id = ?
      ORDER BY si.created_at DESC
    `, [account.id]);
  } catch (err) {
    // Table might not exist yet
    console.warn(`[Strategies] Error fetching instances: ${err.message}`);
  }

  // Parse JSON fields
  instances = instances.map(inst => ({
    ...inst,
    symbols: JSON.parse(inst.symbols || '[]'),
    timeframes: JSON.parse(inst.timeframes || '[]'),
    enabled: inst.enabled === 1,
    promotable: inst.promotable === 1,
    warmupReady: inst.warmup_ready === 1
  }));

  return {
    configured: true,
    adapterAvailable,
    adapterError,
    account: {
      id: account.id,
      type: account.type,
      displayName: account.displayName,
      accentColour: account.accentColour,
      enabled: account.enabled
    },
    instances,
    instanceCount: instances.length,
    enabledCount: instances.filter(i => i.enabled).length
  };
}

/**
 * GET /strategies/paper - Paper Dashboard
 */
router.get('/paper', (req, res) => {
  try {
    const data = getInstancesForAccountType('paper');

    res.render('pages/strategies/paper', {
      title: 'Paper Dashboard - MIDAS',
      accountType: 'paper',
      ...data
    });
  } catch (err) {
    console.error('[Strategies] Paper dashboard error:', err);
    res.status(500).render('pages/404', {
      title: 'Error - MIDAS',
      error: err.message
    });
  }
});

/**
 * GET /strategies/live - Live Dashboard
 */
router.get('/live', (req, res) => {
  try {
    const data = getInstancesForAccountType('live');

    res.render('pages/strategies/live', {
      title: 'Live Dashboard - MIDAS',
      accountType: 'live',
      ...data
    });
  } catch (err) {
    console.error('[Strategies] Live dashboard error:', err);
    res.status(500).render('pages/404', {
      title: 'Error - MIDAS',
      error: err.message
    });
  }
});

/**
 * GET /strategies/api/paper/instances - Paper instances (JSON)
 */
router.get('/api/paper/instances', (req, res) => {
  try {
    const data = getInstancesForAccountType('paper');
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /strategies/api/live/instances - Live instances (JSON)
 */
router.get('/api/live/instances', (req, res) => {
  try {
    const data = getInstancesForAccountType('live');
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /strategies/api/:accountType/overview - live numbers for every instance
 * GET /strategies/api/:accountType/trades?instanceId=&since=&until=&limit=
 *   closed round trips across instances, newest first
 * Before the /:instanceId route, which would take these as instance ids.
 */
function withAccount(handler) {
  return (req, res) => {
    try {
      if (!['paper', 'live'].includes(req.params.accountType)) return res.status(400).json({ error: 'Invalid account type' });
      const account = dashboardAccount(req.params.accountType);
      if (!account) return res.status(404).json({ error: `No ${req.params.accountType} account configured` });
      res.json(handler(account, req.query));
    } catch (err) {
      console.error('[Strategies] Dashboard data error:', err);
      res.status(500).json({ error: err.message });
    }
  };
}

router.get('/api/:accountType/overview', withAccount(account => strategyOverview.getOverview(account)));

router.get('/api/:accountType/trades', withAccount((account, q) => strategyOverview.listTrades(account, {
  instanceId: q.instanceId || undefined,
  since: intParam(q.since),
  until: intParam(q.until),
  limit: Math.min(intParam(q.limit) || 100, 1000)
})));

/**
 * GET /strategies/api/:accountType/:instanceId - Single instance details
 */
router.get('/api/:accountType/:instanceId', (req, res) => {
  try {
    const { accountType, instanceId } = req.params;

    // Validate account type
    if (!['paper', 'live'].includes(accountType)) {
      return res.status(400).json({ error: 'Invalid account type' });
    }

    const data = getInstancesForAccountType(accountType);

    if (!data.configured) {
      return res.status(404).json({ error: data.message });
    }

    const instance = data.instances.find(i => i.id === instanceId);

    if (!instance) {
      return res.status(404).json({ error: 'Instance not found' });
    }

    res.json({
      account: data.account,
      instance
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /strategies/api/:accountType/:instanceId/pause - Pause a strategy instance
 *
 * Pause means reduce_only at instance scope - stops opening new positions
 * but continues managing existing ones.
 */
router.post('/api/:accountType/:instanceId/pause', (req, res) => {
  try {
    const { accountType, instanceId } = req.params;
    const { reason } = req.body;

    // Validate account type
    if (!['paper', 'live'].includes(accountType)) {
      return res.status(400).json({ error: 'Invalid account type' });
    }

    // Get instance
    const instance = db.queryOne(`
      SELECT * FROM strategy_instances WHERE id = ?
    `, [instanceId]);

    if (!instance) {
      return res.status(404).json({ error: 'Instance not found' });
    }

    // Already paused?
    if (instance.enabled === 0) {
      return res.json({
        success: true,
        message: 'Instance already paused',
        instance: { ...instance, enabled: false }
      });
    }

    // Pause the instance
    db.run(`
      UPDATE strategy_instances
      SET enabled = 0
      WHERE id = ?
    `, [instanceId]);

    // Log the action
    try {
      db.run(`
        INSERT INTO control_actions (timestamp, actor, action, target, previous_state, new_state, reason, result, account_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `, [
        Date.now(),
        'operator:ui',
        'pause_instance',
        instanceId,
        'enabled',
        'paused',
        reason || 'Paused from strategy dashboard',
        'success',
        instance.account_id
      ]);
    } catch (e) {
      // control_actions table may not exist
      console.warn('[Strategies] Could not log control action:', e.message);
    }

    res.json({
      success: true,
      message: 'Instance paused',
      instance: { ...instance, enabled: false }
    });
  } catch (err) {
    console.error('[Strategies] Pause error:', err);
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /strategies/api/:accountType/:instanceId/start - Start a strategy instance
 *
 * Returns instance to normal mode. Cannot override account or global mode causes.
 */
router.post('/api/:accountType/:instanceId/start', (req, res) => {
  try {
    const { accountType, instanceId } = req.params;
    const { reason } = req.body;

    // Validate account type
    if (!['paper', 'live'].includes(accountType)) {
      return res.status(400).json({ error: 'Invalid account type' });
    }

    // Get instance
    const instance = db.queryOne(`
      SELECT * FROM strategy_instances WHERE id = ?
    `, [instanceId]);

    if (!instance) {
      return res.status(404).json({ error: 'Instance not found' });
    }

    // Already enabled?
    if (instance.enabled === 1) {
      return res.json({
        success: true,
        message: 'Instance already active',
        instance: { ...instance, enabled: true }
      });
    }

    // Check if account or global mode would prevent trading
    // (This is a placeholder - actual mode checking would go here)
    // For now, just enable the instance

    // Start the instance
    db.run(`
      UPDATE strategy_instances
      SET enabled = 1
      WHERE id = ?
    `, [instanceId]);

    // Log the action
    try {
      db.run(`
        INSERT INTO control_actions (timestamp, actor, action, target, previous_state, new_state, reason, result, account_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `, [
        Date.now(),
        'operator:ui',
        'start_instance',
        instanceId,
        'paused',
        'enabled',
        reason || 'Started from strategy dashboard',
        'success',
        instance.account_id
      ]);
    } catch (e) {
      console.warn('[Strategies] Could not log control action:', e.message);
    }

    res.json({
      success: true,
      message: 'Instance started',
      instance: { ...instance, enabled: true }
    });
  } catch (err) {
    console.error('[Strategies] Start error:', err);
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /strategies/api/:accountType/:instanceId/flatten - Flatten position and pause
 *
 * Closes any open position at market price and pauses the instance.
 * Requires typed confirmation for live accounts.
 */
router.post('/api/:accountType/:instanceId/flatten', async (req, res) => {
  try {
    const { accountType, instanceId } = req.params;
    const { reason, confirmation } = req.body;

    // Validate account type
    if (!['paper', 'live'].includes(accountType)) {
      return res.status(400).json({ error: 'Invalid account type' });
    }

    // For live accounts, require typed confirmation
    if (accountType === 'live' && confirmation !== 'FLATTEN') {
      return res.status(400).json({
        error: 'Live account flatten requires confirmation',
        message: 'Set confirmation: "FLATTEN" in request body'
      });
    }

    // Get instance
    const instance = db.queryOne(`
      SELECT * FROM strategy_instances WHERE id = ?
    `, [instanceId]);

    if (!instance) {
      return res.status(404).json({ error: 'Instance not found' });
    }

    // Check for open position
    const position = db.queryOne(`
      SELECT * FROM positions
      WHERE instance_id = ?
        AND quantity != 0
    `, [instanceId]);

    // Pause the instance first, so the pipeline does not trade against the close
    db.run(`
      UPDATE strategy_instances
      SET enabled = 0
      WHERE id = ?
    `, [instanceId]);

    // H6.5: cancel the instance's working orders, then close its positions at
    // market through the order manager (paper guard and MIDAS_NO_TRADE apply).
    let close = null;
    if (hookup.isEnabled('h6')) {
      close = await flattenInstance(instance.account_id, instanceId, {
        reason: 'flatten_and_pause',
        ...(flattenTimings || {})
      });
    } else if (position) {
      console.log(`[Strategies] hookup.h6 off: not closing ${instanceId} position of ${position.quantity}`);
    }

    // Log the action
    try {
      db.run(`
        INSERT INTO control_actions (timestamp, actor, action, target, previous_state, new_state, reason, result, account_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `, [
        Date.now(),
        'operator:ui',
        'flatten_and_pause',
        instanceId,
        position ? `position:${position.quantity}` : 'flat',
        close ? (close.success ? 'paused:flat' : 'paused:not_flat') : (position ? 'paused:position_left_open' : 'paused:flat'),
        reason || 'Flatten and pause from strategy dashboard',
        close && !close.success ? `incomplete: ${close.error}` : 'success',
        instance.account_id
      ]);
    } catch (e) {
      console.warn('[Strategies] Could not log control action:', e.message);
    }

    if (close && !close.success) {
      return res.json({
        success: false,
        error: `Instance paused, but not flat: ${close.error}`,
        instance: { ...instance, enabled: false },
        close
      });
    }

    let message;
    if (close) {
      message = close.closeOrders.length
        ? `Position closed and instance paused (had ${position ? position.quantity : '?'} shares)`
        : 'Instance paused (no position to close)';
    } else {
      message = position
        ? `Instance paused; position of ${position.quantity} left open (hookup.h6 is off)`
        : 'Instance paused (no position to close)';
    }

    res.json({
      success: true,
      message,
      instance: { ...instance, enabled: false },
      positionClosed: !!(close && close.closeOrders.length),
      close
    });
  } catch (err) {
    console.error('[Strategies] Flatten error:', err);
    res.status(500).json({ error: err.message });
  }
});

// Test hook: shorter waits for the flatten route.
let flattenTimings = null;
router._setFlattenTimings = (t) => { flattenTimings = t; };

function waitUntil(predicate, timeoutMs, pollMs) {
  return new Promise((resolve) => {
    const started = Date.now();
    const tick = () => {
      let ok = false;
      try { ok = predicate(); } catch (e) { ok = false; }
      if (ok || Date.now() - started >= timeoutMs) return resolve(ok);
      setTimeout(tick, pollMs);
    };
    tick();
  });
}

/**
 * Close one instance's positions (H6.5), using only the order manager's
 * public functions:
 *   1. cancel the instance's working orders (protective stop/target too) and
 *      wait for IBKR to confirm (submit() refuses to send an exit while a
 *      protective order is still working)
 *   2. send a market order closing each open position of the instance
 *   3. wait until the instance is flat
 * Never pretends: success is false with the reason when anything is left.
 */
async function flattenInstance(accountId, instanceId, options = {}) {
  const { reason = 'flatten', cancelWaitMs = 10000, fillWaitMs = 15000, pollMs = 250 } = options;
  const orderManager = require('../src/orders/order-manager');
  const positionTracker = require('../src/positions/tracker');
  const orderBuilder = require('../src/orders/order-builder');
  const clock = require('../src/core/clock');

  const summary = { accountId, instanceId, success: false, cancelled: [], closeOrders: [], error: null };
  const openPositions = () => positionTracker.getAllPositions({ accountId }).filter(p => p.instanceId === instanceId);
  const working = () => orderManager.getWorkingOrders({ accountId, instanceId });

  try {
    const before = working();
    summary.cancelled = before.length ? orderManager.requestCancel(accountId, before, reason) : [];
    await waitUntil(() => working().length === 0, cancelWaitMs, pollMs);
    const still = working();
    if (still.length) {
      summary.remainingWorking = still.map(o => o.client_order_id);
      summary.error = `${still.length} order(s) still working after cancel wait`;
      return summary;
    }

    for (const pos of openPositions()) {
      const order = {
        clientOrderId: orderBuilder.generateClientOrderId('flat'),
        symbol: pos.symbol,
        conId: pos.conId,
        action: pos.quantity > 0 ? 'SELL' : 'BUY',
        quantity: Math.abs(pos.quantity),
        orderType: 'MKT',
        tif: 'DAY',
        isExit: true,
        // Same rule as order-manager closeAllPositions (H2): newest bar close
        // within 15 min, else the average entry.
        decisionPriceCents: orderManager.lastPriceCents(pos.conId) || pos.avgEntryCents,
        decisionTime: clock.now()
      };
      const r = orderManager.submit([order], { accountId, instanceId });
      summary.closeOrders.push({ symbol: pos.symbol, quantity: pos.quantity, clientOrderId: order.clientOrderId, ...r });
      if (!r.submitted) {
        summary.error = `close for ${pos.symbol} not sent: ${r.reason}${r.error ? ' (' + r.error + ')' : ''}`;
      }
    }
    if (summary.error) return summary;

    await waitUntil(() => openPositions().length === 0, fillWaitMs, pollMs);
    const left = openPositions();
    if (left.length) {
      summary.remainingPositions = left.map(p => ({ symbol: p.symbol, quantity: p.quantity }));
      summary.error = `${left.length} position(s) still open after close wait`;
      return summary;
    }
    summary.success = true;
    return summary;
  } catch (err) {
    summary.error = err.message;
    return summary;
  }
}

/**
 * GET /strategies/api/:accountType/:instanceId/stats - Get instance statistics
 *
 * Returns position, P&L, trade counts, win rate, etc.
 */
router.get('/api/:accountType/:instanceId/stats', (req, res) => {
  try {
    const { accountType, instanceId } = req.params;

    // Get instance
    const instance = db.queryOne(`
      SELECT * FROM strategy_instances WHERE id = ?
    `, [instanceId]);

    if (!instance) {
      return res.status(404).json({ error: 'Instance not found' });
    }

    // Get current position
    let position = null;
    try {
      position = db.queryOne(`
        SELECT * FROM positions
        WHERE instance_id = ? AND quantity != 0
        ORDER BY opened_at DESC LIMIT 1
      `, [instanceId]);
    } catch (e) {
      // positions table may not exist
    }

    // Get today's stats
    const todayMs = marketDay.startOfDay(clock.now());

    let todayStats = { trades: 0, pnl: 0, wins: 0, losses: 0 };
    let allTimeStats = { trades: 0, wins: 0, losses: 0, winRate: 0 };
    let attributionSource = 'fills';

    if (hookup.isEnabled('h6')) {
      // H6.1: round trips, P&L, drawdown from logging/attribution
      const today = attribution.getForInstance(instanceId, { since: todayMs });
      const all = attribution.getForInstance(instanceId);
      todayStats = {
        trades: today.tradeCount,
        pnl: today.netPnLCents / 100,
        pnlCents: today.netPnLCents,
        wins: today.winCount,
        losses: today.lossCount
      };
      allTimeStats = {
        trades: all.tradeCount,
        wins: all.winCount,
        losses: all.lossCount,
        winRate: all.winRate,
        grossPnLCents: all.grossPnLCents,
        commissionCents: all.commissionCents,
        netPnLCents: all.netPnLCents,
        expectancyCents: all.expectancyCents,
        maxDrawdownCents: all.maxDrawdownCents,
        currentDrawdownCents: all.currentDrawdownCents,
        marginBps: all.marginBps,
        turnoverCents: all.turnoverCents
      };
      attributionSource = 'attribution';
    } else {
      try {
        const todayFills = db.query(`
          SELECT * FROM fills
          WHERE instance_id = ?
            AND timestamp >= ?
            AND is_entry = 0
        `, [instanceId, todayMs]);
        todayStats.trades = todayFills.length;
      } catch (e) {
        // fills table may not exist or have different schema
      }
      try {
        const allFills = db.query(`
          SELECT COUNT(*) as count FROM fills
          WHERE instance_id = ?
            AND is_entry = 0
        `, [instanceId]);
        allTimeStats.trades = allFills[0]?.count || 0;
      } catch (e) {
        // fills table may not exist
      }
    }

    res.json({
      instanceId,
      position: position ? {
        quantity: position.quantity,
        avgPrice: position.avg_entry_cents ? position.avg_entry_cents / 100 : null,
        side: position.quantity > 0 ? 'long' : 'short'
      } : null,
      today: todayStats,
      allTime: allTimeStats,
      source: attributionSource
    });
  } catch (err) {
    console.error('[Strategies] Stats error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// H6.3: decision log and attribution queries (logging/query.js)
// All bounded by query.MAX_RESULTS. 503 when hookup.h6 is off.
// ═══════════════════════════════════════════════════════════════════════════

function requireH6(req, res, next) {
  if (!hookup.isEnabled('h6')) return res.status(503).json({ error: 'hookup.h6 is off' });
  next();
}

function intParam(v) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/**
 * GET /strategies/api/:accountType/:instanceId/decisions?outcome=&since=&until=&limit=&offset=
 */
router.get('/api/:accountType/:instanceId/decisions', requireH6, (req, res) => {
  try {
    const { instanceId } = req.params;
    res.json(decisionQuery.queryDecisions({
      instanceId,
      outcome: req.query.outcome || undefined,
      since: intParam(req.query.since),
      until: intParam(req.query.until),
      limit: intParam(req.query.limit) || 100,
      offset: intParam(req.query.offset) || 0
    }));
  } catch (err) {
    console.error('[Strategies] Decisions error:', err);
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /strategies/api/:accountType/:instanceId/diagnostics?since=&until=
 * Outcome counts and the no-signal breakdown.
 */
router.get('/api/:accountType/:instanceId/diagnostics', requireH6, (req, res) => {
  try {
    const opts = { instanceId: req.params.instanceId, since: intParam(req.query.since), until: intParam(req.query.until) };
    res.json({
      instanceId: req.params.instanceId,
      outcomes: decisionQuery.getOutcomeBreakdown(opts),
      noSignal: decisionQuery.getNoSignalBreakdown(opts)
    });
  } catch (err) {
    console.error('[Strategies] Diagnostics error:', err);
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /strategies/api/:accountType/:instanceId/trades?since=&until=&limit=
 * Closed round trips (newest first) and the instance's attribution summary.
 */
router.get('/api/:accountType/:instanceId/trades', requireH6, (req, res) => {
  try {
    const { instanceId } = req.params;
    const opts = { since: intParam(req.query.since), until: intParam(req.query.until) };
    res.json({
      instanceId,
      attribution: decisionQuery.queryAttribution({ instanceId, ...opts }),
      trades: decisionQuery.queryTrades(instanceId, { ...opts, limit: intParam(req.query.limit) })
    });
  } catch (err) {
    console.error('[Strategies] Trades error:', err);
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /strategies/api/:accountType/:instanceId/chain/:chainId
 * Decision -> orders -> fills for one evaluation (chain id or evaluation id).
 */
router.get('/api/:accountType/:instanceId/chain/:chainId', requireH6, (req, res) => {
  try {
    const chain = decisionQuery.getTradeChain(req.params.chainId);
    const foreign = chain.decisions.some(d => d.instance_id !== req.params.instanceId);
    if (chain.decisions.length === 0 || foreign) return res.status(404).json({ error: 'Chain not found for this instance' });
    res.json(chain);
  } catch (err) {
    console.error('[Strategies] Chain error:', err);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
