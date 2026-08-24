const express = require('express');
const router = express.Router();
const { userAuth } = require('../config/authConfig');
const { getAllMetrics } = require('../utils/metrics');
const { getMetricsSummary, getExecutionMetrics } = require('../jobs/providers/email/dailySummaryMetrics');

// Phase 3.2: Apply authentication to metrics endpoint
// Phase 9.2: Note - Prometheus /metrics endpoint is handled separately in routes/prometheus.js (no auth)
// This router handles JSON metrics endpoints which require authentication
// Metrics contain sensitive system information - protect by default
router.use(userAuth);

/**
 * Phase 3 Area 6: GET /metrics/phase2
 * Get Phase 2 metrics (circuit breaker, retries, performance, error rates)
 */
router.get('/phase2', async (req, res) => {
  try {
    const { getAllMetrics } = require('../utils/metrics');
    const metrics = await getAllMetrics();
    res.json({
      success: true,
      data: metrics.phase2 || {}
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Phase 2 metrics collection error',
      message: error.message
    });
  }
});

/**
 * GET /metrics
 * Metrics endpoint (JSON format)
 * Phase 3: Refactored from Prometheus format to JSON
 */
router.get('/', async (req, res) => {
  try {
    const metrics = await getAllMetrics();
    res.json({
      success: true,
      data: metrics
    });
  } catch (e) {
    res.status(500).json({
      success: false,
      error: 'Metrics collection error',
      message: e.message
    });
  }
});

/**
 * Phase 2 Step 10: GET /api/metrics/daily-summary-email
 * Get daily summary email flow metrics
 * (No changes needed - already uses Redis, not Prometheus)
 */
router.get('/api/metrics/daily-summary-email', async (req, res) => {
  try {
    const summary = await getMetricsSummary();
    res.json({
      success: true,
      data: summary
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * Phase 2 Step 10: GET /api/metrics/daily-summary-email/:date
 * Get metrics for a specific date
 * (No changes needed - already uses Redis, not Prometheus)
 */
router.get('/api/metrics/daily-summary-email/:date', async (req, res) => {
  try {
    const { date } = req.params;
    const metrics = await getExecutionMetrics(date, date);
    res.json({
      success: true,
      data: metrics,
      date
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

module.exports = router;


