/**
 * Real-time monitoring script for data-ingestion-queue
 * Monitors logs, job processing, and queue status
 */

const { dataIngestionQueue } = require('../../jobs/queues');
const { logger } = require('../../utils/logger');
const fs = require('fs');
const path = require('path');

// ANSI color codes for terminal output
const colors = {
  reset: '\x1b[0m',
  bright: '\x1b[1m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m'
};

let monitorInterval = null;
let isMonitoring = false;

/**
 * Get current queue status with detailed breakdown
 */
async function getQueueStatus() {
  try {
    const counts = await dataIngestionQueue.getJobCounts();
    const isPaused = await dataIngestionQueue.isPaused();
    
    // Get sample jobs from each state to understand what's happening
    const [waitingJobs, activeJobs, delayedJobs, failedJobs, prioritizedJobs] = await Promise.all([
      dataIngestionQueue.getJobs(['waiting'], 0, 10),
      dataIngestionQueue.getJobs(['active'], 0, 10),
      dataIngestionQueue.getJobs(['delayed'], 0, 10),
      dataIngestionQueue.getJobs(['failed'], 0, 10),
      dataIngestionQueue.getJobs(['prioritized'], 0, 10)
    ]);
    
    return {
      counts,
      isPaused,
      samples: {
        waiting: waitingJobs,
        active: activeJobs,
        delayed: delayedJobs,
        failed: failedJobs,
        prioritized: prioritizedJobs
      }
    };
  } catch (error) {
    logger.error('Error getting queue status', { error: error.message });
    throw error;
  }
}

/**
 * Analyze and display job samples
 */
function analyzeJobs(samples) {
  const analysis = {
    waiting: { types: new Map(), providers: new Map() },
    active: { types: new Map(), providers: new Map() },
    delayed: { types: new Map(), providers: new Map(), delays: [] },
    failed: { types: new Map(), errors: [] },
    prioritized: { types: new Map(), priorities: [] }
  };
  
  // Analyze waiting jobs
  samples.waiting.forEach(job => {
    const type = job.data?.type || 'unknown';
    const provider = job.data?.provider || job.name || 'unknown';
    analysis.waiting.types.set(type, (analysis.waiting.types.get(type) || 0) + 1);
    analysis.waiting.providers.set(provider, (analysis.waiting.providers.get(provider) || 0) + 1);
  });
  
  // Analyze active jobs
  samples.active.forEach(job => {
    const type = job.data?.type || 'unknown';
    const provider = job.data?.provider || job.name || 'unknown';
    analysis.active.types.set(type, (analysis.active.types.get(type) || 0) + 1);
    analysis.active.providers.set(provider, (analysis.active.providers.get(provider) || 0) + 1);
  });
  
  // Analyze delayed jobs
  samples.delayed.forEach(job => {
    const type = job.data?.type || 'unknown';
    const provider = job.data?.provider || job.name || 'unknown';
    const delay = job.opts?.delay || 0;
    analysis.delayed.types.set(type, (analysis.delayed.types.get(type) || 0) + 1);
    analysis.delayed.providers.set(provider, (analysis.delayed.providers.get(provider) || 0) + 1);
    analysis.delayed.delays.push(delay);
  });
  
  // Analyze failed jobs
  samples.failed.forEach(job => {
    const type = job.data?.type || 'unknown';
    const provider = job.data?.provider || job.name || 'unknown';
    analysis.failed.types.set(type, (analysis.failed.types.get(type) || 0) + 1);
    analysis.failed.providers.set(provider, (analysis.failed.providers.get(provider) || 0) + 1);
    if (job.failedReason) {
      analysis.failed.errors.push({
        reason: job.failedReason,
        type,
        provider
      });
    }
  });
  
  // Analyze prioritized jobs
  samples.prioritized.forEach(job => {
    const type = job.data?.type || 'unknown';
    const provider = job.data?.provider || job.name || 'unknown';
    const priority = job.opts?.priority || 0;
    analysis.prioritized.types.set(type, (analysis.prioritized.types.get(type) || 0) + 1);
    analysis.prioritized.providers.set(provider, (analysis.prioritized.providers.get(provider) || 0) + 1);
    analysis.prioritized.priorities.push(priority);
  });
  
  return analysis;
}

