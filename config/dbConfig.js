const { Pool } = require('pg');
const dotenv = require('dotenv');
const os = require('os');
const path = require('path');

// Load environment variables - use explicit path to ensure .env is loaded from project root
// This ensures the .env file is found regardless of current working directory
const dotenvPath = path.join(__dirname, '..', '.env');
const dotenvResult = dotenv.config({ path: dotenvPath });

// Debug: Log if .env file was loaded (only in development or if there's an error)
if (dotenvResult.error && process.env.NODE_ENV !== 'production') {
  console.warn('⚠️  Warning: Could not load .env file:', dotenvResult.error.message);
}

// Function to determine environment based on hostname or another factor
const getEnvironment = () => {
  const hostname = os.hostname();

  if (hostname.includes('ip-') || process.env.HOSTNAME === 'production') {
    return 'production';
  } else if (hostname.includes('localhost') || process.env.HOSTNAME === 'development') {
    return 'development';
  } else {
    return process.env.NODE_ENV || 'production'; // Fallback to NODE_ENV or production
  }
};

const environment = getEnvironment();

const config = {
  production: {
    user: process.env.DB_USER_AWS,
    host: process.env.DB_HOST_AWS,
    database: process.env.DB_NAME_AWS,
    password: process.env.DB_PASSWORD_AWS,  // Ensure password is set
    port: parseInt(process.env.DB_PORT_AWS, 10), // Port as integer
    ssl: false // Set to false if SSL is not being used
  },
  development: {
    user: process.env.DB_USER_LOCAL,
    host: process.env.DB_HOST_LOCAL,
    database: process.env.DB_NAME_LOCAL,
    password: process.env.DB_PASSWORD_LOCAL,  // Ensure password is set
    port: parseInt(process.env.DB_PORT_LOCAL, 10), // Port as integer
    ssl: false // Set to false if SSL is not being used
  }
};

const dbConfig = config[environment];

// Check if configuration values are missing (only log errors, not debug info)
if (!dbConfig.user || !dbConfig.host || !dbConfig.database) {
  console.error('❌ ERROR: Database configuration is missing required values!');
  console.error('   This will cause connection failures.');
  console.error('   Config values:', {
    user: dbConfig.user || 'UNDEFINED',
    host: dbConfig.host || 'UNDEFINED',
    database: dbConfig.database || 'UNDEFINED',
    port: dbConfig.port || 'UNDEFINED'
  });
}

// Phase 0.3: Increased pool size for research jobs
// Phase 4.2: Optimize Database Connection Pool (Increase from 30 to 150)
// Phase 3.3: Database Connection Pool Optimization
// 
// Pool Size Calculation:
// Formula: DB_POOL_MAX ≥ RESEARCH_CONCURRENCY × WORKER_INSTANCES × 1.2
// 
// Default scenarios:
// - Conservative: 1 worker × 6 concurrency = 6 × 1.2 = 8 (minimum)
// - Standard: 3 workers × 6 concurrency = 18 × 1.2 = 22 (recommended minimum)
// - Maximum: 3 workers × 8 concurrency = 24 × 1.2 = 29 (minimum for max)
// 
// Additional considerations:
// - Each job may use 2-3 queries concurrently (data loading, backtesting, validation)
// - Safety factor of 1.5-2x recommended for peak usage
// - Target: 200 connections for 3 workers × 8 concurrency (allows for 2-3 queries per job)
// 
// Support multiple concurrent queries per job + multiple workers
// With 3 workers × 8 concurrency × 2-3 queries per job = 48-72 concurrent queries possible
// Formula: (workers × concurrency × avg_queries_per_job) × 1.5-2.0 safety = ~150-200
// 
// Export as constant for consistent access across codebase (fixes pool.options?.max access bug)
// Configurable via DB_POOL_MAX environment variable (default: calculated or 200)

/**
 * Phase 3.3: Calculate optimal pool size based on worker configuration
 * Reads RESEARCH_CONCURRENCY and WORKER_INSTANCES from environment
 * Applies formula: RESEARCH_CONCURRENCY × WORKER_INSTANCES × 1.2
 * Then applies additional safety factor for multiple queries per job
 */
