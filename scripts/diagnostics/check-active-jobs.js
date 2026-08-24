#!/usr/bin/env node
/**
 * Active Jobs Diagnostic Script
 * Phase 1.1: Deep Investigation - Basic Investigation
 * 
 * Checks all active jobs across all queues to identify
 * which jobs are currently being processed and may be
 * causing high CPU usage.
 * 
 * Usage:
 *   node scripts/diagnostics/check-active-jobs.js
 */

require('dotenv').config();
const {
  basicQueue,
  dataIngestionQueue,
  calculationQueue,
  emailQueue,
  dataValidationQueue,
  healthCheckQueue,
  backtestQueue,
  // researchQueue removed (Phase 3: Alpha Miner Removal)
  tradeQueue,
  tradeSignalQueue,
  signalGenerationQueue,
  maxHoldingTimeWatchdogQueue,
  signalQualityMonitoringQueue,
  orderIntentQueue,
  flowSchedulerQueue,
  bulkIngestQueue,
  parquetLoadQueue
} = require('../../jobs/queues');

const queues = [
  { name: 'basic-queue', queue: basicQueue },
  { name: 'data-ingestion-queue', queue: dataIngestionQueue },
  { name: 'calculation-queue', queue: calculationQueue },
  { name: 'email-queue', queue: emailQueue },
  { name: 'data-validation-queue', queue: dataValidationQueue },
  { name: 'health-check-queue', queue: healthCheckQueue },
  { name: 'backtest-queue', queue: backtestQueue },
  // { name: 'research-queue', queue: researchQueue }, // removed (Phase 3: Alpha Miner Removal)
  { name: 'trade-queue', queue: tradeQueue },
  { name: 'trade-signal-queue', queue: tradeSignalQueue },
  { name: 'signal-generation-queue', queue: signalGenerationQueue },
  { name: 'max-holding-time-watchdog', queue: maxHoldingTimeWatchdogQueue },
  { name: 'signal-quality-monitoring', queue: signalQualityMonitoringQueue },
  { name: 'order-intent-queue', queue: orderIntentQueue },
  { name: 'flow-scheduler-queue', queue: flowSchedulerQueue },
  { name: 'bulk-ingest-queue', queue: bulkIngestQueue },
  { name: 'parquet-load-queue', queue: parquetLoadQueue }
];

async function getActiveJobs(queueName, queue) {
  try {
    const activeJobs = await queue.getActive();
    const waiting = await queue.getWaitingCount();
    const delayed = await queue.getDelayedCount();
    const completed = await queue.getCompletedCount();
    const failed = await queue.getFailedCount();
    const isPaused = await queue.isPaused();
    
    return {
      queueName,
      active: activeJobs.length,
      activeJobs: activeJobs.map(job => ({
        id: job.id,
        name: job.name,
        data: job.data,
        opts: job.opts,
        progress: job.progress,
        timestamp: job.timestamp,
        processedOn: job.processedOn,
        attemptsMade: job.attemptsMade
      })),
      waiting,
      delayed,
      completed,
      failed,
      isPaused
    };
  } catch (error) {
    return {
      queueName,
      error: error.message,
      active: 0,
      activeJobs: []
    };
  }
}

async function formatJobInfo(job) {
  const age = job.processedOn ? Date.now() - job.processedOn : null;
  const ageStr = age ? `${Math.floor(age / 1000)}s` : 'N/A';
  
  return {
    id: job.id,
    name: job.name || 'unnamed',
    age: ageStr,
    progress: job.progress || 0,
    attempts: job.attemptsMade || 0,
    data: JSON.stringify(job.data || {}).substring(0, 100) + (JSON.stringify(job.data || {}).length > 100 ? '...' : '')
  };
}

async function main() {
  console.log('═══════════════════════════════════════════════════════════');
  console.log('🔍 Active Jobs Diagnostic - Phase 1.1: Deep Investigation');
  console.log('═══════════════════════════════════════════════════════════');
  console.log();
  
  const results = [];
  
  for (const { name, queue } of queues) {
    const result = await getActiveJobs(name, queue);
    results.push(result);
  }
  
  // Summary
  console.log('📊 Queue Summary:');
  console.log('─────────────────────────────────────────────────────────');
  
  let totalActive = 0;
  let totalWaiting = 0;
  let queuesWithActive = [];
  
  results.forEach(result => {
    if (result.error) {
      console.log(`❌ ${result.queueName}: Error - ${result.error}`);
      return;
    }
    
    totalActive += result.active;
    totalWaiting += result.waiting;
    
    if (result.active > 0) {
      queuesWithActive.push(result);
      console.log(`⚠️  ${result.queueName}: ${result.active} active, ${result.waiting} waiting${result.isPaused ? ' (PAUSED)' : ''}`);
    } else if (result.waiting > 0) {
      console.log(`   ${result.queueName}: 0 active, ${result.waiting} waiting${result.isPaused ? ' (PAUSED)' : ''}`);
    } else {
      console.log(`   ${result.queueName}: 0 active, 0 waiting${result.isPaused ? ' (PAUSED)' : ''}`);
    }
  });
  
  console.log();
  console.log(`📈 Total Active Jobs: ${totalActive}`);
  console.log(`📈 Total Waiting Jobs: ${totalWaiting}`);
  console.log();
  
  // Detailed active jobs
  if (queuesWithActive.length > 0) {
    console.log('═══════════════════════════════════════════════════════════');
    console.log('🔴 Active Jobs Details (Potential CPU Consumers):');
    console.log('═══════════════════════════════════════════════════════════');
    console.log();
    
    for (const result of queuesWithActive) {
      console.log(`\n📋 ${result.queueName} (${result.active} active job(s)):`);
      console.log('─────────────────────────────────────────────────────────');
      
      for (const job of result.activeJobs) {
        const jobInfo = await formatJobInfo(job);
        console.log(`   Job ID: ${jobInfo.id}`);
        console.log(`   Name: ${jobInfo.name}`);
        console.log(`   Age: ${jobInfo.age} (running for this long)`);
        console.log(`   Progress: ${jobInfo.progress}%`);
        console.log(`   Attempts: ${jobInfo.attempts}`);
        console.log(`   Data: ${jobInfo.data}`);
        console.log();
      }
    }
  } else {
    console.log('✅ No active jobs found across all queues');
  }
  
  // Close connections
  console.log('Closing queue connections...');
  await Promise.all(queues.map(({ queue }) => queue.close()));
  console.log('✅ Diagnostic complete');
  
  process.exit(0);
}

main().catch(error => {
  console.error('\n❌ Fatal error:', error);
  process.exit(1);
});
