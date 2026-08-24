#!/usr/bin/env node
/**
 * Alerting Thresholds Review Script
 * Phase 3 Area 4: Periodic Audits
 * 
 * Review and document alerting thresholds based on Phase 2 learnings
 * Review Phase 2 performance metrics and adjust thresholds based on actual usage patterns
 * 
 * Usage:
 *   node scripts/audits/alerting-thresholds-review.js
 */

const { getAllMetrics } = require('../../utils/metrics');
const { getMetricsSummary } = require('../../jobs/providers/email/dailySummaryMetrics');
const { logger } = require('../../utils/logger');
const fs = require('fs');
const path = require('path');

async function reviewAlertingThresholds() {
  const report = {
    timestamp: new Date().toISOString(),
    auditType: 'alerting-thresholds-review',
    status: 'healthy',
    currentThresholds: {},
    phase2Metrics: {},
    recommendations: [],
    warnings: []
  };

  try {
    console.log('🔔 Alerting Thresholds Review');
    console.log('='.repeat(60));
    console.log(`Timestamp: ${report.timestamp}\n`);

    // Document current thresholds
    console.log('📋 Current Alerting Thresholds:');
    
    // Memory thresholds (from Redis memory check)
    report.currentThresholds.memory = {
      warning: '75%',
      critical: '80%',
      note: 'Evaluated via scripts/audits/redis-health.js memory check'
    };
    console.log('   Memory Usage:');
    console.log('      Warning: 75%');
    console.log('      Critical: 80%');

    // Job failure thresholds
    report.currentThresholds.jobFailures = {
      alertOnFinalFailure: true,
      note: 'All final job failures are alerted (critical severity)'
    };
    console.log('   Job Failures:');
    console.log('      Alert on final failure: Yes (critical)');

    // Queue depth thresholds
    report.currentThresholds.queueDepth = {
      warning: '1000+ waiting jobs',
      note: 'Based on queue health checks in dashboard'
    };
    console.log('   Queue Depth:');
    console.log('      Warning: 1000+ waiting jobs');
    console.log('');

    // Review Phase 2 performance metrics
    console.log('📊 Reviewing Phase 2 Performance Metrics:');
    try {
      const metrics = await getAllMetrics();
      report.phase2Metrics.currentMetrics = metrics;

      // Check queue metrics
      if (metrics.queues) {
        let maxWaiting = 0;
        let maxFailed = 0;
        
        Object.entries(metrics.queues).forEach(([queueName, queueMetrics]) => {
          if (queueMetrics.waiting > maxWaiting) {
            maxWaiting = queueMetrics.waiting;
          }
          if (queueMetrics.failed > maxFailed) {
            maxFailed = queueMetrics.failed;
          }
        });

        report.phase2Metrics.maxWaitingJobs = maxWaiting;
        report.phase2Metrics.maxFailedJobs = maxFailed;

        console.log(`   Max waiting jobs across queues: ${maxWaiting}`);
        console.log(`   Max failed jobs across queues: ${maxFailed}`);

        // Recommend threshold adjustments based on actual usage
        if (maxWaiting > 2000) {
          report.recommendations.push('Consider adjusting queue depth warning threshold - current max is higher than 1000');
        }
        if (maxFailed > 500) {
          report.recommendations.push('High number of failed jobs detected - review failure patterns and adjust thresholds if needed');
        }
      }

      // Review daily summary email metrics
      try {
        const dailyMetrics = await getMetricsSummary();
        report.phase2Metrics.dailySummaryMetrics = dailyMetrics;

        if (dailyMetrics && dailyMetrics.successRate !== undefined) {
          console.log(`   Daily summary email success rate: ${(dailyMetrics.successRate * 100).toFixed(2)}%`);
          
          if (dailyMetrics.successRate < 0.9) {
            report.warnings.push(`Daily summary email success rate is below 90%: ${(dailyMetrics.successRate * 100).toFixed(2)}%`);
            report.recommendations.push('Review daily summary email flow performance - success rate below 90%');
          }
        }
      } catch (error) {
        report.warnings.push(`Could not get daily summary metrics: ${error.message}`);
      }

    } catch (error) {
      report.warnings.push(`Could not get current metrics: ${error.message}`);
      console.log('⚠️  Could not get current metrics:', error.message);
    }
    console.log('');

    // Review threshold documentation
    console.log('📚 Threshold Documentation:');
    const alertingFilePath = path.join(__dirname, '../../utils/alerting.js');
    if (fs.existsSync(alertingFilePath)) {
      console.log('✅ Alerting utility exists');
      report.currentThresholds.alertingFile = { exists: true, path: 'utils/alerting.js' };
    } else {
      report.warnings.push('Alerting utility file not found');
      console.log('⚠️  Alerting utility file not found');
    }
    console.log('');

    // Generate recommendations
    console.log('='.repeat(60));
    console.log('📊 Threshold Review Summary:');
    console.log(`Status: ${report.status.toUpperCase()}`);
    console.log(`Current Thresholds Documented: ${Object.keys(report.currentThresholds).length}`);
    console.log(`Recommendations: ${report.recommendations.length}`);
    console.log(`Warnings: ${report.warnings.length}`);
    
    if (report.warnings.length > 0) {
      console.log('\n⚠️  Warnings:');
      report.warnings.forEach(warning => console.log(`   - ${warning}`));
    }
    
    if (report.recommendations.length > 0) {
      console.log('\n💡 Recommendations:');
      report.recommendations.forEach(rec => console.log(`   - ${rec}`));
    }

    // Document threshold rationale
    console.log('\n📝 Threshold Rationale:');
    console.log('   Memory (75% warning, 80% critical):');
    console.log('      - Based on Redis best practices');
    console.log('      - Allows buffer for memory spikes');
    console.log('      - Critical threshold prevents OOM errors');
    console.log('   Circuit Breaker (3 failures, 24h reset):');
    console.log('      - Prevents cascading failures');
    console.log('      - 24h auto-reset allows recovery');
    console.log('      - 3 failures balances sensitivity and stability');
    console.log('   Job Failures (alert on final):');
    console.log('      - All final failures are critical');
    console.log('      - Retries handled before final failure');
    console.log('   Queue Depth (1000+ warning):');
    console.log('      - Indicates processing backlog');
    console.log('      - May indicate worker scaling needed');

    return report;

  } catch (error) {
    report.status = 'error';
    report.warnings.push(`Unexpected error: ${error.message}`);
    logger.error('Alerting thresholds review failed', { error: error.message, stack: error.stack });
    return report;
  }
}

// Run review if executed directly
if (require.main === module) {
  reviewAlertingThresholds()
    .then(report => {
      // Output JSON for master audit script
      if (process.argv.includes('--json')) {
        console.log(JSON.stringify(report, null, 2));
      }
      process.exit(0);
    })
    .catch(error => {
      console.error('Failed to run alerting thresholds review:', error);
      process.exit(1);
    });
}

module.exports = { reviewAlertingThresholds };

