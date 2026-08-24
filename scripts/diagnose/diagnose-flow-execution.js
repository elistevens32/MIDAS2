#!/usr/bin/env node

/**
 * Flow Execution Diagnostic Script
 * 
 * Performs comprehensive diagnostics to identify why flows are not executing
 * 
 * Usage:
 *   node scripts/diagnose/diagnose-flow-execution.js [flowId]
 */

require('dotenv').config();
const { flowManager } = require('../../jobs/flows');
const { flowSchedulerQueue } = require('../../jobs/queues');
const pool = require('../../config/dbConfig');
const redis = require('../../config/redisConfig');

async function checkFlowInDatabase(flowId) {
  console.log('\n📋 Test 1: Check Flow in Database');
  console.log('─'.repeat(80));
  
  try {
    const query = `
      SELECT 
        flow_id,
        flow_name,
        flow_type,
        status,
        execution_interval,
        interval_cron,
        schedule_time,
        timezone,
        cron_pattern,
        next_run_time,
        total_providers,
        created_at,
        updated_at
      FROM flow_metadata
      WHERE flow_id = $1 OR flow_name LIKE $2
      ORDER BY created_at DESC
    `;
    
    const result = await pool.query(query, [flowId || '', `%${flowId || 'start-trade-heartbeat'}%`]);
    
    if (result.rows.length === 0) {
      console.log('   ❌ No flows found matching criteria');
      return null;
    }
    
    console.log(`   ✅ Found ${result.rows.length} flow(s) in database:`);
    result.rows.forEach((flow, index) => {
      console.log(`\n   Flow ${index + 1}:`);
      console.log(`      Flow ID: ${flow.flow_id}`);
      console.log(`      Flow Name: ${flow.flow_name}`);
      console.log(`      Status: ${flow.status}`);
      console.log(`      Execution Interval: ${flow.execution_interval || 'N/A'}`);
      console.log(`      Interval Cron: ${flow.interval_cron || 'N/A'}`);
      console.log(`      Schedule Time: ${flow.schedule_time || 'N/A'}`);
      console.log(`      Timezone: ${flow.timezone || 'N/A'}`);
      console.log(`      Cron Pattern: ${flow.cron_pattern || 'N/A'}`);
      console.log(`      Next Run Time: ${flow.next_run_time || 'N/A'}`);
      console.log(`      Total Providers: ${flow.total_providers || 0}`);
      console.log(`      Created: ${flow.created_at}`);
      console.log(`      Updated: ${flow.updated_at}`);
    });
    
    return result.rows[0];
  } catch (error) {
    console.error(`   ❌ Error checking database: ${error.message}`);
    return null;
  }
}

async function checkFlowProviders(flowId) {
  console.log('\n📋 Test 2: Check Flow Providers');
  console.log('─'.repeat(80));
  
  try {
    const providers = await flowManager.getFlowProviders(flowId);
    
    if (!providers || providers.length === 0) {
      console.log('   ❌ No providers found for this flow');
      return [];
    }
    
    console.log(`   ✅ Found ${providers.length} provider(s):`);
    providers.forEach((provider, index) => {
      console.log(`\n   Provider ${index + 1}:`);
      console.log(`      ID: ${provider.id}`);
      console.log(`      Name: ${provider.provider_name}`);
      console.log(`      Queue: ${provider.provider_queue}`);
      console.log(`      Execution Order: ${provider.execution_order}`);
      console.log(`      Status: ${provider.execution_status || 'N/A'}`);
      console.log(`      Dependency: ${provider.dependency_provider_id || 'None'}`);
    });
    
    return providers;
  } catch (error) {
    console.error(`   ❌ Error checking providers: ${error.message}`);
    return [];
  }
}

