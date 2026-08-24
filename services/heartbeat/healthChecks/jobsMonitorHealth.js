// Phase 2.8: Fixed import - use queues from jobs/queues.js
const { 
  dataIngestionQueue,
  flowSchedulerQueue
} = require('../../../jobs/queues');
const { exec } = require('child_process');
const util = require('util');
const internalApiClient = require('../../../config/internalApiClient');
const execPromise = util.promisify(exec);

/**
 * Comprehensive Jobs Monitor Health Check for Heartbeat Service
 * 
 * This check verifies:
 * 1. Bull queue system health and responsiveness
 * 2. Main app process is running (PM2 process 'app')
 * 3. Job processors are active and listening
 * 4. Scheduled jobs are properly configured
 */
async function checkJobsMonitor() {
  try {
    const healthChecks = {
      queues: await checkBullQueues(),
      mainApp: await checkMainAppProcess(),
      scheduledJobs: await checkScheduledJobs()
    };
    
    // Determine overall health
    const allHealthy = Object.values(healthChecks).every(check => check.healthy);
    
    if (!allHealthy) {
      return {
        healthy: false,
        message: 'Jobs Monitor system has issues - see details',
        data: healthChecks,
        timestamp: new Date().toISOString()
      };
    }
    
    return {
      healthy: true,
      message: 'Jobs Monitor system fully operational',
      data: healthChecks,
      timestamp: new Date().toISOString()
    };
    
  } catch (error) {
    return {
      healthy: false,
      message: `Jobs Monitor error: ${error.message}`,
      error: error.message,
      timestamp: new Date().toISOString()
    };
  }
}

/**
 * Check Bull queue system health
 * Phase 5.1: Optimized with parallel queue checks
 */
async function checkBullQueues() {
  try {
    // Phase 2.8: Use actual queues from jobs/queues.js
    const queues = [
      { name: 'data-ingestion-queue', queue: dataIngestionQueue },
      { name: 'flow-scheduler-queue', queue: flowSchedulerQueue }
    ];
    
    // Phase 5.1: Parallelize queue checks for better performance
    const queuePromises = queues.map(async ({ name, queue }) => {
      try {
        // Phase 2.8 & 5.1: Use getJobCounts() instead of fetching all jobs (optimized)
        // Phase 5.1: Parallelized queue checks
        const counts = await queue.getJobCounts();
        
        return {
          name,
          status: {
            healthy: true,
            waiting: counts.waiting || 0,
            active: counts.active || 0,
            completed: counts.completed || 0,
            failed: counts.failed || 0,
            delayed: counts.delayed || 0,
            total: (counts.waiting || 0) + (counts.active || 0) + (counts.completed || 0) + (counts.failed || 0) + (counts.delayed || 0)
          }
        };
        
      } catch (queueError) {
        return {
          name,
          status: {
            healthy: false,
            error: queueError.message
          }
        };
      }
    });
    
    // Wait for all queue checks to complete in parallel
    const results = await Promise.all(queuePromises);
    
    // Build queue status object from results
    const queueStatus = {};
    let allQueuesHealthy = true;
    
    for (const { name, status } of results) {
      queueStatus[name] = status;
      if (!status.healthy) {
        allQueuesHealthy = false;
      }
    }
    
    return {
      healthy: allQueuesHealthy,
      message: allQueuesHealthy ? 'Bull queues healthy' : 'One or more Bull queues not responding',
      data: queueStatus
    };
    
  } catch (error) {
    return {
      healthy: false,
      message: `Bull queue check failed: ${error.message}`,
      error: error.message
    };
  }
}

/**
 * Check if main app process is running
 * Phase 2: Try comprehensive API-based health check first, fallback to basic, then PM2
 */
