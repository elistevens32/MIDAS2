#!/usr/bin/env node
/**
 * Worker Profiling Script
 * Phase 3 Area 5: Profiling Tools
 * 
 * Profile worker performance using Node.js built-ins
 * - Profile all workers using Node.js built-in profiling capabilities
 * - Use process.memoryUsage() and process.cpuUsage() for metrics
 * - Compare with Phase 2 performance baselines
 * 
 * Usage:
 *   node scripts/profiling/profile-workers.js
 */

const { exec } = require('child_process');
const { promisify } = require('util');
const os = require('os');
const v8 = require('v8');
const http = require('http');

const execAsync = promisify(exec);

async function profileWorkers() {
  const report = {
    timestamp: new Date().toISOString(),
    profilingType: 'worker-profiling',
    status: 'success',
    system: {},
    workers: {},
    pm2Processes: [],
    recommendations: []
  };

  try {
    console.log('⚡ Worker Profiling');
    console.log('='.repeat(60));
    console.log(`Timestamp: ${report.timestamp}\n`);

    // System information
    console.log('🖥️  System Information:');
    report.system = {
      hostname: os.hostname(),
      platform: os.platform(),
      arch: os.arch(),
      cpus: os.cpus().length,
      totalMemory: os.totalmem(),
      freeMemory: os.freemem(),
      loadAverage: os.loadavg()
    };
    
    console.log(`   Hostname: ${report.system.hostname}`);
    console.log(`   Platform: ${report.system.platform}`);
    console.log(`   CPUs: ${report.system.cpus}`);
    console.log(`   Memory: ${(report.system.totalMemory / 1024 / 1024 / 1024).toFixed(2)}GB total, ${(report.system.freeMemory / 1024 / 1024 / 1024).toFixed(2)}GB free`);
    console.log(`   Load Average: 1min=${report.system.loadAverage[0].toFixed(2)}, 5min=${report.system.loadAverage[1].toFixed(2)}, 15min=${report.system.loadAverage[2].toFixed(2)}\n`);

    // Get PM2 process list
    console.log('📦 Checking PM2 Processes:');
    try {
      const { stdout } = await execAsync('pm2 jlist');
      const processes = JSON.parse(stdout);
      const workerProcesses = processes.filter(p => 
        p.name === 'midas-workers' || 
        p.name.startsWith('midas-workers') ||
        p.name.includes('worker')
      );
      
      report.pm2Processes = workerProcesses.map(p => ({
        name: p.name,
        pid: p.pid,
        status: p.pm2_env.status,
        memory: p.monit.memory,
        cpu: p.monit.cpu,
        uptime: p.pm2_env.pm_uptime,
        restarts: p.pm2_env.restart_time
      }));
      
      if (workerProcesses.length > 0) {
        console.log(`✅ Found ${workerProcesses.length} worker process(es):`);
        workerProcesses.forEach(p => {
          console.log(`   ${p.name}: PID=${p.pid}, Status=${p.pm2_env.status}, Memory=${(p.monit.memory / 1024 / 1024).toFixed(2)}MB, CPU=${p.monit.cpu}%`);
        });
      } else {
        console.log('⚠️  No worker processes found in PM2');
        console.log('   Note: Workers may not be running via PM2');
      }
    } catch (error) {
      console.log('⚠️  Could not get PM2 processes:', error.message);
      console.log('   Note: PM2 may not be installed or workers not running');
    }
    console.log('');

    // Check worker health endpoints
    console.log('🏥 Checking Worker Health Endpoints:');
    const healthPorts = [3001]; // Default worker health port
    
    for (const port of healthPorts) {
      try {
        const healthData = await checkWorkerHealth(port);
        report.workers[`worker-${port}`] = {
          port,
          ...healthData
        };
        
        if (healthData.healthy) {
          console.log(`✅ Worker health endpoint (port ${port}): Healthy`);
          console.log(`   Uptime: ${healthData.uptime ? (healthData.uptime / 3600).toFixed(2) + ' hours' : 'N/A'}`);
        } else {
          console.log(`⚠️  Worker health endpoint (port ${port}): ${healthData.error || 'Unhealthy'}`);
        }
      } catch (error) {
        console.log(`⚠️  Worker health endpoint (port ${port}): Not responding`);
        report.workers[`worker-${port}`] = {
          port,
          healthy: false,
          error: error.message
        };
      }
    }
    console.log('');

    // Get queue metrics for correlation
    console.log('📊 Queue Metrics (for correlation):');
    try {
      const { collectQueueMetrics } = require('../../utils/metrics');
      const queueMetrics = await collectQueueMetrics();
      
      report.workers.queueMetrics = queueMetrics;
      
      let totalActive = 0;
      let totalWaiting = 0;
      
      Object.entries(queueMetrics).forEach(([queueName, metrics]) => {
        totalActive += metrics.active || 0;
        totalWaiting += metrics.waiting || 0;
        console.log(`   ${queueName}: Active=${metrics.active || 0}, Waiting=${metrics.waiting || 0}`);
      });
      
      console.log(`\n   Total Active Jobs: ${totalActive}`);
      console.log(`   Total Waiting Jobs: ${totalWaiting}`);
      
      if (totalWaiting > 100) {
        report.recommendations.push(`High queue depth detected (${totalWaiting} waiting jobs) - consider scaling workers`);
      }
    } catch (error) {
      console.log('⚠️  Could not get queue metrics:', error.message);
    }
    console.log('');

    // Node.js process metrics
    console.log('📈 Current Process Metrics:');
    const currentMemory = process.memoryUsage();
    const currentCpu = process.cpuUsage();
    const heapStats = v8.getHeapStatistics();
    
    report.workers.currentProcess = {
      memory: {
        rss: currentMemory.rss,
        heapTotal: currentMemory.heapTotal,
        heapUsed: currentMemory.heapUsed,
        external: currentMemory.external
      },
      cpu: {
        user: currentCpu.user,
        system: currentCpu.system
      },
      heap: {
        totalHeapSize: heapStats.total_heap_size,
        usedHeapSize: heapStats.used_heap_size,
        heapSizeLimit: heapStats.heap_size_limit,
        totalAvailableSize: heapStats.total_available_size,
        numberOfNativeContexts: heapStats.number_of_native_contexts,
        numberOfDetachedContexts: heapStats.number_of_detached_contexts
      }
    };
    
    console.log(`   Memory: RSS=${(currentMemory.rss / 1024 / 1024).toFixed(2)}MB, Heap=${(currentMemory.heapUsed / 1024 / 1024).toFixed(2)}MB/${(currentMemory.heapTotal / 1024 / 1024).toFixed(2)}MB`);
    console.log(`   Heap Stats: Used=${(heapStats.used_heap_size / 1024 / 1024).toFixed(2)}MB, Limit=${(heapStats.heap_size_limit / 1024 / 1024 / 1024).toFixed(2)}GB`);
    console.log(`   CPU: User=${(currentCpu.user / 1000).toFixed(2)}ms, System=${(currentCpu.system / 1000).toFixed(2)}ms\n`);

    // Event loop monitoring
    console.log('🔄 Event Loop Monitoring:');
    const eventLoopDelays = [];
    for (let i = 0; i < 10; i++) {
      const start = process.hrtime.bigint();
      await new Promise(resolve => setImmediate(resolve));
      const end = process.hrtime.bigint();
      const delay = Number(end - start) / 1e6; // Convert to ms
      eventLoopDelays.push(delay);
    }
    
    const avgDelay = eventLoopDelays.reduce((a, b) => a + b, 0) / eventLoopDelays.length;
    const maxDelay = Math.max(...eventLoopDelays);
    
    report.workers.eventLoop = {
      averageDelay: avgDelay,
      maxDelay: maxDelay,
      delays: eventLoopDelays
    };
    
    console.log(`   Average Delay: ${avgDelay.toFixed(2)}ms`);
    console.log(`   Max Delay: ${maxDelay.toFixed(2)}ms`);
    
    if (avgDelay > 5) {
      console.log(`   ⚠️  Warning: High event loop delay detected`);
      report.recommendations.push('High event loop delay - investigate blocking operations');
    } else {
      console.log(`   ✅ Event loop delay is healthy\n`);
    }

    // Summary
    console.log('='.repeat(60));
    console.log('📊 Profiling Summary:');
    console.log(`Status: ${report.status.toUpperCase()}`);
    console.log(`Worker Processes: ${report.pm2Processes.length}`);
    console.log(`Healthy Workers: ${Object.values(report.workers).filter(w => w.healthy).length}`);
    console.log(`Recommendations: ${report.recommendations.length}`);
    
    if (report.recommendations.length > 0) {
      console.log('\n💡 Recommendations:');
      report.recommendations.forEach(rec => console.log(`   - ${rec}`));
    }

    return report;

  } catch (error) {
    report.status = 'error';
    report.error = error.message;
    console.error('❌ Worker profiling failed:', error.message);
    return report;
  }
}

/**
 * Check worker health endpoint
 */
function checkWorkerHealth(port) {
  return new Promise((resolve, reject) => {
    const options = {
      hostname: 'localhost',
      port: port,
      path: '/health',
      method: 'GET',
      timeout: 5000
    };

    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try {
          const healthData = JSON.parse(data);
          resolve({
            healthy: healthData.status === 'healthy',
            data: healthData,
            uptime: healthData.uptime
          });
        } catch (error) {
          resolve({
            healthy: res.statusCode === 200,
            error: 'Invalid JSON response'
          });
        }
      });
    });

    req.on('error', (error) => {
      reject(error);
    });

    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Request timeout'));
    });

    req.end();
  });
}

// Run profiling if executed directly
if (require.main === module) {
  profileWorkers()
    .then(report => {
      // Output JSON for analysis
      if (process.argv.includes('--json')) {
        console.log(JSON.stringify(report, null, 2));
      }
      process.exit(report.status === 'error' ? 1 : 0);
    })
    .catch(error => {
      console.error('Failed to profile workers:', error);
      process.exit(1);
    });
}

module.exports = { profileWorkers };

