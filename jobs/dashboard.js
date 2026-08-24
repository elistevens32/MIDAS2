const { createBullBoard } = require('@bull-board/api');
const { BullMQAdapter } = require('@bull-board/api/bullMQAdapter');
const { ExpressAdapter } = require('@bull-board/express');
const { 
  dataIngestionQueue, 
  calculationQueue, 
  emailQueue, 
  dataValidationQueue,
  healthCheckQueue,
  tradeQueue
  // researchQueue removed (Phase 3: Alpha Miner Removal)
} = require('./queues');
const { cronScheduler } = require('./schedulers');
const { flowManager } = require('./flows');
const { errorHandler } = require('./errorHandling');

/**
 * MIDAS Bull Board Dashboard
 * 
 * This module sets up the Bull Board dashboard for monitoring
 * and managing BullMQ queues, jobs, and workers.
 */

class DashboardManager {
  constructor() {
    this.serverAdapter = null;
    this.bullBoard = null;
    this.isInitialized = false;
  }

  /**
   * Initialize the Bull Board dashboard
   */
  async initialize() {
    if (this.isInitialized) {
      console.log('Dashboard already initialized');
      return;
    }

    console.log('🎛️ Initializing MIDAS Bull Board Dashboard...');

    try {
      // Create Express adapter
      this.serverAdapter = new ExpressAdapter();
      this.serverAdapter.setBasePath('/admin/queues');

      // Create Bull Board with all queues
      this.bullBoard = createBullBoard({
        queues: [
          new BullMQAdapter(dataIngestionQueue),
          new BullMQAdapter(calculationQueue),
          new BullMQAdapter(emailQueue),
          new BullMQAdapter(dataValidationQueue),
          new BullMQAdapter(healthCheckQueue),
          new BullMQAdapter(tradeQueue),
          // researchQueue removed (Phase 3: Alpha Miner Removal)
        ],
        serverAdapter: this.serverAdapter,
      });

      this.isInitialized = true;
      console.log('✅ Bull Board dashboard initialized successfully');
      console.log('📊 Dashboard available at: /admin/queues');

    } catch (error) {
      console.error('❌ Failed to initialize Bull Board dashboard:', error);
      throw error;
    }
  }

  /**
   * Get dashboard middleware for Express
   */
  getMiddleware() {
    if (!this.isInitialized) {
      throw new Error('Dashboard not initialized. Call initialize() first.');
    }

    return this.serverAdapter.getRouter();
  }

  /**
   * Get dashboard statistics
   */
  async getDashboardStats() {
    try {
      const queues = [dataIngestionQueue, calculationQueue, emailQueue, dataValidationQueue, healthCheckQueue, tradeQueue]; // researchQueue removed (Phase 3)
      const queueNames = ['data-ingestion-queue', 'calculation-queue', 'email-queue', 'data-validation-queue', 'health-check-queue', 'trade-queue'];
      
      const stats = {};
      
      for (let i = 0; i < queues.length; i++) {
        const queue = queues[i];
        const name = queueNames[i];
        
        const counts = await queue.getJobCounts();
        const waiting = await queue.getJobs(['waiting'], 0, 10);
        const active = await queue.getJobs(['active'], 0, 10);
        const completed = await queue.getJobs(['completed'], 0, 10);
        const failed = await queue.getJobs(['failed'], 0, 10);
        
        stats[name] = {
          counts,
          waiting: waiting.length,
          active: active.length,
          completed: completed.length,
          failed: failed.length,
          recentJobs: {
            waiting: waiting.slice(0, 5),
            active: active.slice(0, 5),
            completed: completed.slice(0, 5),
            failed: failed.slice(0, 5),
          }
        };
      }

      // Get cron scheduler status
      const cronStatus = cronScheduler.getStatus();
      
      // Get flow manager status
      const flowStatus = flowManager.getStatus();
      
      // Get error handler status
      const errorStatus = errorHandler.getStatus();

      return {
        queues: stats,
        cronScheduler: cronStatus,
        flowManager: flowStatus,
        errorHandler: errorStatus,
        timestamp: new Date().toISOString()
      };

    } catch (error) {
      console.error('❌ Failed to get dashboard stats:', error);
      throw error;
    }
  }

