/**
 * Performance Metrics Tracker Service
 * Phase 3 Step 3.3: Performance Metrics Tracking
 * 
 * Tracks:
 * - Execution time improvements (compare current vs baseline)
 * - Throughput increases (flows/jobs per hour/day)
 * - Resource utilization trends (pool usage, memory)
 * - Bottleneck identification (slow flows, high resource usage)
 */

const pool = require('../../config/dbConfig');
const moment = require('moment-timezone');

class PerformanceMetricsTracker {
  constructor() {
    this.baselineDate = null; // Will be set when baseline is established
    this.snapshotInterval = 60 * 60 * 1000; // 1 hour
    this.lastSnapshotTime = 0;
  }

  /**
   * Collect and store a performance metrics snapshot
   * Phase 3 Step 3.3: Store periodic snapshots for trend analysis
   */
  async collectPerformanceSnapshot() {
    try {
      const now = Date.now();
      
      // Throttle: Only collect snapshot if enough time has passed
      if (now - this.lastSnapshotTime < this.snapshotInterval) {
        return null;
      }
      
      this.lastSnapshotTime = now;
      
      const snapshot = {
        timestamp: new Date().toISOString(),
        executionMetrics: await this.getExecutionTimeMetrics(),
        throughputMetrics: await this.getThroughputMetrics(),
        resourceMetrics: await this.getResourceUtilizationMetrics(),
        bottleneckMetrics: await this.getBottleneckMetrics()
      };
      
      // Store snapshot in flow_analytics table
      await this.storeSnapshot(snapshot);
      
      console.log('📊 Performance metrics snapshot collected');
      return snapshot;
      
    } catch (error) {
      console.error('❌ Error collecting performance snapshot:', error);
      return null;
    }
  }

  /**
   * Get execution time metrics for current period
   */
  async getExecutionTimeMetrics() {
    try {
      const query = `
        SELECT 
          COUNT(*) as total_executions,
          AVG(execution_duration_ms) as avg_duration_ms,
          MIN(execution_duration_ms) as min_duration_ms,
          MAX(execution_duration_ms) as max_duration_ms,
          PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY execution_duration_ms) as median_duration_ms,
          PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY execution_duration_ms) as p95_duration_ms,
          AVG(CASE 
            WHEN scheduled_time IS NOT NULL AND flow_start_time IS NOT NULL
            THEN EXTRACT(EPOCH FROM (flow_start_time - scheduled_time)) * 1000
            ELSE NULL
          END) as avg_delay_ms
        FROM flow_execution_history
        WHERE execution_status = 'completed'
          AND execution_duration_ms IS NOT NULL
          AND flow_start_time >= NOW() - INTERVAL '24 hours'
      `;
      
      const result = await pool.query(query);
      return result.rows[0] || {};
    } catch (error) {
      console.error('❌ Error getting execution time metrics:', error);
      return {};
    }
  }

  /**
   * Get throughput metrics (flows/jobs per hour/day)
   */
  async getThroughputMetrics() {
    try {
      // Flows per hour (last 24 hours)
      const flowsPerHourQuery = `
        SELECT 
          DATE_TRUNC('hour', flow_start_time) as hour,
          COUNT(*) as flows_count,
          SUM(total_jobs_created) as jobs_created,
          SUM(total_jobs_completed) as jobs_completed
        FROM flow_execution_history
        WHERE flow_start_time >= NOW() - INTERVAL '24 hours'
          AND execution_status = 'completed'
        GROUP BY DATE_TRUNC('hour', flow_start_time)
        ORDER BY hour DESC
        LIMIT 24
      `;
      
      const flowsResult = await pool.query(flowsPerHourQuery);
      
      // Calculate averages
      const totalFlows = flowsResult.rows.reduce((sum, row) => sum + parseInt(row.flows_count || 0), 0);
      const totalJobs = flowsResult.rows.reduce((sum, row) => sum + parseInt(row.jobs_created || 0), 0);
      const hours = flowsResult.rows.length || 1;
      
      // Flows per day (last 7 days)
      const flowsPerDayQuery = `
        SELECT 
          DATE_TRUNC('day', flow_start_time) as day,
          COUNT(*) as flows_count,
          SUM(total_jobs_created) as jobs_created,
          SUM(total_jobs_completed) as jobs_completed
        FROM flow_execution_history
        WHERE flow_start_time >= NOW() - INTERVAL '7 days'
          AND execution_status = 'completed'
        GROUP BY DATE_TRUNC('day', flow_start_time)
        ORDER BY day DESC
        LIMIT 7
      `;
      
      const daysResult = await pool.query(flowsPerDayQuery);
      
      const totalFlowsPerDay = daysResult.rows.reduce((sum, row) => sum + parseInt(row.flows_count || 0), 0);
      const totalJobsPerDay = daysResult.rows.reduce((sum, row) => sum + parseInt(row.jobs_created || 0), 0);
      const days = daysResult.rows.length || 1;
      
      return {
        flowsPerHour: {
          average: Math.round(totalFlows / hours),
          total: totalFlows,
          hours: hours,
          hourlyBreakdown: flowsResult.rows.map(row => ({
            hour: row.hour,
            flows: parseInt(row.flows_count || 0),
            jobs: parseInt(row.jobs_created || 0)
          }))
        },
        flowsPerDay: {
          average: Math.round(totalFlowsPerDay / days),
          total: totalFlowsPerDay,
          days: days,
          dailyBreakdown: daysResult.rows.map(row => ({
            day: row.day,
            flows: parseInt(row.flows_count || 0),
            jobs: parseInt(row.jobs_created || 0)
          }))
        },
        jobsPerHour: {
          average: Math.round(totalJobs / hours),
          total: totalJobs
        },
        jobsPerDay: {
          average: Math.round(totalJobsPerDay / days),
          total: totalJobsPerDay
        }
      };
    } catch (error) {
      console.error('❌ Error getting throughput metrics:', error);
      return {};
    }
  }

