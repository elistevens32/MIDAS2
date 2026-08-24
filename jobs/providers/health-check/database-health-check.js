/**
 * Database Health Check Provider
 * 
 * Performs comprehensive database health checks
 * Runs every 5 minutes
 */

const pool = require('../../../config/dbConfig');
const moment = require('moment-timezone');
const { healthCheckQueue } = require('../../queues');
const alertManager = require('../../../services/alerting/alert-manager');

const DEFAULT_MODE = 'deep';
const MODE_CHECKS = {
  light: ['connection-test', 'active-connections'],
  deep: ['connection-test', 'query-performance', 'table-sizes', 'active-connections']
};

function normalizeMode(mode = DEFAULT_MODE) {
  const normalized = String(mode || DEFAULT_MODE).toLowerCase();
  return MODE_CHECKS[normalized] ? normalized : DEFAULT_MODE;
}

function resolveChecks(mode, requestedChecks) {
  if (Array.isArray(requestedChecks) && requestedChecks.length > 0) {
    return requestedChecks;
  }

  const normalizedMode = normalizeMode(mode);
  return MODE_CHECKS[normalizedMode] || MODE_CHECKS[DEFAULT_MODE];
}

const jobConfig = {
  name: 'database-health-check',
  description: 'Comprehensive database health monitoring',
  queue: 'health-check-queue',
  cronExpression: '*/5 * * * *', // Every 5 minutes
  data: {
    type: 'database-health-check',
    mode: DEFAULT_MODE,
    checks: MODE_CHECKS[DEFAULT_MODE]
  },
  options: {
    removeOnComplete: 20,
    removeOnFail: 10,
    attempts: 2,
    timeout: 30000
  }
};