  /**
   * Get queue health status
   */
  async getQueueHealth() {
    try {
      const queues = [dataIngestionQueue, calculationQueue, emailQueue, healthCheckQueue, tradeQueue]; // researchQueue removed (Phase 3)
      const queueNames = ['data-ingestion-queue', 'calculation-queue', 'email-queue', 'health-check-queue', 'trade-queue'];
      
      const health = {};
      
      for (let i = 0; i < queues.length; i++) {
        const queue = queues[i];
        const name = queueNames[i];
        
        try {
          const counts = await queue.getJobCounts();
          const isHealthy = counts.failed < 10; // Consider healthy if less than 10 failed jobs
          
          health[name] = {
            status: isHealthy ? 'healthy' : 'warning',
            counts,
            lastChecked: new Date().toISOString()
          };
        } catch (error) {
          health[name] = {
            status: 'error',
            error: error.message,
            lastChecked: new Date().toISOString()
          };
        }
      }

      return health;

    } catch (error) {
      console.error('❌ Failed to get queue health:', error);
      throw error;
    }
  }

  /**
   * Get detailed queue statistics for Bull Board style display
   */
  async getDetailedQueueStats() {
    try {
      const queues = [dataIngestionQueue, calculationQueue, emailQueue, healthCheckQueue, tradeQueue]; // researchQueue removed (Phase 3)
      const queueNames = ['data-ingestion-queue', 'calculation-queue', 'email-queue', 'health-check-queue', 'trade-queue'];
      
      const stats = {};
      
      for (let i = 0; i < queues.length; i++) {
        const queue = queues[i];
        const name = queueNames[i];
        
        try {
          const counts = await queue.getJobCounts();
          
          // Calculate total jobs (including waiting-children which is part of waiting in BullMQ)
          const totalJobs = counts.waiting + counts.active + counts.completed + counts.failed + counts.delayed + counts.paused;
          
          // Get waiting children count separately
          const waitingChildren = await queue.getJobs(['waiting-children'], 0, -1);
          
          stats[name] = {
            name: name,
            totalJobs: totalJobs,
            counts: {
              waiting: counts.waiting || 0,
              active: counts.active || 0,
              completed: counts.completed || 0,
              failed: counts.failed || 0,
              delayed: counts.delayed || 0,
              paused: counts.paused || 0,
              prioritized: 0, // BullMQ doesn't have prioritized count by default
              waitingChildren: waitingChildren.length || 0
            },
            lastUpdated: new Date().toISOString()
          };
        } catch (error) {
          stats[name] = {
            name: name,
            totalJobs: 0,
            counts: {
              waiting: 0,
              active: 0,
              completed: 0,
              failed: 0,
              delayed: 0,
              paused: 0,
              prioritized: 0,
              waitingChildren: 0
            },
            error: error.message,
            lastUpdated: new Date().toISOString()
          };
        }
      }
      
      return stats;
    } catch (error) {
      console.error('❌ Failed to get detailed queue stats:', error);
      throw error;
    }
  }

  /**
   * Get worker status
   */
  async getWorkerStatus() {
    try {
      // This would typically come from worker monitoring
      // For now, we'll return basic status
      return {
        basicWorker: { status: 'running', concurrency: 5 },
        dataIngestionWorker: { status: 'running', concurrency: 3 },
        calculationWorker: { status: 'running', concurrency: 2 },
        emailWorker: { status: 'running', concurrency: 2 },
        healthCheckWorker: { status: 'running', concurrency: 1 },
        lastUpdated: new Date().toISOString()
      };

    } catch (error) {
      console.error('❌ Failed to get worker status:', error);
      throw error;
    }
  }

