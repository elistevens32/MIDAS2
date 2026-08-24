/**
 * Redis Configuration for MIDAS
 * 
 * Configured for BullMQ worker reliability (Phase 1 Step 5).
 * Phase 3 Area 2: Added Redis Cluster support for horizontal scaling.
 * 
 * Key settings:
 * - maxRetriesPerRequest: null (required for BullMQ workers)
 * - enableOfflineQueue: true (dev) / false (prod) - Buffers jobs during disconnects
 * - Connection retry logic with exponential backoff
 * - Automatic reconnection handling
 * - Redis Cluster mode support (Phase 3 Area 2)
 * 
 * Verification: Run `node scripts/verify-redis-config.js` to verify Redis settings
 * Requirements: See docs/REDIS_REQUIREMENTS.md for Redis configuration requirements
 */

const { Redis, Cluster } = require('ioredis');
const dotenv = require('dotenv');
const os = require('os');

// Load environment variables
dotenv.config();

// Function to determine environment based on hostname or another factor
const getEnvironment = () => {
  const hostname = os.hostname();

  // Explicit NODE_ENV takes precedence
  if (process.env.NODE_ENV) {
    return process.env.NODE_ENV;
  }

  // Check explicit HOSTNAME override
  if (process.env.HOSTNAME === 'production') {
    return 'production';
  }
  if (process.env.HOSTNAME === 'development') {
    return 'development';
  }

  // Check hostname patterns
  if (hostname.includes('ip-')) {
    return 'production';
  }
  if (hostname.includes('localhost')) {
    return 'development';
  }

  // Default to development for local development (safer default)
  // Production should explicitly set NODE_ENV=production
  return 'development';
};

const environment = getEnvironment();

const config = {
  production: {
    host: process.env.REDIS_HOST_AWS || '127.0.0.1',
    port: parseInt(process.env.REDIS_PORT_AWS, 10) || 6379,
    username: process.env.REDIS_USERNAME_AWS, // ACL user if available
    // Phase 4: Redis AUTH Errors Fix - Password configuration
    // Only set password if it's actually provided in environment variables
    // If Redis server doesn't require a password, leave this undefined
    // Set REDIS_PASSWORD_AWS in .env file ONLY if Redis server requires authentication
    // Treat empty strings as undefined (empty string is truthy but shouldn't be sent)
    password: (process.env.REDIS_PASSWORD_AWS && process.env.REDIS_PASSWORD_AWS.trim() !== '') 
      ? process.env.REDIS_PASSWORD_AWS 
      : undefined,
    tls: process.env.REDIS_TLS_AWS === 'true' ? {
      // When using TLS in production, verify server certificate via CA
      ca: process.env.REDIS_CA_CERT ? [process.env.REDIS_CA_CERT] : undefined,
      rejectUnauthorized: process.env.REDIS_TLS_REJECT_UNAUTHORIZED !== 'false'
    } : undefined,
    retryDelayOnFailover: 200, // Faster recovery
    maxRetriesPerRequest: null, // Required for BullMQ workers
    lazyConnect: false, // Immediate connection
    // Connection pool settings
    family: 4,
    keepAlive: true,
    // Reconnection settings
    retryDelayOnClusterDown: 300,
    // Redis 8.2+ optimizations
    enableReadyCheck: true,
    connectTimeout: 30000, // Increased from 10s to 30s
    commandTimeout: 30000, // Increased from 5s to 30s for heavy operations
    maxLoadingTimeout: 5000,
    // Production: Enable offline queue for resilience during temporary disconnects
    // This buffers operations during Redis disconnects, preventing "Stream isn't writeable" errors
    // Jobs are still persisted and will execute once connection is restored
    enableOfflineQueue: true,
    // Production performance optimizations
    enableAutoPipelining: true,
  },
  development: {
    host: process.env.REDIS_HOST_LOCAL || '127.0.0.1',
    port: parseInt(process.env.REDIS_PORT_LOCAL, 10) || 6379,
    username: process.env.REDIS_USERNAME_LOCAL,
    // Treat empty strings as undefined
    password: (process.env.REDIS_PASSWORD_LOCAL && process.env.REDIS_PASSWORD_LOCAL.trim() !== '') 
      ? process.env.REDIS_PASSWORD_LOCAL 
      : undefined,
    tls: process.env.REDIS_TLS_LOCAL === 'true' ? {
      // Allow relaxed TLS locally if needed
      rejectUnauthorized: process.env.REDIS_TLS_REJECT_UNAUTHORIZED === 'true'
    } : undefined,
    retryDelayOnFailover: 200, // Faster recovery
    maxRetriesPerRequest: null, // Required for BullMQ workers
    lazyConnect: false, // Immediate connection
    // Connection pool settings
    family: 4,
    keepAlive: true,
    // Reconnection settings
    retryDelayOnClusterDown: 300,
    // Redis 8.2+ optimizations
    enableReadyCheck: true,
    connectTimeout: 30000, // Increased from 10s to 30s
    commandTimeout: 30000, // Increased from 5s to 30s for heavy operations
    maxLoadingTimeout: 5000,
    // Allow offline queue for better reliability
    enableOfflineQueue: true,
  }
};

