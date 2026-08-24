#!/usr/bin/env node

/**
 * Clear All Queues Script
 * 
 * This script clears all jobs from all queues in the system.
 * WARNING: This is a destructive operation that will remove ALL jobs
 * (waiting, active, completed, failed, delayed, etc.) from all queues.
 * 
 * Usage: node scripts/utils/clear-all-queues.js
 */

require('dotenv').config();
const {
  basicQueue,
  dataIngestionQueue,
  calculationQueue,
  emailQueue,
  emailFailedQueue,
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
  { name: 'email-failed-queue', queue: emailFailedQueue },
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

async function getQueueCounts(queue) {
  try {
    const counts = await queue.getJobCounts();
    return {
      waiting: counts.waiting || 0,
      active: counts.active || 0,
      completed: counts.completed || 0,
      failed: counts.failed || 0,
      delayed: counts.delayed || 0,
      paused: counts.paused || 0,
      total: (counts.waiting || 0) + (counts.active || 0) + (counts.completed || 0) + 
             (counts.failed || 0) + (counts.delayed || 0) + (counts.paused || 0)
    };
  } catch (error) {
    console.error(`Error getting counts for queue: ${error.message}`);
    return null;
  }
}

async function clearQueue(queueName, queue) {
  try {
    console.log(`\n📊 Checking ${queueName}...`);
    
    // Get counts before clearing
    const beforeCounts = await getQueueCounts(queue);
    if (beforeCounts) {
      console.log(`   Before: ${beforeCounts.total} jobs (waiting: ${beforeCounts.waiting}, active: ${beforeCounts.active}, completed: ${beforeCounts.completed}, failed: ${beforeCounts.failed}, delayed: ${beforeCounts.delayed})`);
    }
    
    // Clear the queue
    console.log(`   Clearing ${queueName}...`);
    await queue.obliterate({ force: true });
    
    // Verify it's cleared
    const afterCounts = await getQueueCounts(queue);
    if (afterCounts) {
      const remaining = afterCounts.total;
      if (remaining === 0) {
        console.log(`   ✅ ${queueName} cleared successfully`);
      } else {
        console.log(`   ⚠️  ${queueName} partially cleared (${remaining} jobs remaining)`);
      }
    } else {
      console.log(`   ✅ ${queueName} clear operation completed`);
    }
    
    return {
      success: true,
      queueName,
      beforeCounts,
      afterCounts
    };
  } catch (error) {
    console.error(`   ❌ Error clearing ${queueName}:`, error.message);
    return {
      success: false,
      queueName,
      error: error.message
    };
  }
}

async function main() {
  console.log('═══════════════════════════════════════════════════════════');
  console.log('🚀 MIDAS Queue Clear Script');
  console.log('═══════════════════════════════════════════════════════════');
  console.log('\n⚠️  WARNING: This will remove ALL jobs from ALL queues!');
  console.log('   This includes: waiting, active, completed, failed, delayed jobs\n');
  
  const startTime = Date.now();
  const results = [];
  
  // Clear all queues
  for (const { name, queue } of queues) {
    const result = await clearQueue(name, queue);
    results.push(result);
  }
  
  // Summary
  console.log('\n═══════════════════════════════════════════════════════════');
  console.log('📊 Summary');
  console.log('═══════════════════════════════════════════════════════════');
  
  let totalBefore = 0;
  let totalAfter = 0;
  let successCount = 0;
  let failCount = 0;
  
  results.forEach(result => {
    if (result.success) {
      successCount++;
      if (result.beforeCounts) {
        totalBefore += result.beforeCounts.total;
      }
      if (result.afterCounts) {
        totalAfter += result.afterCounts.total;
      }
      console.log(`✅ ${result.queueName}: Cleared`);
    } else {
      failCount++;
      console.log(`❌ ${result.queueName}: Failed - ${result.error}`);
    }
  });
  
  console.log(`\n📈 Total jobs removed: ${totalBefore - totalAfter}`);
  console.log(`✅ Successfully cleared: ${successCount}/${queues.length} queues`);
  if (failCount > 0) {
    console.log(`❌ Failed to clear: ${failCount} queues`);
  }
  
  const duration = ((Date.now() - startTime) / 1000).toFixed(2);
  console.log(`⏱️  Duration: ${duration}s`);
  console.log('\n✅ Queue clearing operation completed!\n');
  
  // Close connections
  console.log('Closing queue connections...');
  await Promise.all(queues.map(({ queue }) => queue.close()));
  console.log('✅ All connections closed');
  
  process.exit(0);
}

// Run the script
main().catch(error => {
  console.error('\n❌ Fatal error:', error);
  process.exit(1);
});

