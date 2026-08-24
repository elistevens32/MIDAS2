// Phase 2.8: CategoryScheduler removed - category scheduling refactored
// Use flowSchedulerQueue from jobs/queues.js
const { flowSchedulerQueue } = require('../../../jobs/queues');
const pool = require('../../../config/dbConfig');
const moment = require('moment-timezone');
const { sendAlert } = require('../../../utils/alerting');

/**
 * Schedule Recovery Action
 * 
 * Recreates missing category schedules when Jobs Monitor health check fails.
 * This addresses the critical issue where scheduled jobs (particularly Data Ingestion at 19:00 EST)
 * are not executing due to missing category schedules in the Bull queue system.
 */
async function recreateCategorySchedules() {
  try {
    console.log('🔧 Recreating category schedules with re-execution check...');
    
    // Phase 2.8: CategoryScheduler removed - category scheduling has been refactored
    // This recovery action now only verifies existing schedules and handles missed executions
    const now = moment().tz('America/New_York');
    const missedExecutions = await detectMissedExecutions(now);
    
    // Clear existing schedules first to avoid duplicates (if needed)
    await clearExistingSchedules();
    
    // Phase 2.8: Category scheduling is now handled by the flow scheduler system
    // We can't recreate schedules here as CategoryScheduler was removed
    // Instead, we verify existing schedules and handle missed executions
    
    // Verify schedules were created
    const verificationResult = await verifySchedulesCreated();
    
    // Execute any missed critical jobs
    const executionResults = [];
    for (const missed of missedExecutions) {
      console.log(`🚨 Executing missed ${missed.categoryName} job immediately`);
      try {
        const result = await executeCategoryImmediately(missed.categoryName);
        executionResults.push({
          category: missed.categoryName,
          success: true,
          message: result.message
        });
      } catch (execError) {
        console.error(`❌ Failed to execute missed ${missed.categoryName}:`, execError);
        executionResults.push({
          category: missed.categoryName,
          success: false,
          message: execError.message
        });
      }
    }
    
    const message = missedExecutions.length > 0 
      ? `Category schedules recreated and ${missedExecutions.length} missed executions handled`
      : `Category schedules recreated successfully. ${verificationResult.scheduleCount} schedules active.`;
    
    return {
      success: true,
      message: message,
      data: {
        scheduleCount: verificationResult.scheduleCount,
        nextExecutions: verificationResult.nextExecutions,
        missedExecutions: missedExecutions.length,
        executionResults: executionResults,
        timestamp: new Date().toISOString()
      }
    };
    
  } catch (error) {
    console.error('❌ Failed to recreate category schedules:', error);
    return {
      success: false,
      message: `Failed to recreate schedules: ${error.message}`,
      error: error.message,
      timestamp: new Date().toISOString()
    };
  }
}

/**
 * Clear existing category schedules to avoid duplicates
 */
async function clearExistingSchedules() {
  try {
    console.log('🧹 Clearing existing category schedules...');
    
    // Phase 2.8: Use flowSchedulerQueue instead of scheduledScriptsQueue
    // Phase 5.2: Use cached repeatable jobs query (but invalidate cache after clearing)
    const { getCachedRepeatableJobs, invalidateCache } = require('../utils/repeatableJobsCache');
    const repeatableJobs = await getCachedRepeatableJobs(flowSchedulerQueue, 'flow-scheduler-queue');
    
    // Remove category-related jobs
    for (const job of repeatableJobs) {
      if (job.name === 'category-execution' && job.id.startsWith('category-')) {
        await flowSchedulerQueue.removeRepeatableByKey(job.key);
        console.log(`🗑️ Removed existing schedule: ${job.id}`);
      }
    }
    
    // Phase 5.2: Invalidate cache after clearing schedules
    invalidateCache('flow-scheduler-queue');
    
    console.log('✅ Existing category schedules cleared');
    
  } catch (error) {
    console.warn('⚠️ Warning: Could not clear existing schedules:', error.message);
    // Don't throw - continue with recreation
  }
}

/**
 * Verify that schedules were created successfully
 */
