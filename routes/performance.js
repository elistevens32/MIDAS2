/**
 * Phase 4: Performance Dashboard Routes
 * 
 * Provides comprehensive performance monitoring and SLO tracking
 * for queue operations and system health.
 */

const express = require('express');
const router = express.Router();
const { getQueuePerformanceMetrics, getPerformanceSnapshot, sloMonitor } = require('../jobs/queues');
const { logger } = require('../utils/logger');
const { authorizeRole } = require('../config/flowMiddleware');
const { userAuth } = require('../config/authConfig');
const { flowManager } = require('../jobs/flows');

// Phase 2.1: Standardize authentication middleware
// Apply authentication to all performance routes
router.use(userAuth);
router.use(authorizeRole(['admin', 'operator', 'viewer']));

/**
 * GET /api/performance/overview
 * Get comprehensive performance overview
 */
router.get('/api/performance/overview', async (req, res) => {
  try {
    const [metrics, snapshot] = await Promise.all([
      getQueuePerformanceMetrics(),
      getPerformanceSnapshot()
    ]);
    const alerts = sloMonitor.checkSLOs(metrics);
    
    const overview = {
      timestamp: new Date().toISOString(),
      status: alerts.length === 0 ? 'healthy' : alerts.some(a => a.severity === 'high') ? 'critical' : 'warning',
      queues: Object.keys(metrics).length,
      totalJobs: Object.values(metrics).reduce((sum, q) => sum + q.waiting + q.active + q.completed + q.failed, 0),
      alerts: alerts,
      metrics: metrics,
      system: snapshot.system,
      capacity: snapshot.capacity
    };
    
    logger.info('Performance overview requested', {
      type: 'performance_request',
      status: overview.status,
      alertsCount: alerts.length
    });
    
    res.json(overview);
  } catch (error) {
    logger.error('Failed to get performance overview', { error: error.message });
    res.status(500).json({ error: 'Failed to get performance overview' });
  }
});

/**
 * GET /api/performance/queues
 * Get detailed queue metrics
 */
router.get('/api/performance/queues', async (req, res) => {
  try {
    const metrics = await getQueuePerformanceMetrics();
    
    // Add performance insights
    const enhancedMetrics = {};
    for (const [queueName, queueMetrics] of Object.entries(metrics)) {
      enhancedMetrics[queueName] = {
        ...queueMetrics,
        insights: {
          healthScore: calculateHealthScore(queueMetrics),
          recommendations: generateRecommendations(queueMetrics),
          trends: analyzeTrends(queueMetrics)
        }
      };
    }
    
    res.json({
      timestamp: new Date().toISOString(),
      queues: enhancedMetrics
    });
  } catch (error) {
    logger.error('Failed to get queue metrics', { error: error.message });
    res.status(500).json({ error: 'Failed to get queue metrics' });
  }
});

/**
 * GET /api/performance/alerts
 * Get current SLO alerts
 */
router.get('/api/performance/alerts', async (req, res) => {
  try {
    const metrics = await getQueuePerformanceMetrics();
    const alerts = sloMonitor.checkSLOs(metrics);
    
    // Group alerts by severity
    const groupedAlerts = {
      high: alerts.filter(a => a.severity === 'high'),
      medium: alerts.filter(a => a.severity === 'medium'),
      low: alerts.filter(a => a.severity === 'low')
    };
    
    res.json({
      timestamp: new Date().toISOString(),
      total: alerts.length,
      critical: groupedAlerts.high.length,
      warning: groupedAlerts.medium.length,
      info: groupedAlerts.low.length,
      alerts: groupedAlerts
    });
  } catch (error) {
    logger.error('Failed to get alerts', { error: error.message });
    res.status(500).json({ error: 'Failed to get alerts' });
  }
});

/**
 * GET /api/performance/throughput
 * Get throughput metrics and trends
 */