async function checkMainAppProcess() {
  try {
    // Phase 2: Try comprehensive API-based health check first
    console.log('🔍 [PHASE2] Attempting comprehensive API-based health check...');
    const comprehensiveHealth = await internalApiClient.getComprehensiveHealth();
    
    if (comprehensiveHealth && comprehensiveHealth.success && comprehensiveHealth.data) {
      const healthData = comprehensiveHealth.data;
      console.log(`✅ [PHASE2] Comprehensive health check successful: ${healthData.overall}`);
      
      return {
        healthy: healthData.overall === 'healthy',
        message: `Main app comprehensive health: ${healthData.overall}`,
        data: {
          method: 'comprehensive-api',
          overall: healthData.overall,
          responseTime: healthData.responseTime,
          services: healthData.services,
          metadata: healthData.metadata,
          timestamp: healthData.timestamp
        }
      };
    }
    
    console.log('⚠️ [PHASE2] Comprehensive health check failed, trying basic API check...');
    
  } catch (comprehensiveError) {
    console.log(`⚠️ [PHASE2] Comprehensive API call failed: ${comprehensiveError.message}, trying basic API check...`);
  }
  
  // Fallback to Phase 1 basic API check
  try {
    console.log('🔍 [PHASE1] Attempting basic API-based health check...');
    const basicHealth = await internalApiClient.getBasicHealth();
    
    if (basicHealth && basicHealth.success && basicHealth.status === 'healthy') {
      console.log('✅ [PHASE1] Basic API health check successful');
      return {
        healthy: true,
        message: 'Main app basic API responding and healthy',
        data: {
          method: 'basic-api',
          authLevel: basicHealth.authLevel,
          timestamp: basicHealth.timestamp,
          message: basicHealth.message
        }
      };
    }
    
    console.log('⚠️ [PHASE1] Basic API health check failed, falling back to PM2 check');
    
  } catch (basicError) {
    console.log(`⚠️ [PHASE1] Basic API call failed: ${basicError.message}, falling back to PM2 check`);
  }
  
  // Fallback to PM2 check if both API methods fail
  try {
    console.log('🔍 [FALLBACK] Checking PM2 process status...');
    // Check if PM2 process 'app' is running
    const { stdout, stderr } = await execPromise('pm2 jlist');
    
    if (stderr) {
      return {
        healthy: false,
        message: `PM2 error: ${stderr}`,
        error: stderr,
        data: { method: 'pm2-fallback' }
      };
    }
    
    const pm2Processes = JSON.parse(stdout);
    // Look for 'midas-app' process (actual process name) or 'app' (legacy name)
    const appProcess = pm2Processes.find(proc => proc.name === 'midas-app' || proc.name === 'app');
    
    if (!appProcess) {
      return {
        healthy: false,
        message: 'Main app process not found in PM2',
        data: { 
          method: 'pm2-fallback',
          pm2Processes: pm2Processes.map(p => ({ name: p.name, status: p.pm2_env?.status })) 
        }
      };
    }
    
    const processStatus = appProcess.pm2_env?.status;
    if (processStatus !== 'online') {
      return {
        healthy: false,
        message: `Main app process status: ${processStatus}`,
        data: { 
          method: 'pm2-fallback',
          processName: appProcess.name,
          status: processStatus,
          uptime: appProcess.pm2_env?.pm_uptime,
          restarts: appProcess.pm2_env?.restart_time
        }
      };
    }
    
    return {
      healthy: true,
      message: 'Main app process running (PM2 fallback)',
      data: {
        method: 'pm2-fallback',
        processName: appProcess.name,
        status: processStatus,
        uptime: appProcess.pm2_env?.pm_uptime,
        restarts: appProcess.pm2_env?.restart_time,
        memory: appProcess.monit?.memory,
        cpu: appProcess.monit?.cpu
      }
    };
    
  } catch (pm2Error) {
    return {
      healthy: false,
      message: `All health check methods failed: ${pm2Error.message}`,
      error: pm2Error.message,
      data: { 
        method: 'all-failed',
        comprehensiveApiError: 'Comprehensive API call failed',
        basicApiError: 'Basic API call failed',
        pm2Error: pm2Error.message
      }
    };
  }
}

/**
 * Check if scheduled jobs are properly configured
 * Phase 5.2: Optimized with cached repeatable jobs queries
 */
async function checkScheduledJobs() {
  try {
    // Phase 2.8: Use flowSchedulerQueue instead of scheduledScriptsQueue
    // Phase 5.2: Use cached repeatable jobs query
    const { getCachedRepeatableJobs } = require('../utils/repeatableJobsCache');
    const repeatableJobs = await getCachedRepeatableJobs(flowSchedulerQueue, 'flow-scheduler-queue');
    
    // Filter for category execution jobs (Data Ingestion, etc.)
    const categoryJobs = repeatableJobs.filter(job => 
      job.name === 'category-execution' && 
      job.id && job.id.startsWith('category-')
    );
    
    if (categoryJobs.length === 0) {
      return {
        healthy: false,
        message: 'No scheduled category jobs found',
        data: { 
          totalRepeatableJobs: repeatableJobs.length,
          categoryJobs: 0
        }
      };
    }
    
    // Check if Data Ingestion job is scheduled
    const dataIngestionJob = categoryJobs.find(job => 
      job.id === 'category-data-ingestion'
    );
    
    if (!dataIngestionJob) {
      return {
        healthy: false,
        message: 'Data Ingestion category job not scheduled',
        data: { 
          totalCategoryJobs: categoryJobs.length,
          categoryJobIds: categoryJobs.map(job => job.id),
          dataIngestionScheduled: false
        }
      };
    }
    
    return {
      healthy: true,
      message: 'Scheduled jobs properly configured',
      data: {
        totalRepeatableJobs: repeatableJobs.length,
        totalCategoryJobs: categoryJobs.length,
        categoryJobIds: categoryJobs.map(job => job.id),
        dataIngestionScheduled: true,
        dataIngestionNextRun: dataIngestionJob.next
      }
    };
    
  } catch (error) {
    return {
      healthy: false,
      message: `Scheduled jobs check failed: ${error.message}`,
      error: error.message
    };
  }
}

module.exports = checkJobsMonitor;
