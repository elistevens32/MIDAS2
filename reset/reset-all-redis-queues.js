#!/usr/bin/env node

/**
 * Reset All Redis Queues (and related flow history)
 *
 * This script:
 * 1. Pauses all queues
 * 2. Drains and clears all jobs from all queues
 * 3. Resumes the queues
 * 4. Clears flow_execution_history in the database
 * 5. Provides a summary of actions taken
 *
 * NOTE: This file was moved from scripts/reset-all-redis-queues.js
 */

require('dotenv').config();
const { logger } = require('../utils/logger');
const moment = require('moment-timezone');

// Phase 5: EST Timezone Standardization
const EST_TZ = 'America/New_York';
if (process.env.TZ && process.env.TZ !== EST_TZ) {
  console.warn(`⚠️  TZ environment variable is ${process.env.TZ}, expected ${EST_TZ}`);
}
const {
  basicQueue,
  dataIngestionQueue,
  calculationQueue,
  emailQueue,
  emailFailedQueue,
  dataValidationQueue,
  healthCheckQueue,
  tradeQueue,
  flowSchedulerQueue
} = require('../jobs/queues');

// Initialize required services
require('../config/dbConfig');
require('../config/redisConfig');

const queues = [
  { name: 'basic-queue', queue: basicQueue },
  { name: 'data-ingestion-queue', queue: dataIngestionQueue },
  { name: 'calculation-queue', queue: calculationQueue },
  { name: 'email-queue', queue: emailQueue },
  { name: 'email-failed-queue', queue: emailFailedQueue },
  { name: 'data-validation-queue', queue: dataValidationQueue },
  { name: 'health-check-queue', queue: healthCheckQueue },
  { name: 'trade-queue', queue: tradeQueue },
  { name: 'flow-scheduler-queue', queue: flowSchedulerQueue }
];

async function getQueueState(queue) {
  try {
    const counts = await queue.getJobCounts();
    const isPaused = await queue.isPaused();
    return {
      waiting: counts.waiting || 0,
      active: counts.active || 0,
      completed: counts.completed || 0,
      failed: counts.failed || 0,
      delayed: counts.delayed || 0,
      paused: isPaused
    };
  } catch (error) {
    return { error: error.message };
  }
}

async function clearQueue(queueInfo) {
  const { name, queue } = queueInfo;
  const results = {
    name,
    before: null,
    after: null,
    actions: [],
    errors: []
  };

  try {
    // Get initial state
    results.before = await getQueueState(queue);
    if (results.before.error) {
      results.errors.push(`Failed to get initial state: ${results.before.error}`);
      return results;
    }

    // Pause queue
    const wasPaused = results.before.paused;
    if (!wasPaused) {
      await queue.pause();
      results.actions.push('paused');
    }

    // Drain waiting jobs
    await queue.drain(true);
    results.actions.push('drained');

    // Clean completed jobs
    const cleanedCompleted = await queue.clean(0, 10000, 'completed');
    const completedCount = Array.isArray(cleanedCompleted) ? cleanedCompleted.length : 0;
    if (completedCount > 0) {
      results.actions.push(`cleaned-completed:${completedCount}`);
    }

    // Clean failed jobs
    const cleanedFailed = await queue.clean(0, 10000, 'failed');
    const failedCount = Array.isArray(cleanedFailed) ? cleanedFailed.length : 0;
    if (failedCount > 0) {
      results.actions.push(`cleaned-failed:${failedCount}`);
    }

    // Clean delayed jobs
    const cleanedDelayed = await queue.clean(0, 10000, 'delayed');
    const delayedCount = Array.isArray(cleanedDelayed) ? cleanedDelayed.length : 0;
    if (delayedCount > 0) {
      results.actions.push(`cleaned-delayed:${delayedCount}`);
    }

    // Clean active jobs
    const cleanedActive = await queue.clean(0, 10000, 'active');
    const activeCount = Array.isArray(cleanedActive) ? cleanedActive.length : 0;
    if (activeCount > 0) {
      results.actions.push(`cleaned-active:${activeCount}`);
    }

    // Clean waiting-children jobs
    const cleanedWaitingChildren = await queue.clean(0, 10000, 'waiting-children');
    const waitingChildrenCount = Array.isArray(cleanedWaitingChildren) ? cleanedWaitingChildren.length : 0;
    if (waitingChildrenCount > 0) {
      results.actions.push(`cleaned-waiting-children:${waitingChildrenCount}`);
    }

    // Remove repeatable jobs
    try {
      const repeatableJobs = await queue.getRepeatableJobs();
      let repeatableRemoved = 0;
      for (const job of repeatableJobs || []) {
        if (job.key) {
          await queue.removeRepeatableByKey(job.key);
          repeatableRemoved++;
        }
      }
      if (repeatableRemoved > 0) {
        results.actions.push(`removed-repeatable:${repeatableRemoved}`);
      }
    } catch (error) {
      // Ignore errors for repeatable jobs
    }

    // Obliterate remaining jobs
    const beforeObliterate = await queue.getJobCounts();
    const remaining = (beforeObliterate.waiting || 0) +
                      (beforeObliterate.active || 0) +
                      (beforeObliterate.completed || 0) +
                      (beforeObliterate.failed || 0) +
                      (beforeObliterate.delayed || 0);

    if (remaining > 0) {
      await queue.obliterate({ force: true });
      results.actions.push(`obliterated:${remaining}`);
    }

    // Resume queue if it wasn't paused before
    if (!wasPaused) {
      await queue.resume();
      results.actions.push('resumed');
    }

    // Get final state
    results.after = await getQueueState(queue);

  } catch (error) {
    results.errors.push(error.message);
    logger.error(`Error clearing queue ${name}`, { error: error.message });
  }

  return results;
}

