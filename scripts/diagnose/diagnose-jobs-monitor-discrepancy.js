#!/usr/bin/env node
/**
 * Diagnostic script to investigate Jobs Monitor discrepancy
 * 
 * This script checks:
 * 1. Completed jobs in Redis queues
 * 2. Job totals in flow_execution_history table
 * 3. Whether jobs have flowId in their data
 * 4. Whether flows exist in flow_execution_history
 */

const pool = require('../../config/dbConfig');
const {
  dataIngestionQueue,
  calculationQueue,
  emailQueue,
  dataValidationQueue,
  healthCheckQueue,
  tradeQueue
} = require('../../jobs/queues');

async function diagnoseDiscrepancy() {
  console.log('🔍 Diagnosing Jobs Monitor Discrepancy...\n');

  try {
    // 1. Check Redis completed jobs
    console.log('📊 Step 1: Checking Redis Queue Completed Jobs');
    console.log('=' .repeat(60));
    
    const queues = [
      { name: 'data-ingestion-queue', queue: dataIngestionQueue },
      { name: 'calculation-queue', queue: calculationQueue },
      { name: 'email-queue', queue: emailQueue },
      { name: 'data-validation-queue', queue: dataValidationQueue },
      { name: 'health-check-queue', queue: healthCheckQueue },
      { name: 'trade-queue', queue: tradeQueue }
    ];

    let totalRedisCompleted = 0;
    let totalRedisFailed = 0;
    let jobsWithFlowId = 0;
    let jobsWithoutFlowId = 0;
    const flowIdsFound = new Set();

    for (const { name, queue } of queues) {
      try {
        const counts = await queue.getJobCounts();
        const completed = counts.completed || 0;
        const failed = counts.failed || 0;
        
        totalRedisCompleted += completed;
        totalRedisFailed += failed;

        console.log(`\n${name}:`);
        console.log(`  Completed: ${completed}`);
        console.log(`  Failed: ${failed}`);

        // Sample some completed jobs to check for flowId
        if (completed > 0) {
          try {
            const sampleJobs = await queue.getJobs(['completed'], 0, Math.min(10, completed));
            let sampleWithFlowId = 0;
            let sampleWithoutFlowId = 0;
            
            for (const job of sampleJobs) {
              if (job?.data?.flowId) {
                sampleWithFlowId++;
                flowIdsFound.add(job.data.flowId);
              } else {
                sampleWithoutFlowId++;
              }
            }
            
            jobsWithFlowId += sampleWithFlowId;
            jobsWithoutFlowId += sampleWithoutFlowId;
            
            console.log(`  Sample (${sampleJobs.length} jobs):`);
            console.log(`    With flowId: ${sampleWithFlowId}`);
            console.log(`    Without flowId: ${sampleWithoutFlowId}`);
          } catch (err) {
            console.log(`  ⚠️  Error sampling jobs: ${err.message}`);
          }
        }
      } catch (error) {
        console.error(`  ❌ Error checking ${name}: ${error.message}`);
      }
    }

    console.log(`\n📈 Redis Totals:`);
    console.log(`  Total Completed: ${totalRedisCompleted}`);
    console.log(`  Total Failed: ${totalRedisFailed}`);
    console.log(`  Sample Jobs with flowId: ${jobsWithFlowId}`);
    console.log(`  Sample Jobs without flowId: ${jobsWithoutFlowId}`);
    console.log(`  Unique flowIds found: ${flowIdsFound.size}`);

    // 2. Check flow_execution_history table
    console.log('\n\n📊 Step 2: Checking flow_execution_history Table');
    console.log('=' .repeat(60));

    const historyQuery = `
      SELECT 
        COUNT(*) as total_flows,
        COALESCE(SUM(total_jobs_created), 0) as total_created,
        COALESCE(SUM(total_jobs_completed), 0) as total_completed,
        COALESCE(SUM(total_jobs_failed), 0) as total_failed,
        COALESCE(SUM(CASE 
          WHEN total_jobs_completed > 0 THEN total_jobs_completed
          ELSE GREATEST(0, total_jobs_created - total_jobs_failed)
        END), 0) as calculated_completed
      FROM flow_execution_history
    `;

    const historyResult = await pool.query(historyQuery);
    const history = historyResult.rows[0];

    console.log(`\nFlow Execution History:`);
    console.log(`  Total Flows: ${history.total_flows}`);
    console.log(`  Total Jobs Created: ${history.total_created}`);
    console.log(`  Total Jobs Completed (tracked): ${history.total_completed}`);
    console.log(`  Total Jobs Failed: ${history.total_failed}`);
    console.log(`  Calculated Completed: ${history.calculated_completed}`);

    // 3. Check if flows exist for the flowIds we found
    if (flowIdsFound.size > 0) {
      console.log('\n\n📊 Step 3: Checking if Flows Exist in History Table');
      console.log('=' .repeat(60));

      const flowIdsArray = Array.from(flowIdsFound);
      const flowCheckQuery = `
        SELECT flow_id, flow_name, total_jobs_completed, total_jobs_created, total_jobs_failed
        FROM flow_execution_history
        WHERE flow_id = ANY($1)
      `;

      const flowCheckResult = await pool.query(flowCheckQuery, [flowIdsArray]);
      const flowsInHistory = flowCheckResult.rows;

      console.log(`\nFlows found in Redis jobs: ${flowIdsArray.length}`);
      console.log(`Flows found in history table: ${flowsInHistory.length}`);

      if (flowsInHistory.length < flowIdsArray.length) {
        const missingFlows = flowIdsArray.filter(id => 
          !flowsInHistory.find(f => f.flow_id === id)
        );
        console.log(`\n⚠️  Missing Flows (${missingFlows.length}):`);
        missingFlows.slice(0, 10).forEach(id => {
          console.log(`  - ${id}`);
        });
        if (missingFlows.length > 10) {
          console.log(`  ... and ${missingFlows.length - 10} more`);
        }
      }

      if (flowsInHistory.length > 0) {
        console.log(`\nSample Flows in History:`);
        flowsInHistory.slice(0, 5).forEach(flow => {
          console.log(`  ${flow.flow_name || flow.flow_id}:`);
          console.log(`    Created: ${flow.total_jobs_created}`);
          console.log(`    Completed: ${flow.total_jobs_completed}`);
          console.log(`    Failed: ${flow.total_jobs_failed}`);
        });
      }
    }

    // 4. Summary and recommendations
    console.log('\n\n📋 Summary and Recommendations');
    console.log('=' .repeat(60));

    const discrepancy = totalRedisCompleted - history.calculated_completed;
    
    console.log(`\nDiscrepancy Analysis:`);
    console.log(`  Redis Completed Jobs: ${totalRedisCompleted}`);
    console.log(`  Database Tracked Jobs: ${history.calculated_completed}`);
    console.log(`  Discrepancy: ${discrepancy} jobs`);

    if (discrepancy > 0) {
      console.log(`\n⚠️  ISSUE DETECTED:`);
      console.log(`  Jobs are completing in Redis but not being tracked in the database.`);
      
      if (jobsWithoutFlowId > 0) {
        console.log(`\n  Possible Cause 1: Jobs missing flowId`);
        console.log(`    ${jobsWithoutFlowId} sample jobs don't have flowId in their data`);
        console.log(`    These jobs cannot be tracked in flow_execution_history`);
      }
      
      if (flowIdsFound.size > 0) {
        const flowCheckResult = await pool.query(`
          SELECT COUNT(*) as count FROM flow_execution_history 
          WHERE flow_id = ANY($1)
        `, [Array.from(flowIdsFound)]);
        
        const flowsInHistory = parseInt(flowCheckResult.rows[0].count, 10);
        if (flowsInHistory < flowIdsFound.size) {
          console.log(`\n  Possible Cause 2: Flows not in history table`);
          console.log(`    ${flowIdsFound.size} unique flowIds found in Redis jobs`);
          console.log(`    Only ${flowsInHistory} exist in flow_execution_history`);
          console.log(`    Jobs for missing flows cannot be tracked`);
        }
      }
      
      console.log(`\n  Recommendation:`);
      console.log(`    Update getJobTotalsFromHistory() to also query Redis`);
      console.log(`    for completed jobs as a fallback or combine both sources`);
    } else {
      console.log(`\n✅ No discrepancy detected - counts match!`);
    }

  } catch (error) {
    console.error('\n❌ Error during diagnosis:', error);
    console.error(error.stack);
  } finally {
    await pool.end();
    process.exit(0);
  }
}

// Run diagnosis
diagnoseDiscrepancy().catch(error => {
  console.error('Fatal error:', error);
  process.exit(1);
});