  /**
   * Get resource utilization metrics
   */
  async getResourceUtilizationMetrics() {
    try {
      // Get database pool metrics (from pool object)
      const dbPool = require('../../config/dbConfig');
      const { MAX_POOL_CONNECTIONS } = dbPool;
      const poolMetrics = {
        totalConnections: dbPool.totalCount || 0,
        idleConnections: dbPool.idleCount || 0,
        waitingConnections: dbPool.waitingCount || 0,
        maxConnections: MAX_POOL_CONNECTIONS,
        usagePercent: MAX_POOL_CONNECTIONS > 0
          ? ((dbPool.totalCount || 0) / MAX_POOL_CONNECTIONS * 100).toFixed(1)
          : '0'
      };
      
      // Get memory usage
      const memoryUsage = process.memoryUsage();
      const memoryMetrics = {
        rssMB: Math.round(memoryUsage.rss / 1024 / 1024),
        heapTotalMB: Math.round(memoryUsage.heapTotal / 1024 / 1024),
        heapUsedMB: Math.round(memoryUsage.heapUsed / 1024 / 1024),
        externalMB: Math.round(memoryUsage.external / 1024 / 1024),
        heapUsagePercent: memoryUsage.heapTotal > 0
          ? ((memoryUsage.heapUsed / memoryUsage.heapTotal) * 100).toFixed(1)
          : '0'
      };
      
      // Get concurrent flow count
      const concurrentFlowsQuery = `
        SELECT COUNT(*) as concurrent_count
        FROM flow_metadata
        WHERE status IN ('running', 'queued', 'waiting')
      `;
      const concurrentResult = await pool.query(concurrentFlowsQuery);
      
      return {
        databasePool: poolMetrics,
        memory: memoryMetrics,
        concurrentFlows: parseInt(concurrentResult.rows[0]?.concurrent_count || 0),
        timestamp: new Date().toISOString()
      };
    } catch (error) {
      console.error('❌ Error getting resource utilization metrics:', error);
      return {};
    }
  }

