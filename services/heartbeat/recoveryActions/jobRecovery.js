const pool = require('../../../config/dbConfig');
// Phase 2.8: Fixed import - use alerting utility instead of non-existent simpleAlertManager
const { sendAlert } = require('../../../utils/alerting');

/**
 * Job Recovery Actions
 * 
 * Provides basic recovery actions for common job failures
 * Integrates with the existing heartbeat recovery system
 */

class JobRecoveryActions {
  
  constructor() {
    // Phase 2.8: Removed SimpleAlertManager - use sendAlert from utils/alerting.js
  }
  
  /**
   * Clear stuck jobs recovery action
   */
  async clearStuckJobs() {
    try {
      console.log('🔧 Recovery Action: Clearing stuck jobs...');
      
      // Find jobs that have been running for more than 2 hours
      const query = `
        UPDATE job_executions 
        SET 
          status = 'failed',
          error_message = 'Job cleared due to timeout (recovery action)',
          completed_at = NOW(),
          duration_ms = EXTRACT(EPOCH FROM (NOW() - started_at)) * 1000
        WHERE status = 'running' 
        AND started_at < NOW() - INTERVAL '2 hours'
      `;
      
      const result = await pool.query(query);
      
      if (result.rowCount > 0) {
        console.log(`✅ Cleared ${result.rowCount} stuck jobs`);
        
        // Phase 2.8: Use sendAlert from utils/alerting.js
        await sendAlert({
          type: 'recovery_action',
          category: 'system',
          severity: 'warning',
          title: 'Recovery Action: Cleared Stuck Jobs',
          message: `Recovery Action: Cleared ${result.rowCount} stuck jobs`,
          context_data: { action: 'clear_stuck_jobs', count: result.rowCount },
          source: 'job-recovery'
        });
        
        return {
          success: true,
          message: `Cleared ${result.rowCount} stuck jobs`,
          count: result.rowCount
        };
      } else {
        console.log('✅ No stuck jobs found to clear');
        return {
          success: true,
          message: 'No stuck jobs found',
          count: 0
        };
      }
      
    } catch (error) {
      console.error('❌ Error clearing stuck jobs:', error);
      return {
        success: false,
        error: error.message
      };
    }
  }
  
  /**
   * Reset failed job retry counts
   */
  async resetFailedJobRetries() {
    try {
      console.log('🔧 Recovery Action: Resetting failed job retry counts...');
      
      // Reset retry counts for jobs that have been failing for more than 1 hour
      const query = `
        UPDATE job_executions 
        SET retry_count = 0, updated_at = NOW()
        WHERE status = 'failed' 
        AND retry_count > 0
        AND created_at < NOW() - INTERVAL '1 hour'
      `;
      
      const result = await pool.query(query);
      
      if (result.rowCount > 0) {
        console.log(`✅ Reset retry counts for ${result.rowCount} failed jobs`);
        
        // Phase 2.8: Use sendAlert from utils/alerting.js
        await sendAlert({
          type: 'recovery_action',
          category: 'system',
          severity: 'info',
          title: 'Recovery Action: Reset Retry Counts',
          message: `Recovery Action: Reset retry counts for ${result.rowCount} failed jobs`,
          context_data: { action: 'reset_retry_counts', count: result.rowCount },
          source: 'job-recovery'
        });
        
        return {
          success: true,
          message: `Reset retry counts for ${result.rowCount} failed jobs`,
          count: result.rowCount
        };
      } else {
        console.log('✅ No failed jobs found to reset');
        return {
          success: true,
          message: 'No failed jobs found to reset',
          count: 0
        };
      }
      
    } catch (error) {
      console.error('❌ Error resetting failed job retries:', error);
      return {
        success: false,
        error: error.message
      };
    }
  }
  
  /**
   * Clean up old job execution records
   */
  async cleanupOldJobRecords() {
    try {
      console.log('🔧 Recovery Action: Cleaning up old job records...');
      
      // Delete job execution records older than 7 days
      const query = `
        DELETE FROM job_executions 
        WHERE created_at < NOW() - INTERVAL '7 days'
        AND status IN ('completed', 'failed')
      `;
      
      const result = await pool.query(query);
      
      if (result.rowCount > 0) {
        console.log(`✅ Cleaned up ${result.rowCount} old job records`);
        
        // Phase 2.8: Use sendAlert from utils/alerting.js
        await sendAlert({
          type: 'recovery_action',
          category: 'system',
          severity: 'info',
          title: 'Recovery Action: Cleaned Up Old Records',
          message: `Recovery Action: Cleaned up ${result.rowCount} old job records`,
          context_data: { action: 'cleanup_old_records', count: result.rowCount },
          source: 'job-recovery'
        });
        
        return {
          success: true,
          message: `Cleaned up ${result.rowCount} old job records`,
          count: result.rowCount
        };
      } else {
        console.log('✅ No old job records found to clean up');
        return {
          success: true,
          message: 'No old job records found',
          count: 0
        };
      }
      
    } catch (error) {
      console.error('❌ Error cleaning up old job records:', error);
      return {
        success: false,
        error: error.message
      };
    }
  }
  