  /**
   * Get current queue totals from Redis
   * Phase 1.1: Returns current completed/failed jobs from all queues (real-time)
   */
  async getCurrentQueueTotals() {
    try {
      const queues = [dataIngestionQueue, calculationQueue, emailQueue, healthCheckQueue, tradeQueue];
      
      let totalCompleted = 0;
      let totalFailed = 0;
      
      for (const queue of queues) {
        try {
          const counts = await queue.getJobCounts();
          totalCompleted += counts.completed || 0;
          totalFailed += counts.failed || 0;
        } catch (error) {
          console.error(`❌ Failed to get counts for queue ${queue.name}:`, error);
        }
      }
      
      console.log(`📊 Current queue totals: ${totalCompleted} completed, ${totalFailed} failed`);
      
      return {
        totalCompleted,
        totalFailed
      };
    } catch (error) {
      console.error('❌ Failed to get current queue totals:', error);
      return {
        totalCompleted: 0,
        totalFailed: 0
      };
    }
  }

  /**
   * Get system overview
   * Phase 1.1: Includes both current queue totals and all-time historical totals
   */
  async getSystemOverview() {
    try {
      const [dashboardStats, queueHealth, workerStatus, currentTotals, jobTotals] = await Promise.all([
        this.getDashboardStats(),
        this.getQueueHealth(),
        this.getWorkerStatus(),
        this.getCurrentQueueTotals(),
        this.getJobTotalsFromHistory()
      ]);

      // Calculate overall system health
      const queueStatuses = Object.values(queueHealth).map(q => q.status);
      const healthyQueues = queueStatuses.filter(status => status === 'healthy').length;
      const totalQueues = queueStatuses.length;
      const systemHealth = healthyQueues === totalQueues ? 'healthy' : 
                          healthyQueues > totalQueues / 2 ? 'warning' : 'critical';

      return {
        systemHealth,
        totalQueues,
        healthyQueues,
        // Current queue state (real-time from Redis) - kept for email summaries, not displayed in UI
        currentCompletedJobs: currentTotals.totalCompleted || 0,
        currentFailedJobs: currentTotals.totalFailed || 0,
        // All-time historical totals (from database) - displayed in Jobs Monitor UI
        allTimeCompletedJobs: jobTotals.totalCompleted || 0,
        allTimeFailedJobs: jobTotals.totalFailed || 0,
        // Legacy fields for backward compatibility
        totalCompletedJobs: jobTotals.totalCompleted || 0,
        totalFailedJobs: jobTotals.totalFailed || 0,
        dashboardStats,
        queueHealth,
        workerStatus,
        timestamp: new Date().toISOString()
      };

    } catch (error) {
      console.error('❌ Failed to get system overview:', error);
      throw error;
    }
  }

  /**
   * Get count of scheduled/repeatable jobs
   * Phase 1: Returns count of active scheduled jobs
   */
  async getScheduledJobsCount() {
    try {
      const { cronScheduler } = require('./schedulers');
      const scheduledJobs = await cronScheduler.listScheduledJobs();
      return scheduledJobs.length || 0;
    } catch (error) {
      console.error('❌ Failed to get scheduled jobs count:', error);
      return 0;
    }
  }