function displayQueueResults(results) {
  console.log(`\n📋 ${results.name}`);
  console.log('─'.repeat(80));
  
  if (results.errors.length > 0) {
    console.log(`   ❌ Errors: ${results.errors.join(', ')}`);
    return;
  }

  if (results.before && !results.before.error) {
    const beforeTotal = results.before.waiting + results.before.active + 
                       results.before.completed + results.before.failed + 
                       results.before.delayed;
    console.log(`   Before: ${beforeTotal} jobs (W:${results.before.waiting} A:${results.before.active} C:${results.before.completed} F:${results.before.failed} D:${results.before.delayed})`);
  }

  if (results.actions.length > 0) {
    console.log(`   Actions: ${results.actions.join(', ')}`);
  }

  if (results.after && !results.after.error) {
    const afterTotal = results.after.waiting + results.after.active + 
                      results.after.completed + results.after.failed + 
                      results.after.delayed;
    console.log(`   After: ${afterTotal} jobs (W:${results.after.waiting} A:${results.after.active} C:${results.after.completed} F:${results.after.failed} D:${results.after.delayed})`);
    
    if (afterTotal === 0) {
      console.log(`   ✅ Queue cleared successfully`);
    } else {
      console.log(`   ⚠️  ${afterTotal} jobs remaining`);
    }
  }
}

async function main() {
  console.log('\n🛑 Reset All Redis Queues');
  console.log('═'.repeat(80));
  const estNow = moment.tz(EST_TZ);
  console.log(`Timestamp (UTC): ${new Date().toISOString()}`);
  console.log(`Timestamp (EST): ${estNow.format('YYYY-MM-DD HH:mm:ss z')}\n`); // Phase 5: Add EST time

  try {
    console.log('📊 Step 1: Getting initial queue states...');
    const beforeStates = {};
    for (const queueInfo of queues) {
      const state = await getQueueState(queueInfo.queue);
      beforeStates[queueInfo.name] = state;
    }

    console.log('\n🧹 Step 2: Clearing all queues...');
    const results = [];
    
    for (const queueInfo of queues) {
      console.log(`\n   Processing ${queueInfo.name}...`);
      const result = await clearQueue(queueInfo);
      results.push(result);
      displayQueueResults(result);
    }

    // Summary
    console.log('\n📋 Summary');
    console.log('═'.repeat(80));
    
    let totalBefore = 0;
    let totalAfter = 0;
    let successCount = 0;
    let failCount = 0;

    results.forEach(result => {
      if (result.errors.length > 0) {
        failCount++;
        console.log(`❌ ${result.name}: Failed - ${result.errors.join(', ')}`);
      } else {
        successCount++;
        if (result.before && !result.before.error) {
          const beforeTotal = result.before.waiting + result.before.active + 
                             result.before.completed + result.before.failed + 
                             result.before.delayed;
          totalBefore += beforeTotal;
        }
        if (result.after && !result.after.error) {
          const afterTotal = result.after.waiting + result.after.active + 
                            result.after.completed + result.after.failed + 
                            result.after.delayed;
          totalAfter += afterTotal;
        }
        console.log(`✅ ${result.name}: Cleared`);
      }
    });

    console.log(`\n📊 Total jobs removed: ${totalBefore - totalAfter}`);
    console.log(`✅ Successfully cleared: ${successCount}/${queues.length} queues`);
    if (failCount > 0) {
      console.log(`❌ Failed to clear: ${failCount} queues`);
    }

    // Step 3: Clear flow execution history to reset Jobs Monitor historical metrics
    console.log('\n🗑️ Step 3: Clearing flow execution history (database)...');
    try {
      const pool = require('../config/dbConfig');
      const deleteResult = await pool.query('DELETE FROM flow_execution_history');
      const deletedRows = deleteResult.rowCount || 0;
      console.log(`   ✅ Deleted ${deletedRows} flow_execution_history records`);
    } catch (dbError) {
      console.error('   ❌ Failed to clear flow_execution_history:', dbError.message);
    }

    // Step 4: Clear flow scheduling metadata so Flow Management table is empty
    console.log('\n🗑️ Step 4: Clearing flow scheduling metadata (flow_providers, flow_analytics, flow_metadata)...');
    try {
      const pool = require('../config/dbConfig');

      // Delete provider records
      const providersResult = await pool.query('DELETE FROM flow_providers');
      console.log(`   ✅ Deleted ${providersResult.rowCount || 0} flow_providers records`);

      // Delete analytics records (must be before metadata due to FK constraints)
      const analyticsResult = await pool.query('DELETE FROM flow_analytics');
      console.log(`   ✅ Deleted ${analyticsResult.rowCount || 0} flow_analytics records`);

      // Delete metadata records (removes flows from Flow Management)
      const metadataResult = await pool.query('DELETE FROM flow_metadata');
      console.log(`   ✅ Deleted ${metadataResult.rowCount || 0} flow_metadata records`);
    } catch (dbError) {
      console.error('   ❌ Failed to clear flow scheduling metadata:', dbError.message);
    }

    console.log('\n✅ All Redis queues have been reset and flow history & scheduling cleared!');
    console.log('   Ready to start fresh.\n');

  } catch (error) {
    logger.error('Reset all queues failed', {
      error: error.message,
      stack: error.stack
    });
    console.error('\n❌ Operation failed:', error.message);
    console.error(error.stack);
    process.exit(1);
  }
}

main();