  /**
   * Restart failed category executions
   */
  async restartFailedCategoryExecutions() {
    try {
      console.log('🔧 Recovery Action: Restarting failed category executions...');
      
      // Find category executions that failed in the last 24 hours
      const query = `
        SELECT category_name, execution_date, error_message
        FROM category_executions 
        WHERE status = 'failed' 
        AND execution_date >= CURRENT_DATE - INTERVAL '1 day'
        ORDER BY execution_date DESC
        LIMIT 5
      `;
      
      const result = await pool.query(query);
      
      if (result.rows.length > 0) {
        console.log(`⚠️ Found ${result.rows.length} failed category executions`);
        
        // Mark them as pending for retry
        for (const execution of result.rows) {
          const updateQuery = `
            UPDATE category_executions 
            SET 
              status = 'pending',
              error_message = NULL,
              started_at = NULL,
              completed_at = NULL,
              updated_at = NOW()
            WHERE category_name = $1 AND execution_date = $2
          `;
          
          await pool.query(updateQuery, [execution.category_name, execution.execution_date]);
        }
        
        // Phase 2.8: Use sendAlert from utils/alerting.js
        await sendAlert({
          type: 'recovery_action',
          category: 'system',
          severity: 'warning',
          title: 'Recovery Action: Restarted Category Executions',
          message: `Recovery Action: Restarted ${result.rows.length} failed category executions`,
          context_data: { action: 'restart_category_executions', count: result.rows.length },
          source: 'job-recovery'
        });
        
        return {
          success: true,
          message: `Restarted ${result.rows.length} failed category executions`,
          count: result.rows.length
        };
      } else {
        console.log('✅ No failed category executions found');
        return {
          success: true,
          message: 'No failed category executions found',
          count: 0
        };
      }
      
    } catch (error) {
      console.error('❌ Error restarting failed category executions:', error);
      return {
        success: false,
        error: error.message
      };
    }
  }
  
  /**
   * Get recovery action statistics
   */
  async getRecoveryStats() {
    try {
      const queries = {
        stuckJobs: `
          SELECT COUNT(*) as count
          FROM job_executions 
          WHERE status = 'running' 
          AND started_at < NOW() - INTERVAL '2 hours'
        `,
        failedJobs: `
          SELECT COUNT(*) as count
          FROM job_executions 
          WHERE status = 'failed' 
          AND created_at > NOW() - INTERVAL '24 hours'
        `,
        oldRecords: `
          SELECT COUNT(*) as count
          FROM job_executions 
          WHERE created_at < NOW() - INTERVAL '7 days'
          AND status IN ('completed', 'failed')
        `,
        failedCategories: `
          SELECT COUNT(*) as count
          FROM category_executions 
          WHERE status = 'failed' 
          AND execution_date >= CURRENT_DATE - INTERVAL '1 day'
        `
      };
      
      const stats = {};
      
      for (const [key, query] of Object.entries(queries)) {
        const result = await pool.query(query);
        stats[key] = parseInt(result.rows[0].count);
      }
      
      return stats;
      
    } catch (error) {
      console.error('❌ Error getting recovery stats:', error);
      return {};
    }
  }
  
  /**
   * Execute all recovery actions
   */
  async executeAllRecoveryActions() {
    try {
      console.log('🚀 Executing all job recovery actions...');
      
      const results = {
        clearStuckJobs: await this.clearStuckJobs(),
        resetRetries: await this.resetFailedJobRetries(),
        cleanupRecords: await this.cleanupOldJobRecords(),
        restartCategories: await this.restartFailedCategoryExecutions()
      };
      
      const totalActions = Object.values(results).filter(r => r.success).length;
      const totalCount = Object.values(results).reduce((sum, r) => sum + (r.count || 0), 0);
      
      console.log(`✅ Completed ${totalActions}/4 recovery actions, processed ${totalCount} items`);
      
      // Phase 2.8: Use sendAlert from utils/alerting.js
      await sendAlert({
        type: 'recovery_action',
        category: 'system',
        severity: 'info',
        title: 'Recovery Actions Complete',
        message: `Recovery Actions Complete: ${totalActions}/4 successful, ${totalCount} items processed`,
        context_data: { action: 'all_recovery_actions', results },
        source: 'job-recovery'
      });
      
      return {
        success: true,
        results,
        totalActions,
        totalCount
      };
      
    } catch (error) {
      console.error('❌ Error executing recovery actions:', error);
      return {
        success: false,
        error: error.message
      };
    }
  }
}

module.exports = JobRecoveryActions;
