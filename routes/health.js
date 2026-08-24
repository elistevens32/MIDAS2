const pool = require('../config/dbConfig');
const redis = require('../config/redisConfig');

// Health check configuration
const healthConfig = {
  timeout: 5000, // 5 second timeout for health checks
  memoryThreshold: 0.9, // 90% memory usage threshold
  responseTimeThreshold: 2000, // 2 second response time threshold
  errorRateThreshold: 0.1 // 10% error rate threshold
};

async function buildCoreHealthSummary() {
  const startTime = Date.now();
  const health = {
    status: 'healthy',
    timestamp: new Date().toISOString(),
    version: process.env.MIDAS_VERSION || '1.0',
    environment: process.env.NODE_ENV || 'development',
    uptime: process.uptime(),
    checks: {}
  };

  // Run all health checks in parallel
  const [databaseHealth, redisHealth, memoryHealth, systemHealth, tradeHubHealth] = await Promise.allSettled([
    checkDatabaseHealth(),
    checkRedisHealth(),
    checkMemoryHealth(),
    checkSystemHealth(),
    checkTradeHubHealth()
  ]);

  // Process health check results
  health.checks.database = databaseHealth.status === 'fulfilled' 
    ? databaseHealth.value 
    : { status: 'unhealthy', error: databaseHealth.reason?.message || 'Unknown error' };

  health.checks.redis = redisHealth.status === 'fulfilled'
    ? redisHealth.value
    : { status: 'unhealthy', error: redisHealth.reason?.message || 'Unknown error' };

  health.checks.memory = memoryHealth.status === 'fulfilled' 
    ? memoryHealth.value 
    : { status: 'unhealthy', error: memoryHealth.reason?.message || 'Unknown error' };

  health.checks.system = systemHealth.status === 'fulfilled' 
    ? systemHealth.value 
    : { status: 'unhealthy', error: systemHealth.reason?.message || 'Unknown error' };

  // Phase 6: Trade Hub health check (only if in trading mode)
  if (process.env.TRADING_MODE === 'paper' || process.env.TRADING_MODE === 'live') {
    health.checks.tradeHub = tradeHubHealth.status === 'fulfilled'
      ? tradeHubHealth.value
      : { status: 'unhealthy', error: tradeHubHealth.reason?.message || 'Unknown error' };
  }

  // Determine overall health status
  const unhealthyChecks = Object.values(health.checks).filter(check => check.status !== 'healthy');
  if (unhealthyChecks.length > 0) {
    health.status = unhealthyChecks.some(check => check.status === 'critical') ? 'critical' : 'unhealthy';
  }

  // Add response time
  health.responseTime = Date.now() - startTime;

  return health;
}

/**
 * Database health check
 */
async function checkDatabaseHealth() {
  const startTime = Date.now();
  
  try {
    // Test basic connectivity
    const result = await Promise.race([
      pool.query('SELECT 1 as test, NOW() as timestamp'),
      new Promise((_, reject) => 
        setTimeout(() => reject(new Error('Database query timeout')), healthConfig.timeout)
      )
    ]);

    const responseTime = Date.now() - startTime;
    
    // Check for active connections
    const connectionInfo = await pool.query(`
      SELECT 
        count(*) as total_connections,
        count(*) FILTER (WHERE state = 'active') as active_connections,
        count(*) FILTER (WHERE state = 'idle') as idle_connections
      FROM pg_stat_activity 
      WHERE datname = current_database()
    `);

    const connections = connectionInfo.rows[0];
    
    return {
      status: responseTime < healthConfig.responseTimeThreshold ? 'healthy' : 'warning',
      responseTime: `${responseTime}ms`,
      connections: {
        total: parseInt(connections.total_connections),
        active: parseInt(connections.active_connections),
        idle: parseInt(connections.idle_connections)
      },
      timestamp: result.rows[0].timestamp
    };

  } catch (error) {
    return {
      status: 'unhealthy',
      error: error.message,
      responseTime: 'timeout'
    };
  }
}

/**
 * Redis health check
 */
