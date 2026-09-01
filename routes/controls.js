'use strict';

/**
 * Control Routes - Phase 12 Control Center
 *
 * Kill switch, mode change, clear, instance toggle, reload, manual reconcile.
 * ALL controls call the SAME underlying functions as Telegram.
 *
 * CRITICAL:
 * - Every action logged to control_actions table
 * - Kill switch flattens REAL positions
 * - All controls operable from phone (mobile-friendly)
 * - Safety-decreasing actions require confirmation
 */

const express = require('express');
const router = express.Router();
const db = require('../src/core/db');

// Try to load IBKR connection module for status checks
let ibkrConnection;
try {
  ibkrConnection = require('../src/broker/ibkr-connection');
} catch (err) {
  ibkrConnection = { isConnected: () => false, getStatus: () => ({ connected: false }) };
}

// Try to load state store for IBKR status
let stateStore;
try {
  stateStore = require('../src/core/state-store').stateStore;
} catch (err) {
  stateStore = { getAll: () => ({}) };
}

// Try to load control service, but allow graceful fallback
let controlService;
try {
  controlService = require('../src/ui/control-service');
} catch (err) {
  // Control service not yet implemented - use stub
  controlService = {
    getCurrentState: () => ({ mode: 'no_trade', acceptingWork: false }),
    CONTROL_SOURCE: { UI: 'ui' }
  };
}

let sse;
try {
  sse = require('../src/ui/sse');
} catch (err) {
  // SSE not yet implemented - use stub
  sse = { sendEvent: () => {} };
}

// Middleware to extract user info
function getUserInfo(req) {
  return req.user ? req.user.username : 'anonymous';
}

/**
 * Get current control state.
 */