/**
 * Display queue status with colors
 */
function displayStatus(status, analysis) {
  console.clear();
  console.log(`${colors.bright}${colors.cyan}╔══════════════════════════════════════════════════════════════╗${colors.reset}`);
  console.log(`${colors.bright}${colors.cyan}║${colors.reset}  ${colors.bright}DATA-INGESTION-QUEUE MONITOR${colors.reset}                           ${colors.cyan}║${colors.reset}`);
  console.log(`${colors.bright}${colors.cyan}╚══════════════════════════════════════════════════════════════╝${colors.reset}\n`);
  
  const { counts, isPaused } = status;
  const total = counts.waiting + counts.active + counts.completed + counts.failed + counts.delayed + (counts.prioritized || 0);
  
  console.log(`${colors.bright}Timestamp:${colors.reset} ${new Date().toISOString()}`);
  console.log(`${colors.bright}Queue Paused:${colors.reset} ${isPaused ? colors.yellow + 'YES' + colors.reset : colors.green + 'NO' + colors.reset}\n`);
  
  // Display counts
  console.log(`${colors.bright}═══════════════════════════════════════════════════════════════${colors.reset}`);
  console.log(`${colors.bright}Queue Status Summary:${colors.reset}`);
  console.log(`${colors.bright}═══════════════════════════════════════════════════════════════${colors.reset}`);
  console.log(`${colors.blue}Active:${colors.reset}     ${colors.bright}${counts.active}${colors.reset} ${'█'.repeat(Math.min(50, Math.floor(counts.active / 20)))}`);
  console.log(`${colors.yellow}Waiting:${colors.reset}    ${colors.bright}${counts.waiting}${colors.reset} ${'█'.repeat(Math.min(50, Math.floor(counts.waiting / 20)))}`);
  console.log(`${colors.magenta}Prioritized:${colors.reset} ${colors.bright}${counts.prioritized || 0}${colors.reset} ${'█'.repeat(Math.min(50, Math.floor((counts.prioritized || 0) / 60)))}`);
  console.log(`${colors.cyan}Delayed:${colors.reset}    ${colors.bright}${counts.delayed}${colors.reset} ${'█'.repeat(Math.min(50, Math.floor(counts.delayed / 20)))}`);
  console.log(`${colors.red}Failed:${colors.reset}     ${colors.bright}${counts.failed}${colors.reset} ${'█'.repeat(Math.min(50, Math.floor(counts.failed / 5)))}`);
  console.log(`${colors.green}Completed:${colors.reset}  ${colors.bright}${counts.completed}${colors.reset} ${'█'.repeat(Math.min(50, Math.floor(counts.completed / 20)))}`);
  console.log(`${colors.bright}Total:${colors.reset}     ${colors.bright}${total}${colors.reset}\n`);
  
  // Display detailed analysis
  if (analysis.active.types.size > 0) {
    console.log(`${colors.bright}${colors.blue}Active Jobs Analysis:${colors.reset}`);
    console.log(`  Types: ${Array.from(analysis.active.types.entries()).map(([t, c]) => `${t}(${c})`).join(', ')}`);
    console.log(`  Providers: ${Array.from(analysis.active.providers.entries()).map(([p, c]) => `${p}(${c})`).join(', ')}\n`);
  }
  
  if (analysis.prioritized.types.size > 0 && (counts.prioritized || 0) > 0) {
    console.log(`${colors.bright}${colors.magenta}Prioritized Jobs Analysis:${colors.reset}`);
    const avgPriority = analysis.prioritized.priorities.reduce((a, b) => a + b, 0) / analysis.prioritized.priorities.length || 0;
    console.log(`  Count: ${counts.prioritized || 0}`);
    console.log(`  Average Priority: ${avgPriority.toFixed(2)}`);
    console.log(`  Types: ${Array.from(analysis.prioritized.types.entries()).map(([t, c]) => `${t}(${c})`).join(', ')}\n`);
  }
  
  if (analysis.delayed.types.size > 0) {
    console.log(`${colors.bright}${colors.cyan}Delayed Jobs Analysis:${colors.reset}`);
    const avgDelay = analysis.delayed.delays.reduce((a, b) => a + b, 0) / analysis.delayed.delays.length || 0;
    console.log(`  Count: ${counts.delayed}`);
    console.log(`  Average Delay: ${(avgDelay / 1000).toFixed(2)}s`);
    console.log(`  Types: ${Array.from(analysis.delayed.types.entries()).map(([t, c]) => `${t}(${c})`).join(', ')}\n`);
  }
  
  if (analysis.failed.types.size > 0) {
    console.log(`${colors.bright}${colors.red}Failed Jobs Analysis:${colors.reset}`);
    console.log(`  Count: ${counts.failed}`);
    console.log(`  Types: ${Array.from(analysis.failed.types.entries()).map(([t, c]) => `${t}(${c})`).join(', ')}`);
    if (analysis.failed.errors.length > 0) {
      console.log(`  Recent Errors:`);
      analysis.failed.errors.slice(0, 3).forEach((err, idx) => {
        console.log(`    ${idx + 1}. ${err.type}/${err.provider}: ${err.reason.substring(0, 80)}`);
      });
    }
    console.log('');
  }
  
  // Display sample job details
  if (status.samples.active.length > 0) {
    console.log(`${colors.bright}${colors.blue}Sample Active Jobs:${colors.reset}`);
    status.samples.active.slice(0, 5).forEach((job, idx) => {
      const type = job.data?.type || 'unknown';
      const ticker = job.data?.ticker || job.data?.stockId || 'N/A';
      const flowId = job.data?.flowId || 'N/A';
      const progress = job.progress || 0;
      console.log(`  ${idx + 1}. Job #${job.id} | Type: ${type} | Ticker: ${ticker} | Flow: ${flowId} | Progress: ${progress}%`);
    });
    console.log('');
  }
  
  console.log(`${colors.bright}${colors.cyan}═══════════════════════════════════════════════════════════════${colors.reset}`);
  console.log(`Press Ctrl+C to stop monitoring\n`);
}

