/**
 * Phase 2b: Flow Job Completion Tracking
 * 
 * Tracks job completion and failure events to update flow_execution_history table.
 * This allows the Flow Execution History table to show real-time job completion counts
 * as jobs are processed by workers.
 */

const pool = require('../config/dbConfig');
const { logger } = require('../utils/logger');

/**
 * Setup event listeners for a queue to track job completion for flows
 * 
 * @param {Queue} queue - BullMQ Queue instance
 */
function setupFlowJobTracking(queue) {
  if (!queue || typeof queue.on !== 'function') {
    console.warn(`⚠️  Cannot setup flow job tracking: invalid queue object`);
    return;
  }

  const queueName = queue.name || 'unknown';

  // Listen for completed jobs
  queue.on('completed', async (job) => {
    try {
      // Only track jobs that have a flowId in their data
      if (!job?.data?.flowId) {
        return; // Skip jobs without flowId
      }

      const flowId = job.data.flowId;
      const jobId = job.id;

      // Update flow_execution_history to increment completed jobs count
      const result = await pool.query(`
        UPDATE flow_execution_history 
        SET 
          total_jobs_completed = total_jobs_completed + 1,
          last_job_run_time = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
        WHERE flow_id = $1
      `, [flowId]);

      // Log if update affected a row (flow exists in history)
      if (result.rowCount > 0) {
        // Only log at debug level to avoid spam (jobs complete frequently)
        if (logger.debug) {
          logger.debug('Flow job completion tracked', {
            queue: queueName,
            jobId,
            flowId,
            event: 'completed'
          });
        }
      }
      // Note: If rowCount is 0, flow might not exist in history yet (very new flow)
      // or was deleted. This is not an error - we just skip tracking silently.

    } catch (error) {
      // Don't fail the job completion if tracking fails
      logger.error('Failed to track flow job completion', {
        queue: queueName,
        jobId: job?.id,
        flowId: job?.data?.flowId,
        error: error.message
      });
    }
  });

  // Listen for failed jobs
  queue.on('failed', async (job, err) => {
    try {
      // Only track jobs that have a flowId in their data
      if (!job?.data?.flowId) {
        return; // Skip jobs without flowId
      }

      const flowId = job.data.flowId;
      const jobId = job.id;

      // Update flow_execution_history to increment failed jobs count
      const result = await pool.query(`
        UPDATE flow_execution_history 
        SET 
          total_jobs_failed = total_jobs_failed + 1,
          updated_at = CURRENT_TIMESTAMP
        WHERE flow_id = $1
      `, [flowId]);

      // Log if update affected a row (flow exists in history)
      if (result.rowCount > 0) {
        // Only log at debug level to avoid spam
        if (logger.debug) {
          logger.debug('Flow job failure tracked', {
            queue: queueName,
            jobId,
            flowId,
            event: 'failed',
            error: err?.message
          });
        }
      }
      // Note: If rowCount is 0, flow might not exist in history yet (very new flow)
      // or was deleted. This is not an error - we just skip tracking silently.

    } catch (error) {
      // Don't fail the job failure handling if tracking fails
      logger.error('Failed to track flow job failure', {
        queue: queueName,
        jobId: job?.id,
        flowId: job?.data?.flowId,
        error: error.message
      });
    }
  });

  console.log(`✅ Flow job tracking setup for queue: ${queueName}`);
}

module.exports = {
  setupFlowJobTracking
};

