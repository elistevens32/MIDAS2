const pool = require('../../config/dbConfig');
const { flowManager } = require('../../jobs/flows');

/**
 * Flow Analytics Service
 * Provides comprehensive analytics and performance metrics for flows
 */
class FlowAnalytics {
  constructor() {
    this.metricsCache = new Map();
    this.cacheTimeout = 60000; // 1 minute cache
  }

  /**
   * Get comprehensive flow analytics
   */
  async getFlowAnalytics(timeRange = '24h') {
    try {
      const timeFilter = this.getTimeFilter(timeRange);
      
      const [
        basicMetrics,
        performanceMetrics,
        successRates,
        bottleneckAnalysis,
        resourceUtilization,
        trendData
      ] = await Promise.all([
        this.getBasicMetrics(timeFilter),
        this.getPerformanceMetrics(timeFilter),
        this.getSuccessRates(timeFilter),
        this.getBottleneckAnalysis(timeFilter),
        this.getResourceUtilization(timeFilter),
        this.getTrendData(timeFilter)
      ]);

      return {
        timeRange,
        generatedAt: new Date().toISOString(),
        basicMetrics,
        performanceMetrics,
        successRates,
        bottleneckAnalysis,
        resourceUtilization,
        trendData
      };

    } catch (error) {
      console.error('Error getting flow analytics:', error);
      throw error;
    }
  }

  /**
   * Get basic flow metrics
   */
  async getBasicMetrics(timeFilter) {
    const query = `
      SELECT 
        COUNT(*) as total_flows,
        COUNT(CASE WHEN status = 'completed' THEN 1 END) as completed_flows,
        COUNT(CASE WHEN status = 'failed' THEN 1 END) as failed_flows,
        COUNT(CASE WHEN status = 'active' THEN 1 END) as active_flows,
        AVG(total_jobs) as avg_jobs_per_flow,
        MAX(total_jobs) as max_jobs_per_flow,
        MIN(total_jobs) as min_jobs_per_flow,
        SUM(total_jobs) as total_jobs_processed
      FROM flow_metadata 
      WHERE created_at >= $1
    `;

    const result = await pool.query(query, [timeFilter]);
    return result.rows[0];
  }

  /**
   * Get performance metrics
   */
  async getPerformanceMetrics(timeFilter) {
    const query = `
      SELECT 
        AVG(EXTRACT(EPOCH FROM (completed_at - created_at))) as avg_execution_time_seconds,
        MIN(EXTRACT(EPOCH FROM (completed_at - created_at))) as min_execution_time_seconds,
        MAX(EXTRACT(EPOCH FROM (completed_at - created_at))) as max_execution_time_seconds,
        PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (completed_at - created_at))) as median_execution_time_seconds,
        PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (completed_at - created_at))) as p95_execution_time_seconds,
        AVG(total_jobs / EXTRACT(EPOCH FROM (completed_at - created_at))) as avg_jobs_per_second,
        MAX(total_jobs / EXTRACT(EPOCH FROM (completed_at - created_at))) as max_jobs_per_second
      FROM flow_metadata 
      WHERE created_at >= $1 
        AND status = 'completed' 
        AND completed_at IS NOT NULL
        AND total_jobs > 0
    `;

    const result = await pool.query(query, [timeFilter]);
    return result.rows[0];
  }

  /**
   * Get success rates by flow type and time period
   */
  async getSuccessRates(timeFilter) {
    const query = `
      SELECT 
        flow_type,
        COUNT(*) as total_flows,
        COUNT(CASE WHEN status = 'completed' THEN 1 END) as successful_flows,
        COUNT(CASE WHEN status = 'failed' THEN 1 END) as failed_flows,
        ROUND(
          (COUNT(CASE WHEN status = 'completed' THEN 1 END)::decimal / COUNT(*)) * 100, 2
        ) as success_rate_percentage
      FROM flow_metadata 
      WHERE created_at >= $1
      GROUP BY flow_type
      ORDER BY total_flows DESC
    `;

    const result = await pool.query(query, [timeFilter]);
    return result.rows;
  }

  /**
   * Get bottleneck analysis
   */
  async getBottleneckAnalysis(timeFilter) {
    // Analyze dependency patterns and completion times
    const query = `
      SELECT 
        fd.flow_id,
        fm.flow_name,
        fm.flow_type,
        fd.total_children,
        fd.completed_children,
        fd.failed_children,
        ROUND((fd.completed_children::decimal / fd.total_children) * 100, 2) as completion_percentage,
        EXTRACT(EPOCH FROM (NOW() - fd.last_updated)) as time_since_last_update_seconds,
        CASE 
          WHEN fd.pending_children > fd.completed_children * 0.5 THEN 'high_pending'
          WHEN fd.failed_children > fd.total_children * 0.1 THEN 'high_failure_rate'
          WHEN EXTRACT(EPOCH FROM (NOW() - fd.last_updated)) > 300 THEN 'stalled'
          ELSE 'normal'
        END as bottleneck_type
      FROM flow_dependencies fd
      JOIN flow_metadata fm ON fd.flow_id = fm.flow_id
      WHERE fm.created_at >= $1
        AND fd.pending_children > 0
      ORDER BY 
        CASE 
          WHEN fd.pending_children > fd.completed_children * 0.5 THEN 1
          WHEN fd.failed_children > fd.total_children * 0.1 THEN 2
          WHEN EXTRACT(EPOCH FROM (NOW() - fd.last_updated)) > 300 THEN 3
          ELSE 4
        END,
        fd.pending_children DESC
      LIMIT 20
    `;

    const result = await pool.query(query, [timeFilter]);
    return result.rows;
  }