async function checkRedisHealth() {
  const startTime = Date.now();
  try {
    const result = await Promise.race([
      redis.ping(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Redis command timeout')), healthConfig.timeout))
    ]);
    const responseTime = Date.now() - startTime;
    return {
      status: responseTime < healthConfig.responseTimeThreshold ? 'healthy' : 'warning',
      responseTime: `${responseTime}ms`,
      ping: result
    };
  } catch (error) {
    return {
      status: 'unhealthy',
      error: error.message,
      responseTime: 'timeout'
    };
  }
}

/**
 * Memory health check
 */
async function checkMemoryHealth() {
  try {
    const mu = process.memoryUsage();
    const rssMb = Math.round(mu.rss / 1024 / 1024);
    const heapUsedMb = Math.round(mu.heapUsed / 1024 / 1024);
    const heapTotalMb = Math.round(mu.heapTotal / 1024 / 1024);
    const heapPct = heapTotalMb > 0 ? Math.round((heapUsedMb / heapTotalMb) * 100) : 0;
    const status = heapPct >= healthConfig.memoryThreshold * 100 ? 'warning' : 'healthy';
    return {
      status,
      usage: {
        heapUsed: `${heapUsedMb} MB`,
        heapTotal: `${heapTotalMb} MB`,
        heapPercentage: `${heapPct}%`,
        rss: `${rssMb} MB`
      }
    };
  } catch (error) {
    return { status: 'unhealthy', error: error.message };
  }
}

/**
 * Trade Hub health check
 * Phase 6: Emergency & Monitoring Layer
 */
async function checkTradeHubHealth() {
  try {
    // Only check if in trading mode
    if (process.env.TRADING_MODE !== 'paper' && process.env.TRADING_MODE !== 'live') {
      return {
        status: 'healthy',
        message: 'Not in trading mode'
      };
    }
    
    const { isConnected } = require('../ibkr/connection');
    const connected = isConnected();
    
    // Check watchdog heartbeat
    const watchdogHeartbeat = await redis.get('watchdog:heartbeat');
    const watchdogActive = watchdogHeartbeat ? (Date.now() - parseInt(watchdogHeartbeat, 10)) < 90000 : false;
    
    // Check trading disabled flag
    const tradingDisabled = await redis.get('trading:disabled');
    
    // Determine status
    let status = 'healthy';
    if (!connected) {
      status = 'unhealthy';
    } else if (!watchdogActive || tradingDisabled === 'true') {
      status = 'warning';
    }
    
    return {
      status,
      ibkr: {
        connected,
        tradingMode: process.env.TRADING_MODE || 'none'
      },
      watchdog: {
        active: watchdogActive,
        lastHeartbeat: watchdogHeartbeat ? parseInt(watchdogHeartbeat, 10) : null
      },
      trading: {
        disabled: tradingDisabled === 'true'
      }
    };
    
  } catch (error) {
    return {
      status: 'unhealthy',
      error: error.message
    };
  }
}

/**
 * System health check
 */
async function checkSystemHealth() {
  try {
    const cpuUsage = process.cpuUsage();
    const memoryUsage = process.memoryUsage();
    const loadAvg = require('os').loadavg();
    
    return {
      status: 'healthy',
      system: {
        platform: process.platform,
        arch: process.arch,
        nodeVersion: process.version,
        pid: process.pid
      },
      resources: {
        cpuUsage: {
          user: `${Math.round(cpuUsage.user / 1000)}ms`,
          system: `${Math.round(cpuUsage.system / 1000)}ms`
        },
        loadAverage: {
          '1min': loadAvg[0].toFixed(2),
          '5min': loadAvg[1].toFixed(2),
          '15min': loadAvg[2].toFixed(2)
        },
        memory: {
          rss: `${Math.round(memoryUsage.rss / 1024 / 1024)} MB`,
          heapTotal: `${Math.round(memoryUsage.heapTotal / 1024 / 1024)} MB`,
          heapUsed: `${Math.round(memoryUsage.heapUsed / 1024 / 1024)} MB`,
          external: `${Math.round(memoryUsage.external / 1024 / 1024)} MB`
        }
      }
    };

  } catch (error) {
    return {
      status: 'unhealthy',
      error: error.message
    };
  }
}

/**
 * Execute readiness check for critical dependencies
 */
async function runReadinessCheck() {
  const [dbReady] = await Promise.allSettled([
    pool.query('SELECT 1')
  ]);

  return {
    ready: dbReady.status === 'fulfilled',
    timestamp: new Date().toISOString(),
    checks: {
      database: dbReady.status === 'fulfilled' ? 'ready' : 'not ready'
    }
  };
}

async function runLivenessCheck() {
  return {
    alive: true,
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    pid: process.pid
  };
}

module.exports = {
  healthConfig,
  buildCoreHealthSummary,
  checkDatabaseHealth,
  checkRedisHealth,
  checkMemoryHealth,
  checkSystemHealth,
  checkTradeHubHealth,
  runReadinessCheck,
  runLivenessCheck
};