function calculateOptimalPoolSize() {
  // Read worker configuration from environment
  const researchConcurrency = parseInt(process.env.RESEARCH_CONCURRENCY || '6', 10);
  const workerInstances = parseInt(process.env.WORKER_INSTANCES || process.env.WORKER_INSTANCES_DEFAULT || '1', 10);
  
  // Phase 3.3: Apply formula from plan
  // Base calculation: RESEARCH_CONCURRENCY × WORKER_INSTANCES × 1.2
  const basePoolSize = Math.ceil(researchConcurrency * workerInstances * 1.2);
  
  // Additional safety factor for multiple queries per job (2-3 queries per job)
  // Each research job may use: data loading, backtesting, validation queries
  const avgQueriesPerJob = 2.5; // Average queries per job
  const safetyFactor = 1.5; // Additional safety margin
  const calculatedPoolSize = Math.ceil(basePoolSize * avgQueriesPerJob * safetyFactor);
  
  // Minimum pool size (ensure at least 20 for basic operation)
  const minPoolSize = 20;
  
  // Maximum recommended pool size (PostgreSQL default max_connections is often 100)
  // For production, ensure max_connections in postgresql.conf is set appropriately
  const maxRecommendedPoolSize = 200; // Target for 3 workers × 8 concurrency
  
  // Use calculated size, but cap at max recommended
  const optimalSize = Math.max(minPoolSize, Math.min(calculatedPoolSize, maxRecommendedPoolSize));
  
  // Log calculation details (only in development)
  if (process.env.NODE_ENV === 'development') {
    console.log(`📊 Phase 3.3: Pool Size Calculation:`);
    console.log(`   Research Concurrency: ${researchConcurrency} per worker`);
    console.log(`   Worker Instances: ${workerInstances}`);
    console.log(`   Base Pool Size (concurrency × instances × 1.2): ${basePoolSize}`);
    console.log(`   Calculated Pool Size (with queries × safety): ${calculatedPoolSize}`);
    console.log(`   Optimal Pool Size: ${optimalSize} (capped at ${maxRecommendedPoolSize})`);
  }
  
  return optimalSize;
}

// Phase 3.3: Use calculated pool size or explicit DB_POOL_MAX, default to 200 for max scenario
const calculatedPoolSize = calculateOptimalPoolSize();
const explicitPoolSize = process.env.DB_POOL_MAX ? parseInt(process.env.DB_POOL_MAX, 10) : null;
const MAX_POOL_CONNECTIONS = explicitPoolSize || calculatedPoolSize;

// Phase 4.4: Query timeout configuration (configurable via environment variable)
// Default: 30 seconds (30000 milliseconds)
// Can be overridden with DB_QUERY_TIMEOUT_MS environment variable
const QUERY_TIMEOUT_MS = parseInt(process.env.DB_QUERY_TIMEOUT_MS || '30000', 10);
const QUERY_TIMEOUT_SEC = Math.floor(QUERY_TIMEOUT_MS / 1000); // Convert to seconds for PostgreSQL

// Phase 3.3: Read worker configuration for validation and monitoring
const researchConcurrency = parseInt(process.env.RESEARCH_CONCURRENCY || '6', 10);
const workerInstances = parseInt(process.env.WORKER_INSTANCES || process.env.WORKER_INSTANCES_DEFAULT || '1', 10);
const requiredPoolSize = Math.ceil(researchConcurrency * workerInstances * 1.2);

// Phase 3.3: Validate pool size and warn if insufficient
if (MAX_POOL_CONNECTIONS < requiredPoolSize) {
  console.warn(`⚠️  Phase 3.3: Pool size (${MAX_POOL_CONNECTIONS}) may be insufficient for current configuration`);
  console.warn(`   Required: ${requiredPoolSize} (${researchConcurrency} concurrency × ${workerInstances} workers × 1.2)`);
  console.warn(`   Recommendation: Set DB_POOL_MAX=${Math.ceil(requiredPoolSize * 2)} or higher`);
}

let pool = new Pool({
  ...dbConfig,
  max: MAX_POOL_CONNECTIONS, // Phase 3.3: Calculated based on worker configuration or explicit DB_POOL_MAX
  // Set timezone to EST for consistent scheduling
  // Phase 3.5.1: Add query timeout protection (30 seconds)
  // Phase 4.4: Make timeout configurable via DB_QUERY_TIMEOUT_MS environment variable
  options: `-c timezone=America/New_York -c statement_timeout=${QUERY_TIMEOUT_MS}`
});

/**
 * Get a valid pool instance, recreating if necessary
 * This prevents "Cannot use a pool after calling end on the pool" errors
 * by checking if the pool has been ended and recreating it if needed
 */