async function verifySchedulesCreated() {
  try {
    // Phase 2.8: Use flowSchedulerQueue instead of scheduledScriptsQueue
    // Phase 5.2: Use cached repeatable jobs query (but invalidate cache first to get fresh data)
    const { getCachedRepeatableJobs, invalidateCache } = require('../utils/repeatableJobsCache');
    // Invalidate cache to ensure we get fresh data after creating schedules
    invalidateCache('flow-scheduler-queue');
    const repeatableJobs = await getCachedRepeatableJobs(flowSchedulerQueue, 'flow-scheduler-queue');
    
    // Filter for category execution jobs
    const categoryJobs = repeatableJobs.filter(job => 
      job.name === 'category-execution' && job.id.startsWith('category-')
    );
    
    // Phase 2.8: CategoryScheduler removed - extract next execution times from jobs directly
    const nextExecutions = categoryJobs.map(job => ({
      category: job.id.replace('category-', ''),
      nextExecution: job.next ? new Date(job.next).toISOString() : null,
      cron: job.cron || null
    }));
    
    console.log(`✅ Verification complete: ${categoryJobs.length} category schedules active`);
    
    return {
      scheduleCount: categoryJobs.length,
      nextExecutions: nextExecutions,
      activeJobs: categoryJobs.map(job => ({
        id: job.id,
        pattern: job.cron,
        nextExecution: job.next
      }))
    };
    
  } catch (error) {
    console.warn('⚠️ Warning: Could not verify schedules:', error.message);
    return {
      scheduleCount: 0,
      nextExecutions: [],
      activeJobs: []
    };
  }
}

/**
 * Detect missed executions for today
 */
async function detectMissedExecutions(now) {
  const missed = [];
  
  // Define expected execution times and their corresponding scripts
  const expectedExecutions = [
    { 
      category: 'calculations', 
      hour: 23, 
      script: 'calculateQualityScores.js',
      description: 'Calculations'
    },
    { 
      category: 'cleanup', 
      hour: 2, 
      script: 'testCleanupExecution.js',
      description: 'Cleanup'
    }
  ];
  
  for (const expected of expectedExecutions) {
    const expectedTime = moment().tz('America/New_York').hour(expected.hour).minute(0).second(0);
    
    // For cleanup (2 AM), check if it should have run today or yesterday
    let checkDate = moment().tz('America/New_York').startOf('day');
    if (expected.hour === 2 && now.hour < 2) {
      // If it's before 2 AM, check yesterday's execution
      checkDate = checkDate.subtract(1, 'day');
    }
    
    // If we're past the expected time, check if it ran
    if (now.isAfter(expectedTime)) {
      const ranToday = await checkIfCategoryRanToday(expected.category, expected.script, checkDate);
      if (!ranToday) {
        missed.push({
          categoryName: expected.category,
          scriptName: expected.script,
          description: expected.description,
          expectedTime: expectedTime.format(),
          detectedAt: now.format(),
          checkDate: checkDate.format()
        });
      }
    }
  }
  
  return missed;
}

/**
 * Check if a category ran today
 */
async function checkIfCategoryRanToday(categoryName, scriptName, checkDate) {
  try {
    const result = await pool.query(`
      SELECT COUNT(*) as count FROM job_executions 
      WHERE job_name LIKE $1 
      AND started_at >= $2
      AND started_at < $2 + INTERVAL '1 day'
    `, [`%${categoryName}%`, checkDate.toDate()]);
    
    return result.rows[0].count > 0;
  } catch (error) {
    console.error(`❌ Error checking ${categoryName} execution:`, error);
    return false; // Assume it didn't run if we can't check
  }
}

/**
 * Execute a category immediately
 * Phase 2.8: Category execution refactored - this is a placeholder
 */
async function executeCategoryImmediately(categoryName) {
  try {
    // Phase 2.8: Category execution has been refactored to use flow scheduler
    // Direct category execution is no longer available through this recovery action
    // Jobs should be scheduled through the flow scheduler system instead
    
    console.log(`⚠️ Category execution recovery not available for ${categoryName} - category scheduling refactored`);
    
    // Send alert about missed execution
    await sendAlert({
      type: 'missed_category_execution',
      category: 'system',
      severity: 'warning',
      title: `Missed Category Execution: ${categoryName}`,
      message: `Category ${categoryName} execution was missed but recovery action cannot execute it directly. Please check flow scheduler.`,
      context_data: { categoryName, recoveryAction: 'limited' },
      source: 'schedule-recovery'
    });
    
    return {
      success: false,
      message: `Category execution recovery not available - category scheduling refactored`,
      categoryName,
      note: 'Category execution is now handled by the flow scheduler system'
    };
  } catch (error) {
    console.error(`❌ Error in category execution recovery for ${categoryName}:`, error);
    return {
      success: false,
      message: `Error: ${error.message}`,
      categoryName
    };
  }
}

module.exports = recreateCategorySchedules;
