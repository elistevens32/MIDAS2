#!/usr/bin/env node

/**
 * Comprehensive monitoring script for Massive provider execution
 * This script runs the provider and monitors job execution to identify 403 error root causes
 */

require('dotenv').config();
const provider = require('../../massive-fetch-daily-historical-data');
const { dataIngestionQueue } = require('../../../../jobs/queues');
const axios = require('axios');
const moment = require('moment-timezone');

// Phase 5: EST Timezone Standardization
const EST_TZ = 'America/New_York';
if (process.env.TZ && process.env.TZ !== EST_TZ) {
  console.warn(`⚠️  TZ environment variable is ${process.env.TZ}, expected ${EST_TZ}`);
}
console.log(`🕐 Current EST Time: ${moment.tz(EST_TZ).format('YYYY-MM-DD HH:mm:ss z')}`);

// Monitoring configuration
const MONITOR_DURATION = 300000; // 5 minutes
const CHECK_INTERVAL = 2000; // Check every 2 seconds
const MAX_JOBS_TO_MONITOR = 50; // Limit jobs to monitor for testing

// Track API requests
const apiRequestTracker = {
  requests: [],
  errors: [],
  successCount: 0,
  errorCount: 0,
  rateLimits: []
};

// Track job execution
const jobTracker = {
  created: [],
  completed: [],
  failed: [],
  inProgress: []
};

/**
 * Monitor a specific job's execution
 */
async function monitorJob(jobId) {
  try {
    const job = await dataIngestionQueue.getJob(jobId);
    if (!job) return null;
    
    const state = await job.getState();
    const progress = job.progress;
    
    return {
      id: jobId,
      name: job.name,
      state: state,
      progress: progress,
      attemptsMade: job.attemptsMade,
      processedOn: job.processedOn,
      finishedOn: job.finishedOn,
      failedReason: job.failedReason,
      data: job.data
    };
  } catch (error) {
    console.error(`Error monitoring job ${jobId}:`, error.message);
    return null;
  }
}

/**
 * Get queue statistics
 */
async function getQueueStats() {
  try {
    const waiting = await dataIngestionQueue.getWaitingCount();
    const active = await dataIngestionQueue.getActiveCount();
    const completed = await dataIngestionQueue.getCompletedCount();
    const failed = await dataIngestionQueue.getFailedCount();
    const delayed = await dataIngestionQueue.getDelayedCount();
    
    return { waiting, active, completed, failed, delayed };
  } catch (error) {
    console.error('Error getting queue stats:', error.message);
    return null;
  }
}

/**
 * Test API request rate directly
 */
async function testApiRequestRate(ticker, startDate, endDate, apiKey) {
  const url = `https://api.polygon.io/v2/aggs/ticker/${ticker}/range/1/day/${startDate}/${endDate}?adjusted=true&sort=asc&limit=50000&apiKey=${apiKey}`;
  const startTime = Date.now();
  
  try {
    const response = await axios.get(url);
    const duration = Date.now() - startTime;
    
    apiRequestTracker.requests.push({
      ticker,
      timestamp: new Date().toISOString(),
      estTime: moment.tz(EST_TZ).format('YYYY-MM-DD HH:mm:ss z'), // Phase 5: Add EST time
      duration,
      status: response.status,
      success: true
    });
    
    apiRequestTracker.successCount++;
    
    // Check for rate limit headers
    if (response.headers) {
      const rateLimitHeaders = {};
      Object.keys(response.headers).forEach(key => {
        if (key.toLowerCase().includes('rate') || key.toLowerCase().includes('limit')) {
          rateLimitHeaders[key] = response.headers[key];
        }
      });
      if (Object.keys(rateLimitHeaders).length > 0) {
        apiRequestTracker.rateLimits.push({
          timestamp: new Date().toISOString(),
          estTime: moment.tz(EST_TZ).format('YYYY-MM-DD HH:mm:ss z'), // Phase 5: Add EST time
          headers: rateLimitHeaders
        });
      }
    }
    
    return { success: true, status: response.status, duration };
  } catch (error) {
    const duration = Date.now() - startTime;
    const status = error.response?.status || 'N/A';
    
    apiRequestTracker.errors.push({
      ticker,
      timestamp: new Date().toISOString(),
      estTime: moment.tz(EST_TZ).format('YYYY-MM-DD HH:mm:ss z'), // Phase 5: Add EST time
      duration,
      status,
      message: error.message,
      responseData: error.response?.data
    });
    
    apiRequestTracker.errorCount++;
    
    return { success: false, status, error: error.message };
  }
}

/**
 * Monitor execution
 */