function getPool() {
  // Check if pool has been ended
  // pg-pool sets pool.ended to true when end() is called
  if (pool.ended === true) {
    console.warn('⚠️  Database pool was ended, recreating...');
    // Create a new pool instance
    pool = new Pool({
      ...dbConfig,
      max: MAX_POOL_CONNECTIONS, // Phase 3.3: Calculated pool size
      options: `-c timezone=America/New_York -c statement_timeout=${QUERY_TIMEOUT_MS}`
    });
    
    // Re-setup event handlers
    setupPoolEventHandlers();
    
    // Restart pool monitoring
    setTimeout(() => {
      startPoolMonitoring();
    }, 1000);
    
    console.log('✅ Database pool recreated');
  }
  return pool;
}

/**
 * Setup pool event handlers (used for initial pool and recreated pools)
 */
function setupPoolEventHandlers() {
  // Remove existing error handlers to avoid duplicates
  pool.removeAllListeners('error');
  
  pool.on('error', async (err) => {
    console.error('❌ Database connection error:', err.message);
    
    if (isRetrying) {
      console.log('🔄 Retry already in progress, skipping...');
      return;
    }
    
    if (retryCount < retryConfig.maxRetries) {
      isRetrying = true;
      retryCount++;
      
      const delay = Math.min(
        retryConfig.retryDelay * Math.pow(retryConfig.retryDelayMultiplier, retryCount - 1),
        retryConfig.maxRetryDelay
      );
      
      console.log(`🔄 Retrying database connection in ${delay}ms (attempt ${retryCount}/${retryConfig.maxRetries})`);
      
      setTimeout(async () => {
        try {
          // Test connection by attempting a simple query
          await pool.query('SELECT 1');
          console.log('✅ Database connection restored');
          isRetrying = false;
        } catch (retryError) {
          console.error('❌ Database retry failed:', retryError.message);
          isRetrying = false;
          
          // Continue retry loop
          pool.emit('error', retryError);
        }
      }, delay);
    } else {
      console.error('🚨 Max database retry attempts exceeded. Manual intervention required.');
      console.error('💡 Check database server status and network connectivity');
      
      // Send critical alert (implement alert system)
      await sendCriticalAlert('Database connection failed after max retries', {
        error: err.message,
        retryCount: retryCount,
        timestamp: new Date().toISOString()
      });
    }
  });
}

// Setup initial event handlers
setupPoolEventHandlers();

// Phase 3.3: Connection retry configuration
// Enhanced retry logic for robust connection handling
const retryConfig = {
  maxRetries: 5, // Maximum retry attempts
  retryDelay: 1000, // Initial retry delay (1 second)
  retryDelayMultiplier: 2, // Exponential backoff multiplier
  maxRetryDelay: 30000 // Maximum delay between retries (30 seconds)
};

let retryCount = 0;
let isRetrying = false;

// Phase 3 Step 3.2: Alert throttling to prevent spam
// Recommendation 3: Shared throttling using Redis (with fallback to in-memory)
let lastPoolAlertTime = {
  warning: 0,
  critical: 0
};
const POOL_ALERT_THROTTLE_MS = 5 * 60 * 1000; // 5 minutes between alerts

// Recommendation 3: Redis client for shared throttling (lazy-loaded)
let redisClient = null;
let redisAvailable = false;
const REDIS_KEY_PREFIX = 'pool-alert-throttle:';
const REDIS_KEY_EXPIRY_SEC = Math.ceil(POOL_ALERT_THROTTLE_MS / 1000); // Match throttle duration

// Recommendation 1: Periodic pool monitoring (instead of connection event)
// Alert thresholds
// Phase 0.3: Updated thresholds based on new pool size (150)
// Phase 4.2: Pool size optimized to 150 to support 15-20 concurrent jobs per worker × multiple workers
// Phase 3.3: Dynamic thresholds based on calculated pool size
// Recommendation 4: Increased warning threshold to reduce false positives
const WARNING_THRESHOLD = Math.floor(MAX_POOL_CONNECTIONS * 0.8); // 80% of pool size
const CRITICAL_THRESHOLD = Math.floor(MAX_POOL_CONNECTIONS * 0.9); // 90% of pool size
const POOL_MONITORING_INTERVAL_MS = 30 * 1000; // Check every 30 seconds
let poolMonitoringInterval = null;

// Recommendation 2: Sustained usage requirement tracking
// Only alert if pool usage exceeds threshold for sustained period (prevents false positives from temporary spikes)
const SUSTAINED_USAGE_DURATION_MS = 2 * 60 * 1000; // 2 minutes of sustained high usage before alerting
let sustainedUsageStartTime = {
  warning: null,   // Timestamp when warning threshold was first exceeded
  critical: null   // Timestamp when critical threshold was first exceeded
};