  /**
   * Get job totals from flow_execution_history table and Redis queues
   * Phase 1: Returns all-time totals for completed and failed jobs
   * 
   * Uses Redis as the source of truth for completed/failed counts since it tracks
   * all jobs regardless of whether they're associated with flows. The database
   * tracking is used as a fallback if Redis is unavailable.
   */
  async getJobTotalsFromHistory() {
    try {
      const pool = require('../config/dbConfig');
      
      // Query both Redis and database in parallel
      let redisTotals = null;
      let redisAvailable = false;
      let dbResult;
      
      try {
        // Try to get Redis totals first
        redisTotals = await this.getRedisJobTotals();
        redisAvailable = true;
      } catch (redisError) {
        // If Redis fails, we'll fall back to database
        console.warn('⚠️  Redis unavailable, will use database totals:', redisError.message);
        redisAvailable = false;
      }
      
      // Always query database (needed for totalCreated and as fallback)
      dbResult = await pool.query(`
        SELECT 
          COALESCE(SUM(CASE 
            WHEN total_jobs_completed > 0 THEN total_jobs_completed
            ELSE GREATEST(0, total_jobs_created - total_jobs_failed)
          END), 0) as total_completed,
          COALESCE(SUM(total_jobs_failed), 0) as total_failed,
          COALESCE(SUM(total_jobs_created), 0) as total_created
        FROM flow_execution_history
      `);
      
      const dbCompleted = parseInt(dbResult.rows[0].total_completed, 10) || 0;
      const dbFailed = parseInt(dbResult.rows[0].total_failed, 10) || 0;
      const dbCreated = parseInt(dbResult.rows[0].total_created, 10) || 0;
      
      // Use Redis totals as primary source (matches Bull Board), fallback to database if Redis unavailable
      // Note: Redis counts are all-time counts maintained by BullMQ, matching what Bull Board displays
      const totalCompleted = redisAvailable ? redisTotals.totalCompleted : dbCompleted;
      const totalFailed = redisAvailable ? redisTotals.totalFailed : dbFailed;
      
      console.log(`📊 Job totals - Redis: ${redisAvailable ? `${redisTotals.totalCompleted} completed, ${redisTotals.totalFailed} failed` : 'unavailable'} | DB: ${dbCompleted} completed, ${dbFailed} failed`);
      console.log(`📊 Using: ${totalCompleted} completed, ${totalFailed} failed`);
      
      return {
        totalCompleted,
        totalFailed,
        totalCreated: dbCreated, // Only available from database
        redisCompleted: redisAvailable ? redisTotals.totalCompleted : null,
        redisFailed: redisAvailable ? redisTotals.totalFailed : null,
        dbCompleted,
        dbFailed
      };
    } catch (error) {
      console.error('❌ Failed to get job totals from history:', error);
      // Return zeros on error to prevent breaking the overview
      return {
        totalCompleted: 0,
        totalFailed: 0,
        totalCreated: 0,
        redisCompleted: 0,
        redisFailed: 0,
        dbCompleted: 0,
        dbFailed: 0
      };
    }
  }

  /**
   * Get job totals from Redis queues (all-time completed/failed counts)
   * This matches what Bull Board displays
   */
  async getRedisJobTotals() {
    try {
      const queues = [dataIngestionQueue, calculationQueue, emailQueue, dataValidationQueue, healthCheckQueue, tradeQueue]; // researchQueue removed (Phase 3)
      
      let totalCompleted = 0;
      let totalFailed = 0;
      
      for (const queue of queues) {
        try {
          const counts = await queue.getJobCounts();
          totalCompleted += counts.completed || 0;
          totalFailed += counts.failed || 0;
        } catch (error) {
          console.error(`❌ Failed to get counts for queue ${queue.name}:`, error);
        }
      }
      
      return {
        totalCompleted,
        totalFailed
      };
    } catch (error) {
      console.error('❌ Failed to get Redis job totals:', error);
      return {
        totalCompleted: 0,
        totalFailed: 0
      };
    }
  }

  /**
   * Get dashboard status
   */
  getStatus() {
    return {
      isInitialized: this.isInitialized,
      basePath: '/admin/queues',
      queues: [
        'data-ingestion-queue', 
        'calculation-queue',
        'email-queue',
        'health-check-queue',
        'trade-queue',
        // 'research-queue' removed (Phase 3: Alpha Miner Removal)
      ]
    };
  }
}

// Create singleton instance
const dashboardManager = new DashboardManager();

module.exports = {
  DashboardManager,
  dashboardManager,
};