async function monitorExecution() {
  console.log('\n🔍 Starting comprehensive monitoring...\n');
  
  let startTime = Date.now();
  let lastCheckTime = startTime;
  let checkCount = 0;
  
  // Track initial queue state
  const initialStats = await getQueueStats();
  console.log('📊 Initial Queue State:');
  console.log(`   Waiting: ${initialStats?.waiting || 0}`);
  console.log(`   Active: ${initialStats?.active || 0}`);
  console.log(`   Completed: ${initialStats?.completed || 0}`);
  console.log(`   Failed: ${initialStats?.failed || 0}\n`);
  
  const monitoredJobs = new Set();
  
  // Start monitoring loop
  const monitoringInterval = setInterval(async () => {
    checkCount++;
    const now = Date.now();
    const elapsed = now - startTime;
    
    // Get current queue stats
    const stats = await getQueueStats();
    
    // Get recent jobs
    const recentJobs = await dataIngestionQueue.getJobs(['waiting', 'active', 'completed', 'failed'], 0, MAX_JOBS_TO_MONITOR);
    
    // Track new jobs
    for (const job of recentJobs) {
      if (!monitoredJobs.has(job.id)) {
        monitoredJobs.add(job.id);
        jobTracker.created.push({
          id: job.id,
          ticker: job.data?.ticker,
          timestamp: new Date(job.timestamp).toISOString()
        });
      }
    }
    
    // Monitor job states
    const waiting = recentJobs.filter(j => j.processedOn === null && j.finishedOn === null);
    const active = recentJobs.filter(j => j.processedOn !== null && j.finishedOn === null);
    const completed = recentJobs.filter(j => j.finishedOn !== null && !j.failedReason);
    const failed = recentJobs.filter(j => j.failedReason);
    
    // Update trackers
    jobTracker.inProgress = active.map(j => ({
      id: j.id,
      ticker: j.data?.ticker,
      attempts: j.attemptsMade,
      processedOn: j.processedOn ? new Date(j.processedOn).toISOString() : null
    }));
    
    jobTracker.completed = completed.map(j => ({
      id: j.id,
      ticker: j.data?.ticker,
      finishedOn: j.finishedOn ? new Date(j.finishedOn).toISOString() : null
    }));
    
    jobTracker.failed = failed.map(j => ({
      id: j.id,
      ticker: j.data?.ticker,
      failedReason: j.failedReason,
      attempts: j.attemptsMade,
      finishedOn: j.finishedOn ? new Date(j.finishedOn).toISOString() : null
    }));
    
    // Calculate rate
    const jobsPerSecond = (stats?.completed || 0) / (elapsed / 1000);
    const requestsPerSecond = apiRequestTracker.requests.length / (elapsed / 1000);
    
    // Print status every 10 checks
    if (checkCount % 5 === 0) {
      console.log(`\n⏱️  [${Math.floor(elapsed / 1000)}s] Status Update:`);
      console.log(`   Queue: ${stats?.waiting || 0} waiting, ${stats?.active || 0} active, ${stats?.completed || 0} completed, ${stats?.failed || 0} failed`);
      console.log(`   API Requests: ${apiRequestTracker.successCount} success, ${apiRequestTracker.errorCount} errors`);
      console.log(`   Rate: ${jobsPerSecond.toFixed(2)} jobs/sec, ${requestsPerSecond.toFixed(2)} requests/sec`);
      
      // Show recent errors
      if (apiRequestTracker.errors.length > 0) {
        const recentErrors = apiRequestTracker.errors.slice(-5);
        console.log(`   Recent API Errors:`);
        recentErrors.forEach(err => {
          console.log(`     - ${err.ticker}: ${err.status} - ${err.message}`);
        });
      }
      
      // Show failed jobs
      if (jobTracker.failed.length > 0) {
        const recentFailures = jobTracker.failed.slice(-5);
        console.log(`   Recent Job Failures:`);
        recentFailures.forEach(f => {
          console.log(`     - ${f.ticker}: ${f.failedReason?.substring(0, 80)}`);
        });
      }
    }
    
    lastCheckTime = now;
    
    // Stop after duration
    if (elapsed >= MONITOR_DURATION) {
      clearInterval(monitoringInterval);
      await generateReport();
    }
  }, CHECK_INTERVAL);
  
  return monitoringInterval;
}

/**
 * Generate final report
 */
