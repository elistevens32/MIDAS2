/**
 * Daily database cleanup provider
 * Queue: health-check-queue
 * Phase 2.5 - Cleanup Logic Enhancement
 */

const { healthCheckQueue } = require('../../queues');
const pool = require('../../../config/dbConfig');

const DEFAULT_MODE = 'deep';

function normalizeMode(mode = DEFAULT_MODE) {
  const normalized = String(mode || DEFAULT_MODE).toLowerCase();
  return normalized === 'light' ? 'light' : DEFAULT_MODE;
}

/**
 * Cleanup flow execution history older than 7 days
 * Phase 2.5: Flow Execution History Cleanup
 */
async function cleanupFlowExecutionHistory(options) {
  try {
    console.log('🧹 Cleaning up flow execution history...');

    if (!options.executeDeletes) {
      console.log('ℹ️ Light mode or dry run — skipping deletion for flow execution history');
      return {
        success: true,
        recordsDeleted: 0,
        table: 'flow_execution_history',
        retention: '7 days',
        skipped: true,
        mode: options.mode
      };
    }
    
    // Delete records older than 7 days
    const query = `
      DELETE FROM flow_execution_history 
      WHERE created_at < NOW() - INTERVAL '7 days'
    `;
    
    const result = await pool.query(query);
    
    console.log(`✅ Cleaned up ${result.rowCount} old flow execution history records`);
    
    return {
      success: true,
      recordsDeleted: result.rowCount,
      table: 'flow_execution_history',
      retention: '7 days',
      skipped: false,
      mode: options.mode
    };
    
  } catch (error) {
    console.error('❌ Error cleaning up flow execution history:', error);
    return {
      success: false,
      error: error.message,
      table: 'flow_execution_history',
      mode: options.mode
    };
  }
}

/**
 * Cleanup old job executions
 * Clean up completed/failed jobs older than 7 days
 */
async function cleanupJobExecutions(options) {
  try {
    console.log('🧹 Cleaning up old job executions...');

    if (!options.executeDeletes) {
      console.log('ℹ️ Light mode or dry run — skipping deletion for job executions');
      return {
        success: true,
        recordsDeleted: 0,
        table: 'job_executions',
        retention: '7 days',
        skipped: true,
        mode: options.mode
      };
    }
    
    const query = `
      DELETE FROM job_executions 
      WHERE created_at < NOW() - INTERVAL '7 days'
      AND status IN ('completed', 'failed')
    `;
    
    const result = await pool.query(query);
    
    console.log(`✅ Cleaned up ${result.rowCount} old job execution records`);
    
    return {
      success: true,
      recordsDeleted: result.rowCount,
      table: 'job_executions',
      retention: '7 days',
      skipped: false,
      mode: options.mode
    };
    
  } catch (error) {
    console.error('❌ Error cleaning up job executions:', error);
    return {
      success: false,
      error: error.message,
      table: 'job_executions',
      mode: options.mode
    };
  }
}

/**
 * Cleanup old flow metadata
 * Clean up completed/cancelled/failed flows older than 90 days
 */
async function cleanupFlowMetadata(options) {
  try {
    console.log('🧹 Cleaning up old flow metadata...');

    if (!options.executeDeletes) {
      console.log('ℹ️ Light mode or dry run — skipping deletion for flow metadata');
      return {
        success: true,
        recordsDeleted: 0,
        table: 'flow_metadata',
        retention: '90 days',
        skipped: true,
        mode: options.mode
      };
    }
    
    const query = `
      DELETE FROM flow_metadata 
      WHERE created_at < NOW() - INTERVAL '90 days'
      AND status IN ('completed', 'cancelled', 'failed')
    `;
    
    const result = await pool.query(query);
    
    console.log(`✅ Cleaned up ${result.rowCount} old flow metadata records`);
    
    return {
      success: true,
      recordsDeleted: result.rowCount,
      table: 'flow_metadata',
      retention: '90 days',
      skipped: false,
      mode: options.mode
    };
    
  } catch (error) {
    console.error('❌ Error cleaning up flow metadata:', error);
    return {
      success: false,
      error: error.message,
      table: 'flow_metadata',
      mode: options.mode
    };
  }
}

/**
 * Cleanup orphaned flow providers
 * Delete flow providers whose parent flow no longer exists
 */
