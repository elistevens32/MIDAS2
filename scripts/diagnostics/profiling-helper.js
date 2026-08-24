#!/usr/bin/env node
/**
 * Profiling Helper Script
 * Phase 1.1: Deep Investigation - Profiling
 * 
 * Provides instructions and helper commands for profiling
 * the MIDAS application to identify CPU-intensive operations.
 * 
 * Usage:
 *   node scripts/diagnostics/profiling-helper.js
 */

console.log('═══════════════════════════════════════════════════════════');
console.log('🔬 Profiling Helper - Phase 1.1: Deep Investigation');
console.log('═══════════════════════════════════════════════════════════');
console.log();

console.log('📋 Profiling Options:');
console.log('─────────────────────────────────────────────────────────');
console.log();

console.log('1️⃣  Node.js Inspector (Chrome DevTools)');
console.log('─────────────────────────────────────────────────────────');
console.log('   Start worker with inspector:');
console.log('   pm2 stop midas-workers-3');
console.log('   node --inspect jobs/start-workers.js');
console.log();
console.log('   Then open Chrome and navigate to:');
console.log('   chrome://inspect');
console.log();
console.log('   Click "inspect" under your Node.js process');
console.log('   Use the "Profiler" tab to record CPU profiles');
console.log();

console.log('2️⃣  Clinic.js Tools (Recommended)');
console.log('─────────────────────────────────────────────────────────');
console.log('   Install clinic: npm install -g clinic');
console.log();
console.log('   A. Clinic Doctor (Overall Performance):');
console.log('      clinic doctor -- node jobs/start-workers.js');
console.log('      # Runs for ~30 seconds, then opens report');
console.log();
console.log('   B. Clinic Flame (CPU Flame Graphs):');
console.log('      clinic flame -- node jobs/start-workers.js');
console.log('      # Shows which functions consume CPU');
console.log();
console.log('   C. Clinic Heapprofiler (Memory Leaks):');
console.log('      clinic heapprofiler -- node jobs/start-workers.js');
console.log('      # Identifies memory leaks');
console.log();

console.log('3️⃣  Event Loop Monitoring');
console.log('─────────────────────────────────────────────────────────');
console.log('   Install packages:');
console.log('   node scripts/diagnostics/install-dependencies.js');
console.log();
console.log('   Setup monitoring:');
console.log('   node scripts/diagnostics/setup-event-loop-monitoring.js');
console.log();
console.log('   Then add to jobs/start-workers.js:');
console.log('   require("../utils/eventLoopMonitor");');
console.log();

console.log('4️⃣  PM2 Built-in Monitoring');
console.log('─────────────────────────────────────────────────────────');
console.log('   Real-time monitoring:');
console.log('   pm2 monit');
console.log();
console.log('   Detailed process info:');
console.log('   pm2 describe midas-workers-3');
console.log();

console.log('5️⃣  Manual CPU Sampling');
console.log('─────────────────────────────────────────────────────────');
console.log('   Sample CPU usage every 5 seconds:');
console.log('   while true; do');
console.log('     ps aux | grep "node.*start-workers" | grep -v grep | sort -k3 -rn | head -3');
console.log('     sleep 5');
console.log('   done');
console.log();

console.log('💡 Recommended Profiling Sequence:');
console.log('─────────────────────────────────────────────────────────');
console.log('   1. Install dependencies: node scripts/diagnostics/install-dependencies.js');
console.log('   2. Setup event loop monitoring: node scripts/diagnostics/setup-event-loop-monitoring.js');
console.log('   3. Add event loop monitor to workers (manual edit)');
console.log('   4. Restart workers and observe event loop blocking');
console.log('   5. Run clinic flame to get CPU flame graph');
console.log('   6. Analyze flame graph to identify hot functions');
console.log();

console.log('✅ Profiling helper complete');
