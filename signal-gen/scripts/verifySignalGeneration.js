#!/usr/bin/env node

/**
 * Signal Generation Verification Script
 * 
 * Verifies that Signal Gen is working correctly after migration.
 * Checks:
 * - Active deployments
 * - BullMQ jobs
 * - Recent signals
 * - TSN filter activity
 * - Cache status
 * 
 * Usage:
 *   node signal-gen/scripts/verifySignalGeneration.js [--deployment-id=ID]
 */

require('dotenv').config();

const pool = require('../../config/dbConfig');
const redis = require('../../config/redisConfig');
const { signalGenerationQueue } = require('../../jobs/queues');
const { logger } = require('../../utils/logger');

let specificDeploymentId = null;

// Parse command line arguments
process.argv.forEach(arg => {
  if (arg.startsWith('--deployment-id=')) {
    specificDeploymentId = parseInt(arg.split('=')[1], 10);
  }
});

/**
 * Check active deployments
 */
async function checkActiveDeployments() {
  console.log('\n📊 Checking Active Deployments...\n');

  try {
    let query;
    let params;

    if (specificDeploymentId) {
      query = `SELECT * FROM strategy_deployments WHERE id = $1`;
      params = [specificDeploymentId];
    } else {
      query = `SELECT * FROM strategy_deployments WHERE active = true ORDER BY id`;
      params = [];
    }

    const result = await pool.query(query, params);
    const deployments = result.rows;

    if (deployments.length === 0) {
      console.log('⚠️  No active deployments found');
      return { deployments: [], issues: [] };
    }

    console.log(`✅ Found ${deployments.length} active deployment(s)\n`);

    const issues = [];
    deployments.forEach(deployment => {
      console.log(`Deployment ${deployment.id}: ${deployment.symbol} ${deployment.timeframe}`);
      console.log(`  Strategy: ${deployment.strategy_name || 'N/A'}`);
      console.log(`  Status: ${deployment.active ? 'Active' : 'Inactive'}`);
      console.log(`  Position: ${deployment.current_position || 'flat'}`);
      
      if (!deployment.snapshot_id) {
        console.log(`  ⚠️  Missing snapshot_id`);
        issues.push(`Deployment ${deployment.id}: Missing snapshot_id`);
      } else {
        console.log(`  ✅ Snapshot ID: ${deployment.snapshot_id}`);
      }

      if (!deployment.bullmq_job_id) {
        console.log(`  ⚠️  Missing bullmq_job_id`);
        issues.push(`Deployment ${deployment.id}: Missing bullmq_job_id`);
      } else {
        console.log(`  ✅ BullMQ Job ID: ${deployment.bullmq_job_id}`);
      }

      if (deployment.paused_until) {
        console.log(`  ⏸️  Paused until: ${deployment.paused_until}`);
      }

      console.log('');
    });

    return { deployments, issues };
  } catch (error) {
    console.error('❌ Error checking deployments:', error.message);
    return { deployments: [], issues: [`Error: ${error.message}`] };
  }
}

/**
 * Check BullMQ jobs
 */
async function checkBullMQJobs() {
  console.log('🔄 Checking BullMQ Jobs...\n');

  try {
    const repeatableJobs = await signalGenerationQueue.getRepeatableJobs();
    
    if (repeatableJobs.length === 0) {
      console.log('⚠️  No repeating jobs found');
      return { jobs: [], issues: ['No repeating jobs found'] };
    }

    console.log(`✅ Found ${repeatableJobs.length} repeating job(s)\n`);

    const deploymentJobs = repeatableJobs.filter(job => job.id && job.id.startsWith('signal-gen:'));
    const timeframeJobs = repeatableJobs.filter(job => job.id && job.id.startsWith('signal-gen-') && !job.id.includes(':'));

    console.log(`  Deployment-specific jobs: ${deploymentJobs.length}`);
    console.log(`  Timeframe-based jobs: ${timeframeJobs.length}`);
    console.log('');

    if (specificDeploymentId) {
      const deploymentJob = deploymentJobs.find(job => job.id === `signal-gen:${specificDeploymentId}`);
      if (deploymentJob) {
        console.log(`✅ Deployment ${specificDeploymentId} has BullMQ job`);
        console.log(`   Job ID: ${deploymentJob.id}`);
        console.log(`   Pattern: ${deploymentJob.pattern || 'N/A'}`);
      } else {
        console.log(`⚠️  Deployment ${specificDeploymentId} does not have BullMQ job`);
      }
    }

    return { jobs: repeatableJobs, issues: [] };
  } catch (error) {
    console.error('❌ Error checking BullMQ jobs:', error.message);
    return { jobs: [], issues: [`Error: ${error.message}`] };
  }
}

/**
 * Check recent signals
 */
