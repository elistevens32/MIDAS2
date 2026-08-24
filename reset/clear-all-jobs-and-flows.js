#!/usr/bin/env node

/**
 * Clear All Jobs and Flows from BullMQ and Redis
 * 
 * This script performs a comprehensive cleanup of:
 * 1. All jobs from all queues (waiting, active, completed, failed, delayed, paused)
 * 2. All repeatable jobs (scheduled flows)
 * 3. Shows before/after counts for verification
 * 
 * WARNING: This action is IRREVERSIBLE. All jobs and flows will be permanently deleted.
 */

require('dotenv').config();
const {
  basicQueue,
  dataIngestionQueue,
  calculationQueue,
  emailQueue,
  healthCheckQueue,
  tradeQueue,
  flowSchedulerQueue
} = require('../jobs/queues');
const { flowManager } = require('../jobs/flows');

// Color logging
const colors = {
  reset: '\x1b[0m',
  bright: '\x1b[1m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  cyan: '\x1b[34m',
  magenta: '\x1b[35m'
};

function log(message, color = 'reset') {
  console.log(`${colors[color]}${message}${colors.reset}`);
}

function logSection(title) {
  console.log('\n' + '='.repeat(80));
  log(title, 'bright');
  console.log('='.repeat(80) + '\n');
}

/**
 * Get job counts for a queue
 */
async function getQueueCounts(queue) {
  try {
    return await queue.getJobCounts();
  } catch (error) {
    console.error(`Error getting counts: ${error.message}`);
    return {
      waiting: 0,
      active: 0,
      completed: 0,
      failed: 0,
      delayed: 0,
      paused: 0,
      waitingChildren: 0
    };
  }
}

/**
 * Get total jobs count
 */
function getTotalJobs(counts) {
  return (counts.waiting || 0) +
         (counts.active || 0) +
         (counts.completed || 0) +
         (counts.failed || 0) +
         (counts.delayed || 0) +
         (counts.waitingChildren || 0);
}

/**
 * Clear all jobs from a queue
 */
async function clearQueue(queue, queueName) {
  try {
    // Pause the queue first to prevent new jobs from being processed
    await queue.pause();
    log(`⏸️  Paused ${queueName}`, 'cyan');
    
    // Clear all jobs using obliterate
    await queue.obliterate({ force: true });
    log(`✅ Cleared all jobs from ${queueName}`, 'green');
    
    return { success: true };
  } catch (error) {
    log(`❌ Error clearing ${queueName}: ${error.message}`, 'red');
    return { success: false, error: error.message };
  }
}

/**
 * Remove all repeatable jobs from a queue
 */
async function removeRepeatableJobs(queue, queueName) {
  try {
    const repeatableJobs = await queue.getRepeatableJobs();
    
    if (repeatableJobs.length === 0) {
      log(`  ℹ️  No repeatable jobs in ${queueName}`, 'cyan');
      return { success: true, removed: 0 };
    }
    
    log(`  📋 Found ${repeatableJobs.length} repeatable jobs in ${queueName}`, 'cyan');
    
    let removed = 0;
    for (const repeatable of repeatableJobs) {
      try {
        await queue.removeRepeatableByKey(repeatable.key);
        removed++;
      } catch (error) {
        log(`  ⚠️  Failed to remove repeatable job ${repeatable.key}: ${error.message}`, 'yellow');
      }
    }
    
    log(`  ✅ Removed ${removed} repeatable jobs from ${queueName}`, 'green');
    return { success: true, removed };
  } catch (error) {
    log(`  ❌ Error removing repeatable jobs from ${queueName}: ${error.message}`, 'red');
    return { success: false, error: error.message, removed: 0 };
  }
}

/**
 * Main execution
 */
async function clearAllJobsAndFlows() {
  logSection('🚨 CLEAR ALL JOBS AND FLOWS - IRREVERSIBLE ACTION');
  
  log('WARNING: This will permanently delete ALL jobs and flows from ALL queues!', 'red');
  log('This includes:', 'yellow');
  log('  • All waiting, active, completed, failed, and delayed jobs', 'yellow');
  log('  • All repeatable jobs (scheduled flows)', 'yellow');
  log('  • All flow schedules', 'yellow');
  log('', 'reset');
  
  // Get confirmation (in production, you might want to add a prompt)
  // For now, we'll proceed - user can cancel with Ctrl+C
  
  const queues = [
    { name: 'basic-queue', queue: basicQueue },
    { name: 'data-ingestion-queue', queue: dataIngestionQueue },
    { name: 'calculation-queue', queue: calculationQueue },
    { name: 'email-queue', queue: emailQueue },
    { name: 'health-check-queue', queue: healthCheckQueue },
    { name: 'trade-queue', queue: tradeQueue },
    { name: 'flow-scheduler-queue', queue: flowSchedulerQueue }
  ];
  
  // Step 1: Show current state
  logSection('STEP 1: Current Queue Status');
  
  const beforeState = {};
  let totalJobsBefore = 0;
  let totalRepeatableBefore = 0;
  
  for (const { name, queue } of queues) {
    const counts = await getQueueCounts(queue);
    const total = getTotalJobs(counts);
    totalJobsBefore += total;
    
    beforeState[name] = {
      counts,
      total
    };
    
    log(`${name}:`, 'cyan');
    log(`  Waiting: ${counts.waiting || 0}`, 'reset');
    log(`  Active: ${counts.active || 0}`, 'reset');
    log(`  Completed: ${counts.completed || 0}`, 'reset');
    log(`  Failed: ${counts.failed || 0}`, 'reset');
    log(`  Delayed: ${counts.delayed || 0}`, 'reset');
    log(`  Waiting Children: ${counts.waitingChildren || 0}`, 'reset');
    log(`  TOTAL: ${total}`, 'bright');
    
    // Get repeatable jobs count
    try {
      const repeatableJobs = await queue.getRepeatableJobs();
      beforeState[name].repeatable = repeatableJobs.length;
      totalRepeatableBefore += repeatableJobs.length;
      log(`  Repeatable Jobs: ${repeatableJobs.length}`, 'magenta');
    } catch (error) {
      beforeState[name].repeatable = 0;
      log(`  Repeatable Jobs: Error getting count`, 'yellow');
    }
    
    console.log('');
  }
  
  log(`TOTAL JOBS ACROSS ALL QUEUES: ${totalJobsBefore}`, 'bright');
  log(`TOTAL REPEATABLE JOBS: ${totalRepeatableBefore}`, 'bright');
  
  // Step 2: Clear flows using FlowManager
  logSection('STEP 2: Clearing All Flows');
  
  try {
    log('Clearing flows using FlowManager...', 'cyan');
    const flowResult = await flowManager.clearAllFlows();
    log(`✅ Flow cleanup completed`, 'green');
    log(`  Cancelled flows: ${flowResult.cancelledFlows || 0}`, 'cyan');
    log(`  Database updates: ${flowResult.databaseUpdates || 0}`, 'cyan');
    log(`  Redis cleanup: ${flowResult.redisCleanup || 0}`, 'cyan');
  } catch (error) {
    log(`⚠️  Error clearing flows: ${error.message}`, 'yellow');
    log(`  Continuing with queue cleanup...`, 'cyan');
  }
  
  // Step 3: Remove repeatable jobs from all queues
  logSection('STEP 3: Removing Repeatable Jobs from All Queues');
  
  const repeatableResults = {};
  for (const { name, queue } of queues) {
    log(`Processing ${name}...`, 'cyan');
    repeatableResults[name] = await removeRepeatableJobs(queue, name);
    console.log('');
  }
  
  // Step 4: Clear all jobs from all queues
  logSection('STEP 4: Clearing All Jobs from All Queues');
  
  const clearResults = {};
  for (const { name, queue } of queues) {
    log(`Clearing ${name}...`, 'cyan');
    clearResults[name] = await clearQueue(queue, name);
    console.log('');
  }
  
  // Step 5: Verify cleanup
  logSection('STEP 5: Verification - Final Queue Status');
  
  const afterState = {};
  let totalJobsAfter = 0;
  let totalRepeatableAfter = 0;
  
  for (const { name, queue } of queues) {
    const counts = await getQueueCounts(queue);
    const total = getTotalJobs(counts);
    totalJobsAfter += total;
    
    afterState[name] = {
      counts,
      total
    };
    
    log(`${name}:`, 'cyan');
    log(`  Waiting: ${counts.waiting || 0}`, 'reset');
    log(`  Active: ${counts.active || 0}`, 'reset');
    log(`  Completed: ${counts.completed || 0}`, 'reset');
    log(`  Failed: ${counts.failed || 0}`, 'reset');
    log(`  Delayed: ${counts.delayed || 0}`, 'reset');
    log(`  Waiting Children: ${counts.waitingChildren || 0}`, 'reset');
    log(`  TOTAL: ${total}`, total === 0 ? 'green' : 'red');
    
    // Get repeatable jobs count
    try {
      const repeatableJobs = await queue.getRepeatableJobs();
      afterState[name].repeatable = repeatableJobs.length;
      totalRepeatableAfter += repeatableJobs.length;
      log(`  Repeatable Jobs: ${repeatableJobs.length}`, repeatableJobs.length === 0 ? 'green' : 'red');
    } catch (error) {
      afterState[name].repeatable = 0;
      log(`  Repeatable Jobs: Error getting count`, 'yellow');
    }
    
    console.log('');
  }
  
  log(`TOTAL JOBS AFTER CLEANUP: ${totalJobsAfter}`, totalJobsAfter === 0 ? 'green' : 'red');
  log(`TOTAL REPEATABLE JOBS AFTER CLEANUP: ${totalRepeatableAfter}`, totalRepeatableAfter === 0 ? 'green' : 'red');
  
  // Step 6: Summary
  logSection('STEP 6: Cleanup Summary');
  
  const jobsRemoved = totalJobsBefore - totalJobsAfter;
  const repeatableRemoved = totalRepeatableBefore - totalRepeatableAfter;
  
  log(`Jobs Removed: ${jobsRemoved}`, 'green');
  log(`Repeatable Jobs Removed: ${repeatableRemoved}`, 'green');
  log(`Total Items Removed: ${jobsRemoved + repeatableRemoved}`, 'bright');
  
  // Check if all queues are empty
  const allEmpty = totalJobsAfter === 0 && totalRepeatableAfter === 0;
  
  if (allEmpty) {
    log('\n✅ SUCCESS: All queues are now empty!', 'green');
    log('All jobs and flows have been cleared successfully.', 'green');
  } else {
    log('\n⚠️  WARNING: Some queues still contain jobs or repeatable jobs', 'yellow');
    log('Please review the queue status above.', 'yellow');
  }
  
  log('\n💡 Note: All queues are currently PAUSED.', 'cyan');
  log('   Resume queues when ready to process new jobs.', 'cyan');
  
  // Close connections
  console.log('\n');
  log('Closing connections...', 'cyan');
  
  for (const { queue } of queues) {
    try {
      await queue.close();
    } catch (error) {
      // Ignore close errors
    }
  }
  
  log('✅ Cleanup complete!', 'green');
  
  process.exit(allEmpty ? 0 : 1);
}

// Run the cleanup
clearAllJobsAndFlows().catch((error) => {
  log(`\n❌ Fatal error: ${error.message}`, 'red');
  console.error(error);
  process.exit(1);
});

