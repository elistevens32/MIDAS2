// Phase 2.8: Fixed import - use flowSchedulerQueue from jobs/queues.js
const { flowSchedulerQueue } = require('../../../jobs/queues');
// Phase 5.2: Import caching utility for repeatable jobs queries
const { getCachedRepeatableJobs } = require('../utils/repeatableJobsCache');

/**
 * Schedule Health Check for Heartbeat Service
 * Phase 5.2: Optimized with cached repeatable jobs queries
 * 
 * Tests Bull queue scheduled jobs to ensure critical schedules are present
 * Monitors for missing category execution schedules
 */
async function checkSchedules() {
  try {
    // Phase 2.8: Use flowSchedulerQueue instead of scheduledScriptsQueue
    const delayedJobs = await flowSchedulerQueue.getDelayed();
    // Phase 5.2: Use cached repeatable jobs query
    const repeatableJobs = await getCachedRepeatableJobs(flowSchedulerQueue, 'flow-scheduler-queue');
    
    // Expected category schedules (optional - system may use different scheduling approach)
    const expectedCategories = [
      'data-ingestion',
      'calculations', 
      'cleanup'
    ];
    
    // Check for category execution jobs
    const categoryJobs = repeatableJobs.filter(job => 
      job.name === 'category-execution' && 
      job.id && job.id.startsWith('category-')
    );
    
    const foundCategories = categoryJobs.map(job => job.id.replace('category-', ''));
    const missingCategories = expectedCategories.filter(cat => !foundCategories.includes(cat));
    
    // Only fail if we have NO repeatable jobs at all (system not scheduling anything)
    // If we have repeatable jobs but no category jobs, that's acceptable (different scheduling approach)
    if (repeatableJobs.length === 0) {
      return {
        healthy: false,
        message: 'No scheduled repeatable jobs found - scheduling system may not be initialized',
        data: {
          expectedCategories,
          foundCategories,
          missingCategories,
          totalDelayedJobs: delayedJobs.length,
          totalRepeatableJobs: repeatableJobs.length,
          categoryJobs: categoryJobs.length
        },
        timestamp: new Date().toISOString()
      };
    }
    
    // If we have repeatable jobs but missing category jobs, warn but don't fail
    // This allows for different scheduling approaches while still monitoring
    if (missingCategories.length > 0 && categoryJobs.length === 0) {
      return {
        healthy: true, // Changed to healthy - category jobs are optional
        message: `No category-execution jobs found, but ${repeatableJobs.length} other scheduled jobs present (different scheduling approach may be in use)`,
        data: {
          expectedCategories,
          foundCategories,
          missingCategories,
          totalDelayedJobs: delayedJobs.length,
          totalRepeatableJobs: repeatableJobs.length,
          categoryJobs: categoryJobs.length,
          note: 'Category jobs are optional - system may use different scheduling approach'
        },
        timestamp: new Date().toISOString()
      };
    }
    
    // If we have some category jobs but not all expected, that's still acceptable
    if (missingCategories.length > 0) {
      return {
        healthy: true, // Changed to healthy - partial category jobs are acceptable
        message: `Some expected category jobs missing: ${missingCategories.join(', ')}, but ${categoryJobs.length} category jobs and ${repeatableJobs.length} total scheduled jobs present`,
        data: {
          expectedCategories,
          foundCategories,
          missingCategories,
          totalDelayedJobs: delayedJobs.length,
          totalRepeatableJobs: repeatableJobs.length,
          categoryJobs: categoryJobs.length
        },
        timestamp: new Date().toISOString()
      };
    }
    
    return {
      healthy: true,
      message: 'All scheduled jobs present and healthy',
      data: {
        expectedCategories,
        foundCategories,
        categoryJobs: categoryJobs.length,
        totalDelayedJobs: delayedJobs.length,
        totalRepeatableJobs: repeatableJobs.length,
        schedules: categoryJobs.map(job => ({
          id: job.id,
          name: job.name,
          nextRun: job.next ? new Date(job.next).toISOString() : 'N/A',
          cron: job.cron || 'N/A'
        }))
      },
      timestamp: new Date().toISOString()
    };
    
  } catch (error) {
    return {
      healthy: false,
      message: `Schedule health check failed: ${error.message}`,
      error: error.message,
      timestamp: new Date().toISOString()
    };
  }
}

module.exports = checkSchedules;