async function checkRepeatableJobInBullMQ(flowId) {
  console.log('\n📋 Test 3: Check Repeatable Job in BullMQ');
  console.log('─'.repeat(80));
  
  try {
    const repeatableJobs = await flowSchedulerQueue.getRepeatableJobs();
    const expectedKey = `flow-repeatable-${flowId}`;
    
    console.log(`   Total repeatable jobs in flow-scheduler-queue: ${repeatableJobs.length}`);
    
    if (repeatableJobs.length === 0) {
      console.log('   ❌ No repeatable jobs found in queue');
      return null;
    }
    
    // Find the specific flow's repeatable job
    const flowJob = repeatableJobs.find(job => 
      job.key === expectedKey || 
      job.name === `flow-repeatable-${flowId}` ||
      job.id === `flow-repeatable-${flowId}`
    );
    
    if (!flowJob) {
      console.log(`   ❌ Repeatable job not found for flow: ${flowId}`);
      console.log(`   Expected key: ${expectedKey}`);
      console.log(`\n   Available repeatable jobs:`);
      repeatableJobs.forEach((job, index) => {
        console.log(`      ${index + 1}. Key: ${job.key}, Name: ${job.name}, ID: ${job.id}`);
      });
      return null;
    }
    
    console.log(`   ✅ Found repeatable job for flow:`);
    console.log(`      Key: ${flowJob.key}`);
    console.log(`      Name: ${flowJob.name}`);
    console.log(`      ID: ${flowJob.id}`);
    console.log(`      Pattern: ${flowJob.pattern || 'N/A'}`);
    console.log(`      Every: ${flowJob.every ? `${flowJob.every}ms` : 'N/A'}`);
    console.log(`      Timezone: ${flowJob.tz || 'N/A'}`);
    console.log(`      Next Run: ${flowJob.next ? new Date(flowJob.next).toISOString() : 'N/A'}`);
    
    // Check if next run time is in the past
    if (flowJob.next) {
      const nextRun = new Date(flowJob.next);
      const now = new Date();
      if (nextRun < now) {
        console.log(`   ⚠️  WARNING: Next run time is in the past!`);
        console.log(`      Next Run: ${nextRun.toISOString()}`);
        console.log(`      Current Time: ${now.toISOString()}`);
        console.log(`      Difference: ${now - nextRun}ms ago`);
      }
    }
    
    return flowJob;
  } catch (error) {
    console.error(`   ❌ Error checking BullMQ: ${error.message}`);
    console.error(`   Stack: ${error.stack}`);
    return null;
  }
}

async function checkQueueStatus() {
  console.log('\n📋 Test 4: Check Queue Status');
  console.log('─'.repeat(80));
  
  try {
    const jobCounts = await flowSchedulerQueue.getJobCounts();
    
    console.log(`   Queue: flow-scheduler-queue`);
    console.log(`      Waiting: ${jobCounts.waiting || 0}`);
    console.log(`      Active: ${jobCounts.active || 0}`);
    console.log(`      Completed: ${jobCounts.completed || 0}`);
    console.log(`      Failed: ${jobCounts.failed || 0}`);
    console.log(`      Delayed: ${jobCounts.delayed || 0}`);
    console.log(`      Paused: ${jobCounts.paused || 0}`);
    
    // Check for waiting jobs
    if (jobCounts.waiting > 0) {
      const waitingJobs = await flowSchedulerQueue.getWaiting(0, 10);
      console.log(`\n   ⚠️  Found ${waitingJobs.length} waiting job(s):`);
      waitingJobs.forEach((job, index) => {
        console.log(`      ${index + 1}. Job ID: ${job.id}, Name: ${job.name}, Data:`, JSON.stringify(job.data));
      });
    }
    
    // Check for active jobs
    if (jobCounts.active > 0) {
      const activeJobs = await flowSchedulerQueue.getActive(0, 10);
      console.log(`\n   ⚠️  Found ${activeJobs.length} active job(s):`);
      activeJobs.forEach((job, index) => {
        console.log(`      ${index + 1}. Job ID: ${job.id}, Name: ${job.name}, Started: ${job.processedOn ? new Date(job.processedOn).toISOString() : 'N/A'}`);
      });
    }
    
    // Check for failed jobs
    if (jobCounts.failed > 0) {
      const failedJobs = await flowSchedulerQueue.getFailed(0, 10);
      console.log(`\n   ❌ Found ${failedJobs.length} failed job(s):`);
      failedJobs.forEach((job, index) => {
        console.log(`      ${index + 1}. Job ID: ${job.id}, Name: ${job.name}`);
        console.log(`         Error: ${job.failedReason || 'N/A'}`);
        console.log(`         Failed At: ${job.finishedOn ? new Date(job.finishedOn).toISOString() : 'N/A'}`);
      });
    }
    
    return jobCounts;
  } catch (error) {
    console.error(`   ❌ Error checking queue status: ${error.message}`);
    return null;
  }
}

