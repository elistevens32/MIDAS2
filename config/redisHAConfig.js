/**
 * Phase 4: Redis High Availability Configuration
 * 
 * Provides Redis Sentinel and Cluster configuration for production
 * high availability and failover capabilities.
 */

const Redis = require('ioredis');
const { logger } = require('../utils/logger');

// Phase 4: Redis Sentinel Configuration
class RedisHAConfig {
  constructor() {
    this.environment = process.env.NODE_ENV || 'development';
    this.sentinelConfig = this.getSentinelConfig();
    this.clusterConfig = this.getClusterConfig();
  }

  getSentinelConfig() {
    if (this.environment === 'production') {
      return {
        sentinels: [
          { host: process.env.REDIS_SENTINEL_1_HOST || '127.0.0.1', port: process.env.REDIS_SENTINEL_1_PORT || 26379 },
          { host: process.env.REDIS_SENTINEL_2_HOST || '127.0.0.1', port: process.env.REDIS_SENTINEL_2_PORT || 26380 },
          { host: process.env.REDIS_SENTINEL_3_HOST || '127.0.0.1', port: process.env.REDIS_SENTINEL_3_PORT || 26381 }
        ],
        name: process.env.REDIS_MASTER_NAME || 'mymaster',
        // Treat empty strings as undefined
        password: (process.env.REDIS_PASSWORD && process.env.REDIS_PASSWORD.trim() !== '') 
          ? process.env.REDIS_PASSWORD 
          : undefined,
        db: process.env.REDIS_DB || 0,
        retryDelayOnFailover: 100,
        maxRetriesPerRequest: 3,
        lazyConnect: true,
        keepAlive: 30000,
        connectTimeout: 10000,
        commandTimeout: 5000,
        retryDelayOnClusterDown: 300,
        enableOfflineQueue: false,
        maxLoadingTimeout: 10000
      };
    }
    
    // Development fallback to single Redis instance
    return null;
  }

  getClusterConfig() {
    if (this.environment === 'production' && process.env.REDIS_CLUSTER_ENABLED === 'true') {
      return {
        clusterRetryDelayOnFailover: 100,
        clusterRetryDelayOnClusterDown: 300,
        clusterMaxRedirections: 16,
        clusterRetryDelayOnFailover: 100,
        enableOfflineQueue: false,
        maxLoadingTimeout: 10000,
        lazyConnect: true,
        keepAlive: 30000,
        connectTimeout: 10000,
        commandTimeout: 5000,
        retryDelayOnFailover: 100,
        maxRetriesPerRequest: 3,
        // Treat empty strings as undefined
        password: (process.env.REDIS_PASSWORD && process.env.REDIS_PASSWORD.trim() !== '') 
          ? process.env.REDIS_PASSWORD 
          : undefined,
        db: process.env.REDIS_DB || 0
      };
    }
    
    return null;
  }

  createConnection() {
    try {
      // Try Sentinel first if configured
      if (this.sentinelConfig) {
        logger.info('Creating Redis Sentinel connection', {
          type: 'redis_connection',
          mode: 'sentinel',
          sentinels: this.sentinelConfig.sentinels.length
        });
        
        return new Redis(this.sentinelConfig);
      }
      
      // Try Cluster if configured
      if (this.clusterConfig) {
        const clusterNodes = process.env.REDIS_CLUSTER_NODES?.split(',') || [
          '127.0.0.1:7000',
          '127.0.0.1:7001',
          '127.0.0.1:7002'
        ];
        
        logger.info('Creating Redis Cluster connection', {
          type: 'redis_connection',
          mode: 'cluster',
          nodes: clusterNodes.length
        });
        
        return new Redis.Cluster(clusterNodes, this.clusterConfig);
      }
      
      // Fallback to single instance
      logger.info('Creating single Redis connection', {
        type: 'redis_connection',
        mode: 'single'
      });
      
      return new Redis({
        host: process.env.REDIS_HOST || '127.0.0.1',
        port: process.env.REDIS_PORT || 6379,
        // Treat empty strings as undefined
        password: (process.env.REDIS_PASSWORD && process.env.REDIS_PASSWORD.trim() !== '') 
          ? process.env.REDIS_PASSWORD 
          : undefined,
        db: process.env.REDIS_DB || 0,
        retryDelayOnFailover: 100,
        maxRetriesPerRequest: 3,
        lazyConnect: true,
        keepAlive: 30000,
        connectTimeout: 10000,
        commandTimeout: 5000,
        enableOfflineQueue: false
      });
      
    } catch (error) {
      logger.error('Failed to create Redis connection', {
        type: 'redis_connection_error',
        error: error.message,
        environment: this.environment
      });
      throw error;
    }
  }

  // Health check for Redis HA setup
  async checkHealth(redis) {
    try {
      const startTime = Date.now();
      const pong = await redis.ping();
      const responseTime = Date.now() - startTime;
      
      const health = {
        status: pong === 'PONG' ? 'healthy' : 'unhealthy',
        responseTime: responseTime,
        mode: this.sentinelConfig ? 'sentinel' : this.clusterConfig ? 'cluster' : 'single',
        timestamp: new Date().toISOString()
      };
      
      if (this.sentinelConfig) {
        // Additional Sentinel-specific health checks
        try {
          const info = await redis.info('replication');
          health.master = info.includes('role:master');
          health.slaves = info.match(/connected_slaves:(\d+)/)?.[1] || '0';
        } catch (infoError) {
          health.infoError = infoError.message;
        }
      }
      
      logger.info('Redis health check completed', {
        type: 'redis_health',
        ...health
      });
      
      return health;
    } catch (error) {
      logger.error('Redis health check failed', {
        type: 'redis_health_error',
        error: error.message
      });
      
      return {
        status: 'unhealthy',
        error: error.message,
        mode: this.sentinelConfig ? 'sentinel' : this.clusterConfig ? 'cluster' : 'single',
        timestamp: new Date().toISOString()
      };
    }
  }

  // Failover monitoring
  setupFailoverMonitoring(redis) {
    if (this.sentinelConfig) {
      redis.on('+switch-master', (master) => {
        logger.warn('Redis master switched', {
          type: 'redis_failover',
          event: 'master_switch',
          master: master
        });
      });
      
      redis.on('+sentinel', (sentinel) => {
        logger.info('Redis sentinel added', {
          type: 'redis_failover',
          event: 'sentinel_added',
          sentinel: sentinel
        });
      });
      
      redis.on('-sentinel', (sentinel) => {
        logger.warn('Redis sentinel removed', {
          type: 'redis_failover',
          event: 'sentinel_removed',
          sentinel: sentinel
        });
      });
    }
    
    redis.on('error', (error) => {
      logger.error('Redis connection error', {
        type: 'redis_error',
        error: error.message,
        code: error.code
      });
    });
    
    redis.on('connect', () => {
      logger.info('Redis connected', {
        type: 'redis_connection',
        event: 'connected'
      });
    });
    
    redis.on('ready', () => {
      logger.info('Redis ready', {
        type: 'redis_connection',
        event: 'ready'
      });
    });
    
    redis.on('close', () => {
      logger.warn('Redis connection closed', {
        type: 'redis_connection',
        event: 'closed'
      });
    });
  }
}

// Create singleton instance
const redisHAConfig = new RedisHAConfig();

module.exports = {
  RedisHAConfig,
  redisHAConfig
};