/**
 * Monitor queue in real-time
 */
async function startMonitoring(intervalMs = 2000) {
  if (isMonitoring) {
    console.log('Monitoring already in progress');
    return;
  }
  
  isMonitoring = true;
  console.log(`${colors.bright}${colors.green}Starting queue monitoring...${colors.reset}`);
  console.log(`Refresh interval: ${intervalMs}ms\n`);
  
  // Initial display
  try {
    const status = await getQueueStatus();
    const analysis = analyzeJobs(status.samples);
    displayStatus(status, analysis);
  } catch (error) {
    console.error(`${colors.red}Error:${colors.reset}`, error.message);
  }
  
  // Set up interval for updates
  monitorInterval = setInterval(async () => {
    try {
      const status = await getQueueStatus();
      const analysis = analyzeJobs(status.samples);
      displayStatus(status, analysis);
    } catch (error) {
      console.error(`${colors.red}Error monitoring queue:${colors.reset}`, error.message);
    }
  }, intervalMs);
}

/**
 * Stop monitoring
 */
function stopMonitoring() {
  if (monitorInterval) {
    clearInterval(monitorInterval);
    monitorInterval = null;
  }
  isMonitoring = false;
  console.log(`\n${colors.yellow}Monitoring stopped${colors.reset}`);
}

// Handle graceful shutdown
process.on('SIGINT', () => {
  stopMonitoring();
  process.exit(0);
});

process.on('SIGTERM', () => {
  stopMonitoring();
  process.exit(0);
});

// Main execution
if (require.main === module) {
  const intervalMs = parseInt(process.argv[2]) || 2000;
  startMonitoring(intervalMs).catch(error => {
    console.error(`${colors.red}Fatal error:${colors.reset}`, error);
    process.exit(1);
  });
}

module.exports = {
  startMonitoring,
  stopMonitoring,
  getQueueStatus,
  analyzeJobs
};