/**
 * Recommendation 3: Initialize Redis client for shared throttling
 * Lazy-loads Redis client and checks availability
 */
function initRedisClient() {
  if (redisClient !== null) {
    return redisAvailable;
  }
  
  try {
    const redis = require('./redisConfig');
    redisClient = redis;
    
    // Check if Redis is ready
    const isReady = redis.status === 'ready' || redis.status === 'connecting' || redis.status === 'reconnecting';
    redisAvailable = isReady;
    
    if (redisAvailable) {
      console.log('✅ Redis available for shared throttling');
    } else {
      console.log('⚠️  Redis not ready - using in-memory throttling (fallback)');
    }
    
    return redisAvailable;
  } catch (error) {
    console.log('⚠️  Redis not available - using in-memory throttling (fallback):', error.message);
    redisAvailable = false;
    return false;
  }
}

/**
 * Recommendation 3: Check if alert should be throttled using shared Redis throttling
 * Falls back to in-memory throttling if Redis is unavailable
 * 
 * @param {string} alertType - Alert type ('warning' or 'critical')
 * @returns {Promise<{shouldThrottle: boolean, usingRedis: boolean}>}
 */
async function shouldThrottleAlert(alertType) {
  const now = Date.now();
  const redisKey = `${REDIS_KEY_PREFIX}${alertType}`;
  
  // Initialize Redis client if needed
  const redisReady = initRedisClient();
  
  if (redisReady && redisClient) {
    // Recommendation 3: Use Redis for shared throttling across processes
    try {
      // Check if Redis key exists (last alert time)
      const lastAlertTimeStr = await redisClient.get(redisKey);
      
      if (lastAlertTimeStr) {
        const lastAlertTime = parseInt(lastAlertTimeStr, 10);
        const timeSinceLastAlert = now - lastAlertTime;
        
        if (timeSinceLastAlert < POOL_ALERT_THROTTLE_MS) {
          // Throttle - too soon since last alert
          return { shouldThrottle: true, usingRedis: true };
        }
      }
      
      // Set new alert time in Redis (with expiry matching throttle duration)
      await redisClient.setex(redisKey, REDIS_KEY_EXPIRY_SEC, now.toString());
      
      // Update in-memory cache for fallback
      lastPoolAlertTime[alertType] = now;
      
      return { shouldThrottle: false, usingRedis: true };
    } catch (error) {
      // Redis operation failed - fallback to in-memory throttling
      console.warn(`⚠️  Redis throttling failed for ${alertType} - using in-memory fallback:`, error.message);
      redisAvailable = false; // Mark Redis as unavailable
      
      // Fall through to in-memory throttling
    }
  }
  
  // Fallback: Use in-memory throttling (per-process)
  const lastAlertTime = lastPoolAlertTime[alertType] || 0;
  const timeSinceLastAlert = now - lastAlertTime;
  
  if (timeSinceLastAlert < POOL_ALERT_THROTTLE_MS) {
    // Throttle - too soon since last alert
    return { shouldThrottle: true, usingRedis: false };
  }
  
  // Update in-memory last alert time
  lastPoolAlertTime[alertType] = now;
  
  return { shouldThrottle: false, usingRedis: false };
}

/**
 * Phase 3.3: Check pool usage and create alerts if thresholds exceeded
 * Recommendation 1 & 2: Only alert if usage has been high for sustained period (2 minutes)
 * This function is called periodically instead of on every connection event
 * 
 * Enhanced with Phase 3.3: Pool size validation and recommendations
 */
