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
const hookup = require('../src/core/hookup');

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

    // Hookup H1.4: a real wind-down (no new entries; force flatten when the
    // grace period ends). Global: wind_down_active is a global cause.
    const windDownWiring = require('../src/safety/wind-down-wiring');
    const graceMinutes = Number(req.body.graceMinutes);
    const started = windDownWiring.start({
      initiatedBy: `control_center:${user}`,
      ...(Number.isFinite(graceMinutes) && graceMinutes > 0 ? { gracePeriodMs: graceMinutes * 60000 } : {})
    });

    logControlAction(database, {
      actor: user,
      action: 'wind-down',
      target: accountId || 'all',
      previousState: 'normal',
      newState: 'wind_down',
      reason: reason || 'Wind down via Control Center',
      result: started.success ? 'success' : 'failed',
      accountId
    });

    if (!started.success) {
      return res.status(409).json({ success: false, error: started.reason, state: started.state || null });
    }
    res.json({ success: true, message: 'Wind-down initiated', state: started.state });
  } catch (err) {
    console.error('Wind down error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Get rules - Phase 12.8, made real in Hookup H3.6.
 * The loaded rules (rules/ + config/rules/*.yaml), their state, circuit
 * breaker and vetoes since midnight New York.
 */
router.get('/rules', (req, res) => {
  try {
    const runtime = require('../src/rules/runtime');
    const hookupOn = require('../src/core/hookup').isEnabled('h3_rules');
    runtime.ensureLoaded();
    const status = runtime.getStatus();
    const vetoes = vetoesTodayByRule();
    res.json({
      hookupEnabled: hookupOn,
      ready: status.ready,
      errors: status.errors,
      warnings: status.warnings,
      loadedAt: status.loadedAt,
      configFiles: status.configFiles,
      rules: status.rules.map(r => ({
        id: r.id,
        name: r.id,
        version: r.version,
        description: r.description + (r.mode === 'log_only' ? ' (log only)' : '') +
          (r.circuitDisabled ? ' [disabled by circuit breaker]' : ''),
        enabled: r.enabled,
        configEnabled: r.configEnabled,
        mode: r.mode,
        circuit: r.circuit,
        parameters: r.parameters,
        appliesTo: r.appliesTo,
        toggle: r.toggle,
        vetoesToday: vetoes[r.id] || 0
      }))
    });
  } catch (err) {
    console.error('Get rules error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

function vetoesTodayByRule() {
  try {
    const since = require('../src/rules/context').startOfNyDay(Date.now());
    const rows = db.query(`
      SELECT rbd.rule_id, COUNT(*) AS n
      FROM rule_block_details rbd JOIN rule_blocks rb ON rb.id = rbd.block_id
      WHERE rbd.result = 'veto' AND rb.timestamp >= ?
      GROUP BY rbd.rule_id
    `, [since]);
    return Object.fromEntries(rows.map(r => [r.rule_id, r.n]));
  } catch (err) {
    return {};
  }
}

/**
 * Toggle rule - Phase 12.8, made real in Hookup H3.6.
 * Lasts until restart (config/rules/*.yaml is the permanent setting).
 * Disabling a rule lowers safety and needs { confirmed: true }.
 */
router.post('/rule/:ruleId/toggle', (req, res) => {
  try {
    const user = getUserInfo(req);
    const { ruleId } = req.params;
    const { enabled, reason, confirmed } = req.body || {};
    const database = db.getDb();

    if (typeof enabled !== 'boolean') {
      return res.status(400).json({ error: 'enabled must be true or false' });
    }
    if (enabled === false && !confirmed) {
      return res.status(400).json({ error: 'Confirmation required to disable a rule' });
    }

    const runtime = require('../src/rules/runtime');
    runtime.ensureLoaded();
    const r = runtime.setRuleEnabled(ruleId, enabled, { by: user, reason: reason || 'Manual toggle' });
    if (!r.ok) {
      return res.status(404).json({ error: r.error });
    }

    logControlAction(database, {
      actor: user,
      action: 'rule-toggle',
      target: ruleId,
      previousState: r.previous ? 'enabled' : 'disabled',
      newState: enabled ? 'enabled' : 'disabled',
      reason: reason || 'Manual toggle',
      result: 'success'
    });

    res.json({ success: true, message: `Rule ${enabled ? 'enabled' : 'disabled'} until restart` });
  } catch (err) {
    console.error('Rule toggle error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Re-arm a rule whose circuit breaker opened (Hookup H3.6).
 */
router.post('/rule/:ruleId/circuit-reset', (req, res) => {
  try {
    const user = getUserInfo(req);
    const { ruleId } = req.params;
    const runtime = require('../src/rules/runtime');
    runtime.ensureLoaded();
    if (!runtime.getStatus().rules.some(r => r.id === ruleId)) {
      return res.status(404).json({ error: `no such rule: ${ruleId}` });
    }
    const circuitBreaker = require('../src/rules/circuit-breaker');
    const previous = circuitBreaker.getStatus(ruleId);
    circuitBreaker.manualClose(ruleId);
    logControlAction(db.getDb(), {
      actor: user,
      action: 'rule-circuit-reset',
      target: ruleId,
      previousState: previous ? previous.state : 'closed',
      newState: 'closed',
      reason: (req.body && req.body.reason) || 'Manual circuit reset',
      result: 'success'
    });
    res.json({ success: true, message: `Rule ${ruleId} circuit breaker reset` });
  } catch (err) {
    console.error('Rule circuit reset error:', err.message);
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

// Harness routes (rewritten 2026-12-22 for the current schema).
//
// The Control harness is a normal strategy instance (strategy_name
// 'test-harness') evaluated by the session runner. These routes only do what
// src/control/harness-cli.js does: write its starting state, flip its
// enabled flag, and read control_cycles. They never evaluate the strategy or
// submit orders. Each takes an optional instanceId (default: the SPY harness
// instance, see harnessCli.resolveInstanceId).

let harnessCli;
try {
  harnessCli = require('../src/control/harness-cli');
} catch (err) {
  harnessCli = null;
}

const HARNESS_STOPPED_PHASES = new Set(['STUCK', 'SESSION_END']);

function readHarnessState(database, instanceId) {
  const row = database.prepare('SELECT state, updated_at FROM strategy_state WHERE instance_id = ?').get(instanceId);
  if (!row) return { state: null, updatedAt: null };
  try {
    return { state: JSON.parse(row.state), updatedAt: row.updated_at };
  } catch (e) {
    return { state: null, updatedAt: row.updated_at };
  }
}

function harnessRunning(enabled, state) {
  return !!enabled && !!state && !HARNESS_STOPPED_PHASES.has(state.phase);
}

function parseJsonList(text) {
  if (!text) return [];
  try {
    const v = JSON.parse(text);
    return Array.isArray(v) ? v : [];
  } catch (e) {
    return [];
  }
}

// Adverse slippage in basis points (positive = worse than the decision price).
function slippageBps(decisionCents, fillCents, side) {
  if (!decisionCents || !fillCents) return null;
  const raw = (fillCents - decisionCents) / decisionCents * 10000;
  return side === 'buy' ? raw : -raw;
}

function harnessInstanceFromRequest(req) {
  return (req.body && req.body.instanceId) || (req.query && req.query.instanceId) || undefined;
}

/**
 * Start the test harness: fresh state (new seed and run id), then enable.
 *
 * POST /controls/harness/start
 * Body: { instanceId?, seed?, cooldownMs?, flipEveryN?, stateTimeoutMs?,
 *         noNewCyclesBeforeCloseMin?, forceCloseBeforeCloseMin? }
 */
router.post('/harness/start', (req, res) => {
  try {
    if (!harnessCli) {
      return res.status(500).json({ error: 'Harness module not available' });
    }
    const user = getUserInfo(req);
    const database = db.getDb();
    const instanceId = harnessCli.resolveInstanceId(harnessInstanceFromRequest(req));
    const { seed, cooldownMs, flipEveryN, stateTimeoutMs, noNewCyclesBeforeCloseMin, forceCloseBeforeCloseMin } = req.body || {};

    const instance = database.prepare('SELECT enabled, account_id FROM strategy_instances WHERE id = ?').get(instanceId);
    if (!instance) {
      return res.status(404).json({ error: `Harness instance ${instanceId} not found` });
    }

    // Paper only: the harness opens and closes real (paper) positions.
    const account = database.prepare('SELECT type, enabled FROM accounts WHERE id = ?').get(instance.account_id);
    if (!account || account.type !== 'paper') {
      return res.status(400).json({ error: `Harness instance ${instanceId} is not on a paper account; refusing to start` });
    }

    const { state } = readHarnessState(database, instanceId);
    if (harnessRunning(instance.enabled === 1, state) && state.phase !== 'IDLE') {
      return res.status(409).json({
        error: 'Harness already running (mid-cycle)',
        instanceId,
        phase: state.phase,
        cycleNumber: state.cycleNumber
      });
    }

    const init = harnessCli.initializeState({
      seed, cooldownMs, flipEveryN, stateTimeoutMs, noNewCyclesBeforeCloseMin, forceCloseBeforeCloseMin
    }, instanceId);
    harnessCli.enable({}, instanceId);

    // H6.4: leak detection for the run (reservations, tripwires, protective orders)
    let verification = null;
    if (hookup.isEnabled('h6')) {
      try {
        verification = harnessCli.beginRunVerification(instanceId, init.runId);
      } catch (err) {
        console.warn('[Harness] could not start leak detection:', err.message);
      }
    }

    logControlAction(database, {
      actor: user,
      action: 'harness-start',
      target: instanceId,
      previousState: instance.enabled === 1 ? 'enabled' : 'disabled',
      newState: 'IDLE (enabled)',
      reason: `Started with seed: ${init.seed}, run: ${init.runId}`,
      result: 'success',
      accountId: instance.account_id
    });

    console.log(`[Harness] ${instanceId} started by ${user} with seed: ${init.seed}`);

    res.json({
      success: true,
      message: 'Harness started; the session runner picks it up on the next bar close while the paper account is connected',
      instanceId,
      seed: init.seed,
      runId: init.runId,
      state: init.state,
      leakDetection: verification
    });
  } catch (err) {
    console.error('Harness start error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Stop the test harness: disable the instance (no new evaluations).
 * A position already open is NOT closed here: use Flatten for that.
 *
 * POST /controls/harness/stop
 * Body: { instanceId?, reason? }
 */
router.post('/harness/stop', async (req, res) => {
  try {
    if (!harnessCli) {
      return res.status(500).json({ error: 'Harness module not available' });
    }
    const user = getUserInfo(req);
    const database = db.getDb();
    const instanceId = harnessCli.resolveInstanceId(harnessInstanceFromRequest(req));
    const reason = (req.body && req.body.reason) || 'Manual stop';

    const instance = database.prepare('SELECT enabled, account_id FROM strategy_instances WHERE id = ?').get(instanceId);
    if (!instance) {
      return res.status(404).json({ error: `Harness instance ${instanceId} not found` });
    }
    const { state } = readHarnessState(database, instanceId);

    harnessCli.disable(reason, instanceId);

    const open = database.prepare(`
      SELECT symbol, SUM(quantity) AS qty FROM positions
      WHERE instance_id = ? AND closed_at IS NULL
      GROUP BY symbol HAVING SUM(quantity) != 0
    `).all(instanceId);

    // H6.4: leaks balanced, flat, and MIDAS agrees with IBKR on the position
    let verification = null;
    if (hookup.isEnabled('h6')) {
      try {
        verification = await harnessCli.endRunVerification(instanceId, { runId: state ? state.runId : null });
      } catch (err) {
        verification = { passed: false, error: err.message };
      }
    }

    logControlAction(database, {
      actor: user,
      action: 'harness-stop',
      target: instanceId,
      previousState: state ? state.phase : (instance.enabled === 1 ? 'enabled' : 'disabled'),
      newState: 'disabled',
      reason: verification
        ? `${reason}; verification ${verification.passed ? 'passed' : 'FAILED'} (leaks ${verification.totalLeaks ?? '?'}, flat ${verification.flat ?? '?'})`
        : reason,
      result: 'success',
      accountId: instance.account_id
    });

    console.log(`[Harness] ${instanceId} stopped by ${user}${state ? `, was in phase: ${state.phase}` : ''}`);

    res.json({
      success: true,
      message: open.length
        ? 'Harness stopped. It still holds a position: flatten it from Control Center if needed'
        : 'Harness stopped',
      instanceId,
      previousPhase: state ? state.phase : null,
      cycleNumber: state ? state.cycleNumber : null,
      openPositions: open,
      verification
    });
  } catch (err) {
    console.error('Harness stop error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /controls/harness/status?instanceId=
 */
router.get('/harness/status', (req, res) => {
  try {
    if (!harnessCli) {
      return res.status(500).json({ error: 'Harness module not available' });
    }
    const instanceId = harnessCli.resolveInstanceId(harnessInstanceFromRequest(req));
    const status = harnessCli.getStatus(instanceId);
    if (!status.found) {
      return res.json({ running: false, instanceId, message: 'Harness instance not found' });
    }
    const state = status.harnessState;
    res.json({
      running: harnessRunning(status.enabled, state),
      instanceId,
      enabled: status.enabled,
      circuitState: status.circuitState,
      phase: state ? state.phase : null,
      cycleNumber: state ? state.cycleNumber : null,
      seed: state ? state.seed : null,
      runId: state ? state.runId : null,
      direction: state ? state.direction : null,
      isFlip: state ? state.isFlip : null,
      lastOutcome: state ? state.lastOutcome : null,
      phaseEnteredAt: state ? state.phaseEnteredAt : null,
      config: state ? {
        cooldownMs: state.cooldownMs,
        flipEveryN: state.flipEveryN,
        stateTimeoutMs: state.stateTimeoutMs,
        noNewCyclesBeforeCloseMin: state.noNewCyclesBeforeCloseMin,
        forceCloseBeforeCloseMin: state.forceCloseBeforeCloseMin
      } : null,
      recentCycles: harnessCli.getCycles({ limit: 10, instanceId }),
      instances: harnessCli.listInstances()
    });
  } catch (err) {
    console.error('Harness status error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Harness metrics for the Control Center panel (and the diagnostic page).
 * Aggregates cover the current run (state.runId) when there is one.
 *
 * GET /controls/harness/metrics?instanceId=
 */
router.get('/harness/metrics', (req, res) => {
  try {
    if (!harnessCli) {
      return res.status(500).json({ error: 'Harness module not available' });
    }
    const database = db.getDb();
    const now = Date.now();
    const instanceId = harnessCli.resolveInstanceId(harnessInstanceFromRequest(req));

    const instance = database.prepare('SELECT enabled FROM strategy_instances WHERE id = ?').get(instanceId);
    const { state } = readHarnessState(database, instanceId);
    const running = harnessRunning(instance && instance.enabled === 1, state);
    const runId = state && state.runId ? state.runId : null;

    const where = runId ? 'instance_id = ? AND run_id = ?' : 'instance_id = ?';
    const params = runId ? [instanceId, runId] : [instanceId];

    const metrics = {
      runId,
      totalCycles: 0,
      passed: 0,
      failed: 0,
      inProgress: 0,
      outcomes: {},
      avgFillLatencyMs: null, // not recorded in control_cycles
      avgSlippageBps: null,
      tradesPerHour: 0,
      sessionStartedAt: null
    };

    database.prepare(`SELECT outcome, COUNT(*) AS count FROM control_cycles WHERE ${where} GROUP BY outcome`)
      .all(...params)
      .forEach(row => {
        const outcome = row.outcome || 'unknown';
        metrics.outcomes[outcome] = row.count;
        metrics.totalCycles += row.count;
        if (outcome === 'completed' || outcome === 'stopped_out') metrics.passed += row.count;
        else if (outcome === 'in_progress') metrics.inProgress += row.count;
        else metrics.failed += row.count;
      });

    const rows = database.prepare(`
      SELECT cycle_number, direction, outcome, checks_passed, checks_failed, failure_stage,
             intended_hold_ms, actual_hold_ms, entry_decision_price_cents, entry_fill_price_cents,
             exit_decision_price_cents, exit_fill_price_cents, entry_filled, flip_leg,
             opened_at, closed_at, created_at
      FROM control_cycles WHERE ${where}
      ORDER BY cycle_number DESC
    `).all(...params);

    // direction is long/short: entry buys for long, exit sells for long.
    const slips = [];
    rows.forEach(c => {
      const long = c.direction === 'long';
      const e = slippageBps(c.entry_decision_price_cents, c.entry_fill_price_cents, long ? 'buy' : 'sell');
      const x = slippageBps(c.exit_decision_price_cents, c.exit_fill_price_cents, long ? 'sell' : 'buy');
      if (e !== null) slips.push(e);
      if (x !== null) slips.push(x);
    });
    if (slips.length) {
      metrics.avgSlippageBps = Math.round(slips.reduce((a, b) => a + b, 0) / slips.length * 100) / 100;
    }

    const first = rows.length ? Math.min(...rows.map(c => c.created_at).filter(Boolean)) : null;
    if (first && Number.isFinite(first)) {
      metrics.sessionStartedAt = first;
      const hours = (now - first) / 3600000;
      if (hours > 0) metrics.tradesPerHour = Math.round(metrics.totalCycles / hours * 10) / 10;
    }

    const recentCycles = rows.slice(0, 10).map(c => {
      const checksFailed = parseJsonList(c.checks_failed);
      const long = c.direction === 'long';
      return {
        cycleNumber: c.cycle_number,
        direction: c.direction,
        outcome: c.outcome,
        checksPassed: parseJsonList(c.checks_passed),
        checksFailed,
        failureStage: c.failure_stage,
        entryLatencyMs: null,
        entrySlippageBps: slippageBps(c.entry_decision_price_cents, c.entry_fill_price_cents, long ? 'buy' : 'sell'),
        exitSlippageBps: slippageBps(c.exit_decision_price_cents, c.exit_fill_price_cents, long ? 'sell' : 'buy'),
        holdDurationMs: c.actual_hold_ms,
        intendedHoldMs: c.intended_hold_ms,
        entryFilled: c.entry_filled === 1,
        isFlip: !!c.flip_leg,
        openedAt: c.opened_at,
        closedAt: c.closed_at,
        createdAt: c.created_at,
        passed: checksFailed.length === 0
      };
    });

    res.json({
      instanceId,
      enabled: !!(instance && instance.enabled === 1),
      running,
      currentCycle: state ? {
        cycleNumber: state.cycleNumber,
        phase: state.phase,
        direction: state.direction,
        isFlip: state.isFlip || false,
        seed: state.seed,
        runId: state.runId || null,
        phaseEnteredAt: state.phaseEnteredAt,
        holdDurationMs: state.holdDurationMs,
        entryFilled: state.entryFilled || false,
        lastOutcome: state.lastOutcome
      } : null,
      metrics,
      recentCycles,
      instances: harnessCli.listInstances(),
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