async function checkWorkerStatus() {
  console.log('\n📋 Test 5: Check Worker Status');
  console.log('─'.repeat(80));
  
  try {
    // Check if workers are running by checking Redis for worker keys
    const workerKeys = await redis.keys('bull:flow-scheduler-queue:*:workers:*');
    
    console.log(`   Worker keys found: ${workerKeys.length}`);
    
    if (workerKeys.length === 0) {
      console.log('   ❌ No worker keys found - workers may not be running');
      console.log('   ⚠️  Check if workers are started with: pm2 status');
    } else {
      console.log(`   ✅ Found ${workerKeys.length} worker key(s):`);
      for (const key of workerKeys.slice(0, 5)) {
        const workerData = await redis.hgetall(key);
        console.log(`      Key: ${key}`);
        console.log(`         Data:`, workerData);
      }
    }
    
    // Check for stalled jobs (indicates worker issues)
    const stalledJobs = await flowSchedulerQueue.getJobs(['stalled'], 0, 10);
    if (stalledJobs.length > 0) {
      console.log(`\n   ⚠️  Found ${stalledJobs.length} stalled job(s) - workers may be stuck`);
    }
    
    return workerKeys.length > 0;
  } catch (error) {
    console.error(`   ❌ Error checking worker status: ${error.message}`);
    return false;
  }
}

async function checkExecuteFlowMethod() {
  console.log('\n📋 Test 6: Check executeFlow Method Availability');
  console.log('─'.repeat(80));
  
  try {
    const hasMethod = typeof flowManager.executeFlow === 'function';
    console.log(`   Method exists: ${hasMethod ? '✅ Yes' : '❌ No'}`);
    
    if (hasMethod) {
      console.log(`   Method type: ${flowManager.executeFlow.constructor.name}`);
      console.log(`   Method is async: ${flowManager.executeFlow.constructor.name === 'AsyncFunction'}`);
    } else {
      console.log('   ❌ CRITICAL: executeFlow method is missing!');
      console.log('   Available methods:', Object.getOwnPropertyNames(Object.getPrototypeOf(flowManager)).filter(m => typeof flowManager[m] === 'function'));
    }
    
    return hasMethod;
  } catch (error) {
    console.error(`   ❌ Error checking method: ${error.message}`);
    return false;
  }
}

async function checkFlowExecutionHistory(flowId) {
  console.log('\n📋 Test 7: Check Flow Execution History');
  console.log('─'.repeat(80));
  
  try {
    // Check if there's a flow execution history table or tracking
    const query = `
      SELECT 
        flow_id,
        status,
        completed_providers,
        failed_providers,
        total_providers,
        total_jobs,
        completed_jobs,
        failed_jobs,
        completed_at,
        failed_at,
        updated_at
      FROM flow_metadata
      WHERE flow_id = $1
    `;
    
    const result = await pool.query(query, [flowId]);
    
    if (result.rows.length === 0) {
      console.log('   ❌ Flow not found in database');
      return null;
    }
    
    const flow = result.rows[0];
    console.log(`   Flow Status: ${flow.status}`);
    console.log(`   Completed Providers: ${flow.completed_providers || 0}/${flow.total_providers || 0}`);
    console.log(`   Failed Providers: ${flow.failed_providers || 0}`);
    console.log(`   Total Jobs: ${flow.total_jobs || 0}`);
    console.log(`   Completed Jobs: ${flow.completed_jobs || 0}`);
    console.log(`   Failed Jobs: ${flow.failed_jobs || 0}`);
    console.log(`   Completed At: ${flow.completed_at || 'Never'}`);
    console.log(`   Failed At: ${flow.failed_at || 'Never'}`);
    console.log(`   Last Updated: ${flow.updated_at || 'Never'}`);
    
    if (flow.status === 'created' && !flow.completed_at && !flow.failed_at) {
      console.log('   ⚠️  Flow has never been executed (status is still "created")');
    }
    
    return flow;
  } catch (error) {
    console.error(`   ❌ Error checking execution history: ${error.message}`);
    return null;
  }
}

