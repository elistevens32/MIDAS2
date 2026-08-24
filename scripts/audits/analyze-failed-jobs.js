#!/usr/bin/env node
/**
 * Analyze Failed Jobs Script
 * Phase 3.5.2: Investigate root causes of failed jobs
 * 
 * This script analyzes failed jobs across all BullMQ queues to identify patterns:
 * - Error types (connection errors, validation errors, processing errors)
 * - Queue distribution
 * - Job type/provider distribution
 * - Time period analysis
 * 
 * Usage:
 *   node scripts/audits/analyze-failed-jobs.js
 */

require('dotenv').config();
const moment = require('moment-timezone');
const { logger } = require('../../utils/logger');

// Import all queues
const {
  dataIngestionQueue,
  calculationQueue,
  emailQueue,
  healthCheckQueue,
  tradeQueue,
  flowSchedulerQueue
} = require('../../jobs/queues');

const EST_TIMEZONE = 'America/New_York';

// All queues to analyze
const queues = [
  { name: 'data-ingestion-queue', ref: dataIngestionQueue },
  { name: 'calculation-queue', ref: calculationQueue },
  { name: 'email-queue', ref: emailQueue },
  { name: 'health-check-queue', ref: healthCheckQueue },
  { name: 'trade-queue', ref: tradeQueue },
  { name: 'flow-scheduler-queue', ref: flowSchedulerQueue }
];

/**
 * Categorize error type from error message
 */
function categorizeError(errorMessage) {
  if (!errorMessage) return 'unknown';
  
  const error = String(errorMessage).toLowerCase();
  
  // Connection errors
  if (error.includes('econnrefused') || 
      error.includes('connection refused') ||
      error.includes('etimedout') ||
      error.includes('timeout') ||
      error.includes('enotfound') ||
      error.includes('econnreset')) {
    return 'connection_error';
  }
  
  // Validation errors
  if (error.includes('validation') ||
      error.includes('invalid') ||
      error.includes('required') ||
      error.includes('missing') ||
      error.includes('malformed')) {
    return 'validation_error';
  }
  
  // Authentication errors
  if (error.includes('unauthorized') ||
      error.includes('authentication') ||
      error.includes('401') ||
      error.includes('403') ||
      error.includes('forbidden')) {
    return 'authentication_error';
  }
  
  // Database errors
  if (error.includes('database') ||
      error.includes('sql') ||
      error.includes('query') ||
      error.includes('postgres') ||
      error.includes('relation') ||
      error.includes('constraint')) {
    return 'database_error';
  }
  
  // Redis errors
  if (error.includes('redis') ||
      error.includes('econnrefused') && error.includes('6379')) {
    return 'redis_error';
  }
  
  // Processing errors
  if (error.includes('processing') ||
      error.includes('execution') ||
      error.includes('runtime')) {
    return 'processing_error';
  }
  
  return 'other_error';
}

/**
 * Analyze failed jobs for a single queue
 */
async function analyzeQueue(queueName, queue) {
  try {
    const failedJobs = await queue.getFailed(0, 1000); // Get up to 1000 failed jobs
    
    const analysis = {
      queueName,
      total: failedJobs.length,
      byError: {},
      byJobType: {},
      byTimePeriod: {
        lastHour: 0,
        last24Hours: 0,
        last7Days: 0,
        older: 0
      },
      recentFailures: [],
      topErrors: []
    };
    
    const now = moment().tz(EST_TIMEZONE);
    
    failedJobs.forEach((job) => {
      // Categorize by error type
      const errorType = categorizeError(job.failedReason);
      analysis.byError[errorType] = (analysis.byError[errorType] || 0) + 1;
      
      // Categorize by job type/name
      const jobType = job.name || job.data?.type || 'unknown';
      analysis.byJobType[jobType] = (analysis.byJobType[jobType] || 0) + 1;
      
      // Categorize by time period
      const failedTime = job.finishedOn || job.processedOn || job.timestamp;
      if (failedTime) {
        const failedMoment = moment(failedTime).tz(EST_TIMEZONE);
        const hoursAgo = now.diff(failedMoment, 'hours');
        
        if (hoursAgo < 1) {
          analysis.byTimePeriod.lastHour++;
        } else if (hoursAgo < 24) {
          analysis.byTimePeriod.last24Hours++;
        } else if (hoursAgo < 168) { // 7 days
          analysis.byTimePeriod.last7Days++;
        } else {
          analysis.byTimePeriod.older++;
        }
      }
      
      // Collect recent failures (last 10)
      if (analysis.recentFailures.length < 10) {
        analysis.recentFailures.push({
          id: job.id,
          name: job.name,
          jobType: job.data?.type || 'N/A',
          error: job.failedReason?.substring(0, 200) || 'Unknown error',
          failedAt: failedTime ? moment(failedTime).tz(EST_TIMEZONE).format('YYYY-MM-DD HH:mm:ss z') : 'N/A',
          attemptsMade: job.attemptsMade || 0
        });
      }
    });
    
    // Get top errors
    const errorEntries = Object.entries(analysis.byError)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5);
    analysis.topErrors = errorEntries.map(([errorType, count]) => ({
      errorType,
      count,
      percentage: ((count / analysis.total) * 100).toFixed(1) + '%'
    }));
    
    return analysis;
  } catch (error) {
    logger.error(`Failed to analyze queue ${queueName}`, {
      error: error.message,
      stack: error.stack
    });
    return {
      queueName,
      total: 0,
      error: error.message
    };
  }
}

