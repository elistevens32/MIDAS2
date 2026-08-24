#!/usr/bin/env node

/**
 * MIDAS Heartbeat Service - Main Entry Point
 * 
 * This is the main entry point for the MIDAS Heartbeat Health Check System.
 * It runs as a separate PM2 process to monitor and recover the main MIDAS application.
 * 
 * Usage:
 *   node services/heartbeat/index.js
 *   pm2 start services/heartbeat/ecosystem.config.js
 */

// Phase 5.3: Use async file operations to prevent event loop blocking
const fs = require('fs').promises;
const path = require('path');

// Load environment variables
require('dotenv').config();

// ============================================================================
// SINGLETON PATTERN & PROCESS GUARD - PREVENT MULTIPLE INSTANCES
// ============================================================================

// Generate unique instance ID
const instanceId = `heartbeat-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;

// Global process guard to prevent multiple instances
if (global.__MIDAS_HEARTBEAT_INSTANCE) {
  console.log('🚨 CRITICAL: Heartbeat service already running, exiting to prevent duplicate instances...');
  console.log('💡 This indicates a configuration issue. Check PM2 settings and process management.');
  process.exit(1);
}
global.__MIDAS_HEARTBEAT_INSTANCE = true;
global.__MIDAS_HEARTBEAT_INSTANCE_ID = instanceId;

// PID file lock for additional protection
const pidFile = path.join(__dirname, '.heartbeat.pid');

// Phase 5.3: Async helper to check if file exists
async function fileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

// Phase 5.3: Async PID file initialization
async function initializePidFile() {
  try {
    // Check for existing PID file
    if (await fileExists(pidFile)) {
      try {
        const existingPidContent = await fs.readFile(pidFile, 'utf8');
        const existingPid = parseInt(existingPidContent.trim());
        
        // Check if the process is still running
        try {
          process.kill(existingPid, 0); // Signal 0 just checks if process exists
          console.log('🚨 CRITICAL: Another heartbeat instance is already running (PID:', existingPid, ')');
          console.log('💡 This indicates a stale PID file or duplicate process. Exiting to prevent conflicts.');
          process.exit(1);
        } catch (error) {
          // Process doesn't exist, remove stale PID file
          console.log('🧹 Removing stale PID file (process', existingPid, 'no longer exists)');
          await fs.unlink(pidFile);
        }
      } catch (error) {
        console.log('⚠️ Could not read PID file, removing it:', error.message);
        await fs.unlink(pidFile);
      }
    }

    // Write current PID to file
    await fs.writeFile(pidFile, process.pid.toString());
    console.log('🔒 PID lock acquired:', process.pid, '| Instance ID:', instanceId);
  } catch (error) {
    console.error('❌ Failed to create PID file:', error.message);
    process.exit(1);
  }
}

// Phase 5.3: Async cleanup function for graceful shutdown
async function cleanup() {
  try {
    if (await fileExists(pidFile)) {
      await fs.unlink(pidFile);
      console.log('🧹 PID file cleaned up');
    }
    global.__MIDAS_HEARTBEAT_INSTANCE = false;
    global.__MIDAS_HEARTBEAT_INSTANCE_ID = null;
    console.log('✅ Process guard released');
  } catch (error) {
    console.error('⚠️ Error during cleanup:', error.message);
  }
}

// Register cleanup handlers
// Phase 5.3: Updated to await async cleanup
process.on('SIGTERM', async () => {
  console.log('🛑 SIGTERM received, cleaning up...');
  // Cleanup QueueEvents before exiting
  try {
    const { cleanupQueueEvents } = require('./healthChecks/queueEventsHealth');
    await cleanupQueueEvents();
  } catch (error) {
    console.error('Error cleaning up QueueEvents:', error.message);
  }
  await cleanup();
  process.exit(0);
});

process.on('SIGINT', async () => {
  console.log('🛑 SIGINT received, cleaning up...');
  // Cleanup QueueEvents before exiting
  try {
    const { cleanupQueueEvents } = require('./healthChecks/queueEventsHealth');
    await cleanupQueueEvents();
  } catch (error) {
    console.error('Error cleaning up QueueEvents:', error.message);
  }
  await cleanup();
  process.exit(0);
});

process.on('uncaughtException', async (error) => {
  console.error('❌ Uncaught Exception:', error);
  await cleanup();
  process.exit(1);
});

process.on('unhandledRejection', async (reason, promise) => {
  console.error('❌ Unhandled Rejection at:', promise, 'reason:', reason);
  await cleanup();
  process.exit(1);
});

// ============================================================================
// HEARTBEAT SERVICE INITIALIZATION
// ============================================================================

const HeartbeatService = require('./heartbeatService');
const { startAPI } = require('./api');
const internalApiClient = require('../../config/internalApiClient');
const checkDatabase = require('./healthChecks/databaseHealth');
const checkRedis = require('./healthChecks/redisHealth');
const checkJobsMonitor = require('./healthChecks/jobsMonitorHealth');
const checkSchedules = require('./healthChecks/scheduleHealth');
const checkErrorTrends = require('./healthChecks/errorTrendHealth');
const checkFailedJobsRetry = require('./healthChecks/failedJobsRetryHealth');
const checkBullQueueProcessor = require('./healthChecks/bullQueueProcessorHealth');
const recoverBullQueueProcessor = require('./recoveryActions/bullQueueProcessorRecovery');
const checkWorkers = require('./healthChecks/workersHealth');
const checkQueues = require('./healthChecks/queuesHealth');
const checkQueueEvents = require('./healthChecks/queueEventsHealth');
const recoverWorkers = require('./recoveryActions/workersRecovery');
const { getRegistry } = require('./utils/monitoringUtils');

// Import queues for registration in MonitoringRegistry
// Note: This creates queue instances in heartbeat process for monitoring
// Workers process has its own queue instances for job processing
const {
  basicQueue,
  dataIngestionQueue,
  calculationQueue,
  emailQueue,
  emailFailedQueue,
  dataValidationQueue,
  healthCheckQueue,
  tradeQueue,
  flowSchedulerQueue
} = require('../../jobs/queues');

/**
 * Initialize and start the heartbeat service
 * Phase 5.3: Updated to await async PID file initialization
 */
async function startHeartbeatService() {
  try {
    // Phase 5.3: Initialize PID file asynchronously
    await initializePidFile();
    
    console.log('🚀 Starting MIDAS Heartbeat Service...');
    console.log(`📅 Started at: ${new Date().toISOString()}`);
    console.log(`🌍 Environment: ${process.env.NODE_ENV || 'development'}`);
    console.log(`⏱️  Check interval: ${process.env.HEARTBEAT_INTERVAL || 30000}ms`);
    console.log(`🔧 Max failures: ${process.env.HEARTBEAT_MAX_FAILURES || 3}`);
    console.log(`⏳ Recovery delay: ${process.env.HEARTBEAT_RECOVERY_DELAY || 10000}ms`);
    console.log(`🆔 Instance ID: ${instanceId}`);
    console.log(`🔒 Process ID: ${process.pid}`);
    
    // Create heartbeat service instance
    const heartbeat = new HeartbeatService();
    
    // Register queues in MonitoringRegistry (Phase 1.7)
    console.log('📋 Registering queues in MonitoringRegistry...');
    const registry = getRegistry();
    const queueDescriptors = [
      { name: 'basic-queue', queue: basicQueue },
      { name: 'data-ingestion-queue', queue: dataIngestionQueue },
      { name: 'calculation-queue', queue: calculationQueue },
      { name: 'email-queue', queue: emailQueue },
      { name: 'email-failed-queue', queue: emailFailedQueue },
      { name: 'data-validation-queue', queue: dataValidationQueue },
      { name: 'health-check-queue', queue: healthCheckQueue },
      { name: 'trade-queue', queue: tradeQueue },
      { name: 'flow-scheduler-queue', queue: flowSchedulerQueue }
    ];
    registry.registerQueues(queueDescriptors);
    console.log(`✅ Registered ${queueDescriptors.length} queues in MonitoringRegistry`);
    
    // Initialize QueueEvents monitoring (Phase 1.7)
    console.log('📡 Initializing QueueEvents monitoring...');
    try {
      const { initializeQueueEvents } = require('./healthChecks/queueEventsHealth');
      await initializeQueueEvents();
      console.log('✅ QueueEvents monitoring initialized');
    } catch (error) {
      console.error('⚠️ Failed to initialize QueueEvents monitoring:', error.message);
      // Don't fail startup if QueueEvents initialization fails
    }
    
    // Initialize recovery service
    console.log('🔧 Initializing recovery service...');
    heartbeat.initializeRecoveryService();
    
    // Register health checks
    console.log('📋 Registering health checks...');
    heartbeat.registerCheck('database', checkDatabase);
    heartbeat.registerCheck('redis', checkRedis);
    heartbeat.registerCheck('jobs-monitor', checkJobsMonitor);
    heartbeat.registerCheck('scheduled-jobs', checkSchedules);
    heartbeat.registerCheck('error-trends', checkErrorTrends);
    heartbeat.registerCheck('bull-queue-processor', checkBullQueueProcessor, recoverBullQueueProcessor);
    heartbeat.registerCheck('workers', checkWorkers, recoverWorkers);
    heartbeat.registerCheck('queues', checkQueues);
    heartbeat.registerCheck('queue-events', checkQueueEvents);
    
    // Initialize QueueEvents monitoring (Phase 1.7)
    // Note: Queues must be registered in MonitoringRegistry first
    // This will be done when queues are available (e.g., via API or workers registration)
    console.log('📡 QueueEvents monitoring will initialize when queues are registered');
    
    // Register failed jobs retry manager
    const failedJobsRetryManager = new checkFailedJobsRetry();
    heartbeat.registerCheck('failed-jobs-retry', () => failedJobsRetryManager.checkFailedJobsHealth());
    
    // Start the heartbeat service
    heartbeat.start();
    
    // Start the HTTP API
    const port = parseInt(process.env.HEARTBEAT_PORT) || 4000;
    startAPI(heartbeat, port);
    
    console.log('✅ MIDAS Heartbeat Service started successfully');
    console.log(`🌐 API available at: http://localhost:${port}`);
    console.log(`💓 Monitoring: Database, Redis, Jobs Monitor, Scheduled Jobs, Error Trends, Workers, Queues, QueueEvents`);
    console.log(`📡 QueueEvents: Real-time event monitoring with threshold alerting`);
    console.log(`🔧 Auto-recovery: Enabled (Workers)`);
    console.log(`📊 Instance monitoring: Active`);
    
    // Instance monitoring - log instance info every 5 minutes
    setInterval(() => {
      console.log(`📊 Instance Status: PID=${process.pid}, Uptime=${Math.floor(process.uptime())}s, Memory=${Math.round(process.memoryUsage().heapUsed / 1024 / 1024)}MB`);
    }, 300000); // 5 minutes
    
  } catch (error) {
    console.error('❌ Failed to start heartbeat service:', error);
    await cleanup();
    process.exit(1);
  }
}

// Start the service
startHeartbeatService();