async function checkRecentSignals() {
  console.log('📈 Checking Recent Signals...\n');

  try {
    let query;
    let params;

    if (specificDeploymentId) {
      query = `
        SELECT * FROM trade_signals 
        WHERE deployment_id = $1
        ORDER BY created_at DESC
        LIMIT 10
      `;
      params = [specificDeploymentId];
    } else {
      query = `
        SELECT * FROM trade_signals 
        ORDER BY created_at DESC
        LIMIT 20
      `;
      params = [];
    }

    const result = await pool.query(query, params);
    const signals = result.rows;

    if (signals.length === 0) {
      console.log('⚠️  No recent signals found');
      console.log('   This may be normal if no signals have been generated yet');
      return { signals: [], issues: [] };
    }

    console.log(`✅ Found ${signals.length} recent signal(s)\n`);

    const last24h = signals.filter(s => {
      const signalTime = new Date(s.created_at);
      const now = new Date();
      return (now - signalTime) < 24 * 60 * 60 * 1000;
    });

    console.log(`  Last 24 hours: ${last24h.length} signal(s)`);
    console.log(`  Blocked by TSN: ${signals.filter(s => s.blocked_by_tsn).length} signal(s)`);
    console.log(`  Filled: ${signals.filter(s => s.status === 'FILLED').length} signal(s)`);
    console.log('');

    if (signals.length > 0) {
      const latest = signals[0];
      console.log('Latest Signal:');
      console.log(`  Deployment: ${latest.deployment_id}`);
      console.log(`  Symbol: ${latest.symbol}`);
      console.log(`  Direction: ${latest.direction}`);
      console.log(`  Status: ${latest.status}`);
      console.log(`  Blocked: ${latest.blocked_by_tsn ? 'Yes' : 'No'}`);
      if (latest.blocked_by_tsn) {
        console.log(`  Blocked by: ${latest.tsn_filter_name || 'Unknown'}`);
      }
      console.log(`  Created: ${latest.created_at}`);
      console.log('');
    }

    return { signals, issues: [] };
  } catch (error) {
    console.error('❌ Error checking signals:', error.message);
    return { signals: [], issues: [`Error: ${error.message}`] };
  }
}

/**
 * Check TSN filter activity
 */
async function checkTSNFilterActivity() {
  console.log('🛡️  Checking TSN Filter Activity...\n');

  try {
    const query = `
      SELECT 
        filter_name,
        COUNT(*) as total_checks,
        SUM(CASE WHEN blocked = true THEN 1 ELSE 0 END) as blocks
      FROM tsn_filter_results
      WHERE created_at >= NOW() - INTERVAL '24 hours'
      GROUP BY filter_name
      ORDER BY total_checks DESC
    `;

    const result = await pool.query(query);
    const filters = result.rows;

    if (filters.length === 0) {
      console.log('⚠️  No TSN filter activity in last 24 hours');
      return { filters: [], issues: [] };
    }

    console.log(`✅ TSN Filter Activity (Last 24 Hours):\n`);

    filters.forEach(filter => {
      const blockRate = filter.total_checks > 0 
        ? ((filter.blocks / filter.total_checks) * 100).toFixed(1)
        : 0;
      console.log(`  ${filter.filter_name}:`);
      console.log(`    Checks: ${filter.total_checks}`);
      console.log(`    Blocks: ${filter.blocks} (${blockRate}%)`);
      console.log('');
    });

    return { filters, issues: [] };
  } catch (error) {
    console.error('❌ Error checking TSN filter activity:', error.message);
    return { filters: [], issues: [`Error: ${error.message}`] };
  }
}

/**
 * Check cache status
 */
async function checkCacheStatus() {
  console.log('💾 Checking Cache Status...\n');

  try {
    // Check Redis connection
    await redis.ping();
    console.log('✅ Redis connection: OK');

    // Check for cached bars
    const keys = await redis.keys('signal-gen:bars:*');
    console.log(`✅ Cached bar keys: ${keys.length}`);

    if (keys.length > 0) {
      console.log('\n  Sample cached keys:');
      keys.slice(0, 5).forEach(key => {
        console.log(`    - ${key}`);
      });
      if (keys.length > 5) {
        console.log(`    ... and ${keys.length - 5} more`);
      }
    }

    console.log('');
    return { cacheKeys: keys.length, issues: [] };
  } catch (error) {
    console.error('❌ Error checking cache:', error.message);
    return { cacheKeys: 0, issues: [`Error: ${error.message}`] };
  }
}

/**
 * Main verification function
 */
async function verify() {
  console.log('='.repeat(60));
  console.log('Signal Gen Verification');
  console.log('='.repeat(60));

  if (specificDeploymentId) {
    console.log(`\n🔍 Verifying deployment ${specificDeploymentId}\n`);
  }

  const allIssues = [];

  // Check deployments
  const deploymentResult = await checkActiveDeployments();
  allIssues.push(...deploymentResult.issues);

  // Check BullMQ jobs
  const jobResult = await checkBullMQJobs();
  allIssues.push(...jobResult.issues);

  // Check recent signals
  const signalResult = await checkRecentSignals();
  allIssues.push(...signalResult.issues);

  // Check TSN filter activity
  const filterResult = await checkTSNFilterActivity();
  allIssues.push(...filterResult.issues);

  // Check cache
  const cacheResult = await checkCacheStatus();
  allIssues.push(...cacheResult.issues);

  // Print summary
  console.log('='.repeat(60));
  console.log('📊 Verification Summary');
  console.log('='.repeat(60));
  console.log(`✅ Active Deployments: ${deploymentResult.deployments.length}`);
  console.log(`✅ BullMQ Jobs: ${jobResult.jobs.length}`);
  console.log(`✅ Recent Signals: ${signalResult.signals.length}`);
  console.log(`✅ TSN Filter Checks: ${filterResult.filters.length}`);
  console.log(`✅ Cache Keys: ${cacheResult.cacheKeys}`);

  if (allIssues.length > 0) {
    console.log(`\n⚠️  Issues Found: ${allIssues.length}`);
    allIssues.forEach(issue => {
      console.log(`   - ${issue}`);
    });
  } else {
    console.log('\n✅ No issues found - Signal Gen is working correctly!');
  }

  console.log('');
}

// Run verification
verify()
  .then(() => {
    process.exit(0);
  })
  .catch(error => {
    console.error('Fatal error:', error);
    process.exit(1);
  });

