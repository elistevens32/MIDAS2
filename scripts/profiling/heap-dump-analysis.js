#!/usr/bin/env node
/**
 * Heap Dump Analysis Script
 * Phase 3 Area 5: Profiling Tools
 * 
 * Analyze heap dumps for memory leaks using Node.js built-in v8 module
 * - Capture heap statistics using v8.getHeapStatistics()
 * - Analyze for leaks
 * - Generate reports
 * - Compare heap statistics between runs
 * - Support generating v8.prof files via node --prof
 * 
 * Usage:
 *   node scripts/profiling/heap-dump-analysis.js [--compare-baseline=baseline.json]
 */

const v8 = require('v8');
const fs = require('fs');
const path = require('path');
const os = require('os');

async function analyzeHeap() {
  const report = {
    timestamp: new Date().toISOString(),
    analysisType: 'heap-dump-analysis',
    status: 'success',
    heapStatistics: {},
    memoryUsage: {},
    comparison: null,
    recommendations: [],
    warnings: []
  };

  try {
    console.log('🔍 Heap Dump Analysis');
    console.log('='.repeat(60));
    console.log(`Timestamp: ${report.timestamp}\n`);

    // Get current heap statistics
    const heapStats = v8.getHeapStatistics();
    const memoryUsage = process.memoryUsage();
    
    report.heapStatistics = {
      totalHeapSize: heapStats.total_heap_size,
      totalHeapSizeExecutable: heapStats.total_heap_size_executable,
      totalPhysicalSize: heapStats.total_physical_size,
      totalAvailableSize: heapStats.total_available_size,
      usedHeapSize: heapStats.used_heap_size,
      heapSizeLimit: heapStats.heap_size_limit,
      mallocedMemory: heapStats.malloced_memory,
      peakMallocedMemory: heapStats.peak_malloced_memory,
      numberOfNativeContexts: heapStats.number_of_native_contexts,
      numberOfDetachedContexts: heapStats.number_of_detached_contexts,
      externalMemory: heapStats.external_memory
    };
    
    report.memoryUsage = {
      rss: memoryUsage.rss,
      heapTotal: memoryUsage.heapTotal,
      heapUsed: memoryUsage.heapUsed,
      external: memoryUsage.external,
      arrayBuffers: memoryUsage.arrayBuffers || 0
    };

    // Display heap statistics
    console.log('💾 Heap Statistics:');
    console.log(`   Total Heap Size: ${(heapStats.total_heap_size / 1024 / 1024).toFixed(2)}MB`);
    console.log(`   Used Heap Size: ${(heapStats.used_heap_size / 1024 / 1024).toFixed(2)}MB`);
    console.log(`   Heap Size Limit: ${(heapStats.heap_size_limit / 1024 / 1024 / 1024).toFixed(2)}GB`);
    console.log(`   Total Available Size: ${(heapStats.total_available_size / 1024 / 1024).toFixed(2)}MB`);
    console.log(`   Total Physical Size: ${(heapStats.total_physical_size / 1024 / 1024).toFixed(2)}MB`);
    console.log(`   Malloced Memory: ${(heapStats.malloced_memory / 1024 / 1024).toFixed(2)}MB`);
    console.log(`   Peak Malloced Memory: ${(heapStats.peak_malloced_memory / 1024 / 1024).toFixed(2)}MB`);
    console.log(`   External Memory: ${(heapStats.external_memory / 1024 / 1024).toFixed(2)}MB`);
    console.log(`   Native Contexts: ${heapStats.number_of_native_contexts}`);
    console.log(`   Detached Contexts: ${heapStats.number_of_detached_contexts}`);
    console.log('');

    // Calculate heap usage percentage
    const heapUsagePercent = (heapStats.used_heap_size / heapStats.total_heap_size) * 100;
    const heapLimitUsagePercent = (heapStats.used_heap_size / heapStats.heap_size_limit) * 100;
    
    console.log('📊 Heap Usage Analysis:');
    console.log(`   Heap Usage: ${heapUsagePercent.toFixed(2)}% of total heap`);
    console.log(`   Heap Limit Usage: ${heapLimitUsagePercent.toFixed(2)}% of limit`);
    
    if (heapLimitUsagePercent > 80) {
      report.warnings.push(`Heap usage is very high (${heapLimitUsagePercent.toFixed(2)}%) - near limit`);
      report.recommendations.push('Consider increasing heap size limit or investigating memory leaks');
      console.log(`   ⚠️  Warning: Heap usage is very high`);
    } else if (heapLimitUsagePercent > 60) {
      report.warnings.push(`Heap usage is high (${heapLimitUsagePercent.toFixed(2)}%)`);
      console.log(`   ⚠️  Caution: Heap usage is high`);
    } else {
      console.log(`   ✅ Heap usage is healthy\n`);
    }

    // Check for detached contexts (potential memory leak indicator)
    if (heapStats.number_of_detached_contexts > 0) {
      report.warnings.push(`Detached contexts detected (${heapStats.number_of_detached_contexts}) - potential memory leak`);
      report.recommendations.push('Investigate detached contexts - may indicate memory leaks');
      console.log(`⚠️  Warning: ${heapStats.number_of_detached_contexts} detached context(s) detected`);
      console.log('   This may indicate memory leaks - investigate\n');
    }

    // Compare with baseline if provided
    const baselineArg = process.argv.find(arg => arg.startsWith('--compare-baseline='));
    if (baselineArg) {
      const baselinePath = baselineArg.split('=')[1];
      console.log('📊 Comparing with Baseline:');
      console.log(`   Baseline: ${baselinePath}\n`);
      
      try {
        if (fs.existsSync(baselinePath)) {
          const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf-8'));
          
          report.comparison = {
            baselineTimestamp: baseline.timestamp,
            currentTimestamp: report.timestamp,
            heapSize: {
              baseline: baseline.heapStatistics.used_heap_size,
              current: heapStats.used_heap_size,
              diff: heapStats.used_heap_size - baseline.heapStatistics.used_heap_size,
              diffPercent: ((heapStats.used_heap_size - baseline.heapStatistics.used_heap_size) / baseline.heapStatistics.used_heap_size) * 100
            },
            rss: {
              baseline: baseline.memoryUsage.rss,
              current: memoryUsage.rss,
              diff: memoryUsage.rss - baseline.memoryUsage.rss,
              diffPercent: ((memoryUsage.rss - baseline.memoryUsage.rss) / baseline.memoryUsage.rss) * 100
            }
          };
          
          console.log(`   Heap Size Change: ${(report.comparison.heapSize.diff / 1024 / 1024).toFixed(2)}MB (${report.comparison.heapSize.diffPercent.toFixed(2)}%)`);
          console.log(`   RSS Change: ${(report.comparison.rss.diff / 1024 / 1024).toFixed(2)}MB (${report.comparison.rss.diffPercent.toFixed(2)}%)\n`);
          
          // Detect significant growth
          if (report.comparison.heapSize.diffPercent > 20) {
            report.warnings.push(`Significant heap growth detected (${report.comparison.heapSize.diffPercent.toFixed(2)}%) since baseline`);
            report.recommendations.push('Investigate memory growth - may indicate memory leak');
            console.log(`   ⚠️  Warning: Significant heap growth detected\n`);
          }
        } else {
          console.log(`   ⚠️  Baseline file not found: ${baselinePath}\n`);
        }
      } catch (error) {
        console.log(`   ⚠️  Could not load baseline: ${error.message}\n`);
      }
    }

    // Save current snapshot as baseline
    const saveBaseline = process.argv.includes('--save-baseline');
    if (saveBaseline) {
      const baselinePath = path.join(__dirname, '../../logs/heap-baseline.json');
      fs.writeFileSync(baselinePath, JSON.stringify(report, null, 2));
      console.log(`💾 Baseline saved to: ${baselinePath}\n`);
    }

    // Summary
    console.log('='.repeat(60));
    console.log('📊 Heap Analysis Summary:');
    console.log(`Status: ${report.status.toUpperCase()}`);
    console.log(`Heap Used: ${(heapStats.used_heap_size / 1024 / 1024).toFixed(2)}MB / ${(heapStats.heap_size_limit / 1024 / 1024 / 1024).toFixed(2)}GB`);
    console.log(`Warnings: ${report.warnings.length}`);
    console.log(`Recommendations: ${report.recommendations.length}`);
    
    if (report.warnings.length > 0) {
      console.log('\n⚠️  Warnings:');
      report.warnings.forEach(warning => console.log(`   - ${warning}`));
    }
    
    if (report.recommendations.length > 0) {
      console.log('\n💡 Recommendations:');
      report.recommendations.forEach(rec => console.log(`   - ${rec}`));
    }

    // Instructions for v8.prof profiling
    console.log('\n📝 v8.prof Profiling Instructions:');
    console.log('   1. Run with profiling: node --prof app.js');
    console.log('   2. Generate profile: node --prof-process isolate-*.log > profile.txt');
    console.log('   3. Review profile.txt for hotspots and optimization opportunities');

    return report;

  } catch (error) {
    report.status = 'error';
    report.error = error.message;
    console.error('❌ Heap analysis failed:', error.message);
    return report;
  }
}

// Run analysis if executed directly
if (require.main === module) {
  analyzeHeap()
    .then(report => {
      // Output JSON for analysis
      if (process.argv.includes('--json')) {
        console.log(JSON.stringify(report, null, 2));
      }
      process.exit(report.status === 'error' ? 1 : 0);
    })
    .catch(error => {
      console.error('Failed to analyze heap:', error);
      process.exit(1);
    });
}

module.exports = { analyzeHeap };