async function testManualExecution(flowId) {
  console.log('\n📋 Test 8: Test Manual Flow Execution');
  console.log('─'.repeat(80));
  
  try {
    console.log(`   Attempting to manually execute flow: ${flowId}`);
    
    const result = await flowManager.executeFlow(flowId, 'diagnostic-test');
    
    console.log(`   ✅ Manual execution completed:`);
    console.log(`      Success: ${result.success}`);
    console.log(`      Completed Providers: ${result.completedProviders}/${result.totalProviders}`);
    console.log(`      Failed Providers: ${result.failedProviders}`);
    console.log(`      Jobs Created: ${result.jobsCreated || 0}`);
    console.log(`      Jobs Failed: ${result.jobsFailed || 0}`);
    console.log(`      Duration: ${result.duration}ms`);
    
    return result;
  } catch (error) {
    console.error(`   ❌ Manual execution failed: ${error.message}`);
    console.error(`   Stack: ${error.stack}`);
    return null;
  }
}

async function checkRedisConnection() {
  console.log('\n📋 Test 9: Check Redis Connection');
  console.log('─'.repeat(80));
  
  try {
    await redis.ping();
    console.log('   ✅ Redis connection is active');
    
    // Check Redis info
    const info = await redis.info('server');
    console.log('   Redis server info retrieved');
    
    return true;
  } catch (error) {
    console.error(`   ❌ Redis connection failed: ${error.message}`);
    return false;
  }
}

async function checkCronExpression(flowId) {
  console.log('\n📋 Test 10: Validate Cron Expression');
  console.log('─'.repeat(80));
  
  try {
    const flow = await flowManager.getFlowFromDatabase(flowId);
    if (!flow) {
      console.log('   ❌ Flow not found');
      return null;
    }
    
    const cronExpression = flow.interval_cron || 
                          flowManager.intervalToCron(flow.execution_interval, flow.schedule_time || '00:00');
    
    console.log(`   Execution Interval: ${flow.execution_interval}`);
    console.log(`   Schedule Time: ${flow.schedule_time}`);
    console.log(`   Generated Cron: ${cronExpression}`);
    console.log(`   Stored Cron: ${flow.interval_cron || 'N/A'}`);
    
    // For 30-second intervals, check if it's using the right pattern
    if (flow.execution_interval === '30-seconds') {
      console.log(`\n   ⚠️  30-second interval detected`);
      console.log(`   Current cron: ${cronExpression}`);
      console.log(`   This will only run once per minute, not every 30 seconds`);
      console.log(`   BullMQ requires 'every: 30000' pattern for 30-second intervals`);
    }
    
    return cronExpression;
  } catch (error) {
    console.error(`   ❌ Error validating cron: ${error.message}`);
    return null;
  }
}

