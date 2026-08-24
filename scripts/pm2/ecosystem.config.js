/**
 * PM2 Cluster Configuration for MIDAS
 * 
 * Optimal PM2 cluster configuration for MIDAS production deployment
 * with load balancing, graceful restarts, and monitoring.
 * 
 * Phase 1 Step 4: Added midas-workers configuration for BullMQ job processing
 * Phase 5: Main app cluster configuration
 * Phase 3 Area 2: Multi-node worker configuration for horizontal scaling
 * Phase 3.4: Added instance count safeguards to prevent misconfiguration
 * Phase 4.6: Enhanced instance count safeguards with cluster mode validation
 */

const os = require('os');

// Phase 3.4 & 4.6: Instance Count Safeguards
// Maximum allowed instances to prevent resource exhaustion
// Phase 4.6: Added explicit MAX_INSTANCES constant and enhanced cluster mode validation
const MAX_WORKER_INSTANCES = parseInt(process.env.MAX_WORKER_INSTANCES || '8', 10); // Default max: 8 instances
const MAX_APP_INSTANCES = parseInt(process.env.MAX_APP_INSTANCES || '8', 10); // Default max: 8 instances
// Phase 4.6: Generic MAX_INSTANCES constant (alias for backward compatibility)
const MAX_INSTANCES = MAX_APP_INSTANCES; // Default max: 8 instances
const cpuCount = os.cpus().length;

// Phase 3.4 & 4.6: Helper function to validate and cap instance count
// Phase 4.6: Enhanced to specifically check cluster mode for CPU count warnings
function validateInstances(requestedInstances, maxInstances, processName, execMode = 'fork') {
  let instances;
  
  if (requestedInstances === 'max') {
    instances = cpuCount;
  } else {
    instances = parseInt(requestedInstances, 10) || 1;
  }
  
  // Cap at maximum allowed
  if (instances > maxInstances) {
    console.warn(`⚠️  [PM2 CONFIG] ${processName}: Requested ${instances} instances exceeds maximum (${maxInstances}). Capping at ${maxInstances}.`);
    instances = maxInstances;
  }
  
  // Phase 4.6: Enhanced warning for cluster mode - instances > CPU count is more critical in cluster mode
  if (instances > cpuCount) {
    if (execMode === 'cluster') {
      console.warn(`⚠️  [PM2 CONFIG] ${processName}: Configured ${instances} instances exceeds CPU count (${cpuCount}) in CLUSTER mode. This will cause significant context switching overhead and performance degradation. Strongly recommend reducing to ${cpuCount} or fewer instances.`);
    } else {
      // Phase 3.4: Warn for fork mode (less critical, but still worth noting)
      console.warn(`⚠️  [PM2 CONFIG] ${processName}: Configured ${instances} instances exceeds CPU count (${cpuCount}). This may cause context switching overhead. Consider reducing to ${cpuCount} or fewer for CPU-bound workloads.`);
    }
  }
  
  return instances;
}

// Phase 3.4 & 4.6: Calculate validated instance counts
// Phase 6.3: Default to 3 instances for horizontal scaling (Option 2)
// Phase 4.6: Pass exec_mode to validateInstances for cluster mode warnings
const workerInstancesEnv = process.env.WORKER_INSTANCES;
const workerExecMode = process.env.EXEC_MODE || 'fork'; // Workers use fork mode
// Phase 6.3: Default to 1 instance (changed from 3 for single instance operation)
// For 2 vCPU server: 2 instances × 10 concurrency = 20 total concurrent jobs
// For 3 vCPU server: 3 instances × 10 concurrency = 30 total concurrent jobs
// Alternative: Use 'max' to automatically use all CPUs
const workerInstancesDefault = process.env.WORKER_INSTANCES_DEFAULT || '1'; // Default: 1 instance (can be overridden via WORKER_INSTANCES env var)
const workerInstances = workerInstancesEnv 
  ? validateInstances(workerInstancesEnv, MAX_WORKER_INSTANCES, 'midas-workers', workerExecMode)
  : validateInstances(workerInstancesDefault, MAX_WORKER_INSTANCES, 'midas-workers', workerExecMode);

const appInstancesEnv = process.env.INSTANCES;
const appExecMode = process.env.EXEC_MODE || 'fork'; // App can use cluster mode
const appInstances = appInstancesEnv
  ? validateInstances(appInstancesEnv, MAX_APP_INSTANCES, 'midas-app', appExecMode)
  : 1; // Default: 1 instance