  /**
   * Identify bottlenecks (slow flows, high resource usage)
   */
  async getBottleneckMetrics() {
    try {
      // Find slow flows (execution time > 95th percentile)
      const slowFlowsQuery = `
        WITH percentile_calc AS (
          SELECT 
            PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY execution_duration_ms) as p95_duration
          FROM flow_execution_history
          WHERE execution_status = 'completed'
            AND execution_duration_ms IS NOT NULL
            AND flow_start_time >= NOW() - INTERVAL '7 days'
        )
        SELECT 
          feh.flow_name,
          feh.execution_duration_ms,
          feh.total_jobs_created,
          feh.total_jobs_completed,
          feh.providers_total,
          feh.providers_completed,
          feh.flow_start_time,
          CASE 
            WHEN feh.execution_duration_ms > (SELECT p95_duration * 2 FROM percentile_calc) THEN 'critical'
            WHEN feh.execution_duration_ms > (SELECT p95_duration FROM percentile_calc) THEN 'warning'
            ELSE 'normal'
          END as severity
        FROM flow_execution_history feh, percentile_calc
        WHERE feh.execution_status = 'completed'
          AND feh.execution_duration_ms IS NOT NULL
          AND feh.flow_start_time >= NOW() - INTERVAL '24 hours'
          AND feh.execution_duration_ms > (SELECT p95_duration FROM percentile_calc)
        ORDER BY feh.execution_duration_ms DESC
        LIMIT 20
      `;
      
      const slowFlowsResult = await pool.query(slowFlowsQuery);
      
      // Find flows with high job counts (potential bottlenecks)
      const highJobCountQuery = `
        SELECT 
          flow_name,
          AVG(total_jobs_created) as avg_jobs,
          MAX(total_jobs_created) as max_jobs,
          COUNT(*) as execution_count,
          AVG(execution_duration_ms) as avg_duration_ms
        FROM flow_execution_history
        WHERE execution_status = 'completed'
          AND flow_start_time >= NOW() - INTERVAL '7 days'
        GROUP BY flow_name
        HAVING AVG(total_jobs_created) > 1000
        ORDER BY AVG(total_jobs_created) DESC
        LIMIT 10
      `;
      
      const highJobCountResult = await pool.query(highJobCountQuery);
      
      // Find flows with high failure rates
      const highFailureRateQuery = `
        SELECT 
          flow_name,
          COUNT(*) as total_executions,
          COUNT(CASE WHEN execution_status = 'failed' THEN 1 END) as failed_executions,
          ROUND(
            (COUNT(CASE WHEN execution_status = 'failed' THEN 1 END)::decimal / COUNT(*)) * 100, 2
          ) as failure_rate_percent
        FROM flow_execution_history
        WHERE flow_start_time >= NOW() - INTERVAL '7 days'
        GROUP BY flow_name
        HAVING (COUNT(CASE WHEN execution_status = 'failed' THEN 1 END)::decimal / COUNT(*)) > 0.1
        ORDER BY failure_rate_percent DESC
        LIMIT 10
      `;
      
      const highFailureRateResult = await pool.query(highFailureRateQuery);
      
      return {
        slowFlows: slowFlowsResult.rows.map(row => ({
          flowName: row.flow_name,
          durationMs: parseInt(row.execution_duration_ms || 0),
          durationSeconds: Math.round((row.execution_duration_ms || 0) / 1000),
          jobsCreated: parseInt(row.total_jobs_created || 0),
          jobsCompleted: parseInt(row.total_jobs_completed || 0),
          providersTotal: parseInt(row.providers_total || 0),
          providersCompleted: parseInt(row.providers_completed || 0),
          startTime: row.flow_start_time,
          severity: row.severity
        })),
        highJobCountFlows: highJobCountResult.rows.map(row => ({
          flowName: row.flow_name,
          avgJobs: Math.round(parseFloat(row.avg_jobs || 0)),
          maxJobs: parseInt(row.max_jobs || 0),
          executionCount: parseInt(row.execution_count || 0),
          avgDurationMs: Math.round(parseFloat(row.avg_duration_ms || 0))
        })),
        highFailureRateFlows: highFailureRateResult.rows.map(row => ({
          flowName: row.flow_name,
          totalExecutions: parseInt(row.total_executions || 0),
          failedExecutions: parseInt(row.failed_executions || 0),
          failureRatePercent: parseFloat(row.failure_rate_percent || 0)
        }))
      };
    } catch (error) {
      console.error('❌ Error getting bottleneck metrics:', error);
      return {};
    }
  }

  /**
   * Store performance snapshot in database
   */
  async storeSnapshot(snapshot) {
    try {
      // Ensure 'system' flow exists in flow_metadata for system-level metrics
      const systemFlowId = 'system';
      
      // Check if system flow exists, if not create it
      const checkSystemFlow = await pool.query(`
        SELECT flow_id FROM flow_metadata WHERE flow_id = $1
      `, [systemFlowId]);
      
      if (checkSystemFlow.rows.length === 0) {
        // Create system flow entry for system-level metrics
        try {
          await pool.query(`
            INSERT INTO flow_metadata (
              flow_id, flow_name, flow_type, status, flow_data, created_at, updated_at
            ) VALUES ($1, $2, $3, $4, $5, NOW(), NOW())
            ON CONFLICT (flow_id) DO NOTHING
          `, [
            systemFlowId,
            'System Metrics',
            'system',
            'active',
            JSON.stringify({ description: 'System-level performance metrics and snapshots' })
          ]);
        } catch (createError) {
          // If creation fails, log but don't fail the snapshot storage
          console.warn('⚠️  Could not create system flow for metrics:', createError.message);
        }
      }
      
      // Store as system-level snapshot (flow_id = 'system')
      const query = `
        INSERT INTO flow_analytics (
          flow_id,
          metric_type,
          metric_value,
          metric_data,
          recorded_at
        )
        VALUES ($1, $2, $3, $4, NOW())
      `;
      
      await pool.query(query, [
        systemFlowId,
        'performance-snapshot',
        1, // metric_value (not used for snapshots)
        JSON.stringify(snapshot)
      ]);
      
      // Clean up old snapshots (keep last 30 days)
      const cleanupQuery = `
        DELETE FROM flow_analytics
        WHERE metric_type = 'performance-snapshot'
          AND recorded_at < NOW() - INTERVAL '30 days'
      `;
      await pool.query(cleanupQuery);
      
    } catch (error) {
      // Check if it's a foreign key constraint error
      if (error.code === '23503' && error.constraint === 'flow_analytics_flow_id_fkey') {
        // System flow doesn't exist - log warning but don't fail
        console.warn('⚠️  Cannot store performance snapshot: system flow not found in flow_metadata');
      } else {
        // Other errors - log as before
        console.error('❌ Error storing performance snapshot:', error.message);
      }
    }
  }

