/**
 * Dashboard Routes
 * Phase 1.3: Added router-level authentication to protect all routes
 */

const express = require('express');
const router = express.Router();
const moment = require('moment-timezone');
const { dashboardManager } = require('../jobs/dashboard');
const { cronScheduler } = require('../jobs/schedulers');
const { flowManager } = require('../jobs/flows');
const { errorHandler } = require('../jobs/errorHandling');
const { flowAnalytics } = require('../services/analytics/flowAnalytics');
const { authorizeRole, validateInput, validationSchemas, flowRateLimit, bulkFlowRateLimit, flowSecurity, flowErrorHandler } = require('../config/flowMiddleware');
const { userAuth } = require('../config/authConfig');
const { auditLogger } = require('../utils/logger');
const { createRateLimiter } = require('../config/jobRateLimiter');
const createFlowLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 100, prefix: 'flow_create:' });
const bulkFlowLimiter = createRateLimiter({ windowMs: 60 * 60 * 1000, max: 10, prefix: 'flow_bulk_create:' });

// Phase 1.3: Apply authentication to all dashboard routes
// This protects the 20 routes that currently have no authentication
// Phase 2.1: Standardized all routes to use userAuth (replaced authenticateToken)
router.use(userAuth);
const {
  flowSchedulerQueue,
  dataIngestionQueue,
  calculationQueue,
  emailQueue,
  healthCheckQueue,
  tradeQueue
} = require('../jobs/queues');
// Simple limiter test endpoint for validation
router.get('/api/dashboard/test/limited', createFlowLimiter, (req, res) => {
  res.json({ success: true, message: 'ok' });
});

/**
 * MIDAS Dashboard Routes
 * 
 * This module provides API endpoints for the Bull Board dashboard
 * and job monitoring functionality.
 */

// Initialize dashboard middleware (will be set up after dashboard initialization)
let dashboardMiddleware = null;

// Note: Authentication middleware is applied per-route to avoid conflicts

/**
 * GET /api/dashboard/stats
 * Get comprehensive dashboard statistics
 */