async function checkPoolUsageAndAlert() {
  try {
    const totalCount = pool.totalCount;
    const idleCount = pool.idleCount;
    const waitingCount = pool.waitingCount;
    const activeCount = totalCount - idleCount;
    const maxConnections = MAX_POOL_CONNECTIONS;
    const poolUsagePercent = (totalCount / maxConnections) * 100;
    
    // Phase 3.3: Calculate required pool size for current configuration
    const requiredPoolSize = Math.ceil(researchConcurrency * workerInstances * 1.2);
    const recommendedPoolSize = Math.ceil(requiredPoolSize * 2); // 2x for safety
    
    const now = Date.now();
    
    // Phase 3.3: Check if pool size is insufficient for current configuration
    if (maxConnections < requiredPoolSize && totalCount > maxConnections * 0.7) {
      // Pool size is too small - warn but don't alert (this is a configuration issue)
      console.warn(`⚠️  Phase 3.3: Pool size (${maxConnections}) may be insufficient for current worker configuration`);
      console.warn(`   Current usage: ${totalCount}/${maxConnections} (${poolUsagePercent.toFixed(1)}%)`);
      console.warn(`   Required: ${requiredPoolSize} (${researchConcurrency} concurrency × ${workerInstances} workers × 1.2)`);
      console.warn(`   Recommended: Set DB_POOL_MAX=${recommendedPoolSize} or higher`);
    }
    
    // Recommendation 2: Check if usage exceeds critical threshold
    if (totalCount > CRITICAL_THRESHOLD) {
      // Start tracking sustained usage if not already tracking
      if (!sustainedUsageStartTime.critical) {
        sustainedUsageStartTime.critical = now;
        console.log(`📊 Critical pool usage detected: ${totalCount}/${maxConnections} connections. Monitoring for sustained usage...`);
      }
      
      // Check if usage has been high for sustained period
      const sustainedDuration = now - sustainedUsageStartTime.critical;
      const hasSustainedUsage = sustainedDuration >= SUSTAINED_USAGE_DURATION_MS;
      
      if (hasSustainedUsage) {
        // Phase 3 Step 3.2: Alert on database connection pool exhaustion (critical)
        // Recommendation 3: Use shared throttling (Redis with fallback to in-memory)
        const throttleResult = await shouldThrottleAlert('critical');
        
        if (!throttleResult.shouldThrottle) {
          try {
            const alertManager = require('../services/alerting/alert-manager');
            await alertManager.createAlert({
              type: 'database-pool-exhaustion',
              category: 'resource',
              severity: 'critical',
              title: 'Database Connection Pool Exhaustion',
              message: `Database connection pool is critically high: ${totalCount}/${maxConnections} connections in use (${poolUsagePercent.toFixed(1)}%). ${idleCount} idle, ${waitingCount} waiting. Pool exhaustion may cause flow execution delays.`,
              context_data: {
                totalConnections: totalCount,
                maxConnections,
                activeConnections: activeCount,
                idleConnections: idleCount,
                waitingConnections: waitingCount,
                poolUsagePercent: poolUsagePercent.toFixed(1),
                sustainedDurationMinutes: (sustainedDuration / 1000 / 60).toFixed(1),
                throttlingMethod: throttleResult.usingRedis ? 'redis' : 'in-memory',
                // Phase 3.3: Include worker configuration for context
                researchConcurrency,
                workerInstances,
                requiredPoolSize,
                recommendedPoolSize,
                timestamp: new Date().toISOString()
              },
              source: 'database-pool-monitor'
            });
            console.error(`🚨 Database connection pool CRITICAL: ${totalCount}/${maxConnections} connections (${idleCount} idle, ${waitingCount} waiting) - sustained for ${(sustainedDuration / 1000 / 60).toFixed(1)} minutes [${throttleResult.usingRedis ? 'Redis' : 'In-memory'} throttling]`);
            // Reset sustained usage tracking after alert (will re-track if still high)
            sustainedUsageStartTime.critical = null;
          } catch (alertError) {
            console.error('❌ Failed to create pool exhaustion alert:', alertError.message);
          }
        }
      } else {
        // Usage is high but not yet sustained - log progress
        const remainingSeconds = Math.ceil((SUSTAINED_USAGE_DURATION_MS - sustainedDuration) / 1000);
        if (sustainedDuration % 60000 < POOL_MONITORING_INTERVAL_MS) { // Log roughly every minute
          console.log(`📊 Critical pool usage sustained for ${(sustainedDuration / 1000).toFixed(0)}s (${remainingSeconds}s remaining before alert)`);
        }
      }
      
      // Reset warning tracking when critical threshold is exceeded
      sustainedUsageStartTime.warning = null;
      
    } else if (totalCount > WARNING_THRESHOLD) {
      // Recommendation 2: Check if usage exceeds warning threshold
      // Start tracking sustained usage if not already tracking
      if (!sustainedUsageStartTime.warning) {
        sustainedUsageStartTime.warning = now;
        console.log(`📊 Warning pool usage detected: ${totalCount}/${maxConnections} connections. Monitoring for sustained usage...`);
      }
      
      // Check if usage has been high for sustained period
      const sustainedDuration = now - sustainedUsageStartTime.warning;
      const hasSustainedUsage = sustainedDuration >= SUSTAINED_USAGE_DURATION_MS;
      
      if (hasSustainedUsage) {
        // Phase 3 Step 3.2: Alert on database connection pool high usage (warning)
        // Recommendation 3: Use shared throttling (Redis with fallback to in-memory)
        const throttleResult = await shouldThrottleAlert('warning');
        
        if (!throttleResult.shouldThrottle) {
          try {
            const alertManager = require('../services/alerting/alert-manager');
            await alertManager.createAlert({
              type: 'database-pool-high-usage',
              category: 'resource',
              severity: 'warning',
              title: 'Database Connection Pool High Usage',
              message: `Database connection pool usage is high: ${totalCount}/${maxConnections} connections in use (${poolUsagePercent.toFixed(1)}%). ${idleCount} idle, ${waitingCount} waiting. Monitor for potential pool exhaustion.`,
              context_data: {
                totalConnections: totalCount,
                maxConnections,
                activeConnections: activeCount,
                idleConnections: idleCount,
                waitingConnections: waitingCount,
                poolUsagePercent: poolUsagePercent.toFixed(1),
                sustainedDurationMinutes: (sustainedDuration / 1000 / 60).toFixed(1),
                throttlingMethod: throttleResult.usingRedis ? 'redis' : 'in-memory',
                // Phase 3.3: Include worker configuration for context
                researchConcurrency,
                workerInstances,
                requiredPoolSize,
                recommendedPoolSize,
                timestamp: new Date().toISOString()
              },
              source: 'database-pool-monitor'
            });
            console.warn(`⚠️ Database connection pool usage high: ${totalCount}/${maxConnections} connections (${idleCount} idle, ${waitingCount} waiting) - sustained for ${(sustainedDuration / 1000 / 60).toFixed(1)} minutes [${throttleResult.usingRedis ? 'Redis' : 'In-memory'} throttling]`);
            // Reset sustained usage tracking after alert (will re-track if still high)
            sustainedUsageStartTime.warning = null;
          } catch (alertError) {
            console.error('❌ Failed to create pool high usage alert:', alertError.message);
          }
        }
      } else {
        // Usage is high but not yet sustained - log progress
        const remainingSeconds = Math.ceil((SUSTAINED_USAGE_DURATION_MS - sustainedDuration) / 1000);
        if (sustainedDuration % 60000 < POOL_MONITORING_INTERVAL_MS) { // Log roughly every minute
          console.log(`📊 Warning pool usage sustained for ${(sustainedDuration / 1000).toFixed(0)}s (${remainingSeconds}s remaining before alert)`);
        }
      }
      
      // Reset critical tracking when only warning threshold is exceeded
      sustainedUsageStartTime.critical = null;
      
    } else {
      // Recommendation 2: Usage is below thresholds - reset sustained usage tracking
      if (sustainedUsageStartTime.warning || sustainedUsageStartTime.critical) {
        const wasTracking = {
          warning: !!sustainedUsageStartTime.warning,
          critical: !!sustainedUsageStartTime.critical
        };
        
        sustainedUsageStartTime.warning = null;
        sustainedUsageStartTime.critical = null;
        
        if (wasTracking.warning || wasTracking.critical) {
          console.log(`✅ Pool usage returned to normal: ${totalCount}/${maxConnections} connections (below thresholds)`);
        }
      }
    }
  } catch (error) {
    // Silently handle errors to prevent monitoring from crashing
    // Log error but don't throw to avoid breaking the interval
    console.error('❌ Error checking pool usage:', error.message);
  }
}