async function runDiagnostics(flowId = null) {
  console.log('='.repeat(80));
  console.log('Flow Execution Diagnostic Tool');
  console.log('='.repeat(80));
  
  // If no flowId provided, try to find start-trade-heartbeat-flow
  if (!flowId) {
    console.log('\n🔍 Searching for start-trade-heartbeat-flow...');
    const query = `
      SELECT flow_id FROM flow_metadata 
      WHERE flow_name LIKE '%start-trade-heartbeat%' 
      ORDER BY created_at DESC 
      LIMIT 1
    `;
    const result = await pool.query(query);
    if (result.rows.length > 0) {
      flowId = result.rows[0].flow_id;
      console.log(`   Found flow: ${flowId}`);
    } else {
      console.log('   ❌ Could not find start-trade-heartbeat-flow');
      console.log('   Please provide a flowId as an argument');
      process.exit(1);
    }
  }
  
  const results = {
    flowInDatabase: null,
    providers: [],
    repeatableJob: null,
    queueStatus: null,
    workerRunning: false,
    executeFlowAvailable: false,
    executionHistory: null,
    manualExecution: null,
    redisConnected: false,
    cronExpression: null
  };
  
  // Run all diagnostic tests
  results.flowInDatabase = await checkFlowInDatabase(flowId);
  if (results.flowInDatabase) {
    results.providers = await checkFlowProviders(results.flowInDatabase.flow_id);
    results.repeatableJob = await checkRepeatableJobInBullMQ(results.flowInDatabase.flow_id);
    results.executionHistory = await checkFlowExecutionHistory(results.flowInDatabase.flow_id);
    results.cronExpression = await checkCronExpression(results.flowInDatabase.flow_id);
  }
  
  results.queueStatus = await checkQueueStatus();
  results.workerRunning = await checkWorkerStatus();
  results.executeFlowAvailable = await checkExecuteFlowMethod();
  results.redisConnected = await checkRedisConnection();
  
  // Only attempt manual execution if all prerequisites are met
  if (results.flowInDatabase && results.executeFlowAvailable && results.providers.length > 0) {
    console.log('\n⚠️  Attempting manual execution (this will execute the flow)...');
    const proceed = process.argv.includes('--execute');
    if (proceed) {
      results.manualExecution = await testManualExecution(results.flowInDatabase.flow_id);
    } else {
      console.log('   Skipped (use --execute flag to test manual execution)');
    }
  }
  
  // Summary
  console.log('\n' + '='.repeat(80));
  console.log('Diagnostic Summary');
  console.log('='.repeat(80));
  console.log(`Flow in Database: ${results.flowInDatabase ? '✅' : '❌'}`);
  console.log(`Providers Found: ${results.providers.length > 0 ? `✅ (${results.providers.length})` : '❌'}`);
  console.log(`Repeatable Job in BullMQ: ${results.repeatableJob ? '✅' : '❌'}`);
  console.log(`Workers Running: ${results.workerRunning ? '✅' : '❌'}`);
  console.log(`executeFlow Method Available: ${results.executeFlowAvailable ? '✅' : '❌'}`);
  console.log(`Redis Connected: ${results.redisConnected ? '✅' : '❌'}`);
  
  // Identify issues
  console.log('\n' + '='.repeat(80));
  console.log('Identified Issues');
  console.log('='.repeat(80));
  
  const issues = [];
  
  if (!results.flowInDatabase) {
    issues.push('❌ Flow not found in database');
  }
  
  if (results.providers.length === 0) {
    issues.push('❌ Flow has no providers configured');
  }
  
  if (!results.repeatableJob) {
    issues.push('❌ Repeatable job not found in BullMQ - flow is not scheduled');
  }
  
  if (!results.workerRunning) {
    issues.push('❌ Workers are not running - jobs cannot be processed');
  }
  
  if (!results.executeFlowAvailable) {
    issues.push('❌ executeFlow method is missing - flow execution will fail');
  }
  
  if (!results.redisConnected) {
    issues.push('❌ Redis connection failed - queue system cannot function');
  }
  
  if (results.repeatableJob && results.repeatableJob.next) {
    const nextRun = new Date(results.repeatableJob.next);
    const now = new Date();
    if (nextRun < now) {
      issues.push(`⚠️  Next run time is in the past (${Math.round((now - nextRun) / 1000)}s ago)`);
    }
  }
  
  if (results.cronExpression && results.flowInDatabase?.execution_interval === '30-seconds') {
    if (!results.repeatableJob?.every) {
      issues.push('⚠️  30-second interval is using cron pattern instead of "every" pattern');
    }
  }
  
  if (issues.length === 0) {
    console.log('✅ No obvious issues found - flow should be executing');
    console.log('   Check application logs for runtime errors');
  } else {
    issues.forEach(issue => console.log(`   ${issue}`));
  }
  
  console.log('='.repeat(80));
  
  // Cleanup
  await pool.end();
  await redis.quit();
}

// Run diagnostics
const flowId = process.argv[2];
runDiagnostics(flowId)
  .catch(error => {
    console.error('\n❌ Fatal error:', error);
    console.error('Stack:', error.stack);
    process.exit(1);
  });