  /**
   * Compare current metrics to baseline
   * Phase 3 Step 3.3: Calculate execution time improvements
   */
  async compareToBaseline(baselineDate = null) {
    try {
      // Use provided baseline date or default to 7 days ago
      const baseline = baselineDate 
        ? moment.tz(baselineDate, 'America/New_York')
        : moment.tz('America/New_York').subtract(7, 'days');
      
      const currentStart = moment.tz('America/New_York').subtract(24, 'hours');
      
      // Get baseline metrics (7 days ago, 24-hour period)
      const baselineMetrics = await this.getMetricsForPeriod(
        baseline.toISOString(),
        baseline.clone().add(24, 'hours').toISOString()
      );
      
      // Get current metrics (last 24 hours)
      const currentMetrics = await this.getMetricsForPeriod(
        currentStart.toISOString(),
        moment.tz('America/New_York').toISOString()
      );
      
      // Calculate improvements/regressions
      const improvements = {
        executionTime: this.calculateImprovement(
          baselineMetrics.avgDurationMs,
          currentMetrics.avgDurationMs,
          'decrease' // Lower is better
        ),
        throughput: this.calculateImprovement(
          baselineMetrics.flowsPerHour,
          currentMetrics.flowsPerHour,
          'increase' // Higher is better
        ),
        jobThroughput: this.calculateImprovement(
          baselineMetrics.jobsPerHour,
          currentMetrics.jobsPerHour,
          'increase' // Higher is better
        ),
        delay: this.calculateImprovement(
          baselineMetrics.avgDelayMs,
          currentMetrics.avgDelayMs,
          'decrease' // Lower is better
        )
      };
      
      return {
        baseline: {
          period: `${baseline.format('YYYY-MM-DD')} (24h)`,
          metrics: baselineMetrics
        },
        current: {
          period: `${currentStart.format('YYYY-MM-DD')} (24h)`,
          metrics: currentMetrics
        },
        improvements,
        comparisonDate: new Date().toISOString()
      };
      
    } catch (error) {
      console.error('❌ Error comparing to baseline:', error);
      return null;
    }
  }

  /**
   * Get metrics for a specific time period
   */
  async getMetricsForPeriod(startDate, endDate) {
    try {
      const query = `
        SELECT 
          COUNT(*) as total_executions,
          AVG(execution_duration_ms) as avg_duration_ms,
          AVG(CASE 
            WHEN scheduled_time IS NOT NULL AND flow_start_time IS NOT NULL
            THEN EXTRACT(EPOCH FROM (flow_start_time - scheduled_time)) * 1000
            ELSE NULL
          END) as avg_delay_ms,
          SUM(total_jobs_created) as total_jobs_created
        FROM flow_execution_history
        WHERE execution_status = 'completed'
          AND execution_duration_ms IS NOT NULL
          AND flow_start_time >= $1
          AND flow_start_time < $2
      `;
      
      const result = await pool.query(query, [startDate, endDate]);
      const row = result.rows[0] || {};
      
      const hours = moment(endDate).diff(moment(startDate), 'hours') || 1;
      
      return {
        totalExecutions: parseInt(row.total_executions || 0),
        avgDurationMs: parseFloat(row.avg_duration_ms || 0),
        avgDelayMs: parseFloat(row.avg_delay_ms || 0),
        totalJobsCreated: parseInt(row.total_jobs_created || 0),
        flowsPerHour: parseInt(row.total_executions || 0) / hours,
        jobsPerHour: parseInt(row.total_jobs_created || 0) / hours
      };
    } catch (error) {
      console.error('❌ Error getting metrics for period:', error);
      return {};
    }
  }