async function processJob(job) {
  const mode = normalizeMode(job.data.mode);
  const checks = resolveChecks(mode, job.data.checks);
  const results = [];
  const startTime = Date.now();
  
  console.log(`🏥 Starting database health check (mode: ${mode})`);
  console.log(`📋 Checks to perform: ${checks.join(', ')}`);
  
  try {
    // Connection Test
    if (checks.includes('connection-test')) {
      console.log('🔌 Testing database connection...');
      const connectionStart = Date.now();
      
      try {
        const connectionResult = await pool.query('SELECT NOW() as current_time, version() as db_version');
        const connectionTime = Date.now() - connectionStart;
        
        results.push({
          check: 'connection-test',
          success: true,
          responseTime: connectionTime,
          dbVersion: connectionResult.rows[0].db_version,
          currentTime: connectionResult.rows[0].current_time,
          message: `Connection successful (${connectionTime}ms)`
        });
      } catch (error) {
        const connectionTime = Date.now() - connectionStart;
        
        // Phase 2: Alert on connection failure
        try {
          await alertManager.createAlert({
            type: 'database-health-check-connection-failure',
            severity: 'critical',
            title: 'Database Health Check - Connection Failed',
            message: `Database connection test failed. Error: ${error.message}. Database is not accessible. All database operations will fail.`,
            context: {
              provider: 'database-health-check',
              check: 'connection-test',
              error: error.message,
              responseTime: connectionTime,
              mode,
              timestamp: moment().toISOString()
            }
          });
        } catch (alertError) {
          console.error('Failed to create database connection failure alert:', alertError.message);
        }
        
        results.push({
          check: 'connection-test',
          success: false,
          error: error.message,
          responseTime: connectionTime,
          message: `Connection failed: ${error.message}`
        });
      }
    }
    
    // Query Performance Test
    if (checks.includes('query-performance')) {
      console.log('⚡ Testing query performance...');
      const queryStart = Date.now();
      
      const performanceResult = await pool.query(`
        SELECT 
          COUNT(*) as total_tables,
          SUM(pg_total_relation_size(schemaname||'.'||tablename)) as total_size_bytes
        FROM pg_tables 
        WHERE schemaname = 'public'
      `);
      
      const queryTime = Date.now() - queryStart;
      const totalSizeMB = Math.round(performanceResult.rows[0].total_size_bytes / 1024 / 1024);
      
      // Phase 2: Alert on degraded query performance
      if (queryTime > 5000) { // 5 seconds threshold
        try {
          await alertManager.createAlert({
            type: 'database-health-check-query-performance-degraded',
            severity: 'warning',
            title: 'Database Health Check - Query Performance Degraded',
            message: `Database query performance test took ${queryTime}ms. This exceeds normal performance threshold. Database may be under load or experiencing issues.`,
            context: {
              provider: 'database-health-check',
              check: 'query-performance',
              responseTime: queryTime,
              totalTables: performanceResult.rows[0].total_tables,
              totalSizeMB,
              mode,
              timestamp: moment().toISOString()
            }
          });
        } catch (alertError) {
          console.error('Failed to create database query performance alert:', alertError.message);
        }
      }
      
      results.push({
        check: 'query-performance',
        success: true,
        responseTime: queryTime,
        totalTables: performanceResult.rows[0].total_tables,
        totalSizeMB,
        message: `Query completed in ${queryTime}ms`
      });
    }
    
    // Table Sizes Check
    if (checks.includes('table-sizes')) {
      console.log('📊 Checking table sizes...');
      
      const tableSizesResult = await pool.query(`
        SELECT 
          tablename,
          pg_size_pretty(pg_total_relation_size(schemaname||'.'||tablename)) as size,
          pg_total_relation_size(schemaname||'.'||tablename) as size_bytes
        FROM pg_tables 
        WHERE schemaname = 'public'
        ORDER BY pg_total_relation_size(schemaname||'.'||tablename) DESC
        LIMIT 10
      `);
      
      const largeTables = tableSizesResult.rows.filter(row => row.size_bytes > 100 * 1024 * 1024); // > 100MB
      const totalSizeMB = tableSizesResult.rows.reduce((sum, row) => sum + (row.size_bytes || 0), 0) / 1024 / 1024;
      
      // Phase 2: Alert on excessive table size
      if (totalSizeMB > 10000) { // 10GB threshold
        try {
          await alertManager.createAlert({
            type: 'database-health-check-table-size-excessive',
            severity: 'warning',
            title: 'Database Health Check - Table Size Excessive',
            message: `Database total size is ${Math.round(totalSizeMB)}MB across ${tableSizesResult.rows.length} tables. Large tables may impact query performance.`,
            context: {
              provider: 'database-health-check',
              check: 'table-sizes',
              totalSizeMB: Math.round(totalSizeMB),
              totalTables: tableSizesResult.rows.length,
              mode,
              timestamp: moment().toISOString()
            }
          });
        } catch (alertError) {
          console.error('Failed to create database table size alert:', alertError.message);
        }
      }
      
      results.push({
        check: 'table-sizes',
        success: true,
        totalTables: tableSizesResult.rows.length,
        largeTables: largeTables.length,
        largestTables: tableSizesResult.rows.slice(0, 5),
        message: `Found ${tableSizesResult.rows.length} tables, ${largeTables.length} large tables`
      });
    }
    
    // Active Connections Check
    if (checks.includes('active-connections')) {
      console.log('🔗 Checking active connections...');
      
      const connectionsResult = await pool.query(`
        SELECT 
          COUNT(*) as total_connections,
          COUNT(CASE WHEN state = 'active' THEN 1 END) as active_connections,
          COUNT(CASE WHEN state = 'idle' THEN 1 END) as idle_connections
        FROM pg_stat_activity 
        WHERE datname = current_database()
      `);
      
      const maxConnectionsResult = await pool.query('SHOW max_connections');
      const maxConnections = parseInt(maxConnectionsResult.rows[0].max_connections);
      const totalConnections = connectionsResult.rows[0].total_connections;
      const activeConnections = connectionsResult.rows[0].active_connections;
      const connectionUsage = (totalConnections / maxConnections) * 100;
      const usagePercent = Math.round(connectionUsage * 100) / 100;
      
      // Phase 2: Alert on connection pool exhaustion
      if (usagePercent >= 85) {
        try {
          await alertManager.createAlert({
            type: 'database-health-check-connection-pool-exhaustion',
            severity: 'critical',
            title: 'Database Health Check - Connection Pool Exhaustion',
            message: `Database has ${totalConnections} active connections out of ${maxConnections} maximum. Connection pool is nearly exhausted. New connections may be rejected.`,
            context: {
              provider: 'database-health-check',
              check: 'active-connections',
              activeConnections: totalConnections,
              maxConnections,
              usagePercent,
              mode,
              timestamp: moment().toISOString()
            }
          });
        } catch (alertError) {
          console.error('Failed to create database connection pool alert:', alertError.message);
        }
      }
      
      results.push({
        check: 'active-connections',
        success: true,
        totalConnections,
        activeConnections,
        idleConnections: connectionsResult.rows[0].idle_connections,
        maxConnections,
        connectionUsagePercent: usagePercent,
        message: `${totalConnections}/${maxConnections} connections used (${Math.round(connectionUsage)}%)`
      });
    }
    
    const totalTime = Date.now() - startTime;
    const successCount = results.filter(r => r.success).length;
    const failedCount = results.length - successCount;
    
    // Phase 2: Alert on partial failure
    if (failedCount > 0 && failedCount < results.length) {
      try {
        const failedChecks = results.filter(r => r.success === false).map(r => r.check);
        await alertManager.createAlert({
          type: 'database-health-check-partial-failure',
          severity: 'warning',
          title: 'Database Health Check - Partial Check Failure',
          message: `Database health check completed with ${failedCount} of ${results.length} checks failing. Some health metrics are unavailable.`,
          context: {
            provider: 'database-health-check',
            failedCount,
            totalCount: results.length,
            failedChecks,
            results,
            mode,
            timestamp: moment().toISOString()
          }
        });
      } catch (alertError) {
        console.error('Failed to create database partial failure alert:', alertError.message);
      }
    }
    
    const result = {
      success: successCount === results.length,
      checksPerformed: results.length,
      checksPassed: successCount,
      totalTime,
      timestamp: moment().toISOString(),
      mode,
      results,
      message: `Database health check completed: ${successCount}/${results.length} checks passed (${totalTime}ms)`
    };
    
    console.log(`✅ Database health check completed: ${result.message}`);
    return result;
    
  } catch (error) {
    console.error('❌ Error during database health check:', error);
    throw error;
  }
}

module.exports = {
  jobConfig,
  processJob,
  /**
   * Create a database health check job with support for light/deep modes.
   * Parameters:
   *  - mode: 'light' | 'deep'
   *  - checks: optional array to override default checks
   *  - dryRun: optional flag (logged only)
   */
  createJobs: async function(parameters = {}, flowId = null, overrideOptions = {}) {
    try {
      const mode = normalizeMode(parameters.mode || jobConfig.data.mode);
      const checks = resolveChecks(mode, parameters.checks);

      const jobData = {
        ...jobConfig.data,
        ...parameters,
        mode,
        checks,
        flowId,
        requestedAt: new Date().toISOString()
      };

      const job = await healthCheckQueue.add(
        jobConfig.name,
        jobData,
        {
          ...jobConfig.options,
          ...overrideOptions
        }
      );

      console.log(`✅ Scheduled database health check job (${mode}) - ID: ${job.id}`);

      return {
        success: true,
        totalJobsCreated: 1,
        failedJobs: 0,
        jobs: [job],
        mode,
        checks
      };
    } catch (error) {
      console.error('❌ Failed to schedule database health check job:', error);
      return {
        success: false,
        totalJobsCreated: 0,
        failedJobs: 1,
        error: error.message
      };
    }
  }
};