  /**
   * Get resource utilization metrics
   */
  async getResourceUtilization(timeFilter) {
    // This would integrate with system monitoring data
    // For now, we'll provide queue-based metrics
    const activeFlows = await flowManager.listActiveFlows();
    
    const queueUtilization = {};
    const flowCounts = {
      small: 0,    // < 100 jobs
      medium: 0,   // 100-1000 jobs
      large: 0,    // 1000-10000 jobs
      xlarge: 0    // > 10000 jobs
    };

    activeFlows.forEach(flow => {
      const jobCount = flow.totalJobs || 0;
      
      if (jobCount < 100) flowCounts.small++;
      else if (jobCount < 1000) flowCounts.medium++;
      else if (jobCount < 10000) flowCounts.large++;
      else flowCounts.xlarge++;

      // Track queue utilization
      const queueName = flow.queueName || 'unknown';
      queueUtilization[queueName] = (queueUtilization[queueName] || 0) + 1;
    });

    return {
      activeFlowCount: activeFlows.length,
      flowSizeDistribution: flowCounts,
      queueUtilization,
      memoryUsage: await this.getEstimatedMemoryUsage(),
      lastUpdated: new Date().toISOString()
    };
  }

  /**
   * Get trend data for charts
   */
  async getTrendData(timeFilter) {
    const query = `
      SELECT 
        DATE_TRUNC('hour', created_at) as hour,
        COUNT(*) as flows_created,
        COUNT(CASE WHEN status = 'completed' THEN 1 END) as flows_completed,
        COUNT(CASE WHEN status = 'failed' THEN 1 END) as flows_failed,
        AVG(total_jobs) as avg_jobs_per_flow,
        AVG(CASE 
          WHEN status = 'completed' AND completed_at IS NOT NULL 
          THEN EXTRACT(EPOCH FROM (completed_at - created_at)) 
        END) as avg_execution_time_seconds
      FROM flow_metadata 
      WHERE created_at >= $1
      GROUP BY DATE_TRUNC('hour', created_at)
      ORDER BY hour DESC
      LIMIT 24
    `;

    const result = await pool.query(query, [timeFilter]);
    return result.rows.reverse(); // Return in chronological order
  }

  /**
   * Get flow performance comparison
   */
  async getFlowPerformanceComparison(flowIds) {
    if (!flowIds || flowIds.length === 0) {
      return [];
    }

    const placeholders = flowIds.map((_, index) => `$${index + 1}`).join(',');
    const query = `
      SELECT 
        fm.flow_id,
        fm.flow_name,
        fm.flow_type,
        fm.total_jobs,
        fm.status,
        fm.created_at,
        fm.completed_at,
        EXTRACT(EPOCH FROM (fm.completed_at - fm.created_at)) as execution_time_seconds,
        fd.total_children,
        fd.completed_children,
        fd.failed_children,
        ROUND((fd.completed_children::decimal / fd.total_children) * 100, 2) as completion_percentage
      FROM flow_metadata fm
      LEFT JOIN flow_dependencies fd ON fm.flow_id = fd.flow_id
      WHERE fm.flow_id IN (${placeholders})
      ORDER BY fm.created_at DESC
    `;

    const result = await pool.query(query, flowIds);
    return result.rows;
  }

  /**
   * Get flow health score
   */
  async getFlowHealthScore(flowId) {
    try {
      const flow = await flowManager.getFlowStatus(flowId);
      const dependencies = await flowManager.getFlowDependencies(flowId);
      
      if (!flow || !dependencies) {
        return { score: 0, status: 'unknown', details: 'Flow not found' };
      }

      let score = 100;
      const issues = [];

      // Check completion rate
      const completionRate = (dependencies.completedChildren / dependencies.totalChildren) * 100;
      if (completionRate < 50) {
        score -= 30;
        issues.push('Low completion rate');
      } else if (completionRate < 80) {
        score -= 15;
        issues.push('Moderate completion rate');
      }

      // Check failure rate
      const failureRate = (dependencies.failedChildren / dependencies.totalChildren) * 100;
      if (failureRate > 10) {
        score -= 25;
        issues.push('High failure rate');
      } else if (failureRate > 5) {
        score -= 10;
        issues.push('Moderate failure rate');
      }

      // Check execution time (if flow is completed)
      if (flow.status === 'completed' && flow.completedAt) {
        const executionTime = new Date(flow.completedAt) - new Date(flow.startTime);
        const expectedTime = dependencies.totalChildren * 5000; // 5 seconds per job estimate
        
        if (executionTime > expectedTime * 2) {
          score -= 20;
          issues.push('Slow execution');
        } else if (executionTime > expectedTime * 1.5) {
          score -= 10;
          issues.push('Moderate execution time');
        }
      }

      // Check for stalled flows
      if (flow.status === 'active' && dependencies.pendingChildren > 0) {
        const lastUpdate = new Date(dependencies.lastUpdated);
        const timeSinceUpdate = Date.now() - lastUpdate.getTime();
        
        if (timeSinceUpdate > 300000) { // 5 minutes
          score -= 30;
          issues.push('Flow appears stalled');
        }
      }

      score = Math.max(0, score);

      let status = 'excellent';
      if (score < 70) status = 'poor';
      else if (score < 85) status = 'fair';
      else if (score < 95) status = 'good';

      return {
        score: Math.round(score),
        status,
        issues,
        completionRate: Math.round(completionRate),
        failureRate: Math.round(failureRate),
        lastUpdated: new Date().toISOString()
      };

    } catch (error) {
      console.error('Error calculating flow health score:', error);
      return { score: 0, status: 'error', details: error.message };
    }
  }