const redisConfig = config[environment];

// Phase 3 Area 2: Redis Cluster support
// Check if Redis Cluster mode is enabled via environment variable
const useCluster = process.env.REDIS_CLUSTER_MODE === 'true';
const clusterNodes = process.env.REDIS_CLUSTER_NODES 
  ? process.env.REDIS_CLUSTER_NODES.split(',').map(node => {
      const [host, port] = node.trim().split(':');
      return { host, port: parseInt(port, 10) || 6379 };
    })
  : [];

console.log('Environment:', environment);
console.log('Redis Config:', {
  mode: useCluster ? 'cluster' : 'single',
  host: redisConfig.host,
  port: redisConfig.port,
  tls: redisConfig.tls ? 'enabled' : 'disabled',
  clusterNodes: useCluster ? clusterNodes.length : 'N/A',
  password: redisConfig.password ? '***CONFIGURED***' : '***NOT SET***',
  // Phase 4: Log password status (not value) for debugging AUTH issues
});

// Phase 4: Redis AUTH Errors Fix - Validate password configuration in production
// Note: Password is optional - only required if Redis server requires authentication
if (environment === 'production' && !redisConfig.password) {
  console.log('ℹ️  INFO: Redis connection will be attempted without password');
  console.log('💡 If Redis server requires authentication, set REDIS_PASSWORD_AWS in .env file');
  console.log('💡 If Redis server has no password, this configuration is correct');
}

// Phase 3 Area 2: Create Redis instance (single or cluster)
let redis;

if (useCluster && clusterNodes.length > 0) {
  // Redis Cluster mode
  console.log('🔗 Initializing Redis Cluster mode...');
  
  // Create redisOptions without host/port (cluster uses clusterNodes)
  const { host, port, ...redisOptionsWithoutHostPort } = redisConfig;
  
  const clusterConfig = {
    redisOptions: {
      ...redisOptionsWithoutHostPort,
      // AOF persistence flags for cluster (prevent data loss during scaling)
      enableReadyCheck: true,
      connectTimeout: 30000,
      commandTimeout: 30000,
    },
    // Cluster-specific options
    clusterRetryStrategy: (times) => {
      const delay = Math.min(times * 200, 2000);
      console.log(`🔄 Redis Cluster retry attempt ${times} in ${delay}ms`);
      return delay;
    },
    // Cluster discovery
    clusterMaxRedirections: 3,
    retryDelayOnFailover: 200,
    retryDelayOnClusterDown: 300,
  };
  
  redis = new Cluster(clusterNodes, clusterConfig);
  
  redis.on('+node', (node) => {
    console.log(`✅ Redis Cluster node added: ${node.options.host}:${node.options.port}`);
  });
  
  redis.on('-node', (node) => {
    console.log(`⚠️  Redis Cluster node removed: ${node.options.host}:${node.options.port}`);
  });
  
  redis.on('node error', (err, node) => {
    console.error(`❌ Redis Cluster node error: ${node.options.host}:${node.options.port}`, err.message);
  });
  
} else {
  // Single Redis instance (default)
  redis = new Redis(redisConfig);
}

