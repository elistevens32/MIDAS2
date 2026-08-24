#!/usr/bin/env node
/**
 * Isolation Test Script
 * Phase 1.1: Deep Investigation - Isolation Testing
 * 
 * Tests worker restart behavior to see if high CPU issue
 * migrates to another worker instance.
 * 
 * Usage:
 *   node scripts/diagnostics/isolation-test.js [worker-name]
 */

require('dotenv').config();
const { execSync } = require('child_process');

const workerName = process.argv[2] || 'midas-workers-3';

console.log('═══════════════════════════════════════════════════════════');
console.log('🧪 Isolation Test - Phase 1.1: Deep Investigation');
console.log('═══════════════════════════════════════════════════════════');
console.log(`🎯 Testing worker: ${workerName}`);
console.log();

// Check current CPU usage
console.log('📊 Step 1: Check current CPU usage...');
try {
  const psOutput = execSync(`ps aux | grep "node.*start-workers" | grep -v grep | awk '{print $2, $3, $11}' | sort -k2 -rn`, { encoding: 'utf8' });
  console.log('Current worker CPU usage:');
  console.log(psOutput);
} catch (error) {
  console.log('Could not get CPU usage');
}

// Check PM2 status
console.log('\n📊 Step 2: Check PM2 status before restart...');
try {
  execSync(`pm2 describe ${workerName}`, { stdio: 'inherit' });
} catch (error) {
  console.error(`Error: Could not get PM2 status for ${workerName}`);
  process.exit(1);
}

// Check active jobs
console.log('\n📊 Step 3: Check active jobs before restart...');
try {
  execSync('node scripts/diagnostics/check-active-jobs.js', { stdio: 'inherit' });
} catch (error) {
  console.error('Error checking active jobs:', error.message);
}

console.log('\n⏸️  Step 4: Restarting worker...');
console.log('   This will test if the high CPU job migrates to another worker');
console.log('   Press Ctrl+C to cancel, or wait 5 seconds to proceed...');

setTimeout(() => {
  try {
    console.log(`\n🔄 Restarting ${workerName}...`);
    execSync(`pm2 restart ${workerName}`, { stdio: 'inherit' });
    
    console.log('\n⏳ Waiting 10 seconds for worker to restart...');
    setTimeout(() => {
      console.log('\n📊 Step 5: Check CPU usage after restart...');
      try {
        const psOutput = execSync(`ps aux | grep "node.*start-workers" | grep -v grep | awk '{print $2, $3, $11}' | sort -k2 -rn`, { encoding: 'utf8' });
        console.log('Worker CPU usage after restart:');
        console.log(psOutput);
      } catch (error) {
        console.log('Could not get CPU usage');
      }
      
      console.log('\n📊 Step 6: Check active jobs after restart...');
      try {
        execSync('node scripts/diagnostics/check-active-jobs.js', { stdio: 'inherit' });
      } catch (error) {
        console.error('Error checking active jobs:', error.message);
      }
      
      console.log('\n✅ Isolation test complete');
      console.log('\n💡 Analysis:');
      console.log('   - If CPU usage moved to another worker, the issue is job-specific');
      console.log('   - If CPU usage stayed with the same worker, the issue is process-specific');
      console.log('   - Check which jobs are active to identify the problematic job type');
      
    }, 10000);
  } catch (error) {
    console.error(`Error restarting ${workerName}:`, error.message);
    process.exit(1);
  }
}, 5000);
