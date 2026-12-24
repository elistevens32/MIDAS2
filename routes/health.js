'use strict';

/**
 * Health Routes - Phase 15
 *
 * Endpoints backing every panel on the health dashboard.
 *
 * Critical invariants:
 * - Reports running commit ID and Node version
 * - Reports state of every circuit breaker
 * - Reports whether accepting work
 * - Responds even in reduce_only mode
 */

const express = require('express');
const router = express.Router();
const healthAggregator = require('../src/ui/health-aggregator');
const sse = require('../src/ui/sse');

/**
 * GET /health - Overall health status
 *
 * Returns comprehensive health report including:
 * - All organ statuses
 * - Active issues
 * - System info (commit ID, Node version)
 * - Whether accepting work
 */
router.get('/', (req, res) => {
  try {
    const health = healthAggregator.getAllHealth();
    res.json(health);
  } catch (err) {
    res.status(500).json({
      error: 'Failed to get health',
      message: err.message
    });
  }
});

/**
 * GET /health/dashboard - Dashboard view
 */
router.get('/dashboard', (req, res) => {
  try {
    const health = healthAggregator.getAllHealth();
    res.render('pages/health', { health, title: 'Health Dashboard - MIDAS' });
  } catch (err) {
    res.status(500).render('pages/404', { error: err.message, title: 'Error - MIDAS' });
  }
});

/**
 * GET /health/ibkr - IBKR connection details
 */
router.get('/ibkr', (req, res) => {
  try {
    const health = healthAggregator.getIbkrHealth();
    // Who keeps Gateway running: 'running', 'starting', 'waiting_to_retry',
    // 'locked_out' (needs a person), or 'off'.
    health.gatewayLauncher = require('../src/broker/gateway-launcher').getStatus();
    // H4: connection alerts (open alert, failure counters) and IBKR requests in flight
    try { health.connectionAlerts = require('../src/broker/connection-alerts').getStatus(); } catch (e) { /* H4 off */ }
    try { health.requests = require('../src/broker/request-tap').getStatus(); } catch (e) { /* H4 off */ }
    try { health.restartWindow = require('../src/broker/restart-window').getWindowStatus(Date.now()); } catch (e) { /* ignore */ }
    res.json(health);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /health/scheduler - Scheduler status
 */
router.get('/scheduler', (req, res) => {
  try {
    const health = healthAggregator.getSchedulerHealth();
    res.json(health);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /health/pipeline - Pipeline status
 */
router.get('/pipeline', (req, res) => {
  try {
    const health = healthAggregator.getPipelineHealth();
    res.json(health);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /health/database - Database status
 */
router.get('/database', (req, res) => {
  try {
    const health = healthAggregator.getDatabaseHealth();
    res.json(health);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /health/telegram - Telegram status
 */
router.get('/telegram', (req, res) => {
  try {
    const health = healthAggregator.getTelegramHealth();
    res.json(health);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /health/healthchecks - Healthchecks.io status
 */
router.get('/healthchecks', (req, res) => {
  try {
    const health = healthAggregator.getHealthchecksHealth();
    res.json(health);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /health/autonomy - Autonomy metrics
 */
router.get('/autonomy', (req, res) => {
  try {
    const health = healthAggregator.getAutonomyHealth();
    res.json(health);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /health/eventloop - Event loop status
 */
router.get('/eventloop', (req, res) => {
  try {
    const health = healthAggregator.getEventLoopHealth();
    res.json(health);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /health/disk - Disk space (Hookup H1.8)
 */
router.get('/disk', (req, res) => {
  try {
    res.json(healthAggregator.getDiskHealth());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /health/latency - Latency history for chart
 */
router.get('/latency', (req, res) => {
  try {
    const limit = parseInt(req.query.limit, 10) || 100;
    const history = healthAggregator.getLatencyHistory(limit);
    res.json(history);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /health/thresholds - Current thresholds
 */
router.get('/thresholds', (req, res) => {
  try {
    const thresholds = healthAggregator.getThresholds();
    res.json(thresholds);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /health/sse - Server-Sent Events stream
 */
router.get('/sse', (req, res) => {
  sse.handleConnection(req, res);
});

/**
 * GET /health/sse/stats - SSE connection stats
 */
router.get('/sse/stats', (req, res) => {
  try {
    const stats = sse.getStats();
    res.json(stats);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /health/ibkr/test - Simulate IBKR state (DEV ONLY)
 *
 * Phase 0.8 - Test induced conditions
 * Allows simulating connected/disconnected state to verify UI responds.
 *
 * Body: { connected: boolean, account?: string }
 */
router.post('/ibkr/test', (req, res) => {
  // Only allow in development
  if (process.env.NODE_ENV !== 'development') {
    return res.status(403).json({ error: 'Only available in development mode' });
  }

  try {
    const healthCollector = require('../src/ui/health-collector');
    const { connected, account } = req.body;

    healthCollector.updateIbkrState({
      connected: connected === true,
      latencyMs: connected ? 15 : 0,
      account: account || (connected ? 'Connected' : 'Disconnected'),
      marketDataType: connected ? 'LIVE' : 'N/A',
      farms: connected ? ['usfarm'] : [],
      clockDrift: 0,
      reconnecting: false,
      disconnectsToday: connected ? 0 : 1
    });

    res.json({
      success: true,
      state: { connected, account: account || (connected ? 'Connected' : 'Disconnected') }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /health/readiness - System readiness status (public)
 *
 * Returns Paper/Live readiness status without authentication.
 * Used for debugging and monitoring.
 */
router.get('/readiness', (req, res) => {
  try {
    const db = require('../src/core/db');
    const { stateStore } = require('../src/core/state-store');

    const database = db.getDb();

    // Environment
    const noTradeActive = process.env.MIDAS_NO_TRADE === 'true';
    const liveEnabled = process.env.IBKR_LIVE_ENABLED === 'true';

    // Mode causes
    let activeCauses = 0;
    try {
      const result = database.prepare('SELECT COUNT(*) as count FROM mode_causes WHERE cleared_at IS NULL').get();
      activeCauses = result.count;
    } catch (e) { /* table may not exist */ }

    // Instances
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

    // Isolation tests
    let isolationPassed = false;
    try {
      const isolationState = database.prepare("SELECT value FROM system_state WHERE key = 'isolation_tests_passed'").get();
      if (isolationState) {
        const parsed = JSON.parse(isolationState.value);
        isolationPassed = parsed.passed === true;
      }
    } catch (e) { /* state may not exist */ }

    // IBKR connection from state store
    const ibkrState = stateStore.getAll('ibkr') || {};
    const ibkrConnected = ibkrState.connected || false;
    const ibkrPort = parseInt(process.env.IBKR_PORT, 10) || 4002;
    const paperConnected = ibkrConnected && ibkrPort === 4002;
    const liveConnected = ibkrConnected && ibkrPort === 4001;

    // Calculate readiness
    const paperReady = !noTradeActive && paperConnected && isolationPassed && activeCauses === 0 && enabledInstances > 0;
    const liveReady = !noTradeActive && liveEnabled && liveConnected && isolationPassed && activeCauses === 0 && promotedInstances > 0;

    res.json({
      paperReady,
      liveReady,
      checks: {
        noTradeDisabled: !noTradeActive,
        paperConnected,
        liveEnabled,
        liveConnected,
        isolationPassed,
        zeroCauses: activeCauses === 0,
        enabledInstances,
        promotedInstances
      },
      ibkrState: {
        connected: ibkrConnected,
        account: ibkrState.account,
        port: ibkrPort
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