router.get('/api/performance/throughput', async (req, res) => {
  try {
    const metrics = await getQueuePerformanceMetrics();
    
    const throughput = {};
    for (const [queueName, queueMetrics] of Object.entries(metrics)) {
      throughput[queueName] = {
        jobsPerMinute: queueMetrics.throughput.jobsPerMinute,
        avgDuration: queueMetrics.throughput.avgDuration,
        efficiency: calculateEfficiency(queueMetrics),
        capacity: calculateCapacity(queueMetrics)
      };
    }
    
    res.json({
      timestamp: new Date().toISOString(),
      throughput: throughput,
      summary: {
        totalJobsPerMinute: Object.values(throughput).reduce((sum, t) => sum + t.jobsPerMinute, 0),
        avgEfficiency: Object.values(throughput).reduce((sum, t) => sum + t.efficiency, 0) / Object.keys(throughput).length
      }
    });
  } catch (error) {
    logger.error('Failed to get throughput metrics', { error: error.message });
    res.status(500).json({ error: 'Failed to get throughput metrics' });
  }
});

/**
 * POST /api/performance/test
 * Trigger performance test jobs
 */
router.post('/api/performance/test', authorizeRole(['admin']), async (req, res) => {
  try {
    const { queueName, jobCount = 10 } = req.body;
    
    if (!queueName) {
      return res.status(400).json({ error: 'queueName is required' });
    }
    
    const { dataIngestionQueue, calculationQueue, emailQueue } = require('../jobs/queues');
    const queues = {
      'data-ingestion-queue': dataIngestionQueue,
      'calculation-queue': calculationQueue,
      'email-queue': emailQueue
    };
    
    const queue = queues[queueName];
    if (!queue) {
      return res.status(400).json({ error: 'Invalid queue name' });
    }
    
    // Create test jobs
    const jobs = [];
    for (let i = 0; i < jobCount; i++) {
      const job = await queue.add(`perf-test-${Date.now()}-${i}`, {
        type: 'performance-test',
        testId: `test-${Date.now()}-${i}`,
        timestamp: new Date().toISOString()
      });
      jobs.push(job.id);
    }
    
    logger.info('Performance test triggered', {
      type: 'performance_test',
      queue: queueName,
      jobCount: jobCount,
      jobIds: jobs
    });
    
    res.json({
      success: true,
      queue: queueName,
      jobsCreated: jobCount,
      jobIds: jobs,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    logger.error('Failed to trigger performance test', { error: error.message });
    res.status(500).json({ error: 'Failed to trigger performance test' });
  }
});

// Helper functions
function calculateHealthScore(queueMetrics) {
  let score = 100;
  
  // Deduct points for errors
  if (queueMetrics.performance.errorRate > 0) {
    score -= Math.min(queueMetrics.performance.errorRate * 10, 50);
  }
  
  // Deduct points for high queue depth
  if (queueMetrics.waiting > 50) {
    score -= Math.min((queueMetrics.waiting - 50) * 2, 30);
  }
  
  // Deduct points for slow processing
  if (queueMetrics.throughput.avgDuration > 10000) {
    score -= Math.min((queueMetrics.throughput.avgDuration - 10000) / 1000, 20);
  }
  
  return Math.max(score, 0);
}

function generateRecommendations(queueMetrics) {
  const recommendations = [];
  
  if (queueMetrics.performance.errorRate > 5) {
    recommendations.push('High error rate detected - investigate failed jobs');
  }
  
  if (queueMetrics.waiting > 100) {
    recommendations.push('High queue depth - consider scaling workers');
  }
  
  if (queueMetrics.throughput.avgDuration > 30000) {
    recommendations.push('Slow processing times - optimize job logic or increase concurrency');
  }
  
  if (queueMetrics.throughput.jobsPerMinute < 5 && queueMetrics.waiting > 0) {
    recommendations.push('Low throughput - check worker health and scaling');
  }
  
  return recommendations;
}

function analyzeTrends(queueMetrics) {
  // Simple trend analysis based on current metrics
  const trends = {
    queueDepth: queueMetrics.waiting > 50 ? 'increasing' : 'stable',
    processingTime: queueMetrics.throughput.avgDuration > 15000 ? 'slowing' : 'stable',
    errorRate: queueMetrics.performance.errorRate > 2 ? 'increasing' : 'stable'
  };
  
  return trends;
}

function calculateEfficiency(queueMetrics) {
  const completed = queueMetrics.completed;
  const failed = queueMetrics.failed;
  const total = completed + failed;
  
  if (total === 0) return 100;
  return (completed / total) * 100;
}

function calculateCapacity(queueMetrics) {
  const active = queueMetrics.active;
  const waiting = queueMetrics.waiting;
  const total = active + waiting;
  
  if (total === 0) return 100;
  return Math.max(0, 100 - (waiting / total) * 100);
}

/**
 * GET /api/performance/metrics
 * Phase 3 Step 3.3: Get comprehensive performance metrics report
 */
router.get('/api/performance/metrics', async (req, res) => {
  try {
    const {
      includeBaselineComparison = 'true',
      includeTrends = 'true',
      includeBottlenecks = 'true',
      baselineDate = null
    } = req.query;
    
    const options = {
      includeBaselineComparison: includeBaselineComparison === 'true',
      includeTrends: includeTrends === 'true',
      includeBottlenecks: includeBottlenecks === 'true',
      baselineDate: baselineDate || null
    };
    
    const report = await flowManager.getPerformanceMetricsReport(options);
    
    logger.info('Performance metrics report requested', {
      type: 'performance_metrics_request',
      includeBaseline: options.includeBaselineComparison,
      includeTrends: options.includeTrends
    });
    
    res.json(report);
  } catch (error) {
    logger.error('Error getting performance metrics report', {
      type: 'performance_metrics_error',
      error: error.message
    });
    res.status(500).json({ error: 'Failed to get performance metrics report', message: error.message });
  }
});

/**
 * GET /api/performance/baseline-comparison
 * Phase 3 Step 3.3: Compare current performance to baseline
 */
router.get('/api/performance/baseline-comparison', async (req, res) => {
  try {
    const { baselineDate = null } = req.query;
    const comparison = await flowManager.comparePerformanceToBaseline(baselineDate);
    
    if (!comparison) {
      return res.status(500).json({ error: 'Failed to compare performance to baseline' });
    }
    
    logger.info('Baseline comparison requested', {
      type: 'baseline_comparison_request',
      baselineDate: comparison.baseline.period
    });
    
    res.json(comparison);
  } catch (error) {
    logger.error('Error comparing performance to baseline', {
      type: 'baseline_comparison_error',
      error: error.message
    });
    res.status(500).json({ error: 'Failed to compare performance to baseline', message: error.message });
  }
});

/**
 * GET /api/performance/trends
 * Phase 3 Step 3.3: Get performance trends over time
 */
router.get('/api/performance/trends', async (req, res) => {
  try {
    const { days = 7 } = req.query;
    const trends = await flowManager.getPerformanceTrends(parseInt(days));
    
    logger.info('Performance trends requested', {
      type: 'performance_trends_request',
      days: parseInt(days)
    });
    
    res.json({
      trends,
      days: parseInt(days),
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    logger.error('Error getting performance trends', {
      type: 'performance_trends_error',
      error: error.message
    });
    res.status(500).json({ error: 'Failed to get performance trends', message: error.message });
  }
});

/**
 * POST /api/performance/collect-snapshot
 * Phase 3 Step 3.3: Manually trigger performance snapshot collection
 */
router.post('/api/performance/collect-snapshot', authorizeRole(['admin']), async (req, res) => {
  try {
    const snapshot = await flowManager.collectPerformanceSnapshot();
    
    if (!snapshot) {
      return res.json({ 
        message: 'Snapshot collection throttled (already collected within last hour)',
        snapshot: null
      });
    }
    
    logger.info('Performance snapshot manually collected', {
      type: 'performance_snapshot_manual',
      timestamp: snapshot.timestamp
    });
    
    res.json({
      message: 'Performance snapshot collected successfully',
      snapshot
    });
  } catch (error) {
    logger.error('Error collecting performance snapshot', {
      type: 'performance_snapshot_error',
      error: error.message
    });
    res.status(500).json({ error: 'Failed to collect performance snapshot', message: error.message });
  }
});

module.exports = router;