/**
 * Main analysis function
 */
async function analyzeFailedJobs() {
  console.log('\n🔍 Analyzing Failed Jobs');
  console.log('='.repeat(60));
  console.log(`Timestamp: ${moment().tz(EST_TIMEZONE).format('YYYY-MM-DD HH:mm:ss z')}\n`);
  
  const overallAnalysis = {
    timestamp: moment().tz(EST_TIMEZONE).toISOString(),
    totalFailed: 0,
    queues: {},
    summary: {
      byError: {},
      byJobType: {},
      byTimePeriod: {
        lastHour: 0,
        last24Hours: 0,
        last7Days: 0,
        older: 0
      }
    },
    recommendations: []
  };
  
  // Analyze each queue
  for (const { name, ref } of queues) {
    console.log(`📊 Analyzing ${name}...`);
    const queueAnalysis = await analyzeQueue(name, ref);
    overallAnalysis.queues[name] = queueAnalysis;
    overallAnalysis.totalFailed += queueAnalysis.total || 0;
    
    // Aggregate summary data
    Object.entries(queueAnalysis.byError || {}).forEach(([errorType, count]) => {
      overallAnalysis.summary.byError[errorType] = 
        (overallAnalysis.summary.byError[errorType] || 0) + count;
    });
    
    Object.entries(queueAnalysis.byJobType || {}).forEach(([jobType, count]) => {
      overallAnalysis.summary.byJobType[jobType] = 
        (overallAnalysis.summary.byJobType[jobType] || 0) + count;
    });
    
    Object.entries(queueAnalysis.byTimePeriod || {}).forEach(([period, count]) => {
      overallAnalysis.summary.byTimePeriod[period] = 
        (overallAnalysis.summary.byTimePeriod[period] || 0) + count;
    });
    
    console.log(`   Total failed: ${queueAnalysis.total || 0}`);
    if (queueAnalysis.topErrors && queueAnalysis.topErrors.length > 0) {
      console.log(`   Top error: ${queueAnalysis.topErrors[0].errorType} (${queueAnalysis.topErrors[0].count})`);
    }
  }
  
  console.log('\n' + '='.repeat(60));
  console.log('📊 OVERALL SUMMARY');
  console.log('='.repeat(60));
  console.log(`Total Failed Jobs: ${overallAnalysis.totalFailed}`);
  console.log(`\nBy Error Type:`);
  Object.entries(overallAnalysis.summary.byError)
    .sort((a, b) => b[1] - a[1])
    .forEach(([errorType, count]) => {
      const percentage = ((count / overallAnalysis.totalFailed) * 100).toFixed(1);
      console.log(`  ${errorType}: ${count} (${percentage}%)`);
    });
  
  console.log(`\nBy Time Period:`);
  console.log(`  Last Hour: ${overallAnalysis.summary.byTimePeriod.lastHour}`);
  console.log(`  Last 24 Hours: ${overallAnalysis.summary.byTimePeriod.last24Hours}`);
  console.log(`  Last 7 Days: ${overallAnalysis.summary.byTimePeriod.last7Days}`);
  console.log(`  Older: ${overallAnalysis.summary.byTimePeriod.older}`);
  
  console.log(`\nBy Job Type:`);
  Object.entries(overallAnalysis.summary.byJobType)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .forEach(([jobType, count]) => {
      console.log(`  ${jobType}: ${count}`);
    });
  
  // Generate recommendations
  if (overallAnalysis.totalFailed > 100) {
    overallAnalysis.recommendations.push(`High number of failed jobs (${overallAnalysis.totalFailed}) - investigate root causes`);
  }
  
  const connectionErrors = overallAnalysis.summary.byError.connection_error || 0;
  if (connectionErrors > 50) {
    overallAnalysis.recommendations.push(`High number of connection errors (${connectionErrors}) - check network connectivity and retry logic`);
  }
  
  const oldJobs = overallAnalysis.summary.byTimePeriod.older || 0;
  if (oldJobs > 100) {
    overallAnalysis.recommendations.push(`Many old failed jobs (${oldJobs}) - consider cleanup`);
  }
  
  console.log(`\n💡 RECOMMENDATIONS:`);
  if (overallAnalysis.recommendations.length === 0) {
    console.log('  ✅ No major issues detected');
  } else {
    overallAnalysis.recommendations.forEach((rec, idx) => {
      console.log(`  ${idx + 1}. ${rec}`);
    });
  }
  
  console.log('\n' + '='.repeat(60));
  console.log('✅ Analysis complete\n');
  
  return overallAnalysis;
}

// Run analysis if executed directly
if (require.main === module) {
  analyzeFailedJobs()
    .then(() => {
      process.exit(0);
    })
    .catch((error) => {
      console.error('❌ Analysis failed:', error);
      process.exit(1);
    });
}

module.exports = { analyzeFailedJobs, categorizeError };

