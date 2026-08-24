#!/usr/bin/env node
/**
 * Profiling Script for Daily Summary Email Flow
 * Phase 2 Step 3: Timeout Profiling
 * Phase 3 Area 5: Enhanced with memory and CPU profiling
 * 
 * This script helps profile the daily summary email flow execution
 * to identify performance bottlenecks before increasing timeout.
 * 
 * Usage:
 *   1. Start app with profiling enabled:
 *      NODE_OPTIONS='--inspect' pm2 restart midas-app
 *   
 *   2. Or for workers:
 *      NODE_OPTIONS='--inspect' pm2 restart midas-workers
 *   
 *   3. Connect Chrome DevTools to chrome://inspect
 *   
 *   4. Trigger the flow manually or wait for scheduled execution
 *   
 *   5. Analyze performance in Chrome DevTools Performance tab
 * 
 * Alternative: Use this script to measure execution times
 *   node jobs/providers/email/scripts/profile-daily-summary-flow.js
 */

const { performance } = require('perf_hooks');
const os = require('os');
const v8 = require('v8');
const { logger } = require('../../../../utils/logger');

// Import the provider
const dailySummaryProvider = require('../../daily-summary-email');

/**
 * Profile the daily summary email flow execution
 */
async function profileDailySummaryFlow() {
  console.log('🔍 Starting daily summary email flow profiling...\n');
  console.log('Phase 3 Area 5: Enhanced profiling with memory and CPU metrics\n');
  
  // Phase 3 Area 5: Enhanced profiling data
  const profilingData = {
    timing: {
      total: 0,
      getDailyFlowExecutions: 0,
      getDailyFailedJobs: 0,
      aggregateSummaryData: 0,
      renderEmailContent: 0,
      sendEmail: 0,
      other: 0
    },
    memory: {
      before: null,
      after: null,
      peak: null,
      diff: null
    },
    cpu: {
      before: null,
      after: null,
      diff: null
    },
    system: {
      loadAverage: null,
      eventLoopDelay: null
    }
  };
  
  const startTime = performance.now();
  
  // Phase 3 Area 5: Capture initial memory and CPU state
  const initialMemory = process.memoryUsage();
  const initialCpu = process.cpuUsage();
  const initialHeapStats = v8.getHeapStatistics();
  
  profilingData.memory.before = {
    rss: initialMemory.rss,
    heapTotal: initialMemory.heapTotal,
    heapUsed: initialMemory.heapUsed,
    external: initialMemory.external,
    arrayBuffers: initialMemory.arrayBuffers || 0,
    heapStats: {
      totalHeapSize: initialHeapStats.total_heap_size,
      usedHeapSize: initialHeapStats.used_heap_size,
      heapSizeLimit: initialHeapStats.heap_size_limit,
      totalAvailableSize: initialHeapStats.total_available_size
    }
  };
  
  profilingData.cpu.before = {
    user: initialCpu.user,
    system: initialCpu.system
  };
  
  profilingData.system.loadAverage = os.loadavg();
  
  console.log('📊 Initial System State:');
  console.log(`   Memory: RSS=${(initialMemory.rss / 1024 / 1024).toFixed(2)}MB, Heap=${(initialMemory.heapUsed / 1024 / 1024).toFixed(2)}MB/${(initialMemory.heapTotal / 1024 / 1024).toFixed(2)}MB`);
  console.log(`   CPU: User=${(initialCpu.user / 1000).toFixed(2)}ms, System=${(initialCpu.system / 1000).toFixed(2)}ms`);
  console.log(`   Load Average: 1min=${profilingData.system.loadAverage[0].toFixed(2)}, 5min=${profilingData.system.loadAverage[1].toFixed(2)}, 15min=${profilingData.system.loadAverage[2].toFixed(2)}\n`);
  
  try {
    // Step 1: Profile getDailyFlowExecutions
    const step1Start = performance.now();
    console.log('📊 Profiling: getDailyFlowExecutions()');
    const { getDailyFlowExecutions } = require('../../../../jobs/providers/email/dailySummaryData');
    const flowExecutions = await getDailyFlowExecutions();
    profilingData.timing.getDailyFlowExecutions = performance.now() - step1Start;
    console.log(`   ✅ Completed in ${profilingData.timing.getDailyFlowExecutions.toFixed(2)}ms`);
    console.log(`   📈 Retrieved ${flowExecutions.length} flow executions\n`);
    
    // Step 2: Profile getDailyFailedJobs
    const step2Start = performance.now();
    console.log('📊 Profiling: getDailyFailedJobs()');
    const { getDailyFailedJobs } = require('../../../../jobs/providers/email/dailySummaryData');
    const failedJobs = await getDailyFailedJobs();
    profilingData.timing.getDailyFailedJobs = performance.now() - step2Start;
    console.log(`   ✅ Completed in ${profilingData.timing.getDailyFailedJobs.toFixed(2)}ms`);
    console.log(`   📈 Retrieved ${failedJobs.length} failed jobs\n`);
    
    // Step 3: Profile aggregateSummaryData
    const step3Start = performance.now();
    console.log('📊 Profiling: aggregateSummaryData()');
    const { aggregateSummaryData } = require('../../../../jobs/providers/email/dailySummaryData');
    const summaryData = aggregateSummaryData(flowExecutions, failedJobs);
    profilingData.timing.aggregateSummaryData = performance.now() - step3Start;
    console.log(`   ✅ Completed in ${profilingData.timing.aggregateSummaryData.toFixed(2)}ms\n`);
    
    // Step 4: Profile renderEmailContent and sendEmail (mock - don't actually send)
    const step4Start = performance.now();
    console.log('📊 Profiling: renderEmailContent() and sendEmail() [MOCKED - not sending email]');
    // Phase 3: Mock renderEmailContent and sendEmail - don't actually send email
    // In real implementation, this would call:
    // const emailContent = await renderEmailContent('daily-summary-email', summaryData);
    // const result = await sendEmail({ emailType: 'daily-summary-email', subject, html: emailContent });
    await new Promise(resolve => setTimeout(resolve, 100)); // Simulate email rendering/send time
    profilingData.timing.renderEmailContent = performance.now() - step4Start;
    profilingData.timing.sendEmail = 0; // Mocked as part of renderEmailContent timing
    console.log(`   ✅ Completed in ${profilingData.timing.renderEmailContent.toFixed(2)}ms (mocked)\n`);
    
    profilingData.timing.total = performance.now() - startTime;
    
    // Phase 3 Area 5: Capture final memory and CPU state
    const finalMemory = process.memoryUsage();
    const finalCpu = process.cpuUsage(initialCpu);
    const finalHeapStats = v8.getHeapStatistics();
    
    profilingData.memory.after = {
      rss: finalMemory.rss,
      heapTotal: finalMemory.heapTotal,
      heapUsed: finalMemory.heapUsed,
      external: finalMemory.external,
      arrayBuffers: finalMemory.arrayBuffers || 0,
      heapStats: {
        totalHeapSize: finalHeapStats.total_heap_size,
        usedHeapSize: finalHeapStats.used_heap_size,
        heapSizeLimit: finalHeapStats.heap_size_limit,
        totalAvailableSize: finalHeapStats.total_available_size
      }
    };
    
    profilingData.memory.diff = {
      rss: finalMemory.rss - initialMemory.rss,
      heapTotal: finalMemory.heapTotal - initialMemory.heapTotal,
      heapUsed: finalMemory.heapUsed - initialMemory.heapUsed,
      external: finalMemory.external - initialMemory.external,
      arrayBuffers: (finalMemory.arrayBuffers || 0) - (initialMemory.arrayBuffers || 0)
    };
    
    profilingData.cpu.after = {
      user: finalCpu.user,
      system: finalCpu.system
    };
    
    profilingData.cpu.diff = {
      user: finalCpu.user,
      system: finalCpu.system,
      total: finalCpu.user + finalCpu.system
    };
    
    // Calculate event loop delay (simple approximation)
    const eventLoopStart = process.hrtime.bigint();
    await new Promise(resolve => setImmediate(resolve));
    const eventLoopEnd = process.hrtime.bigint();
    profilingData.system.eventLoopDelay = Number(eventLoopEnd - eventLoopStart) / 1e6; // Convert to ms
    
    // Print summary
    console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    console.log('📊 PROFILING SUMMARY');
    console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');
    
    console.log(`Total Execution Time: ${profilingData.timing.total.toFixed(2)}ms (${(profilingData.timing.total / 1000).toFixed(2)}s)\n`);
    
    console.log('⏱️  Timing Breakdown by Operation:');
    console.log(`  • getDailyFlowExecutions:   ${profilingData.timing.getDailyFlowExecutions.toFixed(2)}ms (${((profilingData.timing.getDailyFlowExecutions / profilingData.timing.total) * 100).toFixed(1)}%)`);
    console.log(`  • getDailyFailedJobs:        ${profilingData.timing.getDailyFailedJobs.toFixed(2)}ms (${((profilingData.timing.getDailyFailedJobs / profilingData.timing.total) * 100).toFixed(1)}%)`);
    console.log(`  • aggregateSummaryData:      ${profilingData.timing.aggregateSummaryData.toFixed(2)}ms (${((profilingData.timing.aggregateSummaryData / profilingData.timing.total) * 100).toFixed(1)}%)`);
    console.log(`  • renderEmailContent:        ${profilingData.timing.renderEmailContent.toFixed(2)}ms (${((profilingData.timing.renderEmailContent / profilingData.timing.total) * 100).toFixed(1)}%)`);
    console.log(`  • sendEmail:                 ${profilingData.timing.sendEmail.toFixed(2)}ms (${((profilingData.timing.sendEmail / profilingData.timing.total) * 100).toFixed(1)}%)`);
    
    profilingData.timing.other = profilingData.timing.total - (
      profilingData.timing.getDailyFlowExecutions +
      profilingData.timing.getDailyFailedJobs +
      profilingData.timing.aggregateSummaryData +
      profilingData.timing.renderEmailContent +
      profilingData.timing.sendEmail
    );
    
    if (profilingData.timing.other > 0) {
      console.log(`  • Other operations:          ${profilingData.timing.other.toFixed(2)}ms (${((profilingData.timing.other / profilingData.timing.total) * 100).toFixed(1)}%)\n`);
    }
    
    // Phase 3 Area 5: Memory profiling results
    console.log('💾 Memory Profiling:');
    console.log(`  Before: RSS=${(profilingData.memory.before.rss / 1024 / 1024).toFixed(2)}MB, Heap=${(profilingData.memory.before.heapUsed / 1024 / 1024).toFixed(2)}MB/${(profilingData.memory.before.heapTotal / 1024 / 1024).toFixed(2)}MB`);
    console.log(`  After:  RSS=${(profilingData.memory.after.rss / 1024 / 1024).toFixed(2)}MB, Heap=${(profilingData.memory.after.heapUsed / 1024 / 1024).toFixed(2)}MB/${(profilingData.memory.after.heapTotal / 1024 / 1024).toFixed(2)}MB`);
    console.log(`  Diff:   RSS=${(profilingData.memory.diff.rss / 1024 / 1024).toFixed(2)}MB, Heap=${(profilingData.memory.diff.heapUsed / 1024 / 1024).toFixed(2)}MB\n`);
    
    if (profilingData.memory.diff.heapUsed > 10 * 1024 * 1024) { // > 10MB
      console.log(`  ⚠️  Warning: Significant heap growth (${(profilingData.memory.diff.heapUsed / 1024 / 1024).toFixed(2)}MB) - potential memory leak\n`);
    }
    
    // Phase 3 Area 5: CPU profiling results
    console.log('⚡ CPU Profiling:');
    console.log(`  User CPU:   ${(profilingData.cpu.diff.user / 1000).toFixed(2)}ms`);
    console.log(`  System CPU: ${(profilingData.cpu.diff.system / 1000).toFixed(2)}ms`);
    console.log(`  Total CPU:  ${(profilingData.cpu.diff.total / 1000).toFixed(2)}ms`);
    console.log(`  Event Loop Delay: ${profilingData.system.eventLoopDelay.toFixed(2)}ms\n`);
    
    if (profilingData.system.eventLoopDelay > 10) {
      console.log(`  ⚠️  Warning: High event loop delay (${profilingData.system.eventLoopDelay.toFixed(2)}ms) - potential bottleneck\n`);
    }
    
    // Recommendations
    console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    console.log('💡 RECOMMENDATIONS');
    console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');
    
    const currentTimeout = 120000; // 120 seconds (Phase 2 Step 3)
    const recommendedTimeout = Math.ceil(profilingData.timing.total * 2.5); // 2.5x safety margin
    
    if (profilingData.timing.total > currentTimeout * 0.8) {
      console.log(`⚠️  WARNING: Execution time (${(profilingData.timing.total / 1000).toFixed(2)}s) is approaching current timeout (${currentTimeout / 1000}s)`);
      console.log(`   Recommendation: Increase timeout to ${recommendedTimeout}ms (${(recommendedTimeout / 1000).toFixed(0)}s)\n`);
    } else if (profilingData.timing.total > currentTimeout * 0.5) {
      console.log(`⚠️  CAUTION: Execution time (${(profilingData.timing.total / 1000).toFixed(2)}s) is using ${((profilingData.timing.total / currentTimeout) * 100).toFixed(1)}% of timeout`);
      console.log(`   Monitor closely, consider increasing timeout if retries are added\n`);
    } else {
      console.log(`✅ Execution time (${(profilingData.timing.total / 1000).toFixed(2)}s) is well within timeout limit`);
      console.log(`   Current timeout (${currentTimeout / 1000}s) appears sufficient\n`);
    }
    
    // Identify bottlenecks
    const bottlenecks = [];
    if (profilingData.timing.getDailyFlowExecutions > profilingData.timing.total * 0.4) {
      bottlenecks.push('getDailyFlowExecutions - Consider database query optimization (Step 6)');
    }
    if (profilingData.timing.getDailyFailedJobs > profilingData.timing.total * 0.4) {
      bottlenecks.push('getDailyFailedJobs - Consider Redis query optimization (Step 7)');
    }
    if (profilingData.timing.renderEmailContent > profilingData.timing.total * 0.3) {
      bottlenecks.push('renderEmailContent - Consider template optimization');
    }
    if (profilingData.timing.sendEmail > profilingData.timing.total * 0.3) {
      bottlenecks.push('sendEmail - Consider email service optimization');
    }
    
    // Phase 3 Area 5: Memory-related bottlenecks
    if (profilingData.memory.diff.heapUsed > 50 * 1024 * 1024) { // > 50MB
      bottlenecks.push('Memory usage - Significant heap growth detected, check for memory leaks');
    }
    
    // CPU-related bottlenecks
    const cpuPercentage = (profilingData.cpu.diff.total / profilingData.timing.total / 10) * 100;
    if (cpuPercentage > 80) {
      bottlenecks.push(`CPU usage - High CPU utilization (${cpuPercentage.toFixed(1)}%), consider optimization`);
    }
    
    if (profilingData.system.eventLoopDelay > 10) {
      bottlenecks.push('Event loop - High event loop delay, potential blocking operations');
    }
    
    if (bottlenecks.length > 0) {
      console.log('🔍 Identified Bottlenecks:');
      bottlenecks.forEach((bottleneck, index) => {
        console.log(`   ${index + 1}. ${bottleneck}`);
      });
      console.log('');
    }
    
    // Retry overhead estimate
    const retryOverhead = profilingData.timing.total * 0.3; // Estimate 30% overhead for retries
    console.log(`📈 Estimated overhead with retry logic: +${(retryOverhead / 1000).toFixed(2)}s`);
    console.log(`   Total estimated time with retries: ${((profilingData.timing.total + retryOverhead) / 1000).toFixed(2)}s\n`);
    
    console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    console.log('✅ Profiling complete!\n');
    
    return {
      success: true,
      timing: profilingData.timing,
      memory: profilingData.memory,
      cpu: profilingData.cpu,
      system: profilingData.system,
      recommendations: {
        recommendedTimeout,
        currentTimeout,
        bottlenecks
      }
    };
    
  } catch (error) {
    const totalTime = performance.now() - startTime;
    console.error(`\n❌ Profiling failed after ${(totalTime / 1000).toFixed(2)}s`);
    console.error(`   Error: ${error.message}\n`);
    
    // Phase 3 Area 5: Capture memory state even on error
    const errorMemory = process.memoryUsage();
    profilingData.memory.after = {
      rss: errorMemory.rss,
      heapTotal: errorMemory.heapTotal,
      heapUsed: errorMemory.heapUsed
    };
    
    logger.error('Daily summary flow profiling failed', {
      type: 'profiling_error',
      error: error.message,
      stack: error.stack,
      duration: totalTime,
      memory: profilingData.memory
    });
    
    return {
      success: false,
      error: error.message,
      duration: totalTime
    };
  }
}

// Run profiling if executed directly
if (require.main === module) {
  profileDailySummaryFlow()
    .then(result => {
      if (result.success) {
        process.exit(0);
      } else {
        process.exit(1);
      }
    })
    .catch(error => {
      console.error('Unexpected error:', error);
      process.exit(1);
    });
}

module.exports = { profileDailySummaryFlow };