  /**
   * Get system-wide flow recommendations
   */
  async getFlowRecommendations() {
    try {
      const analytics = await this.getFlowAnalytics('24h');
      const recommendations = [];

      // Check success rates
      analytics.successRates.forEach(flowType => {
        if (flowType.success_rate_percentage < 90) {
          recommendations.push({
            type: 'success_rate',
            priority: 'high',
            message: `Flow type "${flowType.flow_type}" has low success rate (${flowType.success_rate_percentage}%)`,
            suggestion: 'Investigate common failure patterns and improve error handling'
          });
        }
      });

      // Check bottleneck analysis
      const bottlenecks = analytics.bottleneckAnalysis.filter(b => b.bottleneck_type !== 'normal');
      if (bottlenecks.length > 0) {
        recommendations.push({
          type: 'bottleneck',
          priority: 'high',
          message: `${bottlenecks.length} flows experiencing bottlenecks`,
          suggestion: 'Review flow dependencies and resource allocation'
        });
      }

      // Check performance metrics
      if (analytics.performanceMetrics.avg_execution_time_seconds > 3600) { // 1 hour
        recommendations.push({
          type: 'performance',
          priority: 'medium',
          message: 'Average flow execution time is high',
          suggestion: 'Consider optimizing job processing or increasing parallelism'
        });
      }

      // Check resource utilization
      if (analytics.resourceUtilization.activeFlowCount > 50) {
        recommendations.push({
          type: 'capacity',
          priority: 'medium',
          message: 'High number of active flows detected',
          suggestion: 'Monitor system resources and consider flow scheduling'
        });
      }

      return {
        recommendations,
        generatedAt: new Date().toISOString(),
        totalRecommendations: recommendations.length,
        highPriorityCount: recommendations.filter(r => r.priority === 'high').length
      };

    } catch (error) {
      console.error('Error generating flow recommendations:', error);
      throw error;
    }
  }

  /**
   * Get estimated memory usage for flows
   */
  async getEstimatedMemoryUsage() {
    // This is a simplified estimation
    // In a real implementation, you'd integrate with system monitoring
    const activeFlows = await flowManager.listActiveFlows();
    
    let estimatedMemoryMB = 0;
    activeFlows.forEach(flow => {
      // Rough estimation: 1MB per 1000 jobs + 10MB base
      const baseMemory = 10;
      const jobMemory = (flow.totalJobs || 0) / 1000;
      estimatedMemoryMB += baseMemory + jobMemory;
    });

    return {
      estimatedMemoryMB: Math.round(estimatedMemoryMB),
      activeFlows: activeFlows.length,
      lastCalculated: new Date().toISOString()
    };
  }

  /**
   * Get time filter for queries
   */
  getTimeFilter(timeRange) {
    const now = new Date();
    switch (timeRange) {
      case '1h':
        return new Date(now.getTime() - 60 * 60 * 1000);
      case '6h':
        return new Date(now.getTime() - 6 * 60 * 60 * 1000);
      case '24h':
        return new Date(now.getTime() - 24 * 60 * 60 * 1000);
      case '7d':
        return new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
      case '30d':
        return new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
      default:
        return new Date(now.getTime() - 24 * 60 * 60 * 1000);
    }
  }

  /**
   * Clear analytics cache
   */
  clearCache() {
    this.metricsCache.clear();
    console.log('Flow analytics cache cleared');
  }

  /**
   * Get cached analytics or fetch new
   */
  async getCachedAnalytics(timeRange, forceRefresh = false) {
    const cacheKey = `analytics_${timeRange}`;
    
    if (!forceRefresh && this.metricsCache.has(cacheKey)) {
      const cached = this.metricsCache.get(cacheKey);
      if (Date.now() - cached.timestamp < this.cacheTimeout) {
        return cached.data;
      }
    }

    const analytics = await this.getFlowAnalytics(timeRange);
    this.metricsCache.set(cacheKey, {
      data: analytics,
      timestamp: Date.now()
    });

    return analytics;
  }
}

// Create singleton instance
const flowAnalytics = new FlowAnalytics();

module.exports = { flowAnalytics };
