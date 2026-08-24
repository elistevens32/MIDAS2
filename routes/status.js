const express = require('express');
const rateLimit = require('express-rate-limit');
const { authorizeRole } = require('../config/flowMiddleware');
const { INTERNAL_API_KEY, userAuth } = require('../config/authConfig');
const {
  buildCoreHealthSummary,
  runReadinessCheck,
  runLivenessCheck
} = require('./health');
const {
  getAllQueueMetrics,
  getQueuePerformanceMetrics,
  sloMonitor
} = require('../jobs/queues');
const { logger } = require('../utils/logger');

const router = express.Router();

const statusLimiter = rateLimit({
  windowMs: Number(process.env.STATUS_RATE_WINDOW_MS || 60_000),
  max: Number(process.env.STATUS_RATE_MAX || 60),
  standardHeaders: true,
  legacyHeaders: false
});

router.use(statusLimiter);

function determineOverallStatus(coreStatus, workerStatus, additionalAlerts) {
  const severityOrder = { healthy: 0, warning: 1, unhealthy: 2, critical: 3 };

  let overall = coreStatus || 'healthy';

  if (workerStatus && severityOrder[workerStatus] > severityOrder[overall]) {
    overall = workerStatus;
  }

  if (Array.isArray(additionalAlerts)) {
    for (const alert of additionalAlerts) {
      if (alert.level === 'critical' && severityOrder[overall] < severityOrder.critical) {
        overall = 'critical';
      } else if (alert.level === 'warning' && severityOrder[overall] < severityOrder.warning) {
        overall = 'warning';
      }
    }
  }

  return overall;
}

async function fetchWorkerSummary() {
  if (process.env.WORKERS_ENABLE_HEALTH_SERVER === 'false') {
    return { disabled: true };
  }

  const port = process.env.WORKER_HEALTH_PORT || 3001;
  const host = process.env.WORKER_HEALTH_HOST || 'localhost';
  const protocol = process.env.WORKER_HEALTH_PROTOCOL || 'http';
  const url = `${protocol}://${host}:${port}/api/monitoring/summary`;

  try {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Worker summary responded with ${response.status}`);
    }
    const body = await response.json();
    return { status: body.status || 'unknown', summary: body };
  } catch (error) {
    logger.warn('Failed to obtain worker monitoring summary', {
      type: 'status_worker_summary_failed',
      error: error.message,
      url
    });
    return { status: 'unknown', error: error.message };
  }
}

// Phase 2.1: Standardize authentication middleware
// Phase 3.3: REMOVED - Query parameter support
function ensureStatusAuth(req, res, next) {
  const internalKey = req.headers['x-internal-key'];
  
  // Log warning if query parameter is used (for migration)
  if (req.query.internal_key) {
    console.warn('⚠️ [AUTH] Query parameter authentication deprecated. Use x-internal-key header instead:', req.path);
  }
  if (internalKey === INTERNAL_API_KEY) {
    req.user = {
      role: 'admin',
      permissions: ['admin', 'operator', 'viewer', 'user']
    };
    return next();
  }

  // Use userAuth instead of authenticateToken for consistency
  return userAuth(req, res, next);
}

router.get(
  '/',
  ensureStatusAuth,
  authorizeRole(['admin', 'operator', 'viewer', 'user']),
  async (req, res) => {
    try {
      const includeReadiness = req.query.include === 'ready';
      const includeLiveness = req.query.include === 'live';

      const [
        coreHealth,
        queueMetricsResult,
        queuePerformanceResult,
        workerSummary
      ] = await Promise.all([
        buildCoreHealthSummary(),
        getAllQueueMetrics().catch((error) => {
          logger.error('Failed to collect queue metrics', {
            type: 'status_queue_metrics_failed',
            error: error.message
          });
          return { error: error.message };
        }),
        getQueuePerformanceMetrics().catch((error) => {
          logger.error('Failed to collect queue performance metrics', {
            type: 'status_queue_performance_failed',
            error: error.message
          });
          return {};
        }),
        fetchWorkerSummary()
      ]);

      const sloAlerts = Array.isArray(queuePerformanceResult)
        ? []
        : sloMonitor.checkSLOs(queuePerformanceResult || {});

      const computedAlerts = [];

      if (queueMetricsResult && !queueMetricsResult.error) {
        for (const [queueName, metrics] of Object.entries(queueMetricsResult)) {
          if (metrics && metrics.error) {
            computedAlerts.push({
              type: 'queue_metrics_error',
              queue: queueName,
              level: 'warning',
              message: metrics.error
            });
          }
        }
      }

      const overallStatus = determineOverallStatus(
        coreHealth.status,
        workerSummary.status,
        [
          ...computedAlerts,
          ...sloAlerts.map((alert) => ({
            type: `slo_${alert.type}`,
            level: alert.severity === 'high' ? 'critical' : 'warning',
            queue: alert.queue,
            value: alert.value,
            threshold: alert.threshold
          }))
        ]
      );

      const response = {
        status: overallStatus,
        timestamp: new Date().toISOString(),
        environment: process.env.NODE_ENV || 'development',
        version: process.env.MIDAS_VERSION || '1.0',
        core: coreHealth,
        queues: queueMetricsResult,
        performance: queuePerformanceResult,
        worker: workerSummary,
        alerts: {
          slo: sloAlerts,
          computed: computedAlerts
        }
      };

      if (includeReadiness) {
        response.readiness = await runReadinessCheck();
      }

      if (includeLiveness) {
        response.liveness = await runLivenessCheck();
      }

      res.json(response);
    } catch (error) {
      logger.error('Unified status endpoint failed', {
        type: 'status_endpoint_failure',
        error: error.message
      });
      res.status(500).json({
        status: 'error',
        error: error.message,
        timestamp: new Date().toISOString()
      });
    }
  }
);

// Phase 6: EST Timezone Standardization - Backend EST time endpoint
router.get('/api/est-time', (req, res) => {
  try {
    const moment = require('moment-timezone');
    const estNow = moment.tz('America/New_York');
    
    res.json({
      estTime: estNow.format('HH:mm:ss'),
      estDate: estNow.format('YYYY-MM-DD'),
      estDateTime: estNow.format('YYYY-MM-DD HH:mm:ss'),
      timezone: 'America/New_York',
      timezoneLabel: estNow.isDST() ? 'EDT' : 'EST',
      isDST: estNow.isDST(),
      timestamp: estNow.valueOf(),
      unixTimestamp: estNow.unix()
    });
  } catch (error) {
    logger.error('EST time endpoint failed', {
      type: 'est_time_endpoint_failure',
      error: error.message
    });
    res.status(500).json({
      error: 'Failed to get EST time',
      message: error.message
    });
  }
});

module.exports = router;