async function generateReport() {
  console.log('\n\n' + '='.repeat(80));
  console.log('📊 FINAL MONITORING REPORT');
  console.log('='.repeat(80) + '\n');
  
  const finalStats = await getQueueStats();
  
  console.log('📈 Queue Statistics:');
  console.log(`   Waiting: ${finalStats?.waiting || 0}`);
  console.log(`   Active: ${finalStats?.active || 0}`);
  console.log(`   Completed: ${finalStats?.completed || 0}`);
  console.log(`   Failed: ${finalStats?.failed || 0}`);
  console.log(`   Delayed: ${finalStats?.delayed || 0}\n`);
  
  console.log('🔗 API Request Statistics:');
  console.log(`   Total Requests: ${apiRequestTracker.requests.length}`);
  console.log(`   Successful: ${apiRequestTracker.successCount}`);
  console.log(`   Failed: ${apiRequestTracker.errorCount}`);
  
  if (apiRequestTracker.requests.length > 0) {
    const durations = apiRequestTracker.requests.map(r => r.duration);
    const avgDuration = durations.reduce((a, b) => a + b, 0) / durations.length;
    const minDuration = Math.min(...durations);
    const maxDuration = Math.max(...durations);
    console.log(`   Avg Duration: ${avgDuration.toFixed(2)}ms`);
    console.log(`   Min Duration: ${minDuration}ms`);
    console.log(`   Max Duration: ${maxDuration}ms`);
  }
  
  // Analyze errors
  if (apiRequestTracker.errors.length > 0) {
    console.log('\n❌ API Error Analysis:');
    const errorByStatus = {};
    apiRequestTracker.errors.forEach(err => {
      errorByStatus[err.status] = (errorByStatus[err.status] || 0) + 1;
    });
    
    Object.keys(errorByStatus).forEach(status => {
      console.log(`   Status ${status}: ${errorByStatus[status]} occurrences`);
    });
    
    // Show 403 errors in detail
    const errors403 = apiRequestTracker.errors.filter(e => e.status === 403);
    if (errors403.length > 0) {
      console.log(`\n   🔍 403 Error Details (${errors403.length} occurrences):`);
      console.log(`   First 403 error timestamp: ${errors403[0].timestamp}`);
      console.log(`   Last 403 error timestamp: ${errors403[errors403.length - 1].timestamp}`);
      
      // Group by ticker
      const byTicker = {};
      errors403.forEach(err => {
        byTicker[err.ticker] = (byTicker[err.ticker] || 0) + 1;
      });
      console.log(`   Tickers affected: ${Object.keys(byTicker).length}`);
      console.log(`   Top 10 tickers with 403 errors:`);
      Object.entries(byTicker)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .forEach(([ticker, count]) => {
          console.log(`     ${ticker}: ${count} errors`);
        });
      
      // Check timing patterns
      const timestamps = errors403.map(e => new Date(e.timestamp).getTime());
      const intervals = [];
      for (let i = 1; i < timestamps.length; i++) {
        intervals.push(timestamps[i] - timestamps[i - 1]);
      }
      if (intervals.length > 0) {
        const avgInterval = intervals.reduce((a, b) => a + b, 0) / intervals.length;
        console.log(`   Average time between 403 errors: ${avgInterval.toFixed(2)}ms`);
      }
    }
  }
  
  // Job execution analysis
  console.log('\n📋 Job Execution Analysis:');
  console.log(`   Jobs Created: ${jobTracker.created.length}`);
  console.log(`   Jobs Completed: ${jobTracker.completed.length}`);
  console.log(`   Jobs Failed: ${jobTracker.failed.length}`);
  
  if (jobTracker.failed.length > 0) {
    const failedByReason = {};
    jobTracker.failed.forEach(f => {
      const reason = f.failedReason?.substring(0, 100) || 'Unknown';
      failedByReason[reason] = (failedByReason[reason] || 0) + 1;
    });
    
    console.log(`\n   Failure Reasons:`);
    Object.entries(failedByReason)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .forEach(([reason, count]) => {
        console.log(`     ${count}x: ${reason}`);
      });
  }
  
  // Rate limit analysis
  if (apiRequestTracker.rateLimits.length > 0) {
    console.log('\n⏱️  Rate Limit Headers Detected:');
    apiRequestTracker.rateLimits.forEach(rl => {
      console.log(`   ${rl.timestamp}:`, JSON.stringify(rl.headers));
    });
  }
  
  console.log('\n' + '='.repeat(80) + '\n');
}

/**
 * Main execution
 */
async function main() {
  console.log('🚀 Starting Massive Provider Execution Monitor');
  console.log('='.repeat(80) + '\n');
  
  // Check API key
  const apiKey = process.env.MASSIVE_API_KEY;
  if (!apiKey) {
    console.error('❌ MASSIVE_API_KEY environment variable not set');
    process.exit(1);
  }
  console.log('✅ API Key found (length:', apiKey.length, ')\n');
  
  // Start monitoring before provider execution
  const monitoringInterval = await monitorExecution();
  
  // Run provider
  console.log('📦 Executing Massive Provider...\n');
  const flowId = `monitor-test-${Date.now()}`;
  
  try {
    const result = await provider.createJobs({}, flowId);
    
    console.log('\n✅ Provider Execution Complete:');
    console.log(`   Success: ${result.success}`);
    console.log(`   Jobs Created: ${result.totalJobsCreated}`);
    console.log(`   Failed Jobs: ${result.failedJobs}`);
    console.log(`   Duration: ${result.duration}ms`);
    if (result.skipped) {
      console.log(`   Skipped: ${result.skipReason}`);
    } else {
      console.log(`   Total Stocks: ${result.totalStocks}`);
      console.log(`   Chunks: ${result.chunks}`);
    }
    
    // Continue monitoring for the duration
    console.log(`\n⏳ Continuing to monitor for ${MONITOR_DURATION / 1000} seconds...\n`);
    
    // Wait for monitoring to complete
    await new Promise(resolve => setTimeout(resolve, MONITOR_DURATION));
    
    clearInterval(monitoringInterval);
    await generateReport();
    
  } catch (error) {
    console.error('\n❌ Provider execution failed:', error);
    clearInterval(monitoringInterval);
    process.exit(1);
  }
}

// Handle graceful shutdown
process.on('SIGINT', async () => {
  console.log('\n\n⚠️  Monitoring interrupted by user');
  await generateReport();
  process.exit(0);
});

main().catch(console.error);