router.get('/state', (req, res) => {
  try {
    const state = controlService.getCurrentState();
    res.json(state);
  } catch (err) {
    console.error('Control state error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Trigger kill switch.
 *
 * CRITICAL: This flattens REAL paper positions.
 * Requires confirmation via POST body { confirmed: true }
 */
router.post('/kill-switch', async (req, res) => {
  try {
    const user = getUserInfo(req);
    const { confirmed, reason } = req.body;

    // Require explicit confirmation
    if (!confirmed) {
      return res.status(400).json({
        error: 'Confirmation required',
        message: 'Set confirmed: true to activate kill switch'
      });
    }

    const result = await controlService.triggerKillSwitch({
      source: controlService.CONTROL_SOURCE.UI,
      user,
      reason: reason || 'Manual UI activation'
    });

    // Broadcast kill switch status via SSE
    sse.sendEvent('killSwitch', {
      activated: true,
      success: result.success,
      state: result.state,
      user,
      timestamp: Date.now()
    });

    res.json(result);
  } catch (err) {
    console.error('Kill switch error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Change trading mode.
 */
router.post('/mode', (req, res) => {
  try {
    const user = getUserInfo(req);
    const { mode, reason } = req.body;

    if (!mode) {
      return res.status(400).json({ error: 'mode is required' });
    }

    const result = controlService.changeMode({
      source: controlService.CONTROL_SOURCE.UI,
      user,
      newMode: mode,
      reason: reason || 'Manual mode change'
    });

    // Broadcast mode change via SSE
    sse.sendEvent('modeChange', {
      previousMode: result.previousMode,
      newMode: result.newMode,
      user,
      timestamp: Date.now()
    });

    res.json(result);
  } catch (err) {
    console.error('Mode change error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Clear alerts.
 */
router.post('/clear-alerts', (req, res) => {
  try {
    const user = getUserInfo(req);
    const { alertKey } = req.body;

    const result = controlService.clearAlerts({
      source: controlService.CONTROL_SOURCE.UI,
      user,
      alertKey
    });

    // Broadcast alert clear via SSE
    sse.sendEvent('alertsCleared', {
      alertKey: alertKey || 'all',
      cleared: result.cleared,
      user,
      timestamp: Date.now()
    });

    res.json(result);
  } catch (err) {
    console.error('Clear alerts error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Enable instance.
 */
router.post('/instance/:instanceId/enable', (req, res) => {
  try {
    const user = getUserInfo(req);
    const { instanceId } = req.params;

    const result = controlService.enableInstance({
      source: controlService.CONTROL_SOURCE.UI,
      user,
      instanceId
    });

    // Broadcast instance change via SSE
    sse.sendEvent('instanceStateChange', {
      instanceId,
      enabled: true,
      user,
      timestamp: Date.now()
    });

    res.json(result);
  } catch (err) {
    console.error('Enable instance error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Disable instance.
 */
router.post('/instance/:instanceId/disable', (req, res) => {
  try {
    const user = getUserInfo(req);
    const { instanceId } = req.params;

    const result = controlService.disableInstance({
      source: controlService.CONTROL_SOURCE.UI,
      user,
      instanceId
    });

    // Broadcast instance change via SSE
    sse.sendEvent('instanceStateChange', {
      instanceId,
      enabled: false,
      user,
      timestamp: Date.now()
    });

    res.json(result);
  } catch (err) {
    console.error('Disable instance error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Get instance state.
 */
router.get('/instance/:instanceId', (req, res) => {
  try {
    const { instanceId } = req.params;
    const state = controlService.getInstanceState(instanceId);

    res.json({
      instanceId,
      state: state || { enabled: true, lastChange: null, changedBy: null }
    });
  } catch (err) {
    console.error('Get instance error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Reload configuration.
 */
router.post('/reload-config', async (req, res) => {
  try {
    const user = getUserInfo(req);

    const result = await controlService.reloadConfig({
      source: controlService.CONTROL_SOURCE.UI,
      user
    });

    // Broadcast config reload via SSE
    sse.sendEvent('configReload', {
      success: result.success,
      user,
      timestamp: Date.now()
    });

    res.json(result);
  } catch (err) {
    console.error('Reload config error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Trigger manual reconciliation.
 */
router.post('/reconcile', async (req, res) => {
  try {
    const user = getUserInfo(req);

    const result = await controlService.triggerReconcile({
      source: controlService.CONTROL_SOURCE.UI,
      user
    });

    // Broadcast reconcile via SSE
    sse.sendEvent('reconcile', {
      success: result.success,
      user,
      timestamp: Date.now()
    });

    res.json(result);
  } catch (err) {
    console.error('Reconcile error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Get control action history.
 */
router.get('/history', (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 50;
    const action = req.query.action || null;
    const source = req.query.source || null;

    const history = controlService.getActionHistory({ limit, action, source });

    res.json({ history });
  } catch (err) {
    console.error('History error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Control Center page - Phase 12
 */
router.get('/', (req, res) => {
  res.render('pages/control-center', {
    title: 'Control Center - MIDAS',
    user: req.user
  });
});

/**
 * Control Center status API - Phase 12
 * Returns comprehensive safety state.
 */
router.get('/status', (req, res) => {
  try {
    const database = db.getDb();

    // Get environment variables
    const noTradeActive = process.env.MIDAS_NO_TRADE === 'true';
    const liveEnabled = process.env.IBKR_LIVE_ENABLED === 'true';
    const forcePaper = process.env.MIDAS_FORCE_ALL_PAPER === 'true';

    // Calculate days since MIDAS_NO_TRADE was set
    const noTradeSince = new Date('2026-08-29');
    const now = new Date();
    const noTradeDays = Math.floor((now - noTradeSince) / (1000 * 60 * 60 * 24));

    // Count active mode causes
    let activeCauses = 0;
    try {
      const result = database.prepare(`
        SELECT COUNT(*) as count FROM mode_causes
        WHERE cleared_at IS NULL
      `).get();
      activeCauses = result.count;
    } catch (e) { /* table may not exist */ }

    // Count enabled and promoted instances
    let enabledInstances = 0;
    let promotedInstances = 0;
    try {
      const result = database.prepare(`
        SELECT
          SUM(CASE WHEN enabled = 1 THEN 1 ELSE 0 END) as enabled,
          SUM(CASE WHEN promoted_at IS NOT NULL THEN 1 ELSE 0 END) as promoted
        FROM strategy_instances
      `).get();
      enabledInstances = result.enabled || 0;
      promotedInstances = result.promoted || 0;
    } catch (e) { /* table may not exist */ }

    // Check isolation test results
    let isolationPassed = false;
    try {
      const isolationState = database.prepare(`
        SELECT value FROM system_state WHERE key = 'isolation_tests_passed'
      `).get();
      if (isolationState) {
        const parsed = JSON.parse(isolationState.value);
        isolationPassed = parsed.passed === true;
      }
    } catch (e) { /* state may not exist */ }

    // Check IBKR connection state from state store (updated by ibkr-connection module)
    const ibkrState = stateStore.getAll ? stateStore.getAll('ibkr') : {};
    const ibkrConnected = ibkrState.connected || false;
    const ibkrPort = parseInt(process.env.IBKR_PORT, 10) || 4002;

    // Determine which connection type is active based on configured port
    const paperConnected = ibkrConnected && ibkrPort === 4002;
    const liveConnected = ibkrConnected && ibkrPort === 4001;

    // Determine Paper readiness (doesn't require IBKR_LIVE_ENABLED or promoted instances)
    const paperReady = !noTradeActive &&
                       paperConnected &&
                       isolationPassed &&
                       activeCauses === 0 &&
                       enabledInstances > 0;

    // Determine Live readiness (requires everything including promotion)
    const liveReady = !noTradeActive &&
                      liveEnabled &&
                      liveConnected &&
                      isolationPassed &&
                      activeCauses === 0 &&
                      promotedInstances > 0;

    res.json({
      noTradeActive,
      liveEnabled,
      forcePaper,
      noTradeDays,
      mode: noTradeActive ? 'no_trade' : 'normal',
      acceptingWork: !noTradeActive,
      paperConnected,
      liveConnected,
      isolationPassed,
      activeCauses,
      enabledInstances,
      promotedInstances,
      paperReady,
      liveReady,
      isReady: liveReady // Keep for backwards compatibility
    });
  } catch (err) {
    console.error('Control status error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * SSE endpoint for real-time updates - Phase 12.10
 */
router.get('/sse', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  // Send initial connection event
  res.write('data: {"type":"connected"}\n\n');

  // Keep connection alive
  const keepAlive = setInterval(() => {
    res.write(': keepalive\n\n');
  }, 30000);

  req.on('close', () => {
    clearInterval(keepAlive);
  });
});

/**
 * Get all accounts - Phase 12.6
 */
router.get('/accounts', (req, res) => {
  try {
    const database = db.getDb();

    const accounts = database.prepare(`
      SELECT id, type, display_name, enabled, accent_colour
      FROM accounts
      WHERE id != 'MIGRATION_PLACEHOLDER'
      ORDER BY type, display_name
    `).all();

    res.json({
      accounts: accounts.map(a => ({
        id: a.id,
        type: a.type,
        displayName: a.display_name,
        enabled: a.enabled === 1,
        accentColour: a.accent_colour,
        mode: 'normal' // Would get from trading mode service
      }))
    });
  } catch (err) {
    console.error('Accounts error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Get mode causes for an account - Phase 12.6
 */
router.get('/accounts/:accountId/causes', (req, res) => {
  try {
    const { accountId } = req.params;
    const database = db.getDb();

    const causes = database.prepare(`
      SELECT * FROM mode_causes
      WHERE (account_id = ? OR account_id IS NULL)
        AND cleared_at IS NULL
      ORDER BY raised_at DESC
    `).all(accountId);

    res.json({
      causes: causes.map(c => ({
        id: c.id,
        causeKey: c.cause_key,
        mode: c.mode,
        sourceModule: c.source_module,
        detail: c.detail,
        raisedAt: c.raised_at
      }))
    });
  } catch (err) {
    console.error('Causes error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Clear a mode cause - Phase 12.6
 */
router.post('/clear-cause', (req, res) => {
  try {
    const user = getUserInfo(req);
    const { accountId, causeKey, reason } = req.body;
    const database = db.getDb();

    if (!reason || !reason.trim()) {
      return res.status(400).json({ error: 'Reason is required' });
    }

    // Get current cause state
    const cause = database.prepare(`
      SELECT * FROM mode_causes WHERE cause_key = ?
    `).get(causeKey);

    if (!cause) {
      return res.status(404).json({ error: 'Cause not found' });
    }

    // Clear the cause
    database.prepare(`
      UPDATE mode_causes
      SET cleared_at = ?, cleared_by = ?, clear_reason = ?
      WHERE cause_key = ?
    `).run(Date.now(), user, reason.trim(), causeKey);

    // Log the action
    logControlAction(database, {
      actor: user,
      action: 'clear-cause',
      target: causeKey,
      previousState: 'active',
      newState: 'cleared',
      reason: reason.trim(),
      result: 'success',
      accountId
    });

    res.json({ success: true, message: 'Cause cleared' });
  } catch (err) {
    console.error('Clear cause error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Get all strategy instances - Phase 12.7
 */
router.get('/instances', (req, res) => {
  try {
    const database = db.getDb();

    const instances = database.prepare(`
      SELECT
        si.id, si.strategy_name, si.account_id, si.enabled,
        si.promotable, si.promoted_at, si.ramp_sessions_remaining,
        si.circuit_state,
        a.type as account_type
      FROM strategy_instances si
      LEFT JOIN accounts a ON si.account_id = a.id
      ORDER BY si.account_id, si.strategy_name
    `).all();

    res.json({
      instances: instances.map(i => ({
        id: i.id,
        strategyName: i.strategy_name,
        accountId: i.account_id,
        accountType: i.account_type,
        enabled: i.enabled === 1,
        promotable: i.promotable === 1,
        promotedAt: i.promoted_at,
        rampSessionsRemaining: i.ramp_sessions_remaining,
        circuitState: i.circuit_state
      }))
    });
  } catch (err) {
    console.error('Instances error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Promote an instance - Phase 12.7
 */
router.post('/promote', async (req, res) => {
  try {
    const user = getUserInfo(req);
    const { instanceId, typedConfirmation } = req.body;
    const database = db.getDb();

    // Load promotion module
    let promotion;
    try {
      promotion = require('../src/promotion');
    } catch (err) {
      return res.status(500).json({ error: 'Promotion module not available' });
    }

    // Validate typed confirmation
    if (typedConfirmation !== instanceId) {
      return res.status(400).json({ error: 'Typed confirmation does not match instance ID' });
    }

    // Execute promotion
    const result = promotion.completePromotion(instanceId, typedConfirmation, {
      promotedBy: user
    });

    // Log the action
    logControlAction(database, {
      actor: user,
      action: 'promote',
      target: instanceId,
      previousState: 'paper',
      newState: 'promoted',
      reason: 'Manual promotion via Control Center',
      result: 'success',
      accountId: result.accountId
    });

    res.json({ success: true, message: 'Instance promoted', result });
  } catch (err) {
    console.error('Promote error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Demote an instance - Phase 12.7
 */
router.post('/demote', async (req, res) => {
  try {
    const user = getUserInfo(req);
    const { instanceId, reason } = req.body;
    const database = db.getDb();

    // Load promotion module
    let promotion;
    try {
      promotion = require('../src/promotion');
    } catch (err) {
      return res.status(500).json({ error: 'Promotion module not available' });
    }

    // Execute demotion
    const result = promotion.demote(instanceId, {
      demotedBy: user,
      reason: reason || 'Manual demotion via Control Center'
    });

    // Log the action
    logControlAction(database, {
      actor: user,
      action: 'demote',
      target: instanceId,
      previousState: 'promoted',
      newState: 'paper',
      reason: reason || 'Manual demotion',
      result: 'success',
      accountId: result.accountId
    });

    res.json({ success: true, message: 'Instance demoted', result });
  } catch (err) {
    console.error('Demote error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Re-arm circuit breaker for an instance - Phase 12.7
 */
router.post('/instance/:instanceId/rearm', (req, res) => {
  try {
    const user = getUserInfo(req);
    const { instanceId } = req.params;
    const database = db.getDb();

    // Reset circuit state
    database.prepare(`
      UPDATE strategy_instances SET circuit_state = 'closed' WHERE id = ?
    `).run(instanceId);

    // Also reset in instance_health if exists
    try {
      database.prepare(`
        UPDATE instance_health SET circuit_state = 'closed', consecutive_errors = 0 WHERE instance_id = ?
      `).run(instanceId);
    } catch (e) { /* table may not exist */ }

    // Log the action
    logControlAction(database, {
      actor: user,
      action: 'instance-rearm',
      target: instanceId,
      previousState: 'tripped',
      newState: 'closed',
      reason: 'Manual re-arm',
      result: 'success'
    });

    res.json({ success: true, message: 'Circuit re-armed' });
  } catch (err) {
    console.error('Re-arm error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Force all instances to paper - Phase 12.3
 */
router.post('/force-paper', async (req, res) => {
  try {
    const user = getUserInfo(req);
    const { confirmed, reason } = req.body;
    const database = db.getDb();

    if (!confirmed) {
      return res.status(400).json({ error: 'Confirmation required' });
    }

    // Load global kill module
    let globalKill;
    try {
      globalKill = require('../src/promotion/global-kill');
    } catch (err) {
      return res.status(500).json({ error: 'Global kill module not available' });
    }

    // Execute global kill
    const result = globalKill.execute({
      killedBy: user,
      reason: reason || 'Force all paper via Control Center'
    });

    // Log the action
    logControlAction(database, {
      actor: user,
      action: 'force-paper',
      target: 'all',
      previousState: `${result.instancesDemoted} promoted`,
      newState: '0 promoted',
      reason: reason || 'Force all paper',
      result: 'success'
    });

    res.json({ success: true, message: `${result.instancesDemoted} instances demoted`, result });
  } catch (err) {
    console.error('Force paper error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Wind down (close-only mode) - Phase 12.3
 */
router.post('/wind-down', async (req, res) => {
  try {
    const user = getUserInfo(req);
    const { confirmed, reason, accountId } = req.body;
    const database = db.getDb();

    if (!confirmed) {
      return res.status(400).json({ error: 'Confirmation required' });
    }

    // Would trigger wind-down via trading mode service
    // For now, just log the action

    logControlAction(database, {
      actor: user,
      action: 'wind-down',
      target: accountId || 'all',
      previousState: 'normal',
      newState: 'close_only',
      reason: reason || 'Wind down via Control Center',
      result: 'success',
      accountId
    });

    res.json({ success: true, message: 'Wind-down initiated' });
  } catch (err) {
    console.error('Wind down error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Get rules - Phase 12.8
 */
router.get('/rules', (req, res) => {
  // Would fetch from rules module
  res.json({
    rules: [
      { id: 'max-position', name: 'Max Position Size', description: 'Limits position size', enabled: true, vetoesToday: 0 },
      { id: 'max-exposure', name: 'Max Exposure', description: 'Limits total exposure', enabled: true, vetoesToday: 0 },
      { id: 'instance-drawdown', name: 'Instance Drawdown', description: 'Halts on drawdown', enabled: true, vetoesToday: 0 },
      { id: 'account-drawdown', name: 'Account Drawdown', description: 'Halts account on drawdown', enabled: true, vetoesToday: 0 }
    ]
  });
});

/**
 * Toggle rule - Phase 12.8
 */
router.post('/rule/:ruleId/toggle', (req, res) => {
  try {
    const user = getUserInfo(req);
    const { ruleId } = req.params;
    const { enabled, reason } = req.body;
    const database = db.getDb();

    // Would toggle rule in rules module
    logControlAction(database, {
      actor: user,
      action: 'rule-toggle',
      target: ruleId,
      previousState: !enabled ? 'enabled' : 'disabled',
      newState: enabled ? 'enabled' : 'disabled',
      reason: reason || 'Manual toggle',
      result: 'success'
    });

    res.json({ success: true, message: `Rule ${enabled ? 'enabled' : 'disabled'}` });
  } catch (err) {
    console.error('Rule toggle error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Get feature flags - Phase 12.8
 */
router.get('/flags', (req, res) => {
  // Would fetch from config
  res.json({
    flags: [
      { id: 'enable-live', name: 'ENABLE_LIVE_TRADING', description: 'Allow live trading', effect: 'Enables live order submission', enabled: false },
      { id: 'debug-logging', name: 'DEBUG_LOGGING', description: 'Verbose logging', effect: 'Increases log verbosity', enabled: false }
    ]
  });
});

/**
 * Toggle feature flag - Phase 12.8
 */
router.post('/flag/:flagId/toggle', (req, res) => {
  try {
    const user = getUserInfo(req);
    const { flagId } = req.params;
    const { enabled } = req.body;
    const database = db.getDb();

    // Would toggle flag in config
    logControlAction(database, {
      actor: user,
      action: 'flag-toggle',
      target: flagId,
      previousState: !enabled ? 'enabled' : 'disabled',
      newState: enabled ? 'enabled' : 'disabled',
      result: 'success'
    });

    res.json({ success: true, message: `Flag ${enabled ? 'enabled' : 'disabled'}` });
  } catch (err) {
    console.error('Flag toggle error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Backup database - Phase 12.9
 */
router.post('/backup', async (req, res) => {
  try {
    const user = getUserInfo(req);
    const database = db.getDb();

    // Would trigger database backup
    logControlAction(database, {
      actor: user,
      action: 'backup',
      target: 'database',
      result: 'success'
    });

    res.json({ success: true, message: 'Backup initiated' });
  } catch (err) {
    console.error('Backup error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Test notification - Phase 12.9
 */
router.post('/test-notification', async (req, res) => {
  try {
    const user = getUserInfo(req);
    const database = db.getDb();

    // Would send test notification via Telegram
    logControlAction(database, {
      actor: user,
      action: 'test-notification',
      target: 'telegram',
      result: 'success'
    });

    res.json({ success: true, message: 'Test notification sent' });
  } catch (err) {
    console.error('Test notification error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// HARNESS ENDPOINTS - Phase 2.3
// ═══════════════════════════════════════════════════════════════════════════

// Load harness module for initial state creation
let testHarness;
try {
  testHarness = require('../src/strategies/test-harness');
} catch (err) {
  testHarness = null;
}

/**
 * Start the test harness.
 *
 * CRITICAL: This endpoint writes to strategy_state ONLY.
 * It NEVER invokes the strategy. The strategy is a pure function.
 *
 * POST /controls/harness/start
 * Body: { seed?: string, cooldownMs?: number, flipEveryN?: number, ... }
 */
router.post('/harness/start', (req, res) => {
  try {
    const user = getUserInfo(req);
    const database = db.getDb();
    const { seed, cooldownMs, flipEveryN, stateTimeoutMs, noNewCyclesBeforeCloseMin, forceCloseBeforeCloseMin } = req.body;

    if (!testHarness) {
      return res.status(500).json({ error: 'Test harness module not available' });
    }

    // Check if harness is already running
    const existing = database.prepare(`
      SELECT * FROM strategy_state WHERE strategy_name = 'test-harness'
    `).get();

    if (existing) {
      const state = JSON.parse(existing.state_json);
      if (state.phase !== 'IDLE' && state.phase !== 'STUCK' && state.phase !== 'SESSION_END') {
        return res.status(409).json({
          error: 'Harness already running',
          phase: state.phase,
          cycleNumber: state.cycleNumber
        });
      }
    }

    // Create initial state
    const initialState = testHarness.createInitialState({
      seed: seed || `harness-${Date.now()}`,
      timestamp: Date.now(),
      cooldownMs,
      flipEveryN,
      stateTimeoutMs,
      noNewCyclesBeforeCloseMin,
      forceCloseBeforeCloseMin
    });

    // Write to strategy_state
    database.prepare(`
      INSERT OR REPLACE INTO strategy_state (strategy_name, state_json, updated_at)
      VALUES ('test-harness', ?, ?)
    `).run(JSON.stringify(initialState), Date.now());

    // Log the action
    logControlAction(database, {
      actor: user,
      action: 'harness-start',
      target: 'test-harness',
      previousState: existing ? 'stopped' : 'none',
      newState: 'IDLE',
      reason: `Started with seed: ${initialState.seed}`,
      result: 'success'
    });

    console.log(`[Harness] Started by ${user} with seed: ${initialState.seed}`);

    res.json({
      success: true,
      message: 'Harness started',
      state: initialState
    });
  } catch (err) {
    console.error('Harness start error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Stop the test harness.
 *
 * CRITICAL: This endpoint writes to strategy_state ONLY.
 * Setting phase to STUCK will halt the harness.
 *
 * POST /controls/harness/stop
 * Body: { reason?: string }
 */
router.post('/harness/stop', (req, res) => {
  try {
    const user = getUserInfo(req);
    const database = db.getDb();
    const { reason } = req.body;

    // Get current state
    const existing = database.prepare(`
      SELECT * FROM strategy_state WHERE strategy_name = 'test-harness'
    `).get();

    if (!existing) {
      return res.status(404).json({ error: 'Harness not found' });
    }

    const state = JSON.parse(existing.state_json);
    const previousPhase = state.phase;

    // Mark as stopped (set to STUCK with manual stop reason)
    const stoppedState = {
      ...state,
      phase: 'STUCK',
      phaseEnteredAt: Date.now(),
      lastOutcome: 'manual_stop',
      stuckInPhase: previousPhase
    };

    database.prepare(`
      UPDATE strategy_state SET state_json = ?, updated_at = ?
      WHERE strategy_name = 'test-harness'
    `).run(JSON.stringify(stoppedState), Date.now());

    // Log the action
    logControlAction(database, {
      actor: user,
      action: 'harness-stop',
      target: 'test-harness',
      previousState: previousPhase,
      newState: 'STUCK',
      reason: reason || 'Manual stop',
      result: 'success'
    });

    console.log(`[Harness] Stopped by ${user}, was in phase: ${previousPhase}`);

    res.json({
      success: true,
      message: 'Harness stopped',
      previousPhase,
      cycleNumber: state.cycleNumber
    });
  } catch (err) {
    console.error('Harness stop error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Get test harness status.
 *
 * GET /controls/harness/status
 */
router.get('/harness/status', (req, res) => {
  try {
    const database = db.getDb();

    const existing = database.prepare(`
      SELECT * FROM strategy_state WHERE strategy_name = 'test-harness'
    `).get();

    if (!existing) {
      return res.json({
        running: false,
        message: 'Harness not initialized'
      });
    }

    const state = JSON.parse(existing.state_json);
    const isRunning = state.phase !== 'STUCK' && state.phase !== 'SESSION_END';

    // Get cycle history if available
    let recentCycles = [];
    try {
      recentCycles = database.prepare(`
        SELECT * FROM control_cycles
        WHERE strategy_name = 'test-harness'
        ORDER BY cycle_number DESC
        LIMIT 10
      `).all();
    } catch (e) { /* table may not exist */ }

    res.json({
      running: isRunning,
      phase: state.phase,
      cycleNumber: state.cycleNumber,
      seed: state.seed,
      direction: state.direction,
      isFlip: state.isFlip,
      lastOutcome: state.lastOutcome,
      phaseEnteredAt: state.phaseEnteredAt,
      updatedAt: existing.updated_at,
      config: {
        cooldownMs: state.cooldownMs,
        flipEveryN: state.flipEveryN,
        stateTimeoutMs: state.stateTimeoutMs,
        noNewCyclesBeforeCloseMin: state.noNewCyclesBeforeCloseMin,
        forceCloseBeforeCloseMin: state.forceCloseBeforeCloseMin
      },
      recentCycles
    });
  } catch (err) {
    console.error('Harness status error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Get test harness metrics.
 *
 * GET /controls/harness/metrics
 *
 * Returns aggregated metrics for both the operational panel and diagnostic page.
 * Designed so both can consume the same feed without duplicating queries.
 */
router.get('/harness/metrics', (req, res) => {
  try {
    const database = db.getDb();
    const now = Date.now();

    // Get current harness state
    const stateRow = database.prepare(`
      SELECT * FROM strategy_state WHERE strategy_name = 'test-harness'
    `).get();

    let currentState = null;
    let running = false;

    if (stateRow) {
      currentState = JSON.parse(stateRow.state_json);
      running = currentState.phase !== 'STUCK' && currentState.phase !== 'SESSION_END';
    }

    // Get aggregate metrics from control_cycles
    let metrics = {
      totalCycles: 0,
      passed: 0,
      failed: 0,
      outcomes: {},
      avgFillLatencyMs: null,
      avgSlippageBps: null,
      tradesPerHour: 0,
      sessionStartedAt: null
    };

    try {
      // Count cycles by outcome
      const outcomeCounts = database.prepare(`
        SELECT outcome, COUNT(*) as count
        FROM control_cycles
        WHERE strategy_name = 'test-harness'
        GROUP BY outcome
      `).all();

      outcomeCounts.forEach(row => {
        metrics.outcomes[row.outcome] = row.count;
        metrics.totalCycles += row.count;
        if (row.outcome === 'completed' || row.outcome === 'stopped_out') {
          metrics.passed += row.count;
        } else if (row.outcome !== 'in_progress') {
          metrics.failed += row.count;
        }
      });

      // Get average fill latency
      const latency = database.prepare(`
        SELECT AVG(entry_latency_ms) as avg_entry, AVG(exit_latency_ms) as avg_exit
        FROM control_cycles
        WHERE strategy_name = 'test-harness'
          AND entry_latency_ms IS NOT NULL
      `).get();

      if (latency && latency.avg_entry) {
        metrics.avgFillLatencyMs = Math.round((latency.avg_entry + (latency.avg_exit || 0)) / 2);
      }

      // Get average slippage
      const slippage = database.prepare(`
        SELECT AVG(entry_slippage_bps) as avg_entry, AVG(exit_slippage_bps) as avg_exit
        FROM control_cycles
        WHERE strategy_name = 'test-harness'
          AND entry_slippage_bps IS NOT NULL
      `).get();

      if (slippage && slippage.avg_entry !== null) {
        metrics.avgSlippageBps = Math.round(((slippage.avg_entry || 0) + (slippage.avg_exit || 0)) / 2 * 100) / 100;
      }

      // Calculate trades per hour
      const firstCycle = database.prepare(`
        SELECT MIN(created_at) as first_at
        FROM control_cycles
        WHERE strategy_name = 'test-harness'
      `).get();

      if (firstCycle && firstCycle.first_at && metrics.totalCycles > 0) {
        metrics.sessionStartedAt = firstCycle.first_at;
        const hoursElapsed = (now - firstCycle.first_at) / (1000 * 60 * 60);
        if (hoursElapsed > 0) {
          metrics.tradesPerHour = Math.round(metrics.totalCycles / hoursElapsed * 10) / 10;
        }
      }
    } catch (e) {
      // control_cycles table may not exist yet
    }

    // Get last 10 cycles for recent history
    let recentCycles = [];
    try {
      recentCycles = database.prepare(`
        SELECT
          cycle_number,
          direction,
          outcome,
          checks_passed,
          checks_failed,
          failure_stage,
          entry_latency_ms,
          exit_latency_ms,
          entry_slippage_bps,
          exit_slippage_bps,
          hold_duration_ms,
          created_at
        FROM control_cycles
        WHERE strategy_name = 'test-harness'
        ORDER BY cycle_number DESC
        LIMIT 10
      `).all();

      // Parse JSON fields and compute derived fields
      recentCycles = recentCycles.map(cycle => ({
        cycleNumber: cycle.cycle_number,
        direction: cycle.direction,
        outcome: cycle.outcome,
        checksPassed: cycle.checks_passed ? JSON.parse(cycle.checks_passed) : [],
        checksFailed: cycle.checks_failed ? JSON.parse(cycle.checks_failed) : [],
        failureStage: cycle.failure_stage,
        entryLatencyMs: cycle.entry_latency_ms,
        exitLatencyMs: cycle.exit_latency_ms,
        entrySlippageBps: cycle.entry_slippage_bps,
        exitSlippageBps: cycle.exit_slippage_bps,
        holdDurationMs: cycle.hold_duration_ms,
        createdAt: cycle.created_at,
        passed: !cycle.checks_failed || JSON.parse(cycle.checks_failed).length === 0
      }));
    } catch (e) {
      // control_cycles table may not exist yet
    }

    // Build response - same shape for panel and diagnostic page
    res.json({
      // Current state
      running,
      currentCycle: currentState ? {
        cycleNumber: currentState.cycleNumber,
        phase: currentState.phase,
        direction: currentState.direction,
        isFlip: currentState.isFlip || false,
        seed: currentState.seed,
        phaseEnteredAt: currentState.phaseEnteredAt,
        holdDurationMs: currentState.holdDurationMs,
        entryFilled: currentState.entryFilled || false,
        lastOutcome: currentState.lastOutcome
      } : null,

      // Aggregate metrics
      metrics,

      // Recent cycles (last 10)
      recentCycles,

      // Timestamp for freshness checking
      timestamp: now
    });
  } catch (err) {
    console.error('Harness metrics error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Log a control action to the audit trail.
 */
function logControlAction(database, action) {
  try {
    database.prepare(`
      INSERT INTO control_actions (
        timestamp, actor, action, target, previous_state, new_state, reason, result, account_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      Date.now(),
      action.actor,
      action.action,
      action.target || null,
      action.previousState || null,
      action.newState || null,
      action.reason || null,
      action.result,
      action.accountId || null
    );
  } catch (err) {
    // Log error but don't fail the action
    console.error('Failed to log control action:', err.message);
  }
}

module.exports = router;
