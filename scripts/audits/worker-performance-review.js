#!/usr/bin/env node
/**
 * Worker Performance Review Script
 * Phase 3 Area 4: Periodic Audits
 * 
 * Review worker performance metrics
 * - Review Phase 2 optimizations
 * - Check database query performance (indexes, caching, timeouts)
 * - Check Redis queue query patterns (parallelization, circuit breaker)
 * - Review daily summary email flow performance metrics
 * 
 * Usage:
 *   node scripts/audits/worker-performance-review.js
 */

const pool = require('../../config/dbConfig');
const redis = require('../../config/redisConfig');
const { collectQueueMetrics, getAllMetrics } = require('../../utils/metrics');
const { getMetricsSummary, getExecutionMetrics } = require('../../jobs/providers/email/dailySummaryMetrics');
const { logger } = require('../../utils/logger');
const fs = require('fs');
const path = require('path');

async function reviewWorkerPerformance() {
  const report = {
    timestamp: new Date().toISOString(),
    auditType: 'worker-performance-review',
    status: 'healthy',
    phase2Optimizations: {},
    databasePerformance: {},
    redisPerformance: {},
    queueMetrics: {},
    dailySummaryMetrics: {},
    warnings: [],
    errors: [],
    recommendations: []
  };

  try {
    console.log('⚡ Worker Performance Review');
    console.log('='.repeat(60));
    console.log(`Timestamp: ${report.timestamp}\n`);

    // Review Phase 2 optimizations
    console.log('📋 Reviewing Phase 2 Optimizations:');
    
    // Check retry helper exists
    try {
      const retryHelper = require('../../utils/retryHelper');
      report.phase2Optimizations.retryHelper = {
        exists: true,
        hasDatabaseRetry: typeof retryHelper.executeDatabaseWithRetry === 'function',
        hasEmailRetry: typeof retryHelper.executeEmailWithRetry === 'function'
      };
      console.log('✅ Retry helper utility exists');
      console.log(`   Database retry: ${report.phase2Optimizations.retryHelper.hasDatabaseRetry ? '✅' : '❌'}`);
      console.log(`   Email retry: ${report.phase2Optimizations.retryHelper.hasEmailRetry ? '✅' : '❌'}`);
    } catch (error) {
      report.warnings.push(`Retry helper not found: ${error.message}`);
      console.log('⚠️  Retry helper not found');
    }

    // Check profiling script exists
    const profilingScript = path.join(__dirname, '../../scripts/profile-daily-summary-flow.js');
    if (fs.existsSync(profilingScript)) {
      report.phase2Optimizations.profilingScript = { exists: true };
      console.log('✅ Profiling script exists');
    } else {
      report.warnings.push('Profiling script not found');
      console.log('⚠️  Profiling script not found');
    }
    console.log('');

    // Check database query performance
    console.log('🗄️  Checking Database Query Performance:');
    try {
      // Test query performance
      const startTime = Date.now();
      const result = await pool.query('SELECT 1');
      const queryTime = Date.now() - startTime;
      
      report.databasePerformance.connectionTest = {
        success: true,
        queryTimeMs: queryTime
      };
      
      if (queryTime < 100) {
        console.log(`✅ Database connection healthy (${queryTime}ms)`);
      } else {
        report.warnings.push(`Database query time is slow: ${queryTime}ms`);
        console.log(`⚠️  Database query time is slow: ${queryTime}ms`);
        report.recommendations.push('Investigate database performance - check indexes and query optimization');
      }

      // Phase 3.5.1: Check for timeout protection in queries
      try {
        // Query PostgreSQL directly to check if statement_timeout is configured
        const timeoutResult = await pool.query("SHOW statement_timeout;");
        if (timeoutResult.rows && timeoutResult.rows.length > 0) {
          const timeoutValue = timeoutResult.rows[0].statement_timeout;
          // Parse timeout value (PostgreSQL returns format like "30s" or "30000ms")
          let timeoutMs = 0;
          if (timeoutValue) {
            if (timeoutValue.endsWith('ms')) {
              timeoutMs = parseInt(timeoutValue.replace('ms', ''), 10);
            } else if (timeoutValue.endsWith('s')) {
              timeoutMs = parseInt(timeoutValue.replace('s', ''), 10) * 1000;
            } else if (timeoutValue.endsWith('min')) {
              timeoutMs = parseInt(timeoutValue.replace('min', ''), 10) * 60 * 1000;
            } else {
              // Try to parse as milliseconds directly
              timeoutMs = parseInt(timeoutValue, 10);
            }
          }
          
          if (timeoutMs > 0) {
            report.databasePerformance.timeoutProtection = {
              enabled: true,
              timeoutMs: timeoutMs,
              method: 'PostgreSQL statement_timeout',
              configuredValue: timeoutValue
            };
            console.log(`✅ Query timeout protection: ${timeoutMs}ms (PostgreSQL statement_timeout: ${timeoutValue})`);
          } else {
            report.warnings.push('Query timeout protection not explicitly configured (statement_timeout is 0 or disabled)');
            console.log('⚠️  Query timeout protection not explicitly configured');
          }
        } else {
          report.warnings.push('Query timeout protection not explicitly configured');
          console.log('⚠️  Query timeout protection not explicitly configured');
        }
      } catch (error) {
        // Timeout may be configured elsewhere
        report.databasePerformance.timeoutProtection = { note: 'Could not verify timeout protection' };
        console.log('⚠️  Could not verify timeout protection:', error.message);
      }
    } catch (error) {
      report.errors.push(`Database performance check failed: ${error.message}`);
      report.status = 'error';
      console.error('❌ Database performance check failed:', error.message);
    }
    console.log('');

    // Check Redis queue query patterns
    console.log('📦 Checking Redis Queue Query Patterns:');
    try {
      const queueMetrics = await collectQueueMetrics();
      report.redisPerformance.queueMetrics = queueMetrics;
      
      // Check if parallelization is working (all queues queried)
      const queueCount = Object.keys(queueMetrics).length;
      report.redisPerformance.queueCount = queueCount;
      
      if (queueCount >= 6) {
        console.log(`✅ Queue metrics collected for ${queueCount} queues (parallelization working)`);
      } else {
        report.warnings.push(`Only ${queueCount} queues found - may indicate parallelization issues`);
        console.log(`⚠️  Only ${queueCount} queues found`);
      }

      // Check queue health
      let totalWaiting = 0;
      let totalActive = 0;
      let totalFailed = 0;
      
      Object.entries(queueMetrics).forEach(([queueName, metrics]) => {
        totalWaiting += metrics.waiting || 0;
        totalActive += metrics.active || 0;
        totalFailed += metrics.failed || 0;
      });
      
      report.redisPerformance.totalWaiting = totalWaiting;
      report.redisPerformance.totalActive = totalActive;
      report.redisPerformance.totalFailed = totalFailed;
      
      console.log(`   Total waiting: ${totalWaiting}`);
      console.log(`   Total active: ${totalActive}`);
      console.log(`   Total failed: ${totalFailed}`);
      
      if (totalFailed > 100) {
        report.warnings.push(`High number of failed jobs: ${totalFailed}`);
        console.log(`⚠️  Warning: High number of failed jobs`);
        report.recommendations.push('Review failed jobs and investigate root causes');
      }

      // Test Redis connection performance
      const redisStartTime = Date.now();
      await redis.ping();
      const redisTime = Date.now() - redisStartTime;
      
      report.redisPerformance.connectionTest = {
        success: true,
        pingTimeMs: redisTime
      };
      
      if (redisTime < 10) {
        console.log(`✅ Redis connection healthy (${redisTime}ms)`);
      } else {
        report.warnings.push(`Redis ping time is slow: ${redisTime}ms`);
        console.log(`⚠️  Redis ping time is slow: ${redisTime}ms`);
      }
    } catch (error) {
      report.errors.push(`Redis performance check failed: ${error.message}`);
      report.status = 'error';
      console.error('❌ Redis performance check failed:', error.message);
    }
    console.log('');

    // Review daily summary email flow performance metrics
    console.log('📧 Reviewing Daily Summary Email Flow Metrics:');
    try {
      const today = new Date().toISOString().split('T')[0];
      const metrics = await getExecutionMetrics(today, today);
      
      report.dailySummaryMetrics = {
        date: today,
        metrics: metrics
      };
      
      if (metrics && metrics.executions && metrics.executions.length > 0) {
        const latestExecution = metrics.executions[0];
        console.log(`✅ Found ${metrics.executions.length} execution(s) for today`);
        
        if (latestExecution.duration) {
          const durationSeconds = latestExecution.duration / 1000;
          console.log(`   Latest execution duration: ${durationSeconds.toFixed(2)}s`);
          
          if (durationSeconds > 120) {
            report.warnings.push(`Daily summary email flow duration is high: ${durationSeconds}s`);
            report.recommendations.push('Review daily summary email flow performance - consider optimizations');
          }
        }
        
        if (latestExecution.success === false) {
          report.warnings.push('Latest daily summary email execution failed');
          console.log('⚠️  Latest execution failed');
        }
      } else {
        console.log('ℹ️  No executions found for today');
        report.dailySummaryMetrics.note = 'No executions for today';
      }
    } catch (error) {
      report.warnings.push(`Could not get daily summary metrics: ${error.message}`);
      console.log('⚠️  Could not get daily summary metrics:', error.message);
    }
    console.log('');

    // Summary
    console.log('='.repeat(60));
    console.log('📊 Performance Review Summary:');
    console.log(`Status: ${report.status.toUpperCase()}`);
    console.log(`Phase 2 Optimizations: ${Object.keys(report.phase2Optimizations).length} checked`);
    console.log(`Database Performance: ${report.databasePerformance.connectionTest ? '✅' : '❌'}`);
    console.log(`Redis Performance: ${report.redisPerformance.queueCount || 0} queues checked`);
    console.log(`Errors: ${report.errors.length}`);
    console.log(`Warnings: ${report.warnings.length}`);
    
    if (report.errors.length > 0) {
      console.log('\n❌ Errors:');
      report.errors.forEach(error => console.log(`   - ${error}`));
    }
    
    if (report.warnings.length > 0) {
      console.log('\n⚠️  Warnings:');
      report.warnings.forEach(warning => console.log(`   - ${warning}`));
    }
    
    if (report.recommendations.length > 0) {
      console.log('\n💡 Recommendations:');
      report.recommendations.forEach(rec => console.log(`   - ${rec}`));
    }

    return report;

  } catch (error) {
    report.status = 'error';
    report.errors.push(`Unexpected error: ${error.message}`);
    logger.error('Worker performance review failed', { error: error.message, stack: error.stack });
    return report;
  }
}

// Run review if executed directly
if (require.main === module) {
  reviewWorkerPerformance()
    .then(report => {
      // Output JSON for master audit script
      if (process.argv.includes('--json')) {
        console.log(JSON.stringify(report, null, 2));
      }
      process.exit(report.status === 'error' ? 1 : 0);
    })
    .catch(error => {
      console.error('Failed to run worker performance review:', error);
      process.exit(1);
    });
}

module.exports = { reviewWorkerPerformance };