async function cleanupOrphanedProviders(options) {
  try {
    console.log('🧹 Cleaning up orphaned flow providers...');

    if (!options.executeDeletes) {
      console.log('ℹ️ Light mode or dry run — skipping deletion for orphaned providers');
      return {
        success: true,
        recordsDeleted: 0,
        table: 'flow_providers',
        type: 'orphaned',
        skipped: true,
        mode: options.mode
      };
    }
    
    const query = `
      DELETE FROM flow_providers
      WHERE flow_id NOT IN (SELECT flow_id FROM flow_metadata)
    `;
    
    const result = await pool.query(query);
    
    console.log(`✅ Cleaned up ${result.rowCount} orphaned flow provider records`);
    
    return {
      success: true,
      recordsDeleted: result.rowCount,
      table: 'flow_providers',
      type: 'orphaned',
      skipped: false,
      mode: options.mode
    };
    
  } catch (error) {
    console.error('❌ Error cleaning up orphaned providers:', error);
    return {
      success: false,
      error: error.message,
      table: 'flow_providers',
      mode: options.mode
    };
  }
}

module.exports = {
  jobConfig: {
    name: 'daily-db-cleanup',
    description: 'Daily database cleanup provider',
    queue: 'health-check-queue',
    data: {
      type: 'health-check',
      script: 'daily-db-cleanup.js'
    },
    options: {
      priority: 2,
      attempts: 3
    }
  },
  
  createJobs: async function(parameters = {}, flowId = null) {
    try {
      console.log(`🚀 Provider 'daily-db-cleanup' executed for Flow ${flowId}`);

      const mode = normalizeMode(parameters.mode || DEFAULT_MODE);
      const dryRun = Boolean(parameters.dryRun);
      const executeDeletes = mode === 'deep' && !dryRun;
      const cleanupOptions = { mode, dryRun, executeDeletes };
      
      // Phase 2.5: Perform actual cleanup operations
      const startTime = Date.now();
      
      console.log('\n📊 Phase 2.5: Starting database cleanup operations...');
      console.log(`   Mode: ${mode}`);
      console.log(`   Dry Run: ${dryRun}`);
      console.log(`   Execute Deletes: ${executeDeletes}`);
      
      const cleanupResults = {
        flowExecutionHistory: await cleanupFlowExecutionHistory(cleanupOptions),
        jobExecutions: await cleanupJobExecutions(cleanupOptions),
        flowMetadata: await cleanupFlowMetadata(cleanupOptions),
        orphanedProviders: await cleanupOrphanedProviders(cleanupOptions),
        timestamp: new Date().toISOString(),
        mode,
        dryRun,
        executeDeletes
      };
      
      const duration = Date.now() - startTime;
      
      // Calculate totals
      const totalRecordsDeleted = Object.values(cleanupResults)
        .filter(r => r.success && r.recordsDeleted)
        .reduce((sum, r) => sum + r.recordsDeleted, 0);
      
      console.log(`\n✅ Phase 2.5: Database cleanup completed in ${duration}ms`);
      console.log(`📊 Total records deleted: ${totalRecordsDeleted}`);
      console.log('Summary:', cleanupResults);
      cleanupResults.totalRecordsDeleted = totalRecordsDeleted;
      
      // Log cleanup results
      await logCleanupResults(cleanupResults, duration);
      
      return {
        success: true,
        totalJobsCreated: 1,
        failedJobs: 0,
        duration,
        cleanupResults,
        totalRecordsDeleted,
        mode,
        dryRun
      };
      
    } catch (error) {
      console.error(`❌ Provider 'daily-db-cleanup' failed:`, error);
      
      return {
        success: false,
        totalJobsCreated: 0,
        failedJobs: 1,
        error: error.message
      };
    }
  }
};

/**
 * Log cleanup results to the database
 */
async function logCleanupResults(results, duration) {
  try {
    // Check if cleanup_logs table exists
    const tableExists = await pool.query(`
      SELECT EXISTS (
        SELECT FROM information_schema.tables 
        WHERE table_schema = 'public' AND table_name = 'cleanup_logs'
      )
    `);
    
    if (!tableExists.rows[0].exists) {
      console.log('⚠️  cleanup_logs table does not exist, skipping log');
      return;
    }
    
    // Insert cleanup log
    await pool.query(`
      INSERT INTO cleanup_logs (
        operation_type,
        records_deleted,
        cleanup_details,
        duration_ms,
        created_at
      ) VALUES ($1, $2, $3, $4, NOW())
    `, [
      'daily-db-cleanup',
      results.totalRecordsDeleted || 0,
      JSON.stringify(results),
      duration
    ]);
    
    console.log('📝 Cleanup results logged to database');
    
  } catch (error) {
    console.error('⚠️  Error logging cleanup results:', error.message);
  }
}