  /**
   * Calculate improvement percentage
   */
  calculateImprovement(baseline, current, direction = 'increase') {
    if (!baseline || baseline === 0) {
      return { percentChange: 0, improved: false, message: 'No baseline data' };
    }
    
    const percentChange = ((current - baseline) / baseline) * 100;
    const improved = direction === 'increase' 
      ? percentChange > 0 
      : percentChange < 0;
    
    return {
      baseline,
      current,
      percentChange: parseFloat(percentChange.toFixed(2)),
      improved,
      direction,
      message: improved
        ? `${Math.abs(percentChange).toFixed(1)}% ${direction === 'increase' ? 'increase' : 'decrease'}`
        : `${Math.abs(percentChange).toFixed(1)}% ${direction === 'increase' ? 'decrease' : 'increase'}`
    };
  }

  /**
   * Get performance trends over time
   * Phase 3 Step 3.3: Track execution time improvements over time
   */
  async getPerformanceTrends(days = 7) {
    try {
      const query = `
        SELECT 
          DATE_TRUNC('day', flow_start_time) as day,
          COUNT(*) as total_executions,
          AVG(execution_duration_ms) as avg_duration_ms,
          AVG(CASE 
            WHEN scheduled_time IS NOT NULL AND flow_start_time IS NOT NULL
            THEN EXTRACT(EPOCH FROM (flow_start_time - scheduled_time)) * 1000
            ELSE NULL
          END) as avg_delay_ms,
          SUM(total_jobs_created) as total_jobs_created,
          SUM(total_jobs_completed) as total_jobs_completed
        FROM flow_execution_history
        WHERE execution_status = 'completed'
          AND execution_duration_ms IS NOT NULL
          AND flow_start_time >= NOW() - INTERVAL '${days} days'
        GROUP BY DATE_TRUNC('day', flow_start_time)
        ORDER BY day ASC
      `;
      
      const result = await pool.query(query);
      
      return result.rows.map(row => ({
        date: row.day,
        totalExecutions: parseInt(row.total_executions || 0),
        avgDurationMs: Math.round(parseFloat(row.avg_duration_ms || 0)),
        avgDelayMs: Math.round(parseFloat(row.avg_delay_ms || 0)),
        totalJobsCreated: parseInt(row.total_jobs_created || 0),
        totalJobsCompleted: parseInt(row.total_jobs_completed || 0)
      }));
    } catch (error) {
      console.error('❌ Error getting performance trends:', error);
      return [];
    }
  }

  /**
   * Get comprehensive performance report
   * Phase 3 Step 3.3: Main method to get all performance metrics
   */
  async getPerformanceReport(options = {}) {
    const { 
      includeBaselineComparison = true,
      includeTrends = true,
      includeBottlenecks = true,
      baselineDate = null
    } = options;
    
    try {
      const [
        executionMetrics,
        throughputMetrics,
        resourceMetrics,
        bottleneckMetrics,
        baselineComparison,
        trends
      ] = await Promise.all([
        this.getExecutionTimeMetrics(),
        this.getThroughputMetrics(),
        this.getResourceUtilizationMetrics(),
        includeBottlenecks ? this.getBottleneckMetrics() : Promise.resolve({}),
        includeBaselineComparison ? this.compareToBaseline(baselineDate) : Promise.resolve(null),
        includeTrends ? this.getPerformanceTrends(7) : Promise.resolve([])
      ]);
      
      return {
        timestamp: new Date().toISOString(),
        executionMetrics,
        throughputMetrics,
        resourceMetrics,
        bottleneckMetrics,
        baselineComparison,
        trends,
        summary: {
          avgExecutionTimeMs: Math.round(parseFloat(executionMetrics.avg_duration_ms || 0)),
          avgExecutionTimeSeconds: Math.round(parseFloat(executionMetrics.avg_duration_ms || 0) / 1000),
          flowsPerHour: throughputMetrics.flowsPerHour?.average || 0,
          jobsPerHour: throughputMetrics.jobsPerHour?.average || 0,
          poolUsagePercent: resourceMetrics.databasePool?.usagePercent || '0',
          memoryUsagePercent: resourceMetrics.memory?.heapUsagePercent || '0',
          slowFlowsCount: bottleneckMetrics.slowFlows?.length || 0,
          highJobCountFlowsCount: bottleneckMetrics.highJobCountFlows?.length || 0
        }
      };
    } catch (error) {
      console.error('❌ Error getting performance report:', error);
      throw error;
    }
  }
}

// Create singleton instance
const performanceMetricsTracker = new PerformanceMetricsTracker();

module.exports = { performanceMetricsTracker };

