/**
 * PM2 Configuration for MIDAS Heartbeat Service
 * 
 * Runs as a separate process to monitor and recover the main MIDAS application
 * Configured for both development and production environments
 * 
 * Phase 1.11: Consolidated configuration
 * 
 * Usage:
 *   - Standalone: pm2 start services/heartbeat/ecosystem.config.js
 *   - With all services: pm2 start scripts/pm2/ecosystem.config.js
 * 
 * NOTE: This configuration is also included in scripts/pm2/ecosystem.config.js
 * Both files should be kept in sync. This file is useful for:
 *   - Starting heartbeat service independently
 *   - Testing heartbeat configuration
 *   - Development/debugging heartbeat service
 */

module.exports = {
  apps: [{
    name: 'midas-heartbeat',
    script: './services/heartbeat/index.js',
    instances: 1,                    // CRITICAL: Only 1 instance allowed
    exec_mode: 'fork',              // CRITICAL: Use fork mode, not cluster
    watch: false,                   // Disable file watching to prevent restarts
    max_memory_restart: '200M',
    restart_delay: 5000,
    max_restarts: 5,                // Reduced from 10 to prevent restart loops
    min_uptime: '10s',
    wait_ready: true,               // Wait for ready signal before considering started
    listen_timeout: 10000,          // Increased timeout for startup
    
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
      WORKER_HEALTH_PORT: 3001,
      // Note: Worker check interval is handled by HEARTBEAT_INTERVAL
      // Individual health checks run at their own intervals
      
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
      WORKER_HEALTH_PORT: 3001,
      // Note: Worker check interval is handled by HEARTBEAT_INTERVAL
      // Individual health checks run at their own intervals
      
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
    
    // Logging configuration
    log_file: './logs/heartbeat.log',
    out_file: './logs/heartbeat-out.log',
    error_file: './logs/heartbeat-error.log',
    log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
    
    // Process management
    kill_timeout: 5000,
    shutdown_with_message: true,
    
    // Health monitoring
    health_check_grace_period: 30000,
    health_check_fatal_exceptions: true
  }]
};
