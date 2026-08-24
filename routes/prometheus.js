/**
 * Prometheus Metrics Endpoint
 * Phase 9.2: Prometheus Metrics Integration
 * Phase 4.3: Added Alpha Miner research job metrics
 * 
 * Exposes Prometheus-formatted metrics for scraping
 * This endpoint does NOT require authentication (Prometheus scrapes are unauthenticated)
 */

const express = require('express');
const router = express.Router();
const promClient = require('prom-client');

// Phase 4.3: Import research metrics - REMOVED (Phase 3: Alpha Miner Removal)
// Research metrics are no longer needed as Alpha Miner has been removed

// Phase 3: Import cache metrics to ensure they're registered
// This ensures cache metrics are included in the default registry
require('../shared/data/cacheMetrics');

// Use default registry (includes all registered metrics)
const register = promClient.register;

/**
 * GET /metrics/prometheus
 * Prometheus metrics endpoint (Prometheus format)
 * No authentication required - Prometheus scrapes are unauthenticated
 * Phase 4.3: Includes Alpha Miner research job metrics
 */
router.get('/prometheus', async (req, res) => {
  try {
    res.set('Content-Type', register.contentType);
    res.end(await register.metrics());
  } catch (error) {
    res.status(500).end(`Error generating metrics: ${error.message}`);
  }
});

/**
 * GET /metrics
 * Prometheus metrics endpoint (Prometheus format)
 * This is the standard Prometheus scrape endpoint
 * No authentication required - Prometheus scrapes are unauthenticated
 * Phase 4.3: Includes Alpha Miner research job metrics
 * Phase 3: Includes data cache metrics
 */
router.get('/', async (req, res) => {
  try {
    res.set('Content-Type', register.contentType);
    res.end(await register.metrics());
  } catch (error) {
    res.status(500).end(`Error generating metrics: ${error.message}`);
  }
});

/**
 * GET /metrics/cache
 * Phase 3: Cache metrics endpoint (JSON format)
 * Returns cache performance metrics in JSON format for easy consumption
 * No authentication required - monitoring endpoint
 */
router.get('/cache', async (req, res) => {
  try {
    const cacheMetrics = require('../shared/data/cacheMetrics');
    const detailed = req.query.detailed === 'true';
    
    const metrics = detailed 
      ? cacheMetrics.getDetailed()
      : cacheMetrics.getSummary();
    
    res.json({
      timestamp: new Date().toISOString(),
      metrics
    });
  } catch (error) {
    res.status(500).json({ 
      error: 'Error retrieving cache metrics',
      message: error.message 
    });
  }
});

module.exports = router;

