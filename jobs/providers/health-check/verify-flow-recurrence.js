/**
 * Verify Flow Recurrence Provider
 * Phase 2.1: Ensures all flows have active repeatable jobs
 * Runs every 30 minutes
 */

const { flowManager } = require('../../flows');
const { flowSchedulerQueue } = require('../../queues');
const pool = require('../../../config/dbConfig');
const { logger } = require('../../../utils/logger');

const jobConfig = {
  name: 'verify-flow-recurrence',
  description: 'Verifies all flows have active repeatable jobs and restores missing ones',
  queue: 'health-check-queue',
  cronExpression: '*/30 * * * *', // Every 30 minutes - FIXED INTERVAL (not configurable)
  data: {
    type: 'verify-flow-recurrence',
    frequency: '30min'
  },
  options: {
    priority: 5,
    attempts: 2,
    backoff: {
      type: 'fixed',
      delay: 5000,
    },
    removeOnComplete: 50,
    removeOnFail: 10,
    timeout: 300000 // 5 minutes timeout for verification
  }
};

/**
 * Process verification job
 * Phase 2.1: Checks all flows have active repeatable jobs and restores missing ones
 */
async function processJob(job) {
  try {
    console.log('🔍 Verifying flow recurrence...');
    
    // Get all active flows from database
    const query = `
      SELECT flow_id, execution_interval, interval_cron, schedule_time, timezone
      FROM flow_metadata
      WHERE status IN ('created', 'running') AND execution_interval IS NOT NULL
    `;
    const result = await pool.query(query);
    
    const flows = result.rows;
    console.log(`📊 Found ${flows.length} active flows to verify`);
    
    // Get all repeatable jobs from BullMQ
    const repeatableJobs = await flowSchedulerQueue.getRepeatableJobs();
    const repeatableKeys = new Set(repeatableJobs.map(rj => rj.key));
    
    let verifiedCount = 0;
    let restoredCount = 0;
    let errorCount = 0;
    const errors = [];
    
    for (const flow of flows) {
      const expectedKey = `flow-repeatable-${flow.flow_id}`;
      
      if (repeatableKeys.has(expectedKey)) {
        verifiedCount++;
      } else {
        console.warn(`⚠️ Flow ${flow.flow_id} missing repeatable job - restoring...`);
        try {
          const restored = await flowManager.verifyAndRestoreFlowSchedule(flow.flow_id);
          if (restored) {
            restoredCount++;
          } else {
            errorCount++;
            errors.push({ flowId: flow.flow_id, error: 'Restoration failed' });
          }
        } catch (error) {
          errorCount++;
          errors.push({ flowId: flow.flow_id, error: error.message });
          console.error(`❌ Error restoring flow ${flow.flow_id}:`, error);
        }
      }
    }
    
    console.log(`✅ Verification complete: ${verifiedCount} verified, ${restoredCount} restored, ${errorCount} errors`);
    
    // Log metrics for monitoring
    logger.info('Flow recurrence verification completed', {
      type: 'flow_verification',
      verified: verifiedCount,
      restored: restoredCount,
      errors: errorCount,
      total: flows.length,
      timestamp: new Date().toISOString()
    });
    
    // If there were errors, log them
    if (errors.length > 0) {
      logger.warn('Flow recurrence verification errors', {
        type: 'flow_verification_errors',
        errors: errors,
        timestamp: new Date().toISOString()
      });
    }
    
    return {
      success: true,
      verified: verifiedCount,
      restored: restoredCount,
      errors: errorCount,
      total: flows.length,
      errorDetails: errors.length > 0 ? errors : undefined,
      timestamp: new Date().toISOString()
    };
    
  } catch (error) {
    console.error('❌ Error verifying flow recurrence:', error);
    
    // Alert AND log on failure (as per requirements)
    logger.error('Flow recurrence verification failed', {
      error: error.message,
      stack: error.stack,
      timestamp: new Date().toISOString()
    });
    
    // Phase 2.5: Send alert notification for verification failure
    const alertManager = require('../../../services/alerting/alert-manager');
    try {
      await alertManager.createAlert({
        type: 'flow-verification-failure',
        category: 'system',
        severity: 'critical',
        title: 'Flow Recurrence Verification Failed',
        message: `Flow recurrence verification encountered an error: ${error.message}`,
        context_data: {
          error: error.message,
          stack: error.stack,
          timestamp: new Date().toISOString()
        },
        source: 'verify-flow-recurrence'
      });
    } catch (alertError) {
      logger.warn('Failed to create alert for verification failure', { error: alertError.message });
    }
    
    return {
      success: false,
      error: error.message,
      timestamp: new Date().toISOString()
    };
  }
}

module.exports = { processJob, jobConfig };

