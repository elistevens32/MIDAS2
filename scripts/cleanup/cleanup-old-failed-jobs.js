#!/usr/bin/env node
/**
 * Cleanup Old Failed Jobs Script
 * Phase 3.5.2: Remove old failed jobs based on retention policy
 * 
 * This script removes failed jobs older than the retention period (default: 30 days).
 * It can be run manually or scheduled as part of maintenance.
 * 
 * Usage:
 *   node scripts/cleanup/cleanup-old-failed-jobs.js [--dry-run] [--retention-days=30]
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

// All queues to clean
const queues = [
  { name: 'data-ingestion-queue', ref: dataIngestionQueue },
  { name: 'calculation-queue', ref: calculationQueue },
  { name: 'email-queue', ref: emailQueue },
  { name: 'health-check-queue', ref: healthCheckQueue },
  { name: 'trade-queue', ref: tradeQueue },
  { name: 'flow-scheduler-queue', ref: flowSchedulerQueue }
];

/**
 * Parse command line arguments
 */
function parseArgs() {
  const args = process.argv.slice(2);
  const options = {
    dryRun: false,
    retentionDays: 30
  };
  
  args.forEach(arg => {
    if (arg === '--dry-run') {
      options.dryRun = true;
    } else if (arg.startsWith('--retention-days=')) {
      options.retentionDays = parseInt(arg.split('=')[1], 10) || 30;
    }
  });
  
  return options;
}

/**
 * Cleanup old failed jobs for a single queue
 */
async function cleanupQueue(queueName, queue, retentionDays, dryRun) {
  try {
    const failedJobs = await queue.getFailed(0, 10000); // Get up to 10,000 failed jobs
    
    const cutoffDate = moment().tz(EST_TIMEZONE).subtract(retentionDays, 'days');
    let cleaned = 0;
    let skipped = 0;
    let errors = 0;
    
    console.log(`\n🎯 Processing ${queueName}...`);
    console.log(`   Total failed jobs: ${failedJobs.length}`);
    console.log(`   Retention cutoff: ${cutoffDate.format('YYYY-MM-DD HH:mm:ss z')} (${retentionDays} days ago)`);
    
    for (const job of failedJobs) {
      try {
        const failedTime = job.finishedOn || job.processedOn || job.timestamp;
        if (!failedTime) {
          skipped++;
          continue;
        }
        
        const failedMoment = moment(failedTime).tz(EST_TIMEZONE);
        
        if (failedMoment.isBefore(cutoffDate)) {
          if (dryRun) {
            console.log(`   [DRY RUN] Would remove job ${job.id} (${job.name || 'N/A'}) - failed ${failedMoment.format('YYYY-MM-DD HH:mm:ss z')}`);
            cleaned++;
          } else {
            await job.remove();
            cleaned++;
            if (cleaned % 100 === 0) {
              console.log(`   Removed ${cleaned} jobs...`);
            }
          }
        } else {
          skipped++;
        }
      } catch (error) {
        errors++;
        logger.warn(`Error processing job ${job.id} in ${queueName}`, {
          error: error.message,
          jobId: job.id
        });
      }
    }
    
    console.log(`   ✅ Cleaned: ${cleaned}, Skipped: ${skipped}, Errors: ${errors}`);
    
    return {
      queueName,
      total: failedJobs.length,
      cleaned,
      skipped,
      errors
    };
  } catch (error) {
    logger.error(`Failed to cleanup queue ${queueName}`, {
      error: error.message,
      stack: error.stack
    });
    return {
      queueName,
      total: 0,
      cleaned: 0,
      skipped: 0,
      errors: 1,
      error: error.message
    };
  }
}

/**
 * Main cleanup function
 */
async function cleanupOldFailedJobs() {
  const options = parseArgs();
  
  console.log('\n🧹 Cleanup Old Failed Jobs');
  console.log('='.repeat(60));
  console.log(`Timestamp: ${moment().tz(EST_TIMEZONE).format('YYYY-MM-DD HH:mm:ss z')}`);
  console.log(`Mode: ${options.dryRun ? 'DRY RUN (no changes will be made)' : 'LIVE (jobs will be removed)'}`);
  console.log(`Retention Period: ${options.retentionDays} days`);
  console.log('='.repeat(60));
  
  const summary = {
    timestamp: moment().tz(EST_TIMEZONE).toISOString(),
    dryRun: options.dryRun,
    retentionDays: options.retentionDays,
    queues: {},
    total: {
      total: 0,
      cleaned: 0,
      skipped: 0,
      errors: 0
    }
  };
  
  // Cleanup each queue
  for (const { name, ref } of queues) {
    const result = await cleanupQueue(name, ref, options.retentionDays, options.dryRun);
    summary.queues[name] = result;
    summary.total.total += result.total || 0;
    summary.total.cleaned += result.cleaned || 0;
    summary.total.skipped += result.skipped || 0;
    summary.total.errors += result.errors || 0;
  }
  
  console.log('\n' + '='.repeat(60));
  console.log('📊 CLEANUP SUMMARY');
  console.log('='.repeat(60));
  console.log(`Total Failed Jobs: ${summary.total.total}`);
  console.log(`${options.dryRun ? 'Would Clean' : 'Cleaned'}: ${summary.total.cleaned}`);
  console.log(`Skipped (within retention): ${summary.total.skipped}`);
  console.log(`Errors: ${summary.total.errors}`);
  
  if (options.dryRun) {
    console.log('\n💡 This was a dry run. Run without --dry-run to actually remove jobs.');
  } else {
    console.log('\n✅ Cleanup complete');
  }
  
  console.log('='.repeat(60) + '\n');
  
  return summary;
}

// Run cleanup if executed directly
if (require.main === module) {
  cleanupOldFailedJobs()
    .then(() => {
      process.exit(0);
    })
    .catch((error) => {
      console.error('❌ Cleanup failed:', error);
      process.exit(1);
    });
}

module.exports = { cleanupOldFailedJobs };