// Phase 3.4 & 4.6: Log instance configuration
// Phase 4.6: Enhanced logging with exec mode information
console.log(`📊 [PM2 CONFIG] Instance Configuration:`);
console.log(`   CPU Count: ${cpuCount}`);
console.log(`   midas-app: ${appInstances} instance(s) (max: ${MAX_APP_INSTANCES}, mode: ${appExecMode})`);
console.log(`   midas-workers: ${workerInstances} instance(s) (max: ${MAX_WORKER_INSTANCES}, mode: ${workerExecMode})`);
if (workerInstances > cpuCount || appInstances > cpuCount) {
  console.log(`   ⚠️  Warning: Some instances exceed CPU count - monitor performance`);
  if (appExecMode === 'cluster' && appInstances > cpuCount) {
    console.log(`   ⚠️  CRITICAL: midas-app in cluster mode with ${appInstances} instances > ${cpuCount} CPUs - performance will be degraded`);
  }
}

module.exports = {
  apps: [
    {
      name: 'midas-app',
      script: './app.js',
      // Phase 3.4: Use validated instance count with safeguards
      // Recommended: 1 instance for development, CPU count for production cluster mode
      // Maximum: 8 instances (configurable via MAX_APP_INSTANCES env var)
      instances: appInstances,
      exec_mode: process.env.EXEC_MODE || 'fork', // Default fork; production can override to 'cluster'
      watch: false, // Disable watching in production
      max_memory_restart: '2500M', // Restart if memory exceeds 2.5GB
      
      // Environment variables
      env: {
        NODE_ENV: 'production',
        PORT: 3000,
        HOST: '0.0.0.0',
        INSTANCES: 'max',
        EXEC_MODE: 'cluster',
        TZ: 'America/New_York' // Phase 2: TZ Environment Variable Fix | Phase 4: EST timezone standardization
      },
      env_development: {
        NODE_ENV: 'development',
        PORT: 3000,
        HOST: '0.0.0.0',
        INSTANCES: '1',
        EXEC_MODE: 'fork',
        ENABLE_ALL_FLOW_FEATURES: 'true',
        TZ: 'America/New_York' // Phase 2: TZ Environment Variable Fix | Phase 4: EST timezone standardization
      },
      
      // Graceful shutdown settings
      kill_timeout: 5000, // 5 second timeout for graceful shutdown
      wait_ready: true, // Wait for application to be ready
      listen_timeout: 10000, // 10 second timeout for listen
      
      // Auto restart settings
      autorestart: true,
      max_restarts: 10, // Maximum 10 restarts
      min_uptime: '10s', // Consider stable after 10 seconds
      restart_delay: 4000, // 4 second delay between restarts
      
      // Logging
      error_file: './logs/pm2-error.log',
      out_file: './logs/pm2-out.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      merge_logs: true,
      
      // Monitoring
      pmx: true, // Enable PM2 monitoring
      
      // Advanced performance settings
      increment_var: 'INSTANCE_ID', // Instance identifier
      
      // Node.js optimizations
      node_args: [
        '--max-old-space-size=2048', // 2GB heap for old space (increased from 512MB to prevent OOM)
        '--expose-gc', // Enable garbage collection exposure
        '--optimize-for-size' // Optimize for memory usage
      ],
      
      // Graceful reload settings
      shutdown_with_message: true,
      
      // Health check (Phase 5 addition)
      health_check_grace_period: 3000, // 3 second grace period for health checks
      
      // Advanced clustering
      exec_interpreter: 'node', // Use Node.js
      
      // Instance management
      instance_var: 'INSTANCE_ID'
    },
    
    // Phase 1 Step 4: Worker process for BullMQ job processing
    // Phase 3 Area 2: Multi-node worker configuration for horizontal scaling
    // Updated: Individual named worker instances for better monitoring and control
    // 
    // **Why Named Instances?**
    // 1. Better Monitoring: Each instance can be monitored separately in PM2
    // 2. Individual Control: Can restart/stop specific instances independently
    // 3. Distinct Logging: Each instance has its own log files
    // 4. Easier Debugging: Can identify which instance is having issues
    //
    // **Scaling Benefits:**
    // - 3 instances × 10 concurrency = 30 total concurrent jobs
    // - Better CPU utilization across multiple cores
    // - Fault tolerance: If one crashes, others continue
    // - Memory safety: Each instance has 500MB limit
    
    // Phase 4.3: Horizontal Scaling - Worker Instance 1
    // RECOMMENDATION: 1-2 instances per 16-32GB machine
    // Start with 3-4 PM2 instances. Scale out only after vertical tuning.
    // With 3 instances × 15 concurrency = 45 concurrent jobs → throughput 300-400 jobs/hour
    {
      name: 'midas-workers-1',
      script: './jobs/start-workers.js',
      instances: 1,
      exec_mode: 'fork',
      
      // Auto-restart settings
      autorestart: true,
      max_restarts: 10,
      min_uptime: '10s',
      restart_delay: 5000,
      
      // Memory management
      max_memory_restart: process.env.WORKER_MAX_MEMORY_RESTART || '4000M',
      
      // Periodic refresh to prevent memory leaks
      cron_restart: '0 2 * * *', // Daily restart at 2 AM EST
      
      // Graceful shutdown
      kill_timeout: 10000,
      wait_ready: true,
      listen_timeout: 10000,
      
      // Logging - individual log files per instance
      error_file: './logs/workers-1-error.log',
      out_file: './logs/workers-1-out.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      merge_logs: false, // Keep separate logs per instance
      
      // Environment variables
      env: {
        NODE_ENV: 'production',
        WORKER_INSTANCE_ID: '1',
        // PHASE 0.4: OOM kill threshold (7.5GB before hitting 8GB limit)
        OOM_KILL_THRESHOLD_MB: process.env.OOM_KILL_THRESHOLD_MB || '7680',
        DATA_INGESTION_CONCURRENCY: process.env.DATA_INGESTION_CONCURRENCY || '5', // Reduced from 10 to limit child processes
        FLOW_SCHEDULER_CONCURRENCY: process.env.FLOW_SCHEDULER_CONCURRENCY || '8', // Reduced from 15 to limit CPU usage
        CALCULATION_CONCURRENCY: process.env.CALCULATION_CONCURRENCY || '2', // Throttled to reduce CPU
        EMAIL_CONCURRENCY: process.env.EMAIL_CONCURRENCY || '2',
        HEALTH_CHECK_CONCURRENCY: process.env.HEALTH_CHECK_CONCURRENCY || '1',
        DATA_VALIDATION_CONCURRENCY: process.env.DATA_VALIDATION_CONCURRENCY || '1',
        TRADE_CONCURRENCY: process.env.TRADE_CONCURRENCY || '2',
        TRADE_SIGNAL_CONCURRENCY: process.env.TRADE_SIGNAL_CONCURRENCY || '2',
        // Phase 1.3 & 1.4: Research job concurrency and sandboxing
        // Phase 1.3: Default concurrency increased to 6 (start conservative, scale up to 8)
        // Phase 1.4: USE_SANDBOX_RESEARCH not set in production - defaults to true (sandboxed)
        RESEARCH_CONCURRENCY: process.env.RESEARCH_CONCURRENCY || '6', // Phase 1.3: Increased from 1 to 6 (start conservative)
        DB_POOL_MAX: process.env.DB_POOL_MAX || '150',
        TZ: 'America/New_York'
      },
      env_development: {
        NODE_ENV: 'development',
        WORKER_INSTANCE_ID: '1',
        // PHASE 0.4: OOM kill threshold (7.5GB before hitting 8GB limit)
        OOM_KILL_THRESHOLD_MB: process.env.OOM_KILL_THRESHOLD_MB || '7680',
        SKIP_CACHE_WARM: process.env.SKIP_CACHE_WARM || '1',
        // Phase 1.4: Explicitly set to false in development (prevents high-concurrency sandboxed mode on laptops)
        // Can be overridden via .env file if needed
        USE_SANDBOX_RESEARCH: process.env.USE_SANDBOX_RESEARCH || 'false',
        ENABLE_ALL_FLOW_FEATURES: 'true',
        DATA_INGESTION_CONCURRENCY: process.env.DATA_INGESTION_CONCURRENCY || '5', // Reduced from 10 to limit child processes
        FLOW_SCHEDULER_CONCURRENCY: process.env.FLOW_SCHEDULER_CONCURRENCY || '8', // Reduced from 15 to limit CPU usage
        CALCULATION_CONCURRENCY: process.env.CALCULATION_CONCURRENCY || '2', // Throttled to reduce CPU
        EMAIL_CONCURRENCY: process.env.EMAIL_CONCURRENCY || '2',
        HEALTH_CHECK_CONCURRENCY: process.env.HEALTH_CHECK_CONCURRENCY || '1',
        DATA_VALIDATION_CONCURRENCY: process.env.DATA_VALIDATION_CONCURRENCY || '1',
        TRADE_CONCURRENCY: process.env.TRADE_CONCURRENCY || '2',
        TRADE_SIGNAL_CONCURRENCY: process.env.TRADE_SIGNAL_CONCURRENCY || '2',
        // Phase 1.3 & 1.4: Research job concurrency and sandboxing
        // Phase 1.3: Default concurrency increased to 6, but guard will force to 4 if sandboxing disabled
        // Phase 1.4: Explicitly set USE_SANDBOX_RESEARCH=false in development
        RESEARCH_CONCURRENCY: process.env.RESEARCH_CONCURRENCY || '6', // Phase 1.3: Increased from 1 to 6 (guard will force to 4 if sandboxing disabled)
        DB_POOL_MAX: process.env.DB_POOL_MAX || '150',
        TZ: 'America/New_York'
      },
      
      // PHASE 0.4: Increased heap size for research jobs (8GB) with optimization flags
      node_args: [
        '--max-old-space-size=8192', // 8GB heap for research jobs (increased from 512MB)
        '--optimize-for-size', // Optimize for memory usage
        '--expose-gc',
        '--enable-source-maps'
      ],
      
      source_map_support: true,
      health_check_grace_period: 5000,
      pmx: true,
      vizion: true
    },
    
    // Phase 4.3: Horizontal Scaling - Worker Instance 2
    {
      name: 'midas-workers-2',
      script: './jobs/start-workers.js',
      instances: 1,
      exec_mode: 'fork',
      
      autorestart: true,
      max_restarts: 10,
      min_uptime: '10s',
      restart_delay: 5000,
      
      max_memory_restart: process.env.WORKER_MAX_MEMORY_RESTART || '4000M',
      cron_restart: '0 2 * * *',
      
      kill_timeout: 10000,
      wait_ready: true,
      listen_timeout: 10000,
      
      error_file: './logs/workers-2-error.log',
      out_file: './logs/workers-2-out.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      merge_logs: false,
      
      env: {
        NODE_ENV: 'production',
        WORKER_INSTANCE_ID: '2',
        DATA_INGESTION_CONCURRENCY: process.env.DATA_INGESTION_CONCURRENCY || '5', // Reduced from 10 to limit child processes
        FLOW_SCHEDULER_CONCURRENCY: process.env.FLOW_SCHEDULER_CONCURRENCY || '8', // Reduced from 15 to limit CPU usage
        CALCULATION_CONCURRENCY: process.env.CALCULATION_CONCURRENCY || '2', // Throttled to reduce CPU
        EMAIL_CONCURRENCY: process.env.EMAIL_CONCURRENCY || '2',
        HEALTH_CHECK_CONCURRENCY: process.env.HEALTH_CHECK_CONCURRENCY || '1',
        DATA_VALIDATION_CONCURRENCY: process.env.DATA_VALIDATION_CONCURRENCY || '1',
        TRADE_CONCURRENCY: process.env.TRADE_CONCURRENCY || '2',
        TRADE_SIGNAL_CONCURRENCY: process.env.TRADE_SIGNAL_CONCURRENCY || '2',
        // Phase 1.3 & 1.4: Research job concurrency and sandboxing
        // Phase 1.3: Default concurrency increased to 6 (start conservative, scale up to 8)
        // Phase 1.4: USE_SANDBOX_RESEARCH not set in production - defaults to true (sandboxed)
        RESEARCH_CONCURRENCY: process.env.RESEARCH_CONCURRENCY || '6', // Phase 1.3: Increased from 1 to 6 (start conservative)
        DB_POOL_MAX: process.env.DB_POOL_MAX || '150',
        TZ: 'America/New_York'
      },
      env_development: {
        NODE_ENV: 'development',
        WORKER_INSTANCE_ID: '2',
        SKIP_CACHE_WARM: process.env.SKIP_CACHE_WARM || '1',
        // Phase 1.4: Explicitly set to false in development (prevents high-concurrency sandboxed mode on laptops)
        // Can be overridden via .env file if needed
        USE_SANDBOX_RESEARCH: process.env.USE_SANDBOX_RESEARCH || 'false',
        ENABLE_ALL_FLOW_FEATURES: 'true',
        DATA_INGESTION_CONCURRENCY: process.env.DATA_INGESTION_CONCURRENCY || '5', // Reduced from 10 to limit child processes
        FLOW_SCHEDULER_CONCURRENCY: process.env.FLOW_SCHEDULER_CONCURRENCY || '8', // Reduced from 15 to limit CPU usage
        CALCULATION_CONCURRENCY: process.env.CALCULATION_CONCURRENCY || '2', // Throttled to reduce CPU
        EMAIL_CONCURRENCY: process.env.EMAIL_CONCURRENCY || '2',
        HEALTH_CHECK_CONCURRENCY: process.env.HEALTH_CHECK_CONCURRENCY || '1',
        DATA_VALIDATION_CONCURRENCY: process.env.DATA_VALIDATION_CONCURRENCY || '1',
        TRADE_CONCURRENCY: process.env.TRADE_CONCURRENCY || '2',
        TRADE_SIGNAL_CONCURRENCY: process.env.TRADE_SIGNAL_CONCURRENCY || '2',
        // Phase 1.3 & 1.4: Research job concurrency and sandboxing
        // Phase 1.3: Default concurrency increased to 6, but guard will force to 4 if sandboxing disabled
        // Phase 1.4: Explicitly set USE_SANDBOX_RESEARCH=false in development
        RESEARCH_CONCURRENCY: process.env.RESEARCH_CONCURRENCY || '6', // Phase 1.3: Increased from 1 to 6 (guard will force to 4 if sandboxing disabled)
        DB_POOL_MAX: process.env.DB_POOL_MAX || '150',
        TZ: 'America/New_York'
      },
      
      // PHASE 0.4: Increased heap size for research jobs (8GB) with optimization flags
      node_args: [
        '--max-old-space-size=8192', // 8GB heap for research jobs (increased from 512MB)
        '--optimize-for-size', // Optimize for memory usage
        '--expose-gc',
        '--enable-source-maps'
      ],
      
      source_map_support: true,
      health_check_grace_period: 5000,
      pmx: true,
      vizion: true
    },
    
    // Phase 4.3: Horizontal Scaling - Worker Instance 3
    {
      name: 'midas-workers-3',
      script: './jobs/start-workers.js',
      instances: 1,
      exec_mode: 'fork',
      
      autorestart: true,
      max_restarts: 10,
      min_uptime: '10s',
      restart_delay: 5000,
      
      max_memory_restart: process.env.WORKER_MAX_MEMORY_RESTART || '4000M',
      cron_restart: '0 2 * * *',
      
      kill_timeout: 10000,
      wait_ready: true,
      listen_timeout: 10000,
      
      error_file: './logs/workers-3-error.log',
      out_file: './logs/workers-3-out.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      merge_logs: false,
      
      env: {
        NODE_ENV: 'production',
        WORKER_INSTANCE_ID: '3',
        DATA_INGESTION_CONCURRENCY: process.env.DATA_INGESTION_CONCURRENCY || '5', // Reduced from 10 to limit child processes
        FLOW_SCHEDULER_CONCURRENCY: process.env.FLOW_SCHEDULER_CONCURRENCY || '8', // Reduced from 15 to limit CPU usage
        CALCULATION_CONCURRENCY: process.env.CALCULATION_CONCURRENCY || '5',
        EMAIL_CONCURRENCY: process.env.EMAIL_CONCURRENCY || '2',
        HEALTH_CHECK_CONCURRENCY: process.env.HEALTH_CHECK_CONCURRENCY || '1',
        DATA_VALIDATION_CONCURRENCY: process.env.DATA_VALIDATION_CONCURRENCY || '1',
        TRADE_CONCURRENCY: process.env.TRADE_CONCURRENCY || '2',
        TRADE_SIGNAL_CONCURRENCY: process.env.TRADE_SIGNAL_CONCURRENCY || '2',
        // Phase 1.3 & 1.4: Research job concurrency and sandboxing
        // Phase 1.3: Default concurrency increased to 6 (start conservative, scale up to 8)
        // Phase 1.4: USE_SANDBOX_RESEARCH not set in production - defaults to true (sandboxed)
        RESEARCH_CONCURRENCY: process.env.RESEARCH_CONCURRENCY || '6', // Phase 1.3: Increased from 1 to 6 (start conservative)
        DB_POOL_MAX: process.env.DB_POOL_MAX || '150',
        TZ: 'America/New_York'
      },
      env_development: {
        NODE_ENV: 'development',
        WORKER_INSTANCE_ID: '3',
        SKIP_CACHE_WARM: process.env.SKIP_CACHE_WARM || '1',
        // Phase 1.4: Explicitly set to false in development (prevents high-concurrency sandboxed mode on laptops)
        // Can be overridden via .env file if needed
        USE_SANDBOX_RESEARCH: process.env.USE_SANDBOX_RESEARCH || 'false',
        ENABLE_ALL_FLOW_FEATURES: 'true',
        DATA_INGESTION_CONCURRENCY: process.env.DATA_INGESTION_CONCURRENCY || '5', // Reduced from 10 to limit child processes
        FLOW_SCHEDULER_CONCURRENCY: process.env.FLOW_SCHEDULER_CONCURRENCY || '8', // Reduced from 15 to limit CPU usage
        CALCULATION_CONCURRENCY: process.env.CALCULATION_CONCURRENCY || '5',
        EMAIL_CONCURRENCY: process.env.EMAIL_CONCURRENCY || '2',
        HEALTH_CHECK_CONCURRENCY: process.env.HEALTH_CHECK_CONCURRENCY || '1',
        DATA_VALIDATION_CONCURRENCY: process.env.DATA_VALIDATION_CONCURRENCY || '1',
        TRADE_CONCURRENCY: process.env.TRADE_CONCURRENCY || '2',
        TRADE_SIGNAL_CONCURRENCY: process.env.TRADE_SIGNAL_CONCURRENCY || '2',
        // Phase 1.3 & 1.4: Research job concurrency and sandboxing
        // Phase 1.3: Default concurrency increased to 6, but guard will force to 4 if sandboxing disabled
        // Phase 1.4: Explicitly set USE_SANDBOX_RESEARCH=false in development
        RESEARCH_CONCURRENCY: process.env.RESEARCH_CONCURRENCY || '6', // Phase 1.3: Increased from 1 to 6 (guard will force to 4 if sandboxing disabled)
        DB_POOL_MAX: process.env.DB_POOL_MAX || '150',
        TZ: 'America/New_York'
      },
      
      // PHASE 0.4: Increased heap size for research jobs (8GB) with optimization flags
      node_args: [
        '--max-old-space-size=8192', // 8GB heap for research jobs (increased from 512MB)
        '--optimize-for-size', // Optimize for memory usage
        '--expose-gc',
        '--enable-source-maps'
      ],
      
      source_map_support: true,
      health_check_grace_period: 5000,
      pmx: true,
      vizion: true
    },
    
    // Phase 2.7: DEPRECATED - QueueEvents monitor process
    // Functionality has been consolidated into midas-heartbeat service (Phase 1.7)
    // All QueueEvents monitoring is now handled by services/heartbeat/healthChecks/queueEventsHealth.js
    // {
    //   name: 'midas-queue-monitor',
    //   script: './jobs/queue-monitor.js',
    //   instances: 1,
    //   exec_mode: 'fork',
    //   watch: false,
    //   autorestart: true,
    //   max_restarts: 5,
    //   min_uptime: '10s',
    //   restart_delay: 5000,
    //   max_memory_restart: '200M',
    //   kill_timeout: 5000,
    //   error_file: './logs/queue-monitor-error.log',
    //   out_file: './logs/queue-monitor-out.log',
    //   log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
    //   merge_logs: true,
    //   env: {
    //     NODE_ENV: 'production',
    //     QUEUE_MONITOR_SNAPSHOT_MS: process.env.QUEUE_MONITOR_SNAPSHOT_MS || 60000,
    //     TZ: 'America/New_York' // Phase 4: EST timezone standardization
    //   },
    //   env_development: {
    //     NODE_ENV: 'development',
    //     QUEUE_MONITOR_SNAPSHOT_MS: process.env.QUEUE_MONITOR_SNAPSHOT_MS || 30000,
    //     ENABLE_ALL_FLOW_FEATURES: 'true',
    //     TZ: 'America/New_York' // Phase 4: EST timezone standardization
    //   },
    //   node_args: [
    //     '--max-old-space-size=256'
    //   ],
    //   source_map_support: true,
    //   pmx: true
    // },
    
    // Phase 2.7: DEPRECATED - Email failure monitor process
    // Functionality has been consolidated into midas-heartbeat service (Phase 1.8)
    // Email failure monitoring is now handled by services/heartbeat/healthChecks/queueEventsHealth.js
    // as a generic threshold alerter that can be configured per queue
    // {
    //   name: 'midas-email-monitor',
    //   script: './jobs/email-monitor.js',
    //   instances: 1,
    //   exec_mode: 'fork',
    //   watch: false,
    //   autorestart: true,
    //   max_restarts: 5,
    //   min_uptime: '10s',
    //   restart_delay: 5000,
    //   max_memory_restart: '150M',
    //   error_file: './logs/email-monitor-error.log',
    //   out_file: './logs/email-monitor-out.log',
    //   log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
    //   merge_logs: true,
    //   env: {
    //     NODE_ENV: 'production',
    //     EMAIL_MONITOR_INTERVAL_MS: process.env.EMAIL_MONITOR_INTERVAL_MS || 60000,
    //     EMAIL_MONITOR_THRESHOLD: process.env.EMAIL_MONITOR_THRESHOLD || 5,
    //     TZ: 'America/New_York' // Phase 4: EST timezone standardization
    //   },
    //   env_development: {
    //     NODE_ENV: 'development',
    //     EMAIL_MONITOR_INTERVAL_MS: process.env.EMAIL_MONITOR_INTERVAL_MS || 60000,
    //     EMAIL_MONITOR_THRESHOLD: process.env.EMAIL_MONITOR_THRESHOLD || 5,
    //     ENABLE_ALL_FLOW_FEATURES: 'true',
    //     TZ: 'America/New_York' // Phase 4: EST timezone standardization
    //   },
    //   node_args: [
    //     '--max-old-space-size=128'
    //   ],
    //   source_map_support: true,
    //   pmx: true
    // },
    
    // Phase 1.11: Heartbeat service - Consolidated configuration
    // NOTE: This configuration matches services/heartbeat/ecosystem.config.js
    // Use this file when starting all services together: pm2 start scripts/pm2/ecosystem.config.js
    // Use services/heartbeat/ecosystem.config.js when starting heartbeat alone: pm2 start services/heartbeat/ecosystem.config.js
    {
      name: 'midas-heartbeat',
      script: './services/heartbeat/index.js', // ✅ Correct entry point (Phase 1.11)
      instances: 1,                    // CRITICAL: Only 1 instance allowed
      exec_mode: 'fork',              // CRITICAL: Use fork mode, not cluster
      watch: false,                   // Disable file watching to prevent restarts
      max_memory_restart: '200M',
      restart_delay: 5000,
      max_restarts: 5,                // Reduced from 10 to prevent restart loops
      min_uptime: '10s',
      wait_ready: true,               // Wait for ready signal before considering started
      listen_timeout: 10000,          // Increased timeout for startup
      
      // Graceful shutdown
      kill_timeout: 5000,
      shutdown_with_message: true,
      
      // Health monitoring
      health_check_grace_period: 30000,
      health_check_fatal_exceptions: true,
      
      // Logging
      log_file: './logs/heartbeat.log',
      out_file: './logs/heartbeat-out.log',
      error_file: './logs/heartbeat-error.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      
      // Environment variables
      // NOTE: INTERNAL_API_KEY must be set in system environment variables or .env file
      // Never hardcode API keys in configuration files
      env: {
        NODE_ENV: 'development',
        
        // Phase 1.9: Heartbeat service configuration
        HEARTBEAT_INTERVAL: 60000,        // 1 minute - overall system checks
        HEARTBEAT_MAX_FAILURES: 3,        // Max failures before recovery
        HEARTBEAT_RECOVERY_DELAY: 10000,   // 10 second delay before recovery
        HEARTBEAT_PORT: 4000,             // API port
        MAIN_APP_PORT: 3000,              // Main MIDAS app port
        
        // Phase 1.9: Worker monitoring configuration
        WORKER_PM2_PROCESS: 'midas-workers',
        // Phase 2.5: WORKER_HEALTH_PORT removed - workers no longer run HTTP server
        
        // Phase 1.9: Worker recovery configuration
        HEARTBEAT_RECOVERY_SOFT_RESTART_ATTEMPTS: 2,
        HEARTBEAT_RECOVERY_BACKOFF_BASE: 10000,      // 10 seconds base delay
        HEARTBEAT_RECOVERY_BACKOFF_MAX: 300000,      // 5 minutes max delay
        HEARTBEAT_RECOVERY_MAX_ATTEMPTS: 3,          // Max attempts per hour
        HEARTBEAT_RECOVERY_TIMEOUT: 60000,           // 60 seconds verification timeout
        
        // Phase 1.9: QueueEvents monitoring configuration (Phase 1.7)
        QUEUE_EVENTS_ENABLED: true,
        QUEUE_EVENTS_SNAPSHOT_INTERVAL_MS: 60000,    // 60 seconds - queue depth snapshots
        QUEUE_EVENTS_THRESHOLD_INTERVAL_MS: 60000,   // 1 minute - failure bucket interval
        QUEUE_EVENTS_THRESHOLD_PROCESS_INTERVAL_MS: 30000, // 30 seconds - bucket processing
        
        // Phase 1.9: Threshold alerting configuration (Phase 1.8)
        EMAIL_QUEUE_FAILURE_THRESHOLD: 3,            // 3 failures/minute for email-queue
        DEFAULT_QUEUE_FAILURE_THRESHOLD: 10,         // 10 failures/minute for other queues
        
        // Phase 1.9: API rate limiting
        HEARTBEAT_API_RATE_LIMIT: 120,               // 120 requests/minute
        
        // INTERNAL_API_KEY: Must be set via environment variable
        LOG_LEVEL: 'info',
        PM2_SINGLE_INSTANCE: true,        // Flag to indicate single instance requirement
        TZ: 'America/New_York'            // Phase 4: EST timezone standardization
      },
      
      env_production: {
        NODE_ENV: 'production',
        
        // Phase 1.9: Heartbeat service configuration
        HEARTBEAT_INTERVAL: 60000,        // 1 minute - overall system checks
        HEARTBEAT_MAX_FAILURES: 3,        // Max failures before recovery
        HEARTBEAT_RECOVERY_DELAY: 10000,   // 10 second delay before recovery
        HEARTBEAT_PORT: 4000,             // API port
        MAIN_APP_PORT: 3000,              // Main MIDAS app port
        
        // Phase 1.9: Worker monitoring configuration
        WORKER_PM2_PROCESS: 'midas-workers',
        // Phase 2.5: WORKER_HEALTH_PORT removed - workers no longer run HTTP server
        
        // Phase 1.9: Worker recovery configuration
        HEARTBEAT_RECOVERY_SOFT_RESTART_ATTEMPTS: 2,
        HEARTBEAT_RECOVERY_BACKOFF_BASE: 10000,      // 10 seconds base delay
        HEARTBEAT_RECOVERY_BACKOFF_MAX: 300000,      // 5 minutes max delay
        HEARTBEAT_RECOVERY_MAX_ATTEMPTS: 3,          // Max attempts per hour
        HEARTBEAT_RECOVERY_TIMEOUT: 60000,           // 60 seconds verification timeout
        
        // Phase 1.9: QueueEvents monitoring configuration (Phase 1.7)
        QUEUE_EVENTS_ENABLED: true,
        QUEUE_EVENTS_SNAPSHOT_INTERVAL_MS: 60000,    // 60 seconds - queue depth snapshots
        QUEUE_EVENTS_THRESHOLD_INTERVAL_MS: 60000,   // 1 minute - failure bucket interval
        QUEUE_EVENTS_THRESHOLD_PROCESS_INTERVAL_MS: 30000, // 30 seconds - bucket processing
        
        // Phase 1.9: Threshold alerting configuration (Phase 1.8)
        EMAIL_QUEUE_FAILURE_THRESHOLD: 3,            // 3 failures/minute for email-queue
        DEFAULT_QUEUE_FAILURE_THRESHOLD: 10,         // 10 failures/minute for other queues
        
        // Phase 1.9: API rate limiting
        HEARTBEAT_API_RATE_LIMIT: 120,               // 120 requests/minute
        
        // INTERNAL_API_KEY: Must be set via environment variable (REQUIRED in production)
        LOG_LEVEL: 'error',
        PM2_SINGLE_INSTANCE: true,        // Flag to indicate single instance requirement
        TZ: 'America/New_York'            // Phase 4: EST timezone standardization
      },
      
      // Node.js optimizations for heartbeat
      node_args: [
        '--max-old-space-size=200' // 200MB heap for heartbeat (increased from 128MB)
      ]
    },
    
    // Phase 0: Paper Trading Instance (port 3001)
    {
      name: 'midas-paper',
      script: './app.js',
      instances: 1,
      exec_mode: 'fork',
      watch: false, // Disable watching in production
      max_memory_restart: '2500M', // Increased to 2.5GB to prevent OOM
      
      // Environment variables - load from .env (consolidated)
      env_file: '.env',
      env: {
        NODE_ENV: 'development',
        PORT: 3001,
        HOST: '0.0.0.0',
        TRADING_MODE: 'paper',
        TZ: 'America/New_York'
      },
      
      // Graceful shutdown settings
      kill_timeout: 5000,
      wait_ready: true,
      listen_timeout: 10000,
      
      // Auto restart settings
      autorestart: true,
      max_restarts: 10,
      min_uptime: '10s',
      restart_delay: 4000,
      
      // Logging
      error_file: './logs/paper-err.log',
      out_file: './logs/paper-out.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      merge_logs: true,
      
      // Monitoring
      pmx: true,
      
      // Node.js optimizations
      node_args: [
        '--max-old-space-size=2048', // 2GB heap for old space (increased from 1GB to prevent OOM)
        '--expose-gc',
        '--optimize-for-size'
      ]
    },
    
    // Phase 6: Trade Hub Watchdog Process
    {
      name: 'midas-trade-watchdog',
      script: './ibkr/watchdog.js',
      instances: 1,
      exec_mode: 'fork',
      env_file: '.env',
      env: {
        NODE_ENV: process.env.NODE_ENV || 'development',
        TRADING_MODE: process.env.TRADING_MODE || 'none',
        TZ: 'America/New_York'
      },
      error_file: './logs/watchdog-err.log',
      out_file: './logs/watchdog-out.log',
      autorestart: true,
      max_restarts: 5,
      min_uptime: '10s',
      watch: false,
      max_memory_restart: '200M'
    },
    {
      name: 'midas-live',
      script: './app.js',
      instances: 1,
      exec_mode: 'fork',
      watch: false, // Never watch in production for live trading
      max_memory_restart: '500M', // Lower memory limit for live instance
      
      // Environment variables - load from .env (consolidated)
      env_file: '.env',
      env: {
        NODE_ENV: 'production',
        PORT: 3002,
        HOST: '0.0.0.0',
        TRADING_MODE: 'live',
        TZ: 'America/New_York'
      },
      
      // Graceful shutdown settings
      kill_timeout: 5000,
      wait_ready: true,
      listen_timeout: 10000,
      
      // Auto restart settings - more conservative for live trading
      autorestart: true,
      max_restarts: 3, // Lower restart limit for live trading
      min_uptime: '30s', // Longer uptime requirement before considering stable
      restart_delay: 10000, // Longer delay between restarts
      
      // Logging
      error_file: './logs/live-err.log',
      out_file: './logs/live-out.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      merge_logs: true,
      
      // Monitoring
      pmx: true,
      
      // Node.js optimizations
      node_args: [
        '--max-old-space-size=512',
        '--expose-gc',
        '--optimize-for-size'
      ]
    }
  ],
  
  // Deployment configuration (optional, for future use)
  deploy: {
    production: {
      user: 'node',
      host: ['midasapp.xyz'],
      ref: 'origin/main',
      repo: 'git@github.com:repo/midas.git',
      path: '/var/www/production',
      'post-deploy': 'npm install && pm2 reload ecosystem.config.js --env production'
    },
    development: {
      user: 'node',
      host: ['localhost'],
      ref: 'origin/main',
      repo: 'git@github.com:repo/midas.git',
      path: '/var/www/development',
      'post-deploy': 'npm install && pm2 reload ecosystem.config.js --env development'
    }
  }
};