router.get('/api/dashboard/stats', async (req, res) => {
  try {
    const stats = await dashboardManager.getDashboardStats();
    res.json({
      success: true,
      data: stats
    });
  } catch (error) {
    console.error('Error getting dashboard stats:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /api/dashboard/health
 * Get queue health status
 */
router.get('/api/dashboard/health', userAuth, authorizeRole(['admin','operator','viewer','user']), async (req, res) => {
  try {
    const health = await dashboardManager.getQueueHealth();
    res.json({
      success: true,
      data: health
    });
  } catch (error) {
    console.error('Error getting queue health:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /api/dashboard/queue-stats
 * Get detailed queue statistics for Bull Board style display
 */
router.get('/api/dashboard/queue-stats', userAuth, async (req, res) => {
  try {
    const stats = await dashboardManager.getDetailedQueueStats();
    res.json({
      success: true,
      data: stats
    });
  } catch (error) {
    console.error('Error getting queue stats:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /api/dashboard/workers
 * Get worker status
 */
router.get('/api/dashboard/workers', async (req, res) => {
  try {
    const workers = await dashboardManager.getWorkerStatus();
    res.json({
      success: true,
      data: workers
    });
  } catch (error) {
    console.error('Error getting worker status:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

const workerQueueDescriptors = [
  { key: 'flowScheduler', label: 'Flow Scheduler Worker', queueName: 'flow-scheduler-queue', queue: flowSchedulerQueue },
  { key: 'dataIngestion', label: 'Data Ingestion Worker', queueName: 'data-ingestion-queue', queue: dataIngestionQueue },
  { key: 'calculation', label: 'Calculation Worker', queueName: 'calculation-queue', queue: calculationQueue },
  { key: 'email', label: 'Email Worker', queueName: 'email-queue', queue: emailQueue },
  { key: 'healthCheck', label: 'Health Check Worker', queueName: 'health-check-queue', queue: healthCheckQueue },
  { key: 'trade', label: 'Trade Worker', queueName: 'trade-queue', queue: tradeQueue }
].filter((descriptor) => Boolean(descriptor.queue));

async function collectWorkerStatusFromQueues(reasons = []) {
  const workers = {};

  await Promise.all(
    workerQueueDescriptors.map(async ({ key, label, queueName, queue }) => {
      const workerDetails = {
        name: label,
        queue: queueName,
        running: false,
        queueStats: {
          active: 0,
          waiting: 0,
          stalled: 0
        }
      };

      try {
        await queue.waitUntilReady();

        const [counts, registeredWorkers] = await Promise.all([
          queue.getJobCounts(),
          queue.getWorkers().catch(() => [])
        ]);

        const workerCount = Array.isArray(registeredWorkers) ? registeredWorkers.length : 0;
        workerDetails.running = workerCount > 0;
        workerDetails.workerCount = workerCount;

        const stalledCount = Number.isFinite(counts?.stalled)
          ? counts.stalled
          : Number.isFinite(counts?.waitingChildren)
            ? counts.waitingChildren
            : 0;

        workerDetails.queueStats = {
          active: counts?.active ?? 0,
          waiting: counts?.waiting ?? 0,
          stalled: stalledCount,
          failed: counts?.failed ?? 0,
          completed: counts?.completed ?? 0,
          delayed: counts?.delayed ?? 0,
          paused: counts?.paused ?? 0
        };
      } catch (error) {
        workerDetails.queueStats = { error: error.message };
        workerDetails.error = error.message;
      }

      workers[key] = workerDetails;
    })
  );

  const workerList = Object.values(workers);
  let overallStatus = 'unknown';
  if (workerList.length > 0) {
    overallStatus = workerList.every((worker) => worker.running) ? 'healthy' : 'unhealthy';
  }

  return {
    workers,
    overallStatus,
    timestamp: new Date().toISOString(),
    fallback: true,
    reasons: reasons.filter(Boolean)
  };
}

/**
 * GET /api/workers/status
 * Proxy to worker health endpoint (Phase 1 Step 8)
 * This endpoint proxies requests to the worker health server running on port 3001
 */
router.get('/api/workers/status', async (req, res) => {
  const reasons = [];
  const workerHealthSetting = String(process.env.WORKERS_ENABLE_HEALTH_SERVER || '').trim().toLowerCase();
  const healthServerEnabled = workerHealthSetting !== 'false' && workerHealthSetting !== '0';

  if (healthServerEnabled) {
    const workerHealthPort = process.env.WORKER_HEALTH_PORT || 3001;
    const workerHealthHost = process.env.WORKER_HEALTH_HOST || 'localhost';
    const workerHealthProtocol = process.env.WORKER_HEALTH_PROTOCOL || 'http';
    const endpoint = `${workerHealthProtocol}://${workerHealthHost}:${workerHealthPort}/api/workers/status`;

    try {
      let fetchFn;
      if (typeof fetch !== 'undefined') {
        fetchFn = fetch;
      } else {
        const http = require('http');
        fetchFn = (url) =>
          new Promise((resolve, reject) => {
            const request = http.get(url, (response) => {
              let body = '';
              response.on('error', reject);
              response.on('data', (chunk) => {
                body += chunk;
              });
              response.on('end', () => {
                resolve({
                  ok: response.statusCode >= 200 && response.statusCode < 300,
                  status: response.statusCode,
                  statusText: response.statusMessage,
                  json: () => {
                    try {
                      return Promise.resolve(body ? JSON.parse(body) : {});
                    } catch (parseError) {
                      return Promise.reject(parseError);
                    }
                  }
                });
              });
            });
            request.on('error', reject);
          });
      }

      const response = await fetchFn(endpoint);

      if (response.ok) {
        try {
          const data = await response.json();
          if (data?.workers && Object.keys(data.workers).length > 0) {
            return res.json(data);
          }
          reasons.push('worker health server returned an empty worker dataset');
        } catch (parseError) {
          reasons.push(`failed to parse worker health response: ${parseError.message}`);
        }
      } else {
        reasons.push(`worker health server responded with ${response.status}: ${response.statusText || 'unknown error'}`);
      }
    } catch (error) {
      console.warn('Worker health server unavailable, falling back to queue inspection', error);
      reasons.push(error.message);
    }
  } else {
    reasons.push('worker health server disabled via configuration');
  }

  try {
    const fallbackPayload = await collectWorkerStatusFromQueues(reasons);
    res.json(fallbackPayload);
  } catch (fallbackError) {
    console.error('Error collecting worker status fallback', fallbackError);
    res.status(500).json({
      error: fallbackError.message,
      timestamp: new Date().toISOString(),
      note: 'Worker health server unavailable and queue inspection failed'
    });
  }
});

/**
 * GET /api/dashboard/overview
 * Get system overview
 */
router.get('/api/dashboard/overview', userAuth, async (req, res) => {
  try {
    let overview;
    try {
      overview = await dashboardManager.getSystemOverview();
    } catch (e) {
      overview = { systemHealth: 'degraded', note: 'Using fallback overview due to dependency error' };
    }
    res.json({ success: true, data: overview });
  } catch (error) {
    console.error('Error getting system overview:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /api/dashboard/scheduled-jobs
 * Get scheduled jobs information
 */
router.get('/api/dashboard/scheduled-jobs', async (req, res) => {
  try {
    const scheduledJobs = await cronScheduler.listScheduledJobs();
    const schedulerStatus = cronScheduler.getStatus();
    
    res.json({
      success: true,
      data: {
        scheduledJobs,
        schedulerStatus
      }
    });
  } catch (error) {
    console.error('Error getting scheduled jobs:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /api/dashboard/flows
 * Get active flows information
 */
router.get('/api/dashboard/flows', userAuth, async (req, res) => {
  try {
    const allFlows = await flowManager.listActiveFlows();
    
    // Filter out test flows from production UI
    const productionFlows = allFlows.filter(flow => {
      // Exclude flows with test-related names
      const testNames = ['E2E Test Flow', 'Test Integration Flow', 'Test Flow', 'Integration Test'];
      const isTestFlow = testNames.some(testName => 
        flow.flowName && flow.flowName.includes(testName)
      );
      
      // Exclude flows created by test scripts (check for test patterns in flow ID)
      const isTestId = flow.flowId && (
        flow.flowId.includes('test') || 
        flow.flowId.includes('integration') ||
        flow.flowId.includes('e2e')
      );
      
      return !isTestFlow && !isTestId;
    });
    
    const flowStatus = flowManager.getStatus();
    
    res.json({
      success: true,
      data: {
        flows: productionFlows,
        summary: {
          totalFlows: productionFlows.length,
          activeFlows: productionFlows.filter(f => f.status === 'active').length,
          completedFlows: productionFlows.filter(f => f.status === 'completed').length,
          failedFlows: productionFlows.filter(f => f.status === 'failed').length,
          filteredTestFlows: allFlows.length - productionFlows.length // Show how many test flows were filtered
        },
        flowStatus
      }
    });
  } catch (error) {
    console.error('Error getting flows:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// NOTE: Specific routes must come before generic :flowId route to prevent conflicts

/**
 * Phase 2.2: Helper function to convert interval to human-readable format
 * Best Practice: Supports flexible patterns per BullMQ docs (custom cron fallback)
 */
function formatFrequency(interval) {
  const frequencyMap = {
    '30-seconds': 'Every 30s',
    '1-minute': 'Every 1m',
    'hourly': 'Hourly',
    'daily': 'Daily',
    'weekdays': 'Weekdays (Mon-Fri)', // Clear indication of weekday-only execution
    'weekly-monday': 'Weekly (Mon)',
    'weekly-tuesday': 'Weekly (Tue)',
    'weekly-wednesday': 'Weekly (Wed)',
    'weekly-thursday': 'Weekly (Thu)',
    'weekly-friday': 'Weekly (Fri)',
    'weekly-saturday': 'Weekly (Sat)',
    'weekly-sunday': 'Weekly (Sun)',
    'monthly': 'Monthly',
    'quarterly': 'Quarterly'
  };
  
  // Fallback for custom cron patterns not in map
  if (!frequencyMap[interval]) {
    // Check if it looks like a cron expression
    if (interval && /^[\*\d\s,\-\/]+$/.test(interval) && interval.split(' ').length >= 5) {
      // Parse custom cron to provide human-readable description
      return parseCustomCronToDescription(interval);
    }
    return interval; // Return as-is if unknown
  }
  
  return frequencyMap[interval];
}

/**
 * Phase 2.2: Helper function to convert custom cron patterns to human-readable descriptions
 */
function parseCustomCronToDescription(cronPattern) {
  const parts = cronPattern.trim().split(/\s+/);
  if (parts.length < 5) return 'Custom Schedule';
  
  // Parse day-of-week field (5th position, 0-indexed as 4)
  const dayOfWeek = parts[4];
  
  // Parse time (hours and minutes - positions 1 and 0)
  const minutes = parts[0];
  const hours = parts[1];
  
  // Common patterns
  if (dayOfWeek === '1-5') return 'Weekdays (Mon-Fri)';
  if (dayOfWeek === '0,6') return 'Weekends (Sat-Sun)';
  if (dayOfWeek === '0') return 'Weekly (Sunday)';
  if (dayOfWeek === '1') return 'Weekly (Monday)';
  if (dayOfWeek === '2') return 'Weekly (Tuesday)';
  if (dayOfWeek === '3') return 'Weekly (Wednesday)';
  if (dayOfWeek === '4') return 'Weekly (Thursday)';
  if (dayOfWeek === '5') return 'Weekly (Friday)';
  if (dayOfWeek === '6') return 'Weekly (Saturday)';
  
  // Check for interval patterns
  if (hours && hours.includes('/')) {
    const interval = parseInt(hours.split('/')[1]);
    if (interval === 1) return 'Hourly';
    if (interval === 2) return 'Every 2 Hours';
    if (interval === 3) return 'Every 3 Hours';
    if (interval === 6) return 'Every 6 Hours';
    if (interval === 12) return 'Every 12 Hours';
    return `Every ${interval} Hours`;
  }
  
  // Default: Return a generic description without showing the raw pattern
  if (dayOfWeek === '*') return 'Daily';
  return 'Custom Schedule'; // Generic description for complex patterns
}

/**
 * GET /api/dashboard/flows/timecode-buckets
 * Get flows grouped by timecode buckets (Phase 1)
 * Updated: Query flow_metadata directly to show all recurring flows regardless of execution status
 */
router.get('/api/dashboard/flows/timecode-buckets', userAuth, authorizeRole(['admin','operator','viewer','user']), async (req, res) => {
  try {
    console.log('📊 Fetching flows grouped by timecode buckets...');
    
    const pool = require('../config/dbConfig');
    
    // Query recurring flows directly from flow_metadata table
    // This ensures flows remain visible even after execution completes
    const query = `
      SELECT 
        flow_id, flow_name, flow_type, status, execution_interval, 
        interval_cron, cron_pattern, schedule_time, timezone, next_run_time,
        total_providers, completed_providers, failed_providers, total_jobs,
        created_at, updated_at
      FROM flow_metadata
      WHERE execution_interval IS NOT NULL  -- Only recurring flows
        AND status != 'archived'
      ORDER BY flow_name
    `;
    
    const result = await pool.query(query);
    console.log(`📊 Found ${result.rows.length} recurring flows in database`);
    
    // Filter out test flows from production UI
    const productionFlows = result.rows.filter(row => {
      const testNames = ['E2E Test Flow', 'Test Integration Flow', 'Test Flow', 'Integration Test'];
      const isTestFlow = testNames.some(testName => 
        row.flow_name && row.flow_name.includes(testName)
      );
      const isTestId = row.flow_id && (
        row.flow_id.includes('test') || 
        row.flow_id.includes('integration') ||
        row.flow_id.includes('e2e')
      );
      return !isTestFlow && !isTestId;
    });
    
    console.log(`📊 Filtered to ${productionFlows.length} production recurring flows`);
    
    // Map database rows to flow objects with provider data
    const flowsWithSchedule = await Promise.all(productionFlows.map(async (row) => {
      try {
        // Phase 4: For provider-based flows, get provider details
        let providers = [];
        if (row.flow_type === 'provider-based') {
          providers = await flowManager.getFlowProviders(row.flow_id);
        }
        
        // Phase 2.2: Add frequencyDisplay for human-readable recurring frequency
        const executionInterval = row.execution_interval;
        const frequencyDisplay = executionInterval ? formatFrequency(executionInterval) : null;
        
        return {
          flowId: row.flow_id,
          flowName: row.flow_name,
          flowType: row.flow_type,
          status: row.status,
          startTime: row.created_at,
          nextRunTime: row.next_run_time,
          cronPattern: row.cron_pattern || row.interval_cron,
          scheduleTime: row.schedule_time,
          timezone: row.timezone || 'America/New_York',
          totalJobs: row.total_jobs || 0,
          executionInterval: executionInterval,
          frequencyDisplay: frequencyDisplay, // Phase 2.2: Human-readable frequency
          totalProviders: row.total_providers || 0,
          completedProviders: row.completed_providers || 0,
          failedProviders: row.failed_providers || 0,
          providers: providers,
          data: {
            flowType: row.flow_type,
            totalProviders: row.total_providers || 0,
            executionInterval: executionInterval
          }
        };
      } catch (error) {
        console.error(`Error processing flow ${row.flow_id}:`, error);
        // Return minimal flow data even on error
        return {
          flowId: row.flow_id,
          flowName: row.flow_name,
          flowType: row.flow_type || 'unknown',
          status: row.status || 'unknown',
          startTime: row.created_at,
          nextRunTime: row.next_run_time,
          cronPattern: row.cron_pattern || row.interval_cron,
          scheduleTime: row.schedule_time,
          timezone: row.timezone || 'America/New_York',
          totalJobs: row.total_jobs || 0,
          executionInterval: row.execution_interval,
          frequencyDisplay: row.execution_interval ? formatFrequency(row.execution_interval) : null,
          totalProviders: row.total_providers || 0,
          completedProviders: row.completed_providers || 0,
          failedProviders: row.failed_providers || 0,
          providers: [],
          data: {
            flowType: row.flow_type || 'unknown',
            executionInterval: row.execution_interval
          }
        };
      }
    }));
    
    // Group flows by timecode buckets (24 hours)
    const timecodeBuckets = {};
    
    // Initialize all 24 timecode buckets
    for (let hour = 0; hour < 24; hour++) {
      const bucketKey = `${hour.toString().padStart(2, '0')}:00`;
      timecodeBuckets[bucketKey] = {
        label: `${hour.toString().padStart(2, '0')}:00 - ${hour.toString().padStart(2, '0')}:59`,
        hour: hour,
        flows: []
      };
    }
    
    // Assign flows to timecode buckets based on schedule_time
    // Phase 2 & 4: Use Next Run Time for bucket assignment with proper timezone handling
    flowsWithSchedule.forEach(flow => {
      let targetHour = null;
      const timezone = flow.timezone || 'America/New_York';
      
      // Priority 1: Use stored nextRunTime with timezone conversion
      if (flow.nextRunTime) {
        // Phase 4: Convert UTC timestamp to EST/timezone hour
        const estTime = moment.tz(flow.nextRunTime, timezone);
        targetHour = estTime.hour(); // EST hour, not UTC hour
        
        console.log(`🕐 Phase 4: Flow ${flow.flowId} - nextRunTime: ${flow.nextRunTime} → ${timezone} hour: ${targetHour}`);
      }
      // Priority 2: Use scheduleTime directly (already in EST)
      else if (flow.scheduleTime) {
        const timeParts = flow.scheduleTime.split(':');
        targetHour = parseInt(timeParts[0], 10);
        
        console.log(`🕐 Phase 4: Flow ${flow.flowId} - scheduleTime: ${flow.scheduleTime} → hour: ${targetHour}`);
      }
      
      // Assign to appropriate bucket
      if (targetHour !== null && !isNaN(targetHour) && targetHour >= 0 && targetHour < 24) {
        const bucketKey = `${targetHour.toString().padStart(2, '0')}:00`;
        timecodeBuckets[bucketKey].flows.push(flow);
        console.log(`📍 Phase 4: Flow ${flow.flowId} assigned to bucket ${bucketKey}`);
      } else {
        console.warn(`⚠️ Invalid targetHour for flow ${flow.flowId}: ${targetHour}`);
      }
    });
    
    // Convert to array and sort by hour
    const bucketsArray = Object.keys(timecodeBuckets)
      .map(key => ({
        bucketKey: key,
        ...timecodeBuckets[key]
      }))
      .sort((a, b) => a.hour - b.hour);
    
    console.log(`✅ Grouped ${flowsWithSchedule.length} recurring flows into ${bucketsArray.length} timecode buckets`);
    
    res.json({
      success: true,
      data: {
        buckets: bucketsArray,
        totalFlows: flowsWithSchedule.length,
        totalBuckets: 24,
        flowsWithSchedule: flowsWithSchedule.filter(f => f.scheduleTime || f.nextRunTime).length,
        flowsWithoutSchedule: flowsWithSchedule.filter(f => !f.scheduleTime && !f.nextRunTime).length
      }
    });
    
  } catch (error) {
    console.error('❌ Error getting timecode buckets:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});


/**
 * GET /api/dashboard/flows/:flowId/providers
 * Get providers for a specific flow (Phase 4)
 */
router.get('/api/dashboard/flows/:flowId/providers', async (req, res) => {
  try {
    const { flowId } = req.params;
    
    console.log(`📊 Getting providers for flow: ${flowId}`);
    
    // Get providers from database
    const providers = await flowManager.getFlowProviders(flowId);
    
    console.log(`✅ Found ${providers.length} providers for flow ${flowId}`);
    
    res.json({
      success: true,
      data: {
        flowId,
        providers: providers.map(p => ({
          id: p.id,
          providerName: p.provider_name,
          providerQueue: p.provider_queue,
          executionOrder: p.execution_order,
          executionStatus: p.execution_status,
          jobsCreated: p.jobs_created || 0,
          jobsCompleted: p.jobs_completed || 0,
          jobsFailed: p.jobs_failed || 0,
          startedAt: p.started_at,
          completedAt: p.completed_at,
          failedAt: p.failed_at,
          errorMessage: p.error_message,
          dependencyProviderId: p.dependency_provider_id
        })),
        totalProviders: providers.length
      }
    });
    
  } catch (error) {
    console.error(`❌ Error getting providers for flow:`, error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /api/dashboard/flows/:flowId/history
 * Get flow execution history
 */
router.get('/api/dashboard/flows/:flowId/history', userAuth, authorizeRole(['admin', 'operator', 'viewer', 'user']), async (req, res) => {
  try {
    const { flowId } = req.params;
    const { limit = 50 } = req.query;
    
    console.log(`📊 Getting execution history for flow: ${flowId}`);
    
    // Get execution history
    const history = await flowManager.getFlowExecutionHistory(flowId, parseInt(limit));
    
    // Audit log
    auditLogger.info('Flow execution history retrieved', {
      flowId,
      limit,
      requestedBy: req.user?.userId || 'unknown',
      timestamp: new Date().toISOString()
    });
    
    res.json({
      success: true,
      data: history,
      message: 'Flow execution history retrieved successfully'
    });
    
  } catch (error) {
    console.error('Error getting flow execution history:', error);
    
    auditLogger.error('Failed to get flow execution history', {
      flowId: req.params.flowId,
      error: error.message,
      requestedBy: req.user?.userId || 'unknown',
      timestamp: new Date().toISOString()
    });
    
    res.status(500).json({
      success: false,
      message: 'Failed to retrieve flow execution history',
      error: error.message
    });
  }
});

/**
 * GET /api/dashboard/flows/metrics
 * Get flow performance metrics
 */
router.get('/api/dashboard/flows/metrics', userAuth, authorizeRole(['admin', 'operator', 'viewer', 'user']), async (req, res) => {
  try {
    const { timeRange = '24h', flowType } = req.query;
    
    const metrics = await flowManager.getFlowMetrics({
      timeRange,
      flowType
    });
    
    res.json({
      success: true,
      data: metrics
    });
  } catch (error) {
    console.error('Error getting flow metrics:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * Phase 3.1: GET /api/dashboard/execution-metrics
 * Get flow execution metrics (concurrent flows, execution times, delays)
 */
router.get('/api/dashboard/execution-metrics', userAuth, authorizeRole(['admin', 'operator', 'viewer', 'user']), async (req, res) => {
  try {
    const { timeRange = '24h' } = req.query;
    
    // Ensure FlowManager is initialized
    if (flowManager.initializationPromise) {
      await flowManager.initializationPromise;
    }
    
    const executionMetrics = await flowManager.getFlowExecutionMetrics({
      timeRange
    });
    
    // Ensure we always return a valid structure
    const response = {
      success: true,
      data: {
        concurrent: {
          current: executionMetrics?.concurrent?.current ?? 0,
          peak: executionMetrics?.concurrent?.peak ?? 0,
          databaseCount: executionMetrics?.concurrent?.databaseCount ?? 0
        },
        execution: {
          averageDuration: executionMetrics?.execution?.averageDuration ?? 'N/A',
          averageDurationMs: executionMetrics?.execution?.averageDurationMs ?? 0,
          executionCount: executionMetrics?.execution?.executionCount ?? 0,
          averageDelay: executionMetrics?.execution?.averageDelay ?? 'N/A',
          averageDelaySeconds: executionMetrics?.execution?.averageDelaySeconds ?? 0
        },
        timeRange: executionMetrics?.timeRange ?? timeRange,
        generatedAt: executionMetrics?.generatedAt ?? new Date().toISOString()
      }
    };
    
    res.json(response);
  } catch (error) {
    console.error('Error getting execution metrics:', error);
    // Return default structure instead of error
    res.json({
      success: true,
      data: {
        concurrent: {
          current: 0,
          peak: 0,
          databaseCount: 0
        },
        execution: {
          averageDuration: 'N/A',
          averageDurationMs: 0,
          executionCount: 0,
          averageDelay: 'N/A',
          averageDelaySeconds: 0
        },
        timeRange: req.query.timeRange || '24h',
        generatedAt: new Date().toISOString()
      }
    });
  }
});

/**
 * Phase 3.1: GET /api/dashboard/resource-usage
 * Get system resource usage (DB pool, memory)
 */
router.get('/api/dashboard/resource-usage', userAuth, authorizeRole(['admin', 'operator', 'viewer', 'user']), async (req, res) => {
  try {
    const pool = require('../config/dbConfig');
    const { MAX_POOL_CONNECTIONS } = pool;
    const maxConnections = MAX_POOL_CONNECTIONS;
    
    // Solution 2: Query PostgreSQL directly for stable connection statistics
    // This provides more accurate and stable readings by querying pg_stat_activity
    // instead of relying on pool.totalCount which fluctuates rapidly
    let totalCount = 0;
    let activeConnections = 0;
    let idleConnections = 0;
    let waitingCount = pool.waitingCount ?? 0; // Keep pool-specific waiting count
    
    try {
      // Query PostgreSQL for actual connection statistics
      const connectionInfo = await pool.query(`
        SELECT 
          count(*) as total_connections,
          count(*) FILTER (WHERE state = 'active') as active_connections,
          count(*) FILTER (WHERE state = 'idle') as idle_connections
        FROM pg_stat_activity 
        WHERE datname = current_database()
      `);
      
      const connections = connectionInfo.rows[0];
      totalCount = parseInt(connections.total_connections) || 0;
      activeConnections = parseInt(connections.active_connections) || 0;
      idleConnections = parseInt(connections.idle_connections) || 0;
    } catch (queryError) {
      // Fallback to pool statistics if PostgreSQL query fails
      console.warn('Failed to query pg_stat_activity, falling back to pool stats:', queryError.message);
      totalCount = pool.totalCount ?? 0;
      idleConnections = pool.idleCount ?? 0;
      activeConnections = Math.max(0, totalCount - idleConnections);
    }
    
    // Calculate usage percentage based on active connections from PostgreSQL
    // This is more stable than pool.totalCount because it's averaged over query execution time
    const usagePercent = maxConnections > 0 
      ? Math.round((activeConnections / maxConnections) * 100) 
      : 0;
    
    const dbPoolStats = {
      total: totalCount,           // Total connections from pg_stat_activity (more stable)
      idle: idleConnections,       // Idle connections from pg_stat_activity
      waiting: waitingCount,       // Connections waiting to be checked out (pool-specific)
      active: activeConnections,   // Active connections from pg_stat_activity (querying)
      max: maxConnections,
      usagePercent: usagePercent   // Based on active connections from PostgreSQL stats
    };
    
    // Get memory usage with safe defaults
    const memoryUsage = process.memoryUsage();
    const v8 = require('v8');
    const heapStats = v8.getHeapStatistics();
    
    // heapTotal is the currently allocated heap (grows as needed)
    // heap_size_limit is the maximum heap size (from --max-old-space-size flag)
    const heapUsedMB = Math.round(memoryUsage.heapUsed / 1024 / 1024);
    const heapTotalMB = Math.round(memoryUsage.heapTotal / 1024 / 1024);
    const heapMaxMB = Math.round(heapStats.heap_size_limit / 1024 / 1024);
    const rssMB = Math.round(memoryUsage.rss / 1024 / 1024);
    
    // Calculate usage percentage against maximum heap size (not current allocation)
    // This gives a more meaningful view of memory pressure
    const memoryUsagePercent = heapMaxMB > 0 
      ? Math.round((heapUsedMB / heapMaxMB) * 100) 
      : 0;
    
    const memoryStats = {
      heapUsed: heapUsedMB,
      heapTotal: heapTotalMB,      // Currently allocated heap
      heapMax: heapMaxMB,          // Maximum heap size (from PM2 config)
      external: Math.round(memoryUsage.external / 1024 / 1024),
      rss: rssMB,                  // Total process memory (Resident Set Size)
      usagePercent: memoryUsagePercent   // Percentage of max heap used
    };
    
    res.json({
      success: true,
      data: {
        database: dbPoolStats,
        memory: memoryStats,
        timestamp: new Date().toISOString()
      }
    });
  } catch (error) {
    console.error('Error getting resource usage:', error);
    // Return default structure instead of error
    res.json({
      success: true,
      data: {
        database: {
          total: 0,
          idle: 0,
          waiting: 0,
          active: 0,
          max: 30,
          usagePercent: 0
        },
        memory: {
          heapUsed: 0,
          heapTotal: 0,
          external: 0,
          rss: 0,
          usagePercent: 0
        },
        timestamp: new Date().toISOString()
      }
    });
  }
});

/**
 * GET /api/dashboard/flows/templates
 * Get available flow templates with RBAC and audit logging
 */
router.get('/api/dashboard/flows/templates', userAuth, authorizeRole(['admin', 'operator', 'user']), async (req, res) => {
  try {
    console.log(`📋 Loading flow templates for user: ${req.user?.userId || 'unknown'}`);
    
    const templates = await flowManager.getProviderTemplates();
    
    // Audit log the template access
    if (typeof flowAnalytics?.logTemplateAccess === 'function') {
      await flowAnalytics.logTemplateAccess(req.user.userId, templates.length);
    }
    
    res.json({
      success: true,
      data: templates,
      count: templates.length,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    console.error('❌ Failed to load flow templates:', { 
      error: error.message, 
      userId: req.user?.userId,
      timestamp: new Date().toISOString()
    });
    
    // Log error for monitoring
    if (typeof flowAnalytics?.logError === 'function') {
      await flowAnalytics.logError('template_load_failed', error.message, req.user?.userId);
    }
    
    res.status(500).json({
      success: false,
      error: error.message,
      timestamp: new Date().toISOString()
    });
  }
});

/**
 * GET /api/dashboard/flows/active
 * Get active flows with pagination, filtering, and RBAC
 */
router.get('/api/dashboard/flows/active', userAuth, authorizeRole(['admin', 'operator', 'viewer', 'user']), async (req, res) => {
  try {
    const { page = 1, limit = 50, status, template, search } = req.query;
    const filters = { 
      page: parseInt(page), 
      limit: parseInt(limit), 
      status, 
      template, 
      search 
    };
    
    console.log(`🔄 Loading active flows for user: ${req.user?.userId || 'unknown'}`, filters);
    
    const result = await flowManager.listActiveFlowsPaginated(filters);
    
    // Audit log the flow access
    if (typeof flowAnalytics?.logFlowAccess === 'function') {
      await flowAnalytics.logFlowAccess(req.user.userId, result.flows.length, filters);
    }
    
    res.json({ 
      success: true, 
      data: result.flows,
      pagination: {
        page: result.pagination.page,
        limit: result.pagination.limit,
        total: result.pagination.total,
        totalPages: result.pagination.totalPages
      },
      filters,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    console.error('❌ Failed to load active flows:', { 
      error: error.message, 
      userId: req.user?.userId,
      filters: req.query,
      timestamp: new Date().toISOString()
    });
    
    res.status(500).json({ 
      success: false, 
      error: error.message,
      timestamp: new Date().toISOString()
    });
  }
});

/**
 * POST /api/dashboard/flows/seed
 * Execute seed-flows script to create predefined flows
 */
router.post('/api/dashboard/flows/seed', userAuth, authorizeRole(['admin', 'operator']), createFlowLimiter, async (req, res) => {
  try {
    console.log(`🌱 Executing seed-flows script for user: ${req.user?.userId || 'unknown'}`);
    
    // Check for recent duplicate flows to prevent multiple rapid creations
    console.log('🔍 Checking for recent duplicate flows...');
    let recentFlows = [];
    try {
      recentFlows = await flowManager.listActiveFlows();
      console.log(`   Found ${recentFlows.length} active flows`);
    } catch (listError) {
      console.warn('⚠️  Warning: Could not check for duplicate flows:', listError.message);
      // Continue anyway - duplicate check is not critical
    }
    
    const recentDuplicate = recentFlows.find(flow => 
      flow.templateId === 'polygon-quality-scores-pipeline' && 
      flow.status === 'created' && 
      Date.now() - new Date(flow.createdAt).getTime() < 30000 // Within 30 seconds
    );
    
    if (recentDuplicate) {
      console.log(`⚠️ Duplicate flow detected: ${recentDuplicate.flowId} created ${Math.round((Date.now() - new Date(recentDuplicate.createdAt).getTime()) / 1000)}s ago`);
      return res.status(409).json({
        success: false,
        message: 'Flow already created recently. Please wait before creating another.',
        error: 'DUPLICATE_FLOW_PREVENTION',
        data: {
          existingFlowId: recentDuplicate.flowId,
          createdAgo: Math.round((Date.now() - new Date(recentDuplicate.createdAt).getTime()) / 1000),
          waitTime: 30
        },
        timestamp: new Date().toISOString()
      });
    }
    
    // Import and execute the seed-flows script
    console.log('📦 Importing seed-flows module...');
    let seedFlows;
    try {
      const seedFlowsModule = require('../seed-app/seed-flows');
      seedFlows = seedFlowsModule.seedFlows;
      if (typeof seedFlows !== 'function') {
        throw new Error('seedFlows is not a function');
      }
      console.log('✅ seed-flows module imported successfully');
    } catch (importError) {
      console.error('❌ Failed to import seed-flows module:', importError);
      throw new Error(`Failed to import seed-flows module: ${importError.message}`);
    }
    
    console.log('🚀 Executing seedFlows()...');
    const result = await seedFlows();
    
    // Validate result structure
    if (!result || typeof result !== 'object') {
      throw new Error(`seedFlows() returned invalid result: ${typeof result}`);
    }
    
    console.log('✅ seedFlows() completed, result:', {
      success: result.success,
      successCount: result.successCount,
      failureCount: result.failureCount,
      hasError: !!result.error
    });
    
    // Audit log the seed action (optional - don't fail if flowAnalytics is not available)
    try {
      if (flowAnalytics && typeof flowAnalytics.logFlowAction === 'function') {
        await flowAnalytics.logFlowAction('seed-flows', 'system', req.user.userId, {
          successCount: result.successCount || 0,
          failureCount: result.failureCount || 0
        });
      }
    } catch (analyticsError) {
      // Analytics logging is optional - don't fail the request if it's not available
      console.warn('⚠️  Could not log flow analytics (non-critical):', analyticsError.message);
    }
    
    if (result.success) {
      console.log(`✅ Seed-flows completed: ${result.successCount} flows created`);
      
      res.json({
        success: true,
        message: `Successfully created ${result.successCount || 0} flow(s)`,
        data: {
          successCount: result.successCount || 0,
          failureCount: result.failureCount || 0,
          total: result.total || 0,
          results: result.results || []
        },
        timestamp: new Date().toISOString()
      });
    } else {
      console.error(`❌ Seed-flows failed: ${result.error || 'Unknown error'}`);
      
      res.status(500).json({
        success: false,
        message: 'Failed to create flows',
        error: result.error || 'Unknown error',
        data: {
          successCount: result.successCount || 0,
          failureCount: result.failureCount || 0,
          total: result.total || 0,
          results: result.results || []
        },
        timestamp: new Date().toISOString()
      });
    }
  } catch (error) {
    console.error('❌ Error executing seed-flows script:', {
      error: error.message,
      userId: req.user?.userId,
      stack: error.stack,
      name: error.name,
      code: error.code,
      timestamp: new Date().toISOString()
    });
    
    // Log full error details for debugging
    if (error.stack) {
      console.error('Full error stack:', error.stack);
    }
    
    // Provide more detailed error message
    let errorMessage = error.message || 'Unknown error occurred';
    if (error.code === 'MODULE_NOT_FOUND') {
      errorMessage = `Module not found: ${error.message}. Please ensure all dependencies are installed.`;
    } else if (error.code === 'ENOENT') {
      errorMessage = `File not found: ${error.message}. Please check file paths.`;
    }
    
    // Check if response has already been sent
    if (res.headersSent) {
      console.error('⚠️  Response already sent, cannot send error response');
      return;
    }
    
    res.status(500).json({
      success: false,
      message: 'Error executing seed-flows script',
      error: errorMessage,
      errorCode: error.code || 'UNKNOWN_ERROR',
      timestamp: new Date().toISOString()
    });
  }
});

/**
 * DELETE /api/dashboard/flows/clear
 * Clear all flows - comprehensive cleanup with admin-only access
 * Phase 1.3 Enhancement
 */
router.delete('/api/dashboard/flows/clear', userAuth, authorizeRole(['admin']), async (req, res) => {
  try {
    console.log(`🗑️ API: Clearing all flows for admin user: ${req.user?.userId || 'unknown'}`);
    
    // Execute clearAllFlows method from FlowManager
    const result = await flowManager.clearAllFlows();
    
    // Audit log the clear action
    if (typeof flowAnalytics?.logFlowAction === 'function') {
      await flowAnalytics.logFlowAction('clear-all-flows', 'system', req.user.userId, {
        totalFlows: result.results?.totalFlows || 0,
        cancelledFlows: result.results?.cancelledFlows || 0,
        databaseUpdates: result.results?.databaseUpdates || 0,
        redisCleanup: result.results?.redisCleanup || 0,
        duration: result.results?.duration || 0,
        errors: result.results?.errors?.length || 0
      });
    }
    
    if (result.success) {
      console.log(`✅ API: Successfully cleared flows - ${result.results?.cancelledFlows || 0} cancelled`);
      
      res.json({
        success: true,
        message: result.message,
        data: {
          totalFlows: result.results?.totalFlows || 0,
          cancelledFlows: result.results?.cancelledFlows || 0,
          databaseUpdates: result.results?.databaseUpdates || 0,
          redisCleanup: result.results?.redisCleanup || 0,
          duration: result.results?.duration || 0,
          errors: result.results?.errors || []
        },
        timestamp: new Date().toISOString()
      });
    } else {
      console.error('❌ API: Clear flows failed:', result.error);
      res.status(500).json({
        success: false,
        message: 'Failed to clear flows',
        error: result.error || 'Unknown error',
        data: {
          totalFlows: result.results?.totalFlows || 0,
          cancelledFlows: result.results?.cancelledFlows || 0,
          errors: result.results?.errors || []
        },
        timestamp: new Date().toISOString()
      });
    }
  } catch (error) {
    console.error('❌ API: Error clearing flows:', {
      error: error.message,
      userId: req.user?.userId,
      stack: error.stack,
      timestamp: new Date().toISOString()
    });
    
    res.status(500).json({
      success: false,
      message: 'Error clearing flows',
      error: error.message,
      timestamp: new Date().toISOString()
    });
  }
});

/**
 * POST /api/dashboard/flows/create
 * Create new flow from template with RBAC and audit logging
 */
router.post('/api/dashboard/flows/create', userAuth, authorizeRole(['admin', 'operator']), validateInput(validationSchemas.createFlow), createFlowLimiter, async (req, res) => {
  try {
    const { 
      templateId, 
      parameters, 
      dependencies, 
      scheduleType, 
      schedule, 
      timezone 
    } = req.body;
    
    console.log(`🚀 Creating enhanced flow from template: ${templateId} for user: ${req.user?.userId || 'unknown'}`);
    
    // Enhanced validation for Phase 2 features
    if (!templateId) {
      return res.status(400).json({ 
        success: false, 
        error: 'Template ID is required' 
      });
    }

    // Validate template exists and get enhanced metadata
    const templates = await flowManager.getProviderTemplates();
    const template = templates.find(t => t.templateId === templateId);
    if (!template) {
      return res.status(400).json({ 
        success: false, 
        error: 'Invalid template ID' 
      });
    }

    // Validate parameters against template schema
    if (template.parameters && template.parameters.length > 0) {
      const requiredParams = template.parameters.filter(p => p.required);
      for (const param of requiredParams) {
        if (!parameters || !parameters.hasOwnProperty(param.name)) {
          return res.status(400).json({ 
            success: false, 
            error: `Required parameter missing: ${param.name}` 
          });
        }
        
        // Type validation for enhanced parameters
        if (parameters[param.name] !== undefined) {
          const paramValue = parameters[param.name];
          const paramType = param.type;
          
          switch (paramType) {
            case 'number':
              if (isNaN(paramValue)) {
                return res.status(400).json({ 
                  success: false, 
                  error: `Parameter ${param.name} must be a valid number` 
                });
              }
              break;
            case 'email':
              const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
              if (!emailRegex.test(paramValue)) {
                return res.status(400).json({ 
                  success: false, 
                  error: `Parameter ${param.name} must be a valid email address` 
                });
              }
              break;
            case 'url':
              try {
                new URL(paramValue);
              } catch {
                return res.status(400).json({ 
                  success: false, 
                  error: `Parameter ${param.name} must be a valid URL` 
                });
              }
              break;
            case 'json':
              try {
                JSON.parse(paramValue);
              } catch {
                return res.status(400).json({ 
                  success: false, 
                  error: `Parameter ${param.name} must be valid JSON` 
                });
              }
              break;
          }
        }
      }
    }

    // Enhanced schedule validation
    if (scheduleType === 'scheduled') {
      if (!schedule?.datetime) {
        return res.status(400).json({ 
          success: false, 
          error: 'Schedule datetime is required for scheduled flows' 
        });
      }
      
      // Validate datetime is in the future
      const scheduleDate = new Date(schedule.datetime);
      if (scheduleDate <= new Date()) {
        return res.status(400).json({ 
          success: false, 
          error: 'Schedule datetime must be in the future' 
        });
      }
    } else if (scheduleType === 'recurring') {
      if (!schedule?.cron) {
        return res.status(400).json({ 
          success: false, 
          error: 'Cron expression is required for recurring flows' 
        });
      }
      
      // Enhanced cron validation
      const cronParts = schedule.cron.trim().split(/\s+/);
      if (cronParts.length !== 5) {
        return res.status(400).json({ 
          success: false, 
          error: 'Invalid cron expression format. Expected: minute hour day month dayofweek' 
        });
      }
    }

    // Enhanced dependency validation
    if (dependencies && dependencies.length > 0) {
      for (const dep of dependencies) {
        if (!dep.templateId) {
          return res.status(400).json({ 
            success: false, 
            error: 'Dependency template ID is required' 
          });
        }
        
        // Check if dependency template exists
        const depTemplate = templates.find(t => t.templateId === dep.templateId);
        if (!depTemplate) {
          return res.status(400).json({ 
            success: false, 
            error: `Invalid dependency template ID: ${dep.templateId}` 
          });
        }
        
        // Prevent self-dependency
        if (dep.templateId === templateId) {
          return res.status(400).json({ 
            success: false, 
            error: 'Flow cannot depend on itself' 
          });
        }
      }
    }
    
    // Enhanced audit logging for Phase 2
    if (typeof flowAnalytics?.logFlowCreation === 'function') {
      await flowAnalytics.logFlowCreation(req.user.userId, templateId, {
        parameters,
        dependencies: dependencies || [],
        scheduleType,
        schedule: schedule || null,
        timezone: timezone || 'America/New_York'
      });
    }
    
    // Create enhanced flow data with Phase 2 metadata
    const enhancedFlowData = {
      templateId,
      parameters: parameters || {},
      metadata: {
        createdBy: req.user.userId,
        createdAt: new Date().toISOString(),
        timezone: timezone || 'America/New_York',
        dependencies: dependencies || [],
        scheduleType: scheduleType || 'immediate',
        schedule: schedule || null,
        templateMetadata: template,
        phase: 'phase2_enhanced'
      }
    };
    
    const result = await flowManager.createFlowFromTemplate(templateId, enhancedFlowData);
    
    // Enhanced scheduling with timezone support
    if (scheduleType === 'scheduled' || scheduleType === 'recurring') {
      const scheduleData = {
        ...schedule,
        timezone: timezone || 'America/New_York',
        flowId: result.flowId,
        scheduleType
      };
      await flowManager.scheduleFlow(result.flowId, scheduleData);
    }
    
    // Enhanced dependency handling
    if (dependencies && dependencies.length > 0) {
      await flowManager.addFlowDependencies(result.flowId, dependencies);
    }
    
    console.log(`✅ Enhanced flow created successfully: ${result.flowId}`, {
      templateId,
      hasDependencies: dependencies && dependencies.length > 0,
      scheduleType,
      timezone: timezone || 'America/New_York',
      parameterCount: Object.keys(parameters || {}).length
    });
    
    res.json({ 
      success: true, 
      data: {
        ...result,
        dependencies: dependencies || [],
        scheduleType: scheduleType || 'immediate',
        schedule: schedule || null,
        timezone: timezone || 'America/New_York',
        enhanced: true,
        phase: 'phase2'
      },
      message: `Enhanced flow ${result.flowId} created successfully`,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    console.error('❌ Failed to create enhanced flow:', { 
      error: error.message, 
      userId: req.user?.userId,
      templateId: req.body?.templateId,
      stack: error.stack,
      timestamp: new Date().toISOString()
    });
    
    // Log error for monitoring
    if (typeof flowAnalytics?.logError === 'function') {
      await flowAnalytics.logError('enhanced_flow_creation_failed', error.message, req.user?.userId);
    }
    
    res.status(500).json({ 
      success: false, 
      error: error.message,
      timestamp: new Date().toISOString()
    });
  }
});

/**
 * PUT /api/dashboard/flows/:flowId/pause
 * Pause a flow with RBAC and audit logging
 */
router.put('/api/dashboard/flows/:flowId/pause', userAuth, authorizeRole(['admin', 'operator']), flowSecurity, async (req, res) => {
  try {
    const { flowId } = req.params;
    
    console.log(`⏸️ Pausing flow: ${flowId} by user: ${req.user?.userId || 'unknown'}`);
    
    // Audit log the flow pause action
    if (typeof flowAnalytics?.logFlowAction === 'function') {
      await flowAnalytics.logFlowAction('pause', flowId, req.user.userId);
    }
    
    const result = await flowManager.pauseFlow(flowId);
    
    console.log(`✅ Flow paused successfully: ${flowId}`);
    
    res.json({ 
      success: true, 
      data: result,
      message: `Flow ${flowId} paused successfully`,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    console.error('❌ Failed to pause flow:', { 
      error: error.message, 
      userId: req.user?.userId,
      flowId: req.params?.flowId,
      timestamp: new Date().toISOString()
    });
    
    res.status(500).json({ 
      success: false, 
      error: error.message,
      timestamp: new Date().toISOString()
    });
  }
});

/**
 * PUT /api/dashboard/flows/:flowId/resume
 * Resume a paused flow with RBAC and audit logging
 */
router.put('/api/dashboard/flows/:flowId/resume', userAuth, authorizeRole(['admin', 'operator']), flowSecurity, async (req, res) => {
  try {
    const { flowId } = req.params;
    
    console.log(`▶️ Resuming flow: ${flowId} by user: ${req.user?.userId || 'unknown'}`);
    
    // Audit log the flow resume action
    if (typeof flowAnalytics?.logFlowAction === 'function') {
      await flowAnalytics.logFlowAction('resume', flowId, req.user.userId);
    }
    
    const result = await flowManager.resumeFlow(flowId);
    
    console.log(`✅ Flow resumed successfully: ${flowId}`);
    
    res.json({ 
      success: true, 
      data: result,
      message: `Flow ${flowId} resumed successfully`,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    console.error('❌ Failed to resume flow:', { 
      error: error.message, 
      userId: req.user?.userId,
      flowId: req.params?.flowId,
      timestamp: new Date().toISOString()
    });
    
    res.status(500).json({ 
      success: false, 
      error: error.message,
      timestamp: new Date().toISOString()
    });
  }
});

/**
 * DELETE /api/dashboard/flows/:flowId
 * Cancel/delete a flow with RBAC and audit logging
 */
router.delete('/api/dashboard/flows/:flowId', userAuth, authorizeRole(['admin', 'operator']), flowSecurity, async (req, res) => {
  try {
    const { flowId } = req.params;
    
    console.log(`🗑️ Canceling flow: ${flowId} by user: ${req.user?.userId || 'unknown'}`);
    
    // Audit log the flow cancellation action
    if (typeof flowAnalytics?.logFlowAction === 'function') {
      await flowAnalytics.logFlowAction('cancel', flowId, req.user.userId);
    }
    
    const result = await flowManager.cancelFlow(flowId);
    
    console.log(`✅ Flow canceled successfully: ${flowId}`);
    
    res.json({ 
      success: true, 
      data: result,
      message: `Flow ${flowId} canceled successfully`,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    console.error('❌ Failed to cancel flow:', { 
      error: error.message, 
      userId: req.user?.userId,
      flowId: req.params?.flowId,
      timestamp: new Date().toISOString()
    });
    
    res.status(500).json({ 
      success: false, 
      error: error.message,
      timestamp: new Date().toISOString()
    });
  }
});

/**
 * GET /api/dashboard/flows/:flowId/status
 * Get detailed status of a specific flow
 */
router.get('/api/dashboard/flows/:flowId/status', userAuth, authorizeRole(['admin', 'operator', 'viewer']), flowSecurity, async (req, res) => {
  try {
    const { flowId } = req.params;
    
    console.log(`🔍 Getting flow status: ${flowId} for user: ${req.user?.userId || 'unknown'}`);
    
    const status = await flowManager.getFlowStatus(flowId);
    
    if (!status) {
      return res.status(404).json({
        success: false,
        error: `Flow ${flowId} not found`,
        timestamp: new Date().toISOString()
      });
    }
    
    res.json({
      success: true,
      data: status,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    console.error('❌ Failed to get flow status:', { 
      error: error.message, 
      userId: req.user?.userId,
      flowId: req.params?.flowId,
      timestamp: new Date().toISOString()
    });
    
    res.status(500).json({
      success: false,
      error: error.message,
      timestamp: new Date().toISOString()
    });
  }
});

/**
 * GET /api/dashboard/flows/history
 * Get flow execution history with pagination
 */
router.get('/api/dashboard/flows/history', userAuth, authorizeRole(['admin', 'operator', 'viewer']), async (req, res) => {
  try {
    const { page = 1, limit = 50, status, dateFrom, dateTo } = req.query;
    const filters = { 
      page: parseInt(page), 
      limit: parseInt(limit), 
      status, 
      dateFrom, 
      dateTo 
    };
    
    console.log(`📊 Loading flow history for user: ${req.user?.userId || 'unknown'}`, filters);
    
    const result = await flowManager.getFlowHistory(filters);
    
    res.json({
      success: true,
      data: result.history,
      pagination: {
        page: result.page,
        limit: result.limit,
        total: result.total,
        totalPages: Math.ceil(result.total / result.limit)
      },
      filters,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    console.error('❌ Failed to load flow history:', { 
      error: error.message, 
      userId: req.user?.userId,
      filters: req.query,
      timestamp: new Date().toISOString()
    });
    
    res.status(500).json({
      success: false,
      error: error.message,
      timestamp: new Date().toISOString()
    });
  }
});

/**
 * POST /api/dashboard/flows/template
 * Create flow from template
 */
router.post('/api/dashboard/flows/template', 
  userAuth,
  authorizeRole(['admin', 'operator']),
  createFlowLimiter,
  flowSecurity,
  validateInput(validationSchemas.createFlowFromTemplate),
  async (req, res) => {
  try {
    const { templateId, parameters = {}, flowName } = req.body;
    
    if (!templateId) {
      return res.status(400).json({
        success: false,
        error: 'Template ID is required'
      });
    }

    const result = await flowManager.createFlowFromTemplate(templateId, parameters);
    
    res.json({
      success: true,
      data: {
        flowId: result.flowId,
        templateId,
        status: 'created',
        totalJobs: result.job.data?.totalJobs || 'unknown',
        message: 'Flow created successfully from template'
      }
    });
  } catch (error) {
    console.error('Error creating flow from template:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /api/dashboard/flows/bulk
 * Create large-scale flow with thousands of child jobs
 */
router.post('/api/dashboard/flows/bulk', bulkFlowLimiter, async (req, res) => {
  try {
    const { flowName, totalJobs, chunkSize = 500, parameters = {} } = req.body;
    
    if (!flowName || !totalJobs) {
      return res.status(400).json({
        success: false,
        error: 'Flow name and total jobs are required'
      });
    }

    if (totalJobs < 1 || totalJobs > 100000) {
      return res.status(400).json({
        success: false,
        error: 'Total jobs must be between 1 and 100,000'
      });
    }

    const result = await flowManager.createBulkFlow({
      flowName,
      totalJobs,
      chunkSize,
      parameters
    });
    
    res.json({
      success: true,
      data: {
        flowId: result.flowId,
        flowName,
        totalJobs,
        chunkSize,
        status: 'created',
        message: `Bulk flow created with ${totalJobs} jobs`
      }
    });
  } catch (error) {
    console.error('Error creating bulk flow:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});


/**
 * Phase 3: POST /api/dashboard/flows/:flowId/trigger
 * Manually trigger a flow for immediate execution (no delay)
 */
router.post('/api/dashboard/flows/:flowId/trigger',
  userAuth,
  authorizeRole(['admin', 'operator']),
  flowRateLimit,
  async (req, res) => {
  try {
    const { flowId } = req.params;
    const { parameters = {} } = req.body;
    
    console.log(`▶️ [PHASE 3] Manual trigger requested for flow: ${flowId}`);
    console.log(`   User: ${req.user?.userId || 'unknown'}`);
    console.log(`   Parameters:`, parameters);
    
    // Get the flow to determine its template
    const flowStatus = await flowManager.getFlowStatus(flowId);
    
    if (!flowStatus || !flowStatus.templateId) {
      return res.status(404).json({
        success: false,
        error: 'Flow not found or template ID missing'
      });
    }
    
    const templateId = flowStatus.templateId;
    console.log(`   Template: ${templateId}`);
    
    // Get the template to create a new flow with no delay
    const template = flowManager.getFlowTemplate(templateId);
    if (!template) {
      return res.status(400).json({
        success: false,
        error: `Template '${templateId}' not found`
      });
    }
    
    // Create new flow with same template but with immediate execution
    // Override the parent job opts to remove delay
    const manualFlowId = `${templateId}-manual-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    
    // Prepare parent job with NO delay for immediate execution
    const parentJob = {
      name: template.parentJob.name,
      queueName: template.parentJob.queueName,
      data: {
        ...template.parentJob.data,
        ...parameters,
        flowId: manualFlowId,
        templateId,
        flowName: `Manual: ${template.name}`,
        createdAt: new Date().toISOString(),
        triggeredBy: 'manual',
        originalFlowId: flowId,
        userId: req.user?.userId,
        idempotencyKey: `${templateId}-${manualFlowId}`
      },
      opts: {
        ...template.parentJob.opts,
        delay: 0,  // Phase 3: No delay for manual trigger
        jobId: manualFlowId
      }
    };
    
    // Generate child jobs
    const children = template.children.map((childTemplate, index) => ({
      name: childTemplate.name,
      queueName: childTemplate.queueName,
      data: {
        ...childTemplate.data,
        flowId: manualFlowId,
        parentFlowId: manualFlowId,
        childIndex: index,
        templateId,
        triggeredBy: 'manual',
        idempotencyKey: `${manualFlowId}-${childTemplate.name}-${Date.now()}`
      },
      opts: {
        ...childTemplate.opts,
        jobId: `${manualFlowId}-${childTemplate.name}`
      }
    }));
    
    console.log(`   Creating manual flow with ${children.length} children (immediate execution)`);
    
    // Add flow to Redis
    const flow = await flowManager.flowProducer.add({
      ...parentJob,
      children
    });
    
    // Store flow metadata
    await flowManager.storeFlowMetadata(manualFlowId, {
      flowName: `Manual: ${template.name}`,
      flowType: templateId,
      parentJobId: flow.job.id,
      status: 'running',  // Immediate execution
      totalJobs: children.length + 1,
      templateId,
      parameters,
      triggeredBy: 'manual',
      originalFlowId: flowId,
      userId: req.user?.userId,
      children: children.map(child => ({
        name: child.name,
        queueName: child.queueName,
        jobId: child.jobId
      }))
    });
    
    // Store in activeFlows
    flowManager.activeFlows.set(manualFlowId, {
      job: flow,
      status: 'running',
      startTime: new Date(),
      templateId,
      parameters,
      metadata: {
        flowName: `Manual: ${template.name}`,
        totalJobs: children.length + 1,
        triggeredBy: 'manual',
        originalFlowId: flowId
      }
    });
    
    // Emit flow-triggered event
    flowManager.emitFlowEvent(manualFlowId, 'flow-triggered', {
      flowId: manualFlowId,
      originalFlowId: flowId,
      templateId,
      triggeredBy: 'manual',
      userId: req.user?.userId,
      timestamp: new Date().toISOString()
    });
    
    console.log(`✅ [PHASE 3] Manual flow triggered: ${manualFlowId}`);
    
    // Audit log
    await auditLogger.log({
      action: 'flow_manual_trigger',
      userId: req.user?.userId,
      resourceType: 'flow',
      resourceId: manualFlowId,
      details: {
        originalFlowId: flowId,
        templateId,
        parameters
      },
      status: 'success',
      ipAddress: req.ip,
      userAgent: req.get('user-agent')
    });
    
    res.json({
      success: true,
      data: {
        flowId: manualFlowId,
        originalFlowId: flowId,
        templateId,
        status: 'running',
        totalJobs: children.length + 1,
        message: 'Flow triggered successfully for immediate execution',
        triggeredBy: 'manual',
        timestamp: new Date().toISOString()
      }
    });
    
  } catch (error) {
    console.error(`❌ [PHASE 3] Error manually triggering flow:`, error);
    
    // Audit log for failure
    await auditLogger.log({
      action: 'flow_manual_trigger',
      userId: req.user?.userId,
      resourceType: 'flow',
      resourceId: req.params.flowId,
      details: {
        error: error.message
      },
      status: 'failure',
      ipAddress: req.ip,
      userAgent: req.get('user-agent')
    });
    
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * Phase 3: POST /api/dashboard/flows/template/:templateId/trigger
 * Manually trigger a flow from template for immediate execution
 */
router.post('/api/dashboard/flows/template/:templateId/trigger',
  userAuth,
  authorizeRole(['admin', 'operator']),
  flowRateLimit,
  async (req, res) => {
  try {
    const { templateId } = req.params;
    const { parameters = {}, flowName } = req.body;
    
    console.log(`▶️ [PHASE 3] Manual trigger from template: ${templateId}`);
    console.log(`   User: ${req.user?.userId || 'unknown'}`);
    
    // Get the template
    const template = flowManager.getFlowTemplate(templateId);
    if (!template) {
      return res.status(400).json({
        success: false,
        error: `Template '${templateId}' not found`
      });
    }
    
    // Create flow ID
    const manualFlowId = `${templateId}-manual-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    
    // Prepare parent job with NO delay for immediate execution
    const parentJob = {
      name: template.parentJob.name,
      queueName: template.parentJob.queueName,
      data: {
        ...template.parentJob.data,
        ...parameters,
        flowId: manualFlowId,
        templateId,
        flowName: flowName || `Manual: ${template.name}`,
        createdAt: new Date().toISOString(),
        triggeredBy: 'manual',
        userId: req.user?.userId,
        idempotencyKey: `${templateId}-${manualFlowId}`
      },
      opts: {
        ...template.parentJob.opts,
        delay: 0,  // Phase 3: No delay for manual trigger
        jobId: manualFlowId
      }
    };
    
    // Generate child jobs
    const children = template.children.map((childTemplate, index) => ({
      name: childTemplate.name,
      queueName: childTemplate.queueName,
      data: {
        ...childTemplate.data,
        flowId: manualFlowId,
        parentFlowId: manualFlowId,
        childIndex: index,
        templateId,
        triggeredBy: 'manual',
        idempotencyKey: `${manualFlowId}-${childTemplate.name}-${Date.now()}`
      },
      opts: {
        ...childTemplate.opts,
        jobId: `${manualFlowId}-${childTemplate.name}`
      }
    }));
    
    console.log(`   Creating manual flow with ${children.length} children (immediate execution)`);
    
    // Add flow to Redis
    const flow = await flowManager.flowProducer.add({
      ...parentJob,
      children
    });
    
    // Store flow metadata
    await flowManager.storeFlowMetadata(manualFlowId, {
      flowName: flowName || `Manual: ${template.name}`,
      flowType: templateId,
      parentJobId: flow.job.id,
      status: 'running',  // Immediate execution
      totalJobs: children.length + 1,
      templateId,
      parameters,
      triggeredBy: 'manual',
      userId: req.user?.userId,
      children: children.map(child => ({
        name: child.name,
        queueName: child.queueName,
        jobId: child.jobId
      }))
    });
    
    // Store in activeFlows
    flowManager.activeFlows.set(manualFlowId, {
      job: flow,
      status: 'running',
      startTime: new Date(),
      templateId,
      parameters,
      metadata: {
        flowName: flowName || `Manual: ${template.name}`,
        totalJobs: children.length + 1,
        triggeredBy: 'manual'
      }
    });
    
    // Emit flow-triggered event
    flowManager.emitFlowEvent(manualFlowId, 'flow-triggered', {
      flowId: manualFlowId,
      templateId,
      triggeredBy: 'manual',
      userId: req.user?.userId,
      timestamp: new Date().toISOString()
    });
    
    console.log(`✅ [PHASE 3] Manual flow triggered from template: ${manualFlowId}`);
    
    // Audit log
    await auditLogger.log({
      action: 'flow_manual_trigger_template',
      userId: req.user?.userId,
      resourceType: 'flow',
      resourceId: manualFlowId,
      details: {
        templateId,
        parameters
      },
      status: 'success',
      ipAddress: req.ip,
      userAgent: req.get('user-agent')
    });
    
    res.json({
      success: true,
      data: {
        flowId: manualFlowId,
        templateId,
        status: 'running',
        totalJobs: children.length + 1,
        message: 'Flow triggered successfully for immediate execution',
        triggeredBy: 'manual',
        timestamp: new Date().toISOString()
      }
    });
    
  } catch (error) {
    console.error(`❌ [PHASE 3] Error manually triggering flow from template:`, error);
    
    // Audit log for failure
    await auditLogger.log({
      action: 'flow_manual_trigger_template',
      userId: req.user?.userId,
      resourceType: 'flow',
      resourceId: req.params.templateId,
      details: {
        error: error.message
      },
      status: 'failure',
      ipAddress: req.ip,
      userAgent: req.get('user-agent')
    });
    
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /api/dashboard/flows/:flowId/tree
 * Get detailed flow tree structure for Tree View
 */
router.get('/api/dashboard/flows/:flowId/tree', userAuth, authorizeRole(['admin', 'operator', 'viewer', 'user']), async (req, res) => {
  try {
    const { flowId } = req.params;
    const { depth = 3, maxChildren = 100 } = req.query;
    
    console.log(`🌳 Getting flow tree for: ${flowId}`);
    
    const treeData = await flowManager.getFlowTree(flowId, {
      depth: parseInt(depth),
      maxChildren: parseInt(maxChildren)
    });
    
    if (!treeData) {
      return res.status(404).json({
        success: false,
        message: 'Flow not found',
        error: 'FLOW_NOT_FOUND'
      });
    }
    
    res.json({
      success: true,
      data: treeData,
      timestamp: new Date().toISOString()
    });
    
  } catch (error) {
    console.error('❌ Error getting flow tree:', error);
    res.status(500).json({
      success: false,
      message: 'Error getting flow tree',
      error: error.message
    });
  }
});

/**
 * GET /api/dashboard/flows/tree/:flowId
 * Get detailed flow tree structure
 */
router.get('/api/dashboard/flows/tree/:flowId', async (req, res) => {
  try {
    const { flowId } = req.params;
    const { depth = 3, maxChildren = 100 } = req.query;
    
    const treeData = await flowManager.getFlowTree(flowId, {
      depth: parseInt(depth),
      maxChildren: parseInt(maxChildren)
    });
    
    res.json({
      success: true,
      data: treeData
    });
  } catch (error) {
    console.error('Error getting flow tree:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /api/dashboard/flows/dependencies/:flowId
 * Get dependency status for large-scale flows
 */
router.get('/api/dashboard/flows/dependencies/:flowId', async (req, res) => {
  try {
    const { flowId } = req.params;
    
    const dependencies = await flowManager.getFlowDependencies(flowId);
    
    res.json({
      success: true,
      data: dependencies
    });
  } catch (error) {
    console.error('Error getting flow dependencies:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});



/**
 * GET /api/dashboard/flow-history
 * Get flow execution history (last 3 days)
 * Phase 2.3: Flow Execution History
 * 
 * Enhanced to query Redis for actual completed/failed job counts per flow
 * to ensure accuracy even if database tracking wasn't working when jobs completed
 */
router.get('/api/dashboard/flow-history', async (req, res) => {
  try {
    const pool = require('../config/dbConfig');
    const {
      dataIngestionQueue,
      calculationQueue,
      emailQueue,
      dataValidationQueue,
      healthCheckQueue,
      tradeQueue
    } = require('../jobs/queues');
    
    console.log('📊 Fetching flow execution history (last 3 days)...');
    
    // Phase 1: Single row per flow (UPSERT pattern)
    // Phase 2b: Use tracked total_jobs_completed (updated in real-time by event listeners)
    // Show flows that have executed in the last 3 days OR are currently running
    const query = `
      SELECT 
        id,
        flow_name,
        flow_id,
        flow_start_time,
        flow_end_time,
        last_job_run_time,
        execution_duration_ms,
        providers_completed,
        providers_failed,
        providers_total,
        total_jobs_created,
        total_jobs_completed,
        total_jobs_failed,
        execution_status,
        created_by
      FROM flow_execution_history
      WHERE flow_start_time >= NOW() - INTERVAL '3 days'
         OR flow_end_time IS NULL
      ORDER BY 
        CASE WHEN flow_end_time IS NULL THEN 0 ELSE 1 END,
        flow_start_time DESC
    `;
    
    const result = await pool.query(query);
    
    // Query Redis for actual completed/failed job counts per flow
    // This ensures accuracy even if database tracking wasn't working
    const flowIds = result.rows.map(row => row.flow_id).filter(Boolean);
    
    if (flowIds.length === 0) {
      // No flows found, return empty result
      return res.json({
        success: true,
        data: {
          executions: [],
          total: 0
        },
        timestamp: new Date().toISOString()
      });
    }
    
    const queues = [
      dataIngestionQueue,
      calculationQueue,
      emailQueue,
      dataValidationQueue,
      healthCheckQueue,
      tradeQueue
    ];
    
    // Build a map of flowId -> { completed, failed } from Redis
    const redisFlowCounts = new Map();
    
    // Initialize map with all flowIds
    flowIds.forEach(flowId => {
      redisFlowCounts.set(flowId, { completed: 0, failed: 0 });
    });
    
    try {
      for (const queue of queues) {
        try {
          // Get completed and failed jobs from this queue
          // Note: We fetch all jobs and filter by flowId since BullMQ doesn't support filtering by job data
          // This is acceptable since we're only looking at recent flows (last 3 days)
          const completedJobs = await queue.getJobs(['completed'], 0, -1);
          const failedJobs = await queue.getJobs(['failed'], 0, -1);
          
          // Count jobs per flowId (only for flows we're interested in)
          for (const job of completedJobs) {
            const flowId = job?.data?.flowId;
            if (flowId && redisFlowCounts.has(flowId)) {
              const counts = redisFlowCounts.get(flowId);
              counts.completed++;
            }
          }
          
          for (const job of failedJobs) {
            const flowId = job?.data?.flowId;
            if (flowId && redisFlowCounts.has(flowId)) {
              const counts = redisFlowCounts.get(flowId);
              counts.failed++;
            }
          }
        } catch (queueError) {
          console.warn(`⚠️  Error querying queue ${queue.name} for flow counts:`, queueError.message);
        }
      }
    } catch (redisError) {
      console.warn('⚠️  Error querying Redis for flow counts, using database values only:', redisError.message);
    }
    
    // Merge Redis counts with database values
    // Use Redis counts as source of truth (matches Bull Board), fallback to database if Redis unavailable
    const enrichedExecutions = result.rows.map(exec => {
      const flowId = exec.flow_id;
      const redisCounts = redisFlowCounts.get(flowId);
      
      let totalJobsCompleted = exec.total_jobs_completed || 0;
      let totalJobsFailed = exec.total_jobs_failed || 0;
      
      if (redisCounts) {
        // Use Redis counts (source of truth), but don't go below database value
        // This handles cases where database tracking is partially working
        totalJobsCompleted = Math.max(redisCounts.completed, totalJobsCompleted);
        totalJobsFailed = Math.max(redisCounts.failed, totalJobsFailed);
      } else if (totalJobsCompleted === 0 && exec.total_jobs_created > 0) {
        // Fallback: if database shows 0 completed but jobs were created, use calculated value
        totalJobsCompleted = Math.max(0, exec.total_jobs_created - totalJobsFailed);
      }
      
      return {
        ...exec,
        total_jobs_completed: totalJobsCompleted,
        total_jobs_failed: totalJobsFailed
      };
    });
    
    console.log(`✅ Retrieved ${enrichedExecutions.length} flow execution records`);
    if (redisFlowCounts.size > 0) {
      console.log(`📊 Enhanced ${redisFlowCounts.size} flows with Redis job counts`);
    }
    
    res.json({
      success: true,
      data: {
        executions: enrichedExecutions,
        total: enrichedExecutions.length
      },
      timestamp: new Date().toISOString()
    });
    
  } catch (error) {
    console.error('❌ Error fetching flow history:', error);
    res.status(500).json({ 
      success: false, 
      error: error.message,
      timestamp: new Date().toISOString()
    });
  }
});

/**
 * GET /api/dashboard/errors
 * Get error statistics
 */
router.get('/api/dashboard/errors', async (req, res) => {
  try {
    const errorStats = errorHandler.getErrorStatistics();
    const errorStatus = errorHandler.getStatus();
    
    res.json({
      success: true,
      data: {
        errorStats,
        errorStatus
      }
    });
  } catch (error) {
    console.error('Error getting error statistics:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /api/dashboard/clear-errors
 * Clear error statistics
 */
router.post('/api/dashboard/clear-errors', async (req, res) => {
  try {
    errorHandler.clearErrorCounts();
    res.json({
      success: true,
      message: 'Error statistics cleared successfully'
    });
  } catch (error) {
    console.error('Error clearing error statistics:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /api/dashboard/clear-queue
 * Clear all jobs from a specific queue
 */
router.post('/api/dashboard/clear-queue', async (req, res) => {
  try {
    const { queueName } = req.body;
    
    if (!queueName) {
      return res.status(400).json({
        success: false,
        error: 'Queue name is required'
      });
    }

    // Get the queue instance based on the queue name
    const { dataIngestionQueue, calculationQueue, emailQueue, healthCheckQueue, tradeQueue } = require('../jobs/queues');
    
    let queue;
    switch (queueName) {
      case 'data-ingestion-queue':
        queue = dataIngestionQueue;
        break;
      case 'calculation-queue':
        queue = calculationQueue;
        break;
      case 'email-queue':
        queue = emailQueue;
        break;
      case 'health-check-queue':
        queue = healthCheckQueue;
        break;
      case 'trade-queue':
        queue = tradeQueue;
        break;
      default:
        return res.status(400).json({
          success: false,
          error: `Unknown queue: ${queueName}`
        });
    }

    // Clear all jobs from the queue
    await queue.obliterate({ force: true });
    
    console.log(`✅ Queue ${queueName} cleared successfully`);
    
    res.json({
      success: true,
      message: `Queue ${queueName} cleared successfully`
    });
  } catch (error) {
    console.error('Error clearing queue:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /api/dashboard/toggle-job-status
 * Enable or disable a scheduled job
 */
router.post('/api/dashboard/toggle-job-status', async (req, res) => {
  try {
    const { jobId, enabled } = req.body;
    
    if (!jobId || typeof enabled !== 'boolean') {
      return res.status(400).json({
        success: false,
        error: 'Job ID and enabled status are required'
      });
    }

    // Update the job status using the cron scheduler
    const result = await cronScheduler.updateJobStatus(jobId, enabled);

    if (result.success) {
      console.log(`✅ Job ${jobId} ${enabled ? 'enabled' : 'disabled'} successfully`);
      
      res.json({
        success: true,
        message: `Job ${jobId} ${enabled ? 'enabled' : 'disabled'} successfully`,
        data: {
          jobId,
          enabled
        }
      });
    } else {
      res.status(400).json({
        success: false,
        error: result.error
      });
    }
  } catch (error) {
    console.error('Error toggling job status:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /api/dashboard/scheduler-status
 * Get scheduler availability status (Phase 3)
 */
router.get('/api/dashboard/scheduler-status', (req, res) => {
  try {
    // Check cronScheduler directly (it's loaded at module level in this file)
    const isAvailable = !!cronScheduler;
    const isInitialized = isAvailable && cronScheduler.getStatus && cronScheduler.getStatus().isInitialized;
    
    const status = {
      available: isAvailable,
      initialized: isInitialized,
      recoveryAttempts: 0, // Will be enhanced if needed
      autoRecoveryEnabled: true,
      canEdit: isAvailable && isInitialized,
      totalJobs: isInitialized ? cronScheduler.getStatus().totalJobs : 0
    };
    
    res.json({
      success: true,
      data: status
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message,
      data: {
        available: false,
        initialized: false,
        canEdit: false
      }
    });
  }
});

/**
 * PUT /api/dashboard/update-scheduled-job
 * Update a scheduled job's next run time
 */
router.put('/api/dashboard/update-scheduled-job', async (req, res) => {
  try {
    const { jobId, newDateTime } = req.body;
    
    if (!jobId || !newDateTime) {
      return res.status(400).json({
        success: false,
        error: 'Job ID and new date/time are required'
      });
    }
    
    // Check if scheduler is running (Phase 3)
    if (!cronScheduler || !cronScheduler.getStatus || !cronScheduler.getStatus().isInitialized) {
      return res.status(503).json({
        success: false,
        error: 'Scheduler is not running',
        schedulerDown: true,
        message: 'The job scheduler is currently unavailable. Please try again in a few minutes or contact support if the issue persists.'
      });
    }

    // Convert the new date/time to a cron expression
    // moment-timezone already imported at top of file (Phase 4)
    
    // Parse the datetime string with EXPLICIT format as EST
    // Frontend sends: "YYYY-MM-DD HH:MM:SS" already in EST
    const newDate = moment.tz(newDateTime, 'YYYY-MM-DD HH:mm:ss', 'America/New_York');
    
    if (!newDate.isValid()) {
      return res.status(400).json({
        success: false,
        error: 'Invalid date/time format'
      });
    }

    // Extract time components directly from EST time
    // BullMQ repeat jobs with tz: 'America/New_York' expect cron expressions to use EST values
    const minute = newDate.minute();
    const hour = newDate.hour();
    const day = newDate.date();
    const month = newDate.month() + 1; // moment months are 0-based
    const dayOfWeek = newDate.day(); // 0 = Sunday, 1 = Monday, etc.

    // For now, we'll create a daily schedule at the specified time
    // This can be enhanced later to support different schedule types
    const cronExpression = `${minute} ${hour} * * *`;
    
    console.log('═══════════════════════════════════════');
    console.log('Backend API - Update Scheduled Job');
    console.log('Received datetime string (EST):', newDateTime);
    console.log('Parsed with moment.tz as EST:', newDate.format('YYYY-MM-DD HH:mm:ss z'));
    console.log('Extracted EST hour:', hour);
    console.log('Extracted EST minute:', minute);
    console.log('Generated cron expression:', cronExpression);
    console.log('Cron meaning: Every day at ' + String(hour).padStart(2, '0') + ':' + String(minute).padStart(2, '0') + ' EST');
    console.log('BullMQ will interpret this as EST due to tz: America/New_York setting');
    console.log('═══════════════════════════════════════');

    // Update the scheduled job with the new cron expression
    const result = await cronScheduler.updateScheduledJob(jobId, {
      cronExpression: cronExpression  // Base scheduler uses cronExpression
    });
    
    console.log('Update result:', result.success ? 'SUCCESS' : 'FAILED');
    if (!result.success) {
      console.log('Update error:', result.error);
    }

    if (result.success) {
      console.log(`✅ Updated scheduled job ${jobId} to run at ${newDate.format('YYYY-MM-DD HH:mm:ss [EST]')}`);
      
      res.json({
        success: true,
        message: `Job ${jobId} updated successfully`,
        data: {
          jobId,
          newNextRun: newDate.format('YYYY-MM-DD HH:mm:ss [EST]'),
          cronExpression
        }
      });
    } else {
      res.status(400).json({
        success: false,
        error: result.error
      });
    }
  } catch (error) {
    console.error('Error updating scheduled job:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /api/dashboard/status
 * Get dashboard status
 */
router.get('/api/dashboard/status', async (req, res) => {
  try {
    const status = dashboardManager.getStatus();
    res.json({
      success: true,
      data: status
    });
  } catch (error) {
    console.error('Error getting dashboard status:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /jobs-monitor
 * Render the jobs monitor page
 */
router.get('/jobs-monitor', async (req, res) => {
  try {
    // Get initial data for the page
    const [overview, scheduledJobs, flows, errors] = await Promise.all([
      dashboardManager.getSystemOverview().catch(() => null),
      cronScheduler.listScheduledJobs().catch(() => []),
      flowManager.listActiveFlows().catch(() => []),
      errorHandler.getErrorStatistics().catch(() => ({ totalErrors: 0, errorsByQueue: {}, errorsByJob: {} }))
    ]);

    res.render('pages/jobs-monitor', {
      title: 'Jobs Monitor',
      overview,
      scheduledJobs,
      flows,
      errors,
      dashboardPath: '/admin/queues'
    });
  } catch (error) {
    console.error('Error rendering jobs monitor page:', error);
    res.render('pages/jobs-monitor', {
      title: 'Jobs Monitor',
      error: error.message,
      dashboardPath: '/admin/queues'
    });
  }
});

/**
 * POST /api/jobs/reset-everything
 * Clear all Redis queues and remove all jobs by invoking the reset-all-redis-queues script.
 *
 * This endpoint is intended to be triggered from the Jobs Monitor UI "Reset Everything" button.
 */
router.post('/api/jobs/reset-everything', userAuth, authorizeRole(['admin', 'operator']), async (req, res) => {
  const { spawn } = require('child_process');
  const path = require('path');

  try {
    const scriptPath = path.join(__dirname, '..', 'reset', 'reset-all-redis-queues.js');
    const workingDir = path.join(__dirname, '..');

    // Verify script exists
    const fs = require('fs');
    if (!fs.existsSync(scriptPath)) {
      return res.status(500).json({
        success: false,
        error: `Script not found: ${scriptPath}`
      });
    }

    let stdout = '';
    let stderr = '';

    const child = spawn('node', [scriptPath], {
      cwd: workingDir,
      env: process.env, // Pass through all environment variables
      stdio: ['ignore', 'pipe', 'pipe']
    });

    // Capture stdout
    child.stdout.on('data', (data) => {
      stdout += data.toString();
      console.log(`[reset-script stdout] ${data.toString().trim()}`);
    });

    // Capture stderr
    child.stderr.on('data', (data) => {
      stderr += data.toString();
      console.error(`[reset-script stderr] ${data.toString().trim()}`);
    });

    // Handle spawn errors (e.g., node not found)
    child.on('error', (error) => {
      console.error('❌ Failed to start reset-all-redis-queues script:', error);
      return res.status(500).json({
        success: false,
        error: `Failed to start script: ${error.message}`,
        details: {
          scriptPath,
          workingDir,
          nodePath: process.execPath
        }
      });
    });

    // Wait for script to complete
    child.on('close', (code) => {
      if (code === 0) {
        // Success
        res.json({
          success: true,
          message: 'Reset-all-redis-queues script completed successfully',
          output: stdout.substring(0, 1000) // Limit output size
        });
      } else {
        // Script exited with error
        console.error(`❌ reset-all-redis-queues script exited with code ${code}`);
        console.error('stderr:', stderr);
        res.status(500).json({
          success: false,
          error: `Script exited with code ${code}`,
          stderr: stderr.substring(0, 2000), // Limit error output size
          stdout: stdout.substring(0, 1000)
        });
      }
    });

  } catch (error) {
    console.error('Error starting reset-all-redis-queues script:', error);
    res.status(500).json({
      success: false,
      error: error.message,
      stack: process.env.NODE_ENV === 'development' ? error.stack : undefined
    });
  }
});

// Initialize dashboard middleware after dashboard is ready
async function initializeDashboardMiddleware() {
  try {
    await dashboardManager.initialize();
    dashboardMiddleware = dashboardManager.getMiddleware();
    router.use('/admin/queues', userAuth, authorizeRole(['admin', 'operator', 'viewer', 'user']), dashboardMiddleware);
    console.log('✅ Dashboard middleware initialized');
  } catch (error) {
    console.error('❌ Failed to initialize dashboard middleware:', error);
  }
}

// Initialize immediately
initializeDashboardMiddleware();

/**
 * GET /api/dashboard/flows/analytics
 * Get comprehensive flow analytics
 */
router.get('/api/dashboard/flows/analytics', async (req, res) => {
  try {
    const timeRange = req.query.timeRange || '24h';
    const forceRefresh = req.query.forceRefresh === 'true';
    
    const analytics = await flowAnalytics.getCachedAnalytics(timeRange, forceRefresh);
    
    res.json({
      success: true,
      data: analytics
    });
  } catch (error) {
    console.error('Error getting flow analytics:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * Phase 10.4: GET /api/dashboard/signal-gen/metrics
 * Get signal quality metrics for all deployments
 */
router.get('/api/dashboard/signal-gen/metrics', userAuth, async (req, res) => {
  try {
    const pool = require('../config/dbConfig');
    const { timeWindow = '24h' } = req.query;
    
    // Get latest metrics for all active deployments
    const metricsResult = await pool.query(
      `SELECT 
        sqm.*,
        sd.symbol,
        sd.timeframe,
        sd.strategy_id
      FROM signal_quality_metrics sqm
      INNER JOIN strategy_deployments sd ON sqm.deployment_id = sd.id
      WHERE sqm.time_window = $1
        AND sqm.calculated_at = (
          SELECT MAX(calculated_at) 
          FROM signal_quality_metrics 
          WHERE deployment_id = sqm.deployment_id 
            AND time_window = $1
        )
        AND sd.active = true
      ORDER BY sqm.calculated_at DESC, sqm.deployment_id ASC`,
      [timeWindow]
    );

    // Parse anomaly flags JSONB
    const metrics = metricsResult.rows.map(row => ({
      deploymentId: row.deployment_id,
      symbol: row.symbol,
      timeframe: row.timeframe,
      strategyId: row.strategy_id,
      timeWindow: row.time_window,
      signalsGenerated: row.signals_generated,
      signalsFilled: row.signals_filled,
      fillRate: parseFloat(row.fill_rate) || 0,
      avgConfidence: row.avg_confidence ? parseFloat(row.avg_confidence) : null,
      winRate: row.win_rate ? parseFloat(row.win_rate) : null,
      anomalies: row.anomaly_flags || {},
      calculatedAt: row.calculated_at
    }));

    // Calculate summary statistics
    const summary = {
      totalDeployments: metrics.length,
      deploymentsWithAnomalies: metrics.filter(m => m.anomalies?.hasAnomalies).length,
      totalSignalsGenerated: metrics.reduce((sum, m) => sum + m.signalsGenerated, 0),
      totalSignalsFilled: metrics.reduce((sum, m) => sum + m.signalsFilled, 0),
      avgFillRate: metrics.length > 0
        ? metrics.reduce((sum, m) => sum + m.fillRate, 0) / metrics.length
        : 0,
      avgConfidence: metrics.filter(m => m.avgConfidence !== null).length > 0
        ? metrics
            .filter(m => m.avgConfidence !== null)
            .reduce((sum, m) => sum + m.avgConfidence, 0) /
          metrics.filter(m => m.avgConfidence !== null).length
        : null
    };

    res.json({
      success: true,
      data: {
        metrics,
        summary,
        timeWindow
      }
    });
  } catch (error) {
    console.error('Error getting signal gen metrics:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /api/dashboard/flows/analytics/health/:flowId
 * Get flow health score
 */
router.get('/api/dashboard/flows/analytics/health/:flowId', async (req, res) => {
  try {
    const { flowId } = req.params;
    
    const healthScore = await flowAnalytics.getFlowHealthScore(flowId);
    
    res.json({
      success: true,
      data: healthScore
    });
  } catch (error) {
    console.error('Error getting flow health score:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /api/dashboard/flows/analytics/performance
 * Get flow performance comparison
 */
router.get('/api/dashboard/flows/analytics/performance', async (req, res) => {
  try {
    const flowIds = req.query.flowIds ? req.query.flowIds.split(',') : [];
    
    const performance = await flowAnalytics.getFlowPerformanceComparison(flowIds);
    
    res.json({
      success: true,
      data: performance
    });
  } catch (error) {
    console.error('Error getting flow performance comparison:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /api/dashboard/flows/analytics/recommendations
 * Get system-wide flow recommendations
 */
router.get('/api/dashboard/flows/analytics/recommendations', async (req, res) => {
  try {
    const recommendations = await flowAnalytics.getFlowRecommendations();
    
    res.json({
      success: true,
      data: recommendations
    });
  } catch (error) {
    console.error('Error getting flow recommendations:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /api/dashboard/flows/analytics/cache/clear
 * Clear analytics cache
 */
router.post('/api/dashboard/flows/analytics/cache/clear', async (req, res) => {
  try {
    flowAnalytics.clearCache();
    
    res.json({
      success: true,
      message: 'Analytics cache cleared successfully'
    });
  } catch (error) {
    console.error('Error clearing analytics cache:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// Phase 2: Schedule Management API Endpoints

/**
 * GET /api/dashboard/flows/schedule
 * Retrieve all flow schedules with Next Run Time information
 */
router.get('/api/dashboard/flows/schedule', userAuth, async (req, res) => {
  try {
    console.log('📅 Fetching flow schedules...');
    
    const pool = require('../config/dbConfig');
    const query = `
      SELECT 
        flow_id, flow_name, flow_type, status,
        next_run_time, cron_pattern, schedule_time, timezone,
        total_jobs, completed_jobs, failed_jobs,
        created_at, updated_at
      FROM flow_metadata 
      WHERE status IN ('active', 'scheduled', 'waiting')
      ORDER BY next_run_time ASC, flow_name ASC
    `;
    
    const result = await pool.query(query);
    
    const flowsWithSchedule = result.rows.map(row => {
      // Calculate next run time if not stored
      let nextRunTime = row.next_run_time;
      if (!nextRunTime && row.schedule_time) {
        const today = new Date();
        const [hours, minutes] = row.schedule_time.split(':').map(Number);
        nextRunTime = new Date(today.getFullYear(), today.getMonth(), today.getDate(), hours, minutes, 0);
        
        // If time has passed today, set for tomorrow
        if (nextRunTime < today) {
          nextRunTime.setDate(nextRunTime.getDate() + 1);
        }
      }
      
      return {
        flowId: row.flow_id,
        flowName: row.flow_name,
        flowType: row.flow_type,
        status: row.status,
        nextRunTime: nextRunTime,
        cronPattern: row.cron_pattern,
        scheduleTime: row.schedule_time,
        timezone: row.timezone || 'America/New_York',
        totalJobs: row.total_jobs || 0,
        completedJobs: row.completed_jobs || 0,
        failedJobs: row.failed_jobs || 0,
        createdAt: row.created_at,
        updatedAt: row.updated_at
      };
    });
    
    res.json({ 
      success: true, 
      data: { 
        flows: flowsWithSchedule,
        totalFlows: flowsWithSchedule.length,
        scheduledFlows: flowsWithSchedule.filter(f => f.nextRunTime).length
      } 
    });
    
  } catch (error) {
    console.error('❌ Error fetching flow schedules:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * PUT /api/dashboard/flows/:flowId/schedule
 * Update flow schedule and Next Run Time
 */
router.put('/api/dashboard/flows/:flowId/schedule', userAuth, authorizeRole(['admin', 'operator']), async (req, res) => {
  try {
    const { flowId } = req.params;
    const { scheduleTime, cronPattern, timezone = 'America/New_York' } = req.body;
    
    console.log(`📅 Updating schedule for flow ${flowId}:`, { scheduleTime, cronPattern, timezone });
    
    if (!scheduleTime && !cronPattern) {
      return res.status(400).json({ 
        success: false, 
        error: 'Either scheduleTime or cronPattern is required' 
      });
    }
    
    const pool = require('../config/dbConfig');
    const { flowManager } = require('../jobs/flows');
    const { flowSchedulerQueue } = require('../jobs/queues');
    const moment = require('moment-timezone');
    
    // Phase 2.1: Get current flow metadata to check if it's a recurring flow
    const currentFlowQuery = `
      SELECT execution_interval, interval_cron, schedule_time, timezone as current_timezone
      FROM flow_metadata
      WHERE flow_id = $1
    `;
    const currentFlowResult = await pool.query(currentFlowQuery, [flowId]);
    
    if (currentFlowResult.rows.length === 0) {
      return res.status(404).json({ 
        success: false, 
        error: 'Flow not found' 
      });
    }
    
    const currentFlow = currentFlowResult.rows[0];
    const isRecurringFlow = !!currentFlow.execution_interval;
    
    // Calculate next run time and determine cron pattern
    let nextRunTime = null;
    let finalCronPattern = cronPattern;
    let finalScheduleTime = scheduleTime;
    
    // If only scheduleTime provided, generate cron from execution_interval (if exists)
    if (scheduleTime && !cronPattern && isRecurringFlow && currentFlow.execution_interval) {
      // Use FlowManager's intervalToCron method to generate correct cron
      finalCronPattern = flowManager.intervalToCron(currentFlow.execution_interval, scheduleTime);
      finalScheduleTime = scheduleTime;
      console.log(`📅 Generated cron pattern: ${finalCronPattern} from interval: ${currentFlow.execution_interval}`);
    } else if (scheduleTime && !cronPattern) {
      // Non-recurring flow with scheduleTime - generate daily cron
      const [hours, minutes] = scheduleTime.split(':').map(Number);
      finalCronPattern = `${minutes} ${hours} * * *`;
      finalScheduleTime = scheduleTime;
    }
    
    if (scheduleTime) {
      const [hours, minutes] = scheduleTime.split(':').map(Number);
      
      if (isNaN(hours) || isNaN(minutes) || hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
        return res.status(400).json({ 
          success: false, 
          error: 'Invalid scheduleTime format. Use HH:MM (24-hour format)' 
        });
      }
      
      // Use moment-timezone for accurate timezone-aware calculation
      const tzNow = moment.tz(timezone);
      const tzScheduled = moment.tz(timezone).hour(hours).minute(minutes).second(0).millisecond(0);
      
      // If time has passed today, set for tomorrow
      if (tzScheduled.isBefore(tzNow)) {
        tzScheduled.add(1, 'day');
      }
      
      nextRunTime = tzScheduled.toDate();
    } else if (cronPattern) {
      // Calculate next run from cron pattern
      const tzNow = moment.tz(timezone);
      const [cronMinutes, cronHours] = cronPattern.split(' ').slice(0, 2).map(Number);
      if (!isNaN(cronMinutes) && !isNaN(cronHours)) {
        const tzScheduled = moment.tz(timezone).hour(cronHours).minute(cronMinutes).second(0).millisecond(0);
        if (tzScheduled.isBefore(tzNow)) {
          tzScheduled.add(1, 'day');
        }
        nextRunTime = tzScheduled.toDate();
      }
    }
    
    // Phase 2.1: Update the repeatable job in BullMQ if this is a recurring flow
    if (isRecurringFlow && finalCronPattern) {
      try {
        const repeatableJobKey = `flow-repeatable-${flowId}`;
        
        // Remove existing repeatable job
        const existingJobs = await flowSchedulerQueue.getRepeatableJobs();
        const existingJob = existingJobs.find(rj => rj.key === repeatableJobKey);
        
        if (existingJob) {
          console.log(`🔄 Removing existing repeatable job for flow ${flowId}`);
          await flowSchedulerQueue.removeRepeatableByKey(repeatableJobKey);
          console.log(`   ✅ Removed old repeatable job`);
        }
        
        // Create new repeatable job with updated schedule
        console.log(`📅 Creating new repeatable job with updated schedule`);
        await flowManager.scheduleProviderBasedFlow(
          flowId, 
          finalCronPattern, 
          timezone,
          currentFlow?.execution_interval || null
        );
        console.log(`   ✅ Created new repeatable job with cron: ${finalCronPattern}`);
        
        // Update interval_cron in database to match
        const updateCronQuery = `
          UPDATE flow_metadata
          SET interval_cron = $2
          WHERE flow_id = $1
        `;
        await pool.query(updateCronQuery, [flowId, finalCronPattern]);
        
      } catch (bullmqError) {
        console.error(`⚠️  Error updating BullMQ repeatable job (continuing with DB update):`, bullmqError.message);
        // Continue with database update even if BullMQ update fails
      }
    }
    
    // Update flow metadata in database
    const updateQuery = `
      UPDATE flow_metadata 
      SET 
        next_run_time = $2,
        cron_pattern = $3,
        schedule_time = $4,
        timezone = $5,
        interval_cron = CASE WHEN $6 IS NOT NULL THEN $6 ELSE interval_cron END,
        updated_at = CURRENT_TIMESTAMP
      WHERE flow_id = $1
      RETURNING *
    `;
    
    const result = await pool.query(updateQuery, [
      flowId, 
      nextRunTime, 
      finalCronPattern, 
      finalScheduleTime, 
      timezone,
      isRecurringFlow ? finalCronPattern : null // Update interval_cron only for recurring flows
    ]);
    
    const updatedFlow = result.rows[0];
    
    console.log(`✅ Updated schedule for flow ${flowId}${isRecurringFlow ? ' (repeatable job updated)' : ''}`);
    
    res.json({ 
      success: true, 
      data: { 
        flowId: updatedFlow.flow_id,
        nextRunTime: updatedFlow.next_run_time,
        cronPattern: updatedFlow.cron_pattern || updatedFlow.interval_cron,
        scheduleTime: updatedFlow.schedule_time,
        timezone: updatedFlow.timezone,
        updatedAt: updatedFlow.updated_at,
        repeatableJobUpdated: isRecurringFlow
      } 
    });
    
  } catch (error) {
    console.error('❌ Error updating flow schedule:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * Phase 2.5 Step 2.4: PUT /api/dashboard/flows/:flowId/priority
 * Update flow priority
 */
router.put('/api/dashboard/flows/:flowId/priority', userAuth, authorizeRole(['admin', 'operator']), async (req, res) => {
  try {
    const { flowId } = req.params;
    const { priority } = req.body;
    
    // Validate priority value
    if (priority === undefined || priority === null) {
      return res.status(400).json({
        success: false,
        error: 'Priority is required'
      });
    }
    
    const priorityNum = parseInt(priority, 10);
    if (isNaN(priorityNum) || priorityNum < 1 || priorityNum > 9) {
      return res.status(400).json({
        success: false,
        error: 'Priority must be an integer between 1 and 9'
      });
    }
    
    const pool = require('../config/dbConfig');
    
    // Update flow priority in database
    const updateQuery = `
      UPDATE flow_metadata 
      SET 
        priority = $2,
        updated_at = CURRENT_TIMESTAMP
      WHERE flow_id = $1
      RETURNING flow_id, flow_name, priority, updated_at
    `;
    
    const result = await pool.query(updateQuery, [flowId, priorityNum]);
    
    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Flow not found'
      });
    }
    
    const updatedFlow = result.rows[0];
    
    console.log(`✅ Updated priority for flow ${flowId} to ${priorityNum}`);
    
    res.json({
      success: true,
      data: {
        flowId: updatedFlow.flow_id,
        flowName: updatedFlow.flow_name,
        priority: updatedFlow.priority,
        updatedAt: updatedFlow.updated_at
      }
    });
    
  } catch (error) {
    console.error('❌ Error updating flow priority:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /api/dashboard/flows/next-runs
 * Get upcoming executions for the next 24 hours
 */
router.get('/api/dashboard/flows/next-runs', userAuth, async (req, res) => {
  try {
    console.log('📅 Fetching upcoming flow executions...');
    
    const pool = require('../config/dbConfig');
    const now = new Date();
    const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    
    const query = `
      SELECT 
        flow_id, flow_name, next_run_time, schedule_time, timezone
      FROM flow_metadata 
      WHERE next_run_time BETWEEN $1 AND $2
        AND status IN ('active', 'scheduled', 'waiting')
      ORDER BY next_run_time ASC
    `;
    
    const result = await pool.query(query, [now, tomorrow]);
    
    const upcomingFlows = result.rows.map(row => ({
      flowId: row.flow_id,
      flowName: row.flow_name,
      nextRunTime: row.next_run_time,
      scheduleTime: row.schedule_time,
      timezone: row.timezone || 'America/New_York'
    }));
    
    res.json({ 
      success: true, 
      data: { 
        upcomingFlows,
        totalUpcoming: upcomingFlows.length,
        timeRange: {
          from: now.toISOString(),
          to: tomorrow.toISOString()
        }
      } 
    });
    
  } catch (error) {
    console.error('❌ Error fetching upcoming runs:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * Phase 5: GET /api/dashboard/flows/:flowId/jobs
 * Get individual jobs for a flow
 */
router.get('/api/dashboard/flows/:flowId/jobs', userAuth, authorizeRole(['admin', 'operator', 'viewer', 'user']), async (req, res) => {
  try {
    const { flowId } = req.params;
    
    console.log(`🔍 Getting individual jobs for flow: ${flowId}`);
    
    // Get individual jobs from FlowManager
    // Phase 3: Now returns object with accuracy data
    const jobData = await flowManager.loadFlowJobs(flowId);
    const jobs = jobData.jobs || [];
    
    if (!jobs || jobs.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'No jobs found for this flow',
        jobCount: {
          actual: jobData.actualCount || 0,
          expected: jobData.expectedCount || 0,
          discrepancy: jobData.discrepancy || 0
        },
        timestamp: new Date().toISOString()
      });
    }
    
    // Audit log the flow access
    if (typeof flowAnalytics?.logFlowAccess === 'function') {
      await flowAnalytics.logFlowAccess(flowId, req.user.userId, 'jobs');
    }
    
    // Filter actual jobs (exclude notFound placeholders)
    const actualJobs = jobs.filter(j => !j.notFound);
    
    res.json({
      success: true,
      data: {
        flowId,
        jobs,
        // Phase 3: Job count accuracy data
        actualJobCount: jobData.actualCount,
        expectedJobCount: jobData.expectedCount,
        jobCountDiscrepancy: jobData.discrepancy,
        missingJobs: jobData.missingJobs || [],
        // Legacy support
        totalJobs: jobData.actualCount,
        completedJobs: actualJobs.filter(job => job.status === 'completed').length,
        failedJobs: actualJobs.filter(job => job.status === 'failed').length,
        runningJobs: actualJobs.filter(job => job.status === 'active' || job.status === 'waiting').length
      },
      message: 'Flow jobs retrieved successfully',
      timestamp: new Date().toISOString()
    });
    
  } catch (error) {
    console.error(`❌ Error getting flow jobs for ${req.params.flowId}:`, error);
    res.status(500).json({
      success: false,
      error: error.message,
      timestamp: new Date().toISOString()
    });
  }
});

/**
 * GET /api/dashboard/flows/:flowId
 * Get detailed flow information
 * NOTE: This must be last to avoid conflicts with specific routes like /active, /templates, etc.
 */
router.get('/api/dashboard/flows/:flowId', userAuth, authorizeRole(['admin', 'operator', 'viewer', 'user']), async (req, res) => {
  try {
    const { flowId } = req.params;
    
    console.log(`🔍 Getting flow details for: ${flowId}`);
    
    // Get flow details from FlowManager (Phase 3 enhanced method)
    const flowDetails = await flowManager.getFlowDetails(flowId);
    
    if (!flowDetails) {
      return res.status(404).json({
        success: false,
        message: 'Flow not found'
      });
    }
    
    // Audit log
    auditLogger.info('Flow details retrieved', {
      flowId,
      requestedBy: req.user?.userId || 'unknown',
      timestamp: new Date().toISOString()
    });
    
    res.json({
      success: true,
      data: flowDetails,
      message: 'Flow details retrieved successfully'
    });
    
  } catch (error) {
    console.error('Error getting flow details:', error);
    
    auditLogger.error('Failed to get flow details', {
      flowId: req.params.flowId,
      error: error.message,
      requestedBy: req.user?.userId || 'unknown',
      timestamp: new Date().toISOString()
    });
    
    res.status(500).json({
      success: false,
      message: 'Failed to retrieve flow details',
      error: error.message
    });
  }
});

/**
 * Phase 4.1: GET /api/dashboard/monitoring/provider-errors
 * Check for "Provider not found" errors in logs
 */
router.get('/api/dashboard/monitoring/provider-errors', userAuth, async (req, res) => {
  try {
    const { exec } = require('child_process');
    
    const checkErrors = () => {
      return new Promise((resolve, reject) => {
        exec('pm2 logs midas-app --lines 2000 --nostream | grep -c "Provider not found"', 
          (error, stdout, stderr) => {
            if (error && !stdout) {
              resolve({ count: 0, message: 'No errors found in recent logs' });
              return;
            }
            const count = parseInt(stdout.trim()) || 0;
            resolve({ 
              count, 
              message: count === 0 ? 'No "Provider not found" errors detected' : `Found ${count} error(s)` 
            });
          }
        );
      });
    };

    const result = await checkErrors();
    
    const status = result.count === 0 ? 'healthy' : 'warning';
    
    res.json({
      success: true,
      status,
      errorsFound: result.count,
      message: result.message,
      timestamp: new Date().toISOString(),
      recommendation: result.count === 0 
        ? 'Phase 3.1 fix is working correctly' 
        : 'Investigate failing providers in /jobs/providers directory'
    });
  } catch (error) {
    console.error('Error checking provider errors:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});


/**
 * Phase 5.2: Execution Service Reconciliation Endpoints
 * API endpoints for order reconciliation management
 */

/**
 * POST /api/dashboard/execution/reconciliation/run
 * Manually trigger order reconciliation
 */
router.post('/api/dashboard/execution/reconciliation/run',
  userAuth,
  authorizeRole(['admin', 'operator']),
  async (req, res) => {
    try {
      const { reconcileAllOpenOrders = true, batchSize, maxDiscrepancyAgeSeconds } = req.body;
      
      auditLogger.info('Manual reconciliation triggered', {
        userId: req.user?.userId,
        ipAddress: req.ip,
        options: { reconcileAllOpenOrders, batchSize, maxDiscrepancyAgeSeconds }
      });
      
      const { runReconciliation } = require('../midas-execution/jobs/reconciliationJob');
      
      const result = await runReconciliation({
        reconcileAllOpenOrders,
        batchSize,
        maxDiscrepancyAgeSeconds
      });
      
      res.json({
        success: result.success,
        reconciled: result.reconciled,
        stats: result.stats,
        discrepanciesCount: result.discrepanciesCount,
        duration: result.duration,
        message: result.success 
          ? 'Reconciliation completed successfully' 
          : `Reconciliation failed: ${result.error || result.reason}`
      });
    } catch (error) {
      auditLogger.error('Error triggering manual reconciliation', {
        userId: req.user?.userId,
        error: error.message,
        stack: error.stack
      });
      
      res.status(500).json({
        success: false,
        error: error.message
      });
    }
  }
);

/**
 * GET /api/dashboard/execution/reconciliation/status
 * Get reconciliation job status
 */
router.get('/api/dashboard/execution/reconciliation/status',
  userAuth,
  authorizeRole(['admin', 'operator', 'viewer']),
  async (req, res) => {
    try {
      const { getJobStatus } = require('../midas-execution/jobs/reconciliationJob');
      
      const status = await getJobStatus();
      
      res.json({
        success: true,
        status: {
          isRunning: status.isRunning,
          lastRunTime: status.lastRunTime,
          consecutiveFailures: status.consecutiveFailures,
          maxFailures: status.maxFailures,
          enabled: status.enabled,
          lastResult: status.lastResult
        }
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error.message
      });
    }
  }
);

/**
 * GET /api/dashboard/execution/reconciliation/results
 * Get last reconciliation result
 */
router.get('/api/dashboard/execution/reconciliation/results',
  userAuth,
  authorizeRole(['admin', 'operator', 'viewer']),
  async (req, res) => {
    try {
      const { getLastReconciliationResult, getActiveDiscrepancies } = require('../midas-execution/execution/orderReconciler');
      
      const lastResult = await getLastReconciliationResult();
      const activeDiscrepancies = await getActiveDiscrepancies();
      
      res.json({
        success: true,
        lastResult,
        activeDiscrepancies: {
          count: activeDiscrepancies.length,
          discrepancies: activeDiscrepancies
        }
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error.message
      });
    }
  }
);

/**
 * POST /api/dashboard/execution/reconciliation/reset-failures
 * Reset reconciliation failure count
 */
router.post('/api/dashboard/execution/reconciliation/reset-failures',
  userAuth,
  authorizeRole(['admin']),
  async (req, res) => {
    try {
      auditLogger.info('Reconciliation failure count reset requested', {
        userId: req.user?.userId,
        ipAddress: req.ip
      });
      
      const { resetFailureCount } = require('../midas-execution/jobs/reconciliationJob');
      
      const success = await resetFailureCount();
      
      res.json({
        success,
        message: success 
          ? 'Failure count reset successfully' 
          : 'Failed to reset failure count'
      });
    } catch (error) {
      auditLogger.error('Error resetting reconciliation failure count', {
        userId: req.user?.userId,
        error: error.message
      });
      
      res.status(500).json({
        success: false,
        error: error.message
      });
    }
  }
);

// Apply error handling middleware
router.use(flowErrorHandler);

module.exports = router;
