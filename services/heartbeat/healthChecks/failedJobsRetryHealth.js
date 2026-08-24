const pool = require('../../../config/dbConfig');
// Phase 2.8: Fixed import - use alerting utility instead of non-existent simpleAlertManager
const { sendAlert } = require('../../../utils/alerting');

/**
 * Failed Jobs Retry Manager
 * 
 * Integrates with the existing Heartbeat Health Check system to automatically
 * retry failed jobs every 30 seconds as part of the heartbeat monitoring cycle.
 * 
 * This leverages the existing heartbeat infrastructure for consistent monitoring.
 */

class FailedJobsRetryManager {
  
  constructor() {
    // Phase 2.8: Removed SimpleAlertManager - use sendAlert from utils/alerting.js
    this.retryConfig = {
      maxRetries: 3,
      retryDelay: 5000, // 5 seconds
      retryableErrors: [
        'API_RATE_LIMIT',
        'NETWORK_ERROR', 
        'TIMEOUT_ERROR',
        'UNKNOWN_ERROR'
      ],
      nonRetryableErrors: [
        'VALIDATION_ERROR',
        'MEMORY_ERROR'
      ]
    };
  }
  
  /**
   * Health check function for heartbeat system
   * This is called every 30 seconds by the heartbeat service
   */
  async checkFailedJobsHealth() {
    try {
      console.log('🔄 Checking for failed jobs to retry...');
      
      const failedJobs = await this.getRetryableFailedJobs();
      
      if (failedJobs.length === 0) {
        return {
          healthy: true,
          message: 'No failed jobs need retry',
          data: { retryableJobs: 0 }
        };
      }
      
      console.log(`⚠️ Found ${failedJobs.length} failed jobs eligible for retry`);
      
      const retryResults = await this.processRetryableJobs(failedJobs);
      
      return {
        healthy: retryResults.success,
        message: `Processed ${retryResults.processed} failed jobs`,
        data: {
          retryableJobs: failedJobs.length,
          processed: retryResults.processed,
          successful: retryResults.successful,
          failed: retryResults.failed
        }
      };
      
    } catch (error) {
      console.error('❌ Error in failed jobs health check:', error);
      return {
        healthy: false,
        message: `Failed jobs check error: ${error.message}`,
        error: error.message
      };
    }
  }
  
  /**
   * Get failed jobs that are eligible for retry
   */
  async getRetryableFailedJobs() {
    try {
      const query = `
        SELECT 
          job_id, queue_name, job_name, error_message, retry_count, max_retries,
          data, created_at, started_at
        FROM job_executions 
        WHERE status = 'failed' 
        AND retry_count < max_retries
        AND created_at > NOW() - INTERVAL '1 hour'
        ORDER BY created_at ASC
        LIMIT 10
      `;
      
      const result = await pool.query(query);
      const retryableJobs = [];
      
      for (const job of result.rows) {
        const errorType = this.extractErrorType(job.error_message);
        
        if (this.isRetryableError(errorType)) {
          retryableJobs.push({
            ...job,
            errorType,
            nextRetryAt: this.calculateNextRetryTime(job.retry_count)
          });
        }
      }
      
      return retryableJobs;
      
    } catch (error) {
      console.error('❌ Error getting retryable failed jobs:', error);
      return [];
    }
  }
  
  /**
   * Process retryable jobs
   */
  async processRetryableJobs(jobs) {
    let processed = 0;
    let successful = 0;
    let failed = 0;
    
    for (const job of jobs) {
      try {
        // Check if it's time to retry this job
        if (new Date() < job.nextRetryAt) {
          continue; // Skip jobs that aren't ready for retry yet
        }
        
        console.log(`🔄 Retrying job ${job.job_id} (attempt ${job.retry_count + 1}/${job.max_retries})`);
        
        const retryResult = await this.retryJob(job);
        
        if (retryResult.success) {
          successful++;
          console.log(`✅ Successfully retried job ${job.job_id}`);
        } else {
          failed++;
          console.log(`❌ Failed to retry job ${job.job_id}: ${retryResult.error}`);
        }
        
        processed++;
        
      } catch (error) {
        console.error(`❌ Error processing retry for job ${job.job_id}:`, error);
        failed++;
        processed++;
      }
    }
    
    return {
      success: failed === 0,
      processed,
      successful,
      failed
    };
  }
  
