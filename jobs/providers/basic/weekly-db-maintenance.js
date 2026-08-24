/**
 * Weekly Database Maintenance Provider
 * 
 * Performs weekly database maintenance tasks
 * Runs weekly on Sundays at 3:00 AM EST
 */

const pool = require('../../../config/dbConfig');
const moment = require('moment-timezone');
const alertManager = require('../../../services/alerting/alert-manager');

const jobConfig = {
  name: 'weekly-db-maintenance',
  description: 'Weekly database maintenance tasks',
  queue: 'basic-queue',
  cronExpression: '0 3 * * 0', // Weekly on Sunday at 3:00 AM EST
  data: {
    type: 'db-maintenance',
    tasks: [
      'analyze-tables',
      'vacuum-tables',
      'update-statistics'
    ]
  },
  options: {
    removeOnComplete: 5,
    removeOnFail: 3,
    attempts: 2
  }
};

async function processJob(job) {
  const { tasks } = job.data;
  const results = [];
  const timestamp = moment.tz('America/New_York').toISOString();
  
  console.log(`🔧 Starting weekly database maintenance`);
  console.log(`📋 Tasks to perform: ${tasks.join(', ')}`);
  
  try {
    // Analyze tables
    if (tasks.includes('analyze-tables')) {
      try {
        console.log('📊 Analyzing database tables...');
        const analyzeResult = await pool.query(`
          SELECT schemaname, tablename, 
                 pg_size_pretty(pg_total_relation_size(schemaname||'.'||tablename)) as size
          FROM pg_tables 
          WHERE schemaname = 'public'
          ORDER BY pg_total_relation_size(schemaname||'.'||tablename) DESC
          LIMIT 10
        `);
        
        results.push({
          task: 'analyze-tables',
          success: true,
          tablesAnalyzed: analyzeResult.rows.length,
          message: `Analyzed ${analyzeResult.rows.length} tables`
        });
      } catch (error) {
        console.error('❌ Table analysis failed:', error);
        await alertManager.createAlert({
          type: 'db-maintenance-analyze-failure',
          category: 'database',
          severity: 'warning',
          title: 'Weekly DB Maintenance - Table Analysis Failed',
          message: `Table analysis task failed during weekly maintenance. Error: ${error.message}. Other tasks may have completed successfully.`,
          context_data: {
            provider: 'weekly-db-maintenance',
            task: 'analyze-tables',
            error: error.message,
            completedTasks: results.length,
            timestamp
          },
          source: 'weekly-db-maintenance'
        });
        results.push({
          task: 'analyze-tables',
          success: false,
          error: error.message
        });
      }
    }
    
    // Vacuum tables
    if (tasks.includes('vacuum-tables')) {
      try {
        console.log('🧹 Vacuuming database tables...');
        const vacuumResult = await pool.query('VACUUM ANALYZE');
        
        results.push({
          task: 'vacuum-tables',
          success: true,
          message: 'Vacuum completed successfully'
        });
      } catch (error) {
        console.error('❌ Vacuum operation failed:', error);
        await alertManager.createAlert({
          type: 'db-maintenance-vacuum-failure',
          category: 'database',
          severity: 'critical',
          title: 'Weekly DB Maintenance - Vacuum Operation Failed',
          message: `VACUUM ANALYZE operation failed during weekly maintenance. Error: ${error.message}. Database performance may degrade without regular vacuuming.`,
          context_data: {
            provider: 'weekly-db-maintenance',
            task: 'vacuum-tables',
            error: error.message,
            completedTasks: results.length,
            timestamp
          },
          source: 'weekly-db-maintenance'
        });
        results.push({
          task: 'vacuum-tables',
          success: false,
          error: error.message
        });
      }
    }
    
    // Update statistics
    if (tasks.includes('update-statistics')) {
      try {
        console.log('📈 Updating database statistics...');
        const statsResult = await pool.query('ANALYZE');
        
        results.push({
          task: 'update-statistics',
          success: true,
          message: 'Statistics updated successfully'
        });
      } catch (error) {
        console.error('❌ Statistics update failed:', error);
        await alertManager.createAlert({
          type: 'db-maintenance-stats-failure',
          category: 'database',
          severity: 'warning',
          title: 'Weekly DB Maintenance - Statistics Update Failed',
          message: `ANALYZE operation failed during weekly maintenance. Error: ${error.message}. Query planner may use outdated statistics.`,
          context_data: {
            provider: 'weekly-db-maintenance',
            task: 'update-statistics',
            error: error.message,
            completedTasks: results.length,
            timestamp
          },
          source: 'weekly-db-maintenance'
        });
        results.push({
          task: 'update-statistics',
          success: false,
          error: error.message
        });
      }
    }
    
    // Check for partial completion
    const completedCount = results.filter(r => r.success).length;
    const totalCount = tasks.length;
    
    if (completedCount < totalCount) {
      await alertManager.createAlert({
        type: 'db-maintenance-partial-completion',
        category: 'database',
        severity: 'warning',
        title: 'Weekly DB Maintenance - Partial Task Completion',
        message: `Weekly maintenance completed ${completedCount} of ${totalCount} tasks. Some tasks may have failed or been skipped.`,
        context_data: {
          provider: 'weekly-db-maintenance',
          completedTasks: completedCount,
          totalTasks: totalCount,
          results: results,
          timestamp
        },
        source: 'weekly-db-maintenance'
      });
    }
    
    const result = {
      success: completedCount > 0,
      tasksCompleted: completedCount,
      totalTasks: totalCount,
      results: results,
      message: `Completed ${completedCount} of ${totalCount} maintenance tasks`
    };
    
    console.log(`✅ Database maintenance completed: ${result.message}`);
    return result;
    
  } catch (error) {
    console.error('❌ Error during database maintenance:', error);
    
    // Database connection failure alert
    await alertManager.createAlert({
      type: 'db-maintenance-connection-failure',
      category: 'database',
      severity: 'critical',
      title: 'Weekly DB Maintenance - Database Connection Failed',
      message: `Weekly database maintenance failed to connect to PostgreSQL. Error: ${error.message}. This prevents all maintenance tasks from executing.`,
      context_data: {
        provider: 'weekly-db-maintenance',
        error: error.message,
        stack: error.stack,
        tasks: tasks,
        timestamp
      },
      source: 'weekly-db-maintenance'
    });
    
    throw error;
  }
}

module.exports = {
  jobConfig,
  processJob
};
