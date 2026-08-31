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
      account: account || (connected ? 'DUT059793' : 'Disconnected'),
      marketDataType: connected ? 'LIVE' : 'N/A',
      farms: connected ? ['usfarm'] : [],
      clockDrift: 0,
      reconnecting: false,
      disconnectsToday: connected ? 0 : 1
    });

    res.json({
      success: true,
      state: { connected, account: account || (connected ? 'DUT059793' : 'Disconnected') }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