  /**
   * Retry a specific job
   */
  async retryJob(job) {
    try {
      // Increment retry count
      await this.incrementRetryCount(job.job_id);
      
      // Create new job execution record for retry
      const retryJobId = `${job.job_id}_retry_${job.retry_count + 1}`;
      
      const insertQuery = `
        INSERT INTO job_executions (
          job_id, queue_name, job_name, status, data, 
          retry_count, max_retries, created_at, started_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), NOW())
      `;
      
      await pool.query(insertQuery, [
        retryJobId,
        job.queue_name,
        job.job_name,
        'running',
        job.data,
        job.retry_count + 1,
        job.max_retries
      ]);
      
      // Phase 2.8: Use sendAlert from utils/alerting.js
      await sendAlert({
        type: 'job_retry',
        category: 'system',
        severity: 'info',
        title: `Retrying job ${job.job_id}`,
        message: `Retrying job ${job.job_id} (attempt ${job.retry_count + 1}/${job.max_retries})`,
        context_data: {
          originalJobId: job.job_id,
          retryJobId,
          queueName: job.queue_name,
          attempt: job.retry_count + 1
        },
        source: 'failed-jobs-retry-health'
      });
      
      return { success: true, retryJobId };
      
    } catch (error) {
      console.error(`❌ Error retrying job ${job.job_id}:`, error);
      return { success: false, error: error.message };
    }
  }
  
  /**
   * Increment retry count for a job
   */
  async incrementRetryCount(jobId) {
    try {
      const query = `
        UPDATE job_executions 
        SET retry_count = retry_count + 1, updated_at = NOW()
        WHERE job_id = $1
      `;
      
      await pool.query(query, [jobId]);
      
    } catch (error) {
      console.error('❌ Error incrementing retry count:', error);
    }
  }
  
  /**
   * Extract error type from error message
   */
  extractErrorType(errorMessage) {
    if (!errorMessage) return 'UNKNOWN_ERROR';
    
    const message = errorMessage.toLowerCase();
    
    if (message.includes('rate limit') || message.includes('429')) {
      return 'API_RATE_LIMIT';
    } else if (message.includes('network') || message.includes('connection')) {
      return 'NETWORK_ERROR';
    } else if (message.includes('timeout')) {
      return 'TIMEOUT_ERROR';
    } else if (message.includes('validation') || message.includes('invalid')) {
      return 'VALIDATION_ERROR';
    } else if (message.includes('memory') || message.includes('out of memory')) {
      return 'MEMORY_ERROR';
    } else {
      return 'UNKNOWN_ERROR';
    }
  }
  
  /**
   * Check if error is retryable
   */
  isRetryableError(errorType) {
    return this.retryConfig.retryableErrors.includes(errorType);
  }
  
  /**
   * Calculate next retry time based on retry count
   */
  calculateNextRetryTime(retryCount) {
    const delay = this.retryConfig.retryDelay * Math.pow(2, retryCount); // Exponential backoff
    return new Date(Date.now() + delay);
  }
  
  /**
   * Get retry statistics
   */
  async getRetryStats() {
    try {
      const query = `
        SELECT 
          queue_name,
          COUNT(*) as total_failed,
          COUNT(CASE WHEN retry_count > 0 THEN 1 END) as retried,
          COUNT(CASE WHEN retry_count >= max_retries THEN 1 END) as max_retries_reached,
          AVG(retry_count) as avg_retries
        FROM job_executions 
        WHERE status = 'failed' 
        AND created_at > NOW() - INTERVAL '24 hours'
        GROUP BY queue_name
      `;
      
      const result = await pool.query(query);
      return result.rows;
      
    } catch (error) {
      console.error('❌ Error getting retry stats:', error);
      return [];
    }
  }
}

module.exports = FailedJobsRetryManager;
