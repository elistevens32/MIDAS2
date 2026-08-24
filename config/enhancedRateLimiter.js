/**
 * Phase 4: Enhanced Rate Limiting
 * 
 * Provides advanced rate limiting with per-endpoint configuration,
 * IP-based throttling, and adaptive rate limiting.
 */

const { createRateLimiter } = require('./jobRateLimiter');
const { securityMonitor } = require('../utils/securityMonitor');
const { logger } = require('../utils/logger');
const redis = require('./redisConfig');

/**
 * Enhanced rate limiter with adaptive thresholds
 */
class EnhancedRateLimiter {
  constructor() {
    this.rateLimiters = new Map();
    this.defaultConfig = {
      windowMs: 60 * 1000, // 1 minute
      max: 100,
      message: { success: false, error: 'Too many requests, please try again later' },
      standardHeaders: true,
      legacyHeaders: false
    };
  }

  /**
   * Create rate limiter for specific endpoint
   */
  createLimiter(options = {}) {
    const config = { ...this.defaultConfig, ...options };
    const key = `${config.prefix || 'rate_limit'}:${config.max}:${config.windowMs}`;
    
    if (this.rateLimiters.has(key)) {
      return this.rateLimiters.get(key);
    }

    const limiter = async (req, res, next) => {
      const clientIP = req.ip || req.connection.remoteAddress;
      
      try {
        const usageKey = `rate_limit:${config.prefix || 'global'}:${clientIP}`;
        
        // Get current usage
        const pipeline = redis.pipeline();
        pipeline.incr(usageKey);
        pipeline.pttl(usageKey);
        const results = await pipeline.exec();
        
        const count = results?.[0]?.[1] || 0;
        let ttl = results?.[1]?.[1];
        
        // Set TTL if not already set
        if (ttl === -1 || ttl === -2) {
          await redis.pexpire(usageKey, config.windowMs);
          ttl = config.windowMs;
        }
        
        // Set rate limit headers
        res.setHeader('X-RateLimit-Limit', config.max);
        res.setHeader('X-RateLimit-Remaining', Math.max(0, config.max - count));
        res.setHeader('X-RateLimit-Reset', String(Math.ceil(ttl / 1000)));
        
        // Check if limit exceeded
        if (count > config.max) {
          // Track rate limit hit
          await securityMonitor.trackEvent({
            type: 'rate_limit_hit',
            ip: clientIP,
            endpoint: req.path,
            count,
            limit: config.max,
            timestamp: new Date().toISOString()
          });
          
          logger.warn('Rate limit exceeded', {
            ip: clientIP,
            endpoint: req.path,
            count,
            limit: config.max
          });
          
          return res.status(429).json(config.message);
        }
        
        // Track successful request
        await securityMonitor.trackEvent({
          type: 'request_success',
          ip: clientIP,
          endpoint: req.path,
          timestamp: new Date().toISOString()
        });
        
        next();
      } catch (error) {
        logger.error('Rate limiter error', { error: error.message });
        // Fail open to prevent service disruption
        next();
      }
    };
    
    this.rateLimiters.set(key, limiter);
    return limiter;
  }

  /**
   * Create API endpoint rate limiter
   */
  createAPILimiter(options = {}) {
    return this.createLimiter({
      prefix: 'api',
      max: 200,
      windowMs: 60 * 1000,
      ...options
    });
  }

  /**
   * Create auth endpoint rate limiter (stricter)
   */
  createAuthLimiter() {
    return this.createLimiter({
      prefix: 'auth',
      max: 10,
      windowMs: 15 * 60 * 1000, // 15 minutes
      message: {
        success: false,
        error: 'Too many authentication attempts, please try again in 15 minutes'
      }
    });
  }

  /**
   * Create health check rate limiter (generous)
   */
  createHealthCheckLimiter() {
    return this.createLimiter({
      prefix: 'health',
      max: 1000,
      windowMs: 60 * 1000,
      message: {
        success: false,
        error: 'Health check rate limit exceeded'
      }
    });
  }

  /**
   * Create dashboard rate limiter
   */
  createDashboardLimiter() {
    return this.createLimiter({
      prefix: 'dashboard',
      max: 100,
      windowMs: 15 * 60 * 1000, // 15 minutes
      message: {
        success: false,
        error: 'Dashboard rate limit exceeded, please try again later'
      }
    });
  }
}

// Singleton instance
const enhancedRateLimiter = new EnhancedRateLimiter();

module.exports = enhancedRateLimiter;

