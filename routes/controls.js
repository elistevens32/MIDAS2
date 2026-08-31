'use strict';

/**
 * Control Routes - Phase 16.3/16.4
 *
 * Kill switch, mode change, clear, instance toggle, reload, manual reconcile.
 * ALL controls call the SAME underlying functions as Telegram.
 *
 * CRITICAL:
 * - Every action logged with who and when
 * - Kill switch flattens REAL paper positions
 * - All controls operable from phone (mobile-friendly)
 */

const express = require('express');
const router = express.Router();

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
 * Safety Status page (read-only) - Phase 0.10
 */
router.get('/', (req, res) => {
  res.render('pages/control-status', {
    title: 'Safety Status - MIDAS',
    user: req.user
  });
});

/**
 * Safety Status API endpoint - Phase 0.10
 * Returns current safety state for the read-only status page.
 */
router.get('/status', (req, res) => {
  try {
    // Get environment variables
    const noTradeActive = process.env.MIDAS_NO_TRADE === 'true';
    const liveEnabled = process.env.IBKR_LIVE_ENABLED === 'true';
    const forcePaper = process.env.MIDAS_FORCE_ALL_PAPER === 'true';

    // Calculate days since MIDAS_NO_TRADE was set
    // For now, assume it was set at the start of Phase 0 (2026-08-29)
    const noTradeSince = new Date('2026-08-29');
    const now = new Date();
    const noTradeDays = Math.floor((now - noTradeSince) / (1000 * 60 * 60 * 24));

    res.json({
      noTradeActive,
      liveEnabled,
      forcePaper,
      noTradeDays,
      mode: noTradeActive ? 'no_trade' : 'normal',
      acceptingWork: !noTradeActive,
      paperConnected: false, // Would check IBKR connection state
      isolationPassed: false, // Would check test results
      activeCauses: 0,
      enabledInstances: 0
    });
  } catch (err) {
    console.error('Control status error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