// Connection retry configuration
const retryConfig = {
  maxRetries: 5,
  retryDelay: 1000,
  retryDelayMultiplier: 2,
  maxRetryDelay: 30000
};

let retryCount = 0;
let isRetrying = false;

redis.on('connect', () => {
  console.log('✅ Connected to Redis');
  retryCount = 0; // Reset retry count on successful connection
  isRetrying = false;
});

redis.on('ready', () => {
  console.log('✅ Redis ready for BullMQ operations');
});

redis.on('close', () => {
  console.log('⚠️ Redis connection closed');
});

redis.on('error', async (err) => {
  // Phase 4: Redis AUTH Errors Fix - Specific error handling for AUTH errors
  const isAuthError = err.message && (
    err.message.includes('AUTH') || 
    err.message.includes('ERR AUTH') ||
    err.message.includes('NOAUTH') ||
    err.message.includes('authentication required')
  );
  
  if (isAuthError) {
    // Check if error is about password being supplied when not needed
    const isPasswordNotNeeded = err.message.includes('does not require a password') || 
                                 err.message.includes('without any password configured');
    
    if (isPasswordNotNeeded && redisConfig.password) {
      console.warn('⚠️  Redis AUTH warning: Password provided but Redis server does not require one');
      console.warn('💡 SOLUTION: Remove REDIS_PASSWORD_AWS from .env file or set it to empty');
      console.warn('💡 The app will connect without password if REDIS_PASSWORD_AWS is not set');
    } else if (isPasswordNotNeeded) {
      // Password not set but server doesn't need one - this is fine, just log info
      console.log('ℹ️  Redis connection: No password required (as expected)');
    } else {
      console.error('❌ Redis AUTH error:', err.message);
      console.error('🔍 Phase 4: Redis AUTH Error Detection');
      console.error('   Error Type: Authentication failure');
      
      if (environment === 'production') {
        console.error('💡 SOLUTION:');
        console.error('   1. Check if Redis server requires a password');
        console.error('   2a. If password required: Set REDIS_PASSWORD_AWS in .env file to match server password');
        console.error('   2b. If no password: Remove REDIS_PASSWORD_AWS from .env or leave it unset');
        console.error('   3. Restart PM2: pm2 restart midas-app --update-env');
      } else {
        console.error('💡 SOLUTION:');
        console.error('   1. Check if Redis server requires password');
        console.error('   2. Set REDIS_PASSWORD_LOCAL in .env file if password is required');
        console.error('   3. Or configure Redis server to not require password');
      }
    }
  } else {
    console.error('❌ Redis connection error:', err.message);
  }
  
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
    
    console.log(`🔄 Retrying Redis connection in ${delay}ms (attempt ${retryCount}/${retryConfig.maxRetries})`);
    
    setTimeout(async () => {
      try {
        // Test connection by attempting a simple command
        await redis.ping();
        console.log('✅ Redis connection restored');
        isRetrying = false;
      } catch (retryError) {
        console.error('❌ Redis retry failed:', retryError.message);
        isRetrying = false;
        
        // Continue retry loop
        redis.emit('error', retryError);
      }
    }, delay);
  } else {
    console.error('🚨 Max Redis retry attempts exceeded. Manual intervention required.');
    
    if (isAuthError) {
      console.error('💡 CRITICAL: Redis AUTH error - Check password configuration');
      console.error('   See Phase 4 error details above for solution steps');
    } else {
      console.error('💡 Check Redis server status and network connectivity');
    }
    
    // Send critical alert (implement alert system)
    await sendCriticalAlert('Redis connection failed after max retries', {
      error: err.message,
      errorType: isAuthError ? 'AUTH_ERROR' : 'CONNECTION_ERROR',
      retryCount: retryCount,
      environment: environment,
      hasPassword: !!redisConfig.password,
      timestamp: new Date().toISOString()
    });
  }
});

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

// Note: Graceful shutdown is handled by the process that owns the connection
// (e.g., start-workers.js or app.js)
// Redis config module only configures the connection, does not manage lifecycle
// This prevents multiple shutdown handlers from competing to close the same shared connection

module.exports = redis;
