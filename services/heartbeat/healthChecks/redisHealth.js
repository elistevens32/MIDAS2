const Redis = require('ioredis');
// Phase 2.8: Fixed import - use redisConfig from redisConfig.js
// Get Redis config from environment variables (same as redisConfig.js does)
const os = require('os');

// Determine environment
const getEnvironment = () => {
  const hostname = os.hostname();
  if (hostname.includes('ip-') || process.env.HOSTNAME === 'production') {
    return 'production';
  } else if (hostname.includes('localhost') || process.env.HOSTNAME === 'development') {
    return 'development';
  } else {
    return process.env.NODE_ENV || 'production';
  }
};

const environment = getEnvironment();

// Create redisConfig object from environment variables (matching redisConfig.js)
const redisConfig = {
  host: environment === 'production' 
    ? (process.env.REDIS_HOST_AWS || '127.0.0.1')
    : (process.env.REDIS_HOST_LOCAL || '127.0.0.1'),
  port: environment === 'production'
    ? (parseInt(process.env.REDIS_PORT_AWS, 10) || 6379)
    : (parseInt(process.env.REDIS_PORT_LOCAL, 10) || 6379),
  username: environment === 'production' ? process.env.REDIS_USERNAME_AWS : undefined,
  password: environment === 'production'
    ? (process.env.REDIS_PASSWORD_AWS && process.env.REDIS_PASSWORD_AWS.trim() !== '') 
        ? process.env.REDIS_PASSWORD_AWS 
        : undefined
    : (process.env.REDIS_PASSWORD_LOCAL && process.env.REDIS_PASSWORD_LOCAL.trim() !== '') 
        ? process.env.REDIS_PASSWORD_LOCAL 
        : undefined,
  db: 0,
  connectTimeout: 5000,
  commandTimeout: 5000,
  maxRetriesPerRequest: null, // Required for BullMQ
  enableOfflineQueue: environment === 'development'
};

/**
 * Redis Health Check for Heartbeat Service
 * 
 * Tests Redis connectivity and basic operations
 * Uses separate connection to ensure independence from main app
 */
async function checkRedis() {
  let redis = null;
  
  try {
    // Create separate Redis connection for health check
    redis = new Redis({
      ...redisConfig,
      lazyConnect: true,
      connectTimeout: 5000,
      maxRetriesPerRequest: 1
    });
    
    // Test basic connectivity
    const pong = await redis.ping();
    
    if (pong !== 'PONG') {
      return {
        healthy: false,
        message: 'Redis ping returned unexpected response',
        timestamp: new Date().toISOString()
      };
    }
    
    // Test basic set/get operation
    const testKey = `heartbeat:test:${Date.now()}`;
    const testValue = 'heartbeat-test';
    
    await redis.set(testKey, testValue, 'EX', 10); // Expire in 10 seconds
    const retrievedValue = await redis.get(testKey);
    
    if (retrievedValue !== testValue) {
      return {
        healthy: false,
        message: 'Redis set/get operation failed',
        timestamp: new Date().toISOString()
      };
    }
    
    // Clean up test key
    await redis.del(testKey);
    
    return {
      healthy: true,
      message: 'Redis connected and responsive',
      data: {
        ping: pong,
        host: redisConfig.host,
        port: redisConfig.port
      },
      timestamp: new Date().toISOString()
    };
    
  } catch (error) {
    return {
      healthy: false,
      message: `Redis error: ${error.message}`,
      error: error.message,
      timestamp: new Date().toISOString()
    };
  } finally {
    // Always close the connection
    if (redis) {
      try {
        await redis.disconnect();
      } catch (disconnectError) {
        console.warn('Warning: Error disconnecting Redis health check connection:', disconnectError.message);
      }
    }
  }
}

module.exports = checkRedis;