/**
 * Phase 0.3 & 3.3: Enhanced pool status logging
 * Logs pool status with utilization and waiting requests
 * Only logs if there's activity or issues (utilization >50%, active connections, or waiting requests)
 * Phase 3.3: Includes pool size validation information
 */
function logPoolStatus() {
  const poolStatus = {
    total: pool.totalCount,
    idle: pool.idleCount,
    waiting: pool.waitingCount,
    active: pool.totalCount - pool.idleCount,
    utilization: pool.totalCount > 0 ? ((pool.totalCount - pool.idleCount) / pool.totalCount * 100).toFixed(1) : 0,
    max: MAX_POOL_CONNECTIONS,
    // Phase 3.3: Include configuration context
    required: Math.ceil(researchConcurrency * workerInstances * 1.2),
    recommended: Math.ceil(researchConcurrency * workerInstances * 1.2 * 2)
  };
  
  // Log if pool is getting full (>80% utilization)
  if (parseFloat(poolStatus.utilization) > 80) {
    console.warn(`⚠️  DB Pool utilization high: ${poolStatus.utilization}% (${poolStatus.active}/${poolStatus.total} active, ${poolStatus.waiting} waiting)`);
    
    // Phase 3.3: Warn if pool size is insufficient
    if (poolStatus.max < poolStatus.required) {
      console.warn(`   ⚠️  Pool size (${poolStatus.max}) may be insufficient. Required: ${poolStatus.required}, Recommended: ${poolStatus.recommended}`);
    }
  }
  
  // Log if there are waiting requests
  if (poolStatus.waiting > 0) {
    console.warn(`⚠️  DB Pool has ${poolStatus.waiting} waiting requests (${poolStatus.active}/${poolStatus.total} active, ${poolStatus.idle} idle)`);
    
    // Phase 3.3: Suggest pool size increase if waiting requests persist
    if (poolStatus.waiting > 5 && poolStatus.max < poolStatus.recommended) {
      console.warn(`   💡 Consider increasing DB_POOL_MAX to ${poolStatus.recommended} to reduce waiting requests`);
    }
  }
  
  return poolStatus;
}

/**
 * Recommendation 1: Start periodic pool monitoring
 * Checks pool usage every 30 seconds instead of on every connection event
 * Phase 0.3: Also logs pool status periodically for visibility
 */
function startPoolMonitoring() {
  if (poolMonitoringInterval) {
    console.log('⚠️  Pool monitoring already started');
    return;
  }
  
  console.log(`📊 Phase 3.3: Starting periodic pool monitoring (every 30 seconds)`);
  console.log(`   Pool size: ${MAX_POOL_CONNECTIONS} connections`);
  console.log(`   Warning threshold: ${WARNING_THRESHOLD} (80%)`);
  console.log(`   Critical threshold: ${CRITICAL_THRESHOLD} (90%)`);
  console.log(`   Research concurrency: ${researchConcurrency} × ${workerInstances} workers = ${researchConcurrency * workerInstances} total concurrent jobs`);
  
  // Start monitoring immediately, then continue at interval
  checkPoolUsageAndAlert();
  
  // Set up periodic monitoring
  poolMonitoringInterval = setInterval(() => {
    checkPoolUsageAndAlert();
    
    // Phase 0.3: Log pool status periodically (only if there's activity or issues)
    const status = logPoolStatus();
    // Only log if there's activity or issues
    if (status.active > 0 || status.waiting > 0 || parseFloat(status.utilization) > 50) {
      console.log(`📊 DB Pool: ${status.active}/${status.total} active, ${status.idle} idle, ${status.waiting} waiting (${status.utilization}% utilization)`);
    }
  }, POOL_MONITORING_INTERVAL_MS);
}

/**
 * Recommendation 1: Stop periodic pool monitoring
 * Called during graceful shutdown
 */
function stopPoolMonitoring() {
  if (poolMonitoringInterval) {
    clearInterval(poolMonitoringInterval);
    poolMonitoringInterval = null;
    console.log('✅ Pool monitoring stopped');
  }
}

// Connection event handler - only handles timezone setup and connection logging
// Recommendation 1: Alert checking moved to periodic monitoring
pool.on('connect', async (client) => {
  // Phase 4: Set timezone for this connection to EST
  // Phase 2 (Process Logs): Fixed timezone logging to properly access timezone value
  try {
    await client.query("SET timezone TO 'America/New_York'");
    
    // Phase 2: Verify timezone is set correctly using current_setting() for reliable result
    // Using SELECT current_setting('timezone') instead of SHOW timezone for better compatibility
    const tzResult = await client.query("SELECT current_setting('timezone') AS timezone");
    
    // Phase 2: Properly access timezone value from query result
    if (tzResult && tzResult.rows && tzResult.rows.length > 0) {
      const timezone = tzResult.rows[0].timezone || tzResult.rows[0].current_setting;
      if (timezone) {
        console.log(`✅ Database connection timezone set to: ${timezone}`);
      } else {
        // Fallback: log that timezone was set but couldn't verify the value
        console.log('✅ Database connection timezone set to: America/New_York (verification query returned unexpected format)');
      }
    } else {
      // Fallback: log that timezone was set but verification query returned no rows
      console.log('✅ Database connection timezone set to: America/New_York (verification query returned no results)');
    }
  } catch (err) {
    console.error('⚠️  Warning: Failed to set or verify database timezone:', err.message);
    // Continue anyway - connection is still valid
    // Log that we attempted to set timezone but couldn't verify
    console.log('ℹ️  Database connection established (timezone setting may not be verified)');
  }
  
  console.log('✅ Connected to the database');
  retryCount = 0; // Reset retry count on successful connection
  isRetrying = false;
  
  // Recommendation 1: Alert checking removed from connection event
  // Pool usage monitoring is now handled by periodic interval (every 30 seconds)
});

// Error handler is now set up in setupPoolEventHandlers() to avoid duplication

// Critical alert function
async function sendCriticalAlert(message, context = {}) {
  try {
    console.error(`🚨 CRITICAL ALERT: ${message}`);
    console.error('📊 Context:', context);
    
    // TODO: Implement actual alerting (email, Slack, etc.)
    // For now, log to a critical alerts file
    const fs = require('fs');
    const alertLog = {
      timestamp: new Date().toISOString(),
      level: 'CRITICAL',
      message,
      context
    };
    
    fs.appendFileSync('./logs/critical-alerts.log', JSON.stringify(alertLog) + '\n');
    
  } catch (alertError) {
    console.error('❌ Failed to send critical alert:', alertError.message);
  }
}

// Recommendation 1: Start pool monitoring on module load
// Delay start slightly to allow pool to initialize
setTimeout(() => {
  startPoolMonitoring();
}, 1000);

// Phase 4.4: Query timeout helper function
/**
 * Execute a database query with explicit timeout handling
 * @param {string} queryText - SQL query text
 * @param {Array} params - Query parameters (optional)
 * @param {Object} options - Query options (optional)
 * @param {number} options.timeoutMs - Custom timeout in milliseconds (defaults to QUERY_TIMEOUT_MS)
 * @returns {Promise<Object>} Query result
 * @throws {Error} TimeoutError if query exceeds timeout
 */
async function queryWithTimeout(queryText, params = [], options = {}) {
  const timeoutMs = options.timeoutMs || QUERY_TIMEOUT_MS;
  
  // Get a client from the pool to set statement_timeout per-query
  const client = await pool.connect();
  
  try {
    // Set statement_timeout for this specific query
    // PostgreSQL statement_timeout accepts milliseconds as integer or string like '120s'
    // Using milliseconds directly (e.g., 120000 for 120 seconds)
    await client.query(`SET statement_timeout = ${timeoutMs}`);
    
    // Execute the query
    const result = await client.query(queryText, params);
    
    // Reset statement_timeout to default before releasing connection
    // This ensures the connection returns to pool with default timeout
    await client.query(`SET statement_timeout = ${QUERY_TIMEOUT_MS}`);
    
    return result;
  } catch (error) {
    // Check if it's a timeout error
    if (error.message && (error.message.includes('timeout') || error.message.includes('canceling statement'))) {
      error.name = 'QueryTimeoutError';
      error.code = 'ETIMEDOUT';
    }
    throw error;
  } finally {
    // Always release the client back to the pool
    // Reset timeout before releasing to ensure clean state
    try {
      await client.query(`SET statement_timeout = ${QUERY_TIMEOUT_MS}`);
    } catch (resetError) {
      // Ignore reset errors - connection might be in bad state
    }
    client.release();
  }
}

// Create a proxy that ensures we always use a valid pool
// This prevents "Cannot use a pool after calling end on the pool" errors
const poolProxy = new Proxy({}, {
  get(target, prop) {
    // Handle special exported properties first
    if (prop === 'getPool') {
      return getPool;
    }
    if (prop === 'MAX_POOL_CONNECTIONS') {
      return MAX_POOL_CONNECTIONS;
    }
    if (prop === 'QUERY_TIMEOUT_MS') {
      return QUERY_TIMEOUT_MS;
    }
    if (prop === 'QUERY_TIMEOUT_SEC') {
      return QUERY_TIMEOUT_SEC;
    }
    if (prop === 'queryWithTimeout') {
      return queryWithTimeout;
    }
    if (prop === 'stopPoolMonitoring') {
      return stopPoolMonitoring;
    }
    if (prop === 'startPoolMonitoring') {
      return startPoolMonitoring;
    }
    
    // For pool properties, get the current valid pool
    const currentPool = getPool();
    const value = currentPool[prop];
    
    // If it's a function, bind it to the current pool
    if (typeof value === 'function') {
      return value.bind(currentPool);
    }
    
    return value;
  }
});

// Export pool proxy - it handles both pool methods and exported functions
// stopPoolMonitoring should be called during graceful shutdown (in app.js)
module.exports = poolProxy;