/**
 * Redis Health Check Provider
 *
 * Performs Redis diagnostics that can be reused by orchestrated flows.
 */

const redis = require('../../../config/redisConfig');
const moment = require('moment-timezone');
const { logger } = require('../../../utils/logger');
const alertManager = require('../../../services/alerting/alert-manager');

const TZ = 'America/New_York';
const DEFAULT_CHECKS = [
  'connection-test',
  'memory-usage',
  'key-count',
  'persistence-status'
];
const DEFAULT_MODE = 'light';
const LIGHT_SAMPLE_LIMIT = 200;
const FULL_SAMPLE_LIMIT = 1000;
const DEFAULT_SLOWLOG_LIMIT = 5;

const jobConfig = {
  name: 'redis-health-check',
  description: 'Comprehensive Redis health monitoring',
  queue: 'health-check-queue',
  cronExpression: '*/5 * * * *',
  data: {
    type: 'redis-health-check',
    checks: DEFAULT_CHECKS,
    mode: DEFAULT_MODE
  },
  options: {
    removeOnComplete: 20,
    removeOnFail: 10,
    attempts: 2,
    timeout: 30000
  }
};

async function safeCall(command, ...args) {
  try {
    return await redis.call(command, ...args);
  } catch (error) {
    logger.warn(`Redis command failed`, {
      command,
      args,
      error: error.message
    });
    return null;
  }
}

async function gatherConnectionMetrics() {
  const start = Date.now();
  let pong;
  let error = null;
  
  try {
    pong = await redis.ping();
  } catch (err) {
    error = err;
    pong = null;
  }
  
  const duration = Date.now() - start;
  const success = pong === 'PONG';

  // Phase 2: Alert on connection failure
  if (!success) {
    try {
      await alertManager.createAlert({
        type: 'redis-health-check-connection-failure',
        severity: 'critical',
        title: 'Redis Health Check - Connection Failed',
        message: `Redis connection test failed. Error: ${error?.message || 'Unknown error'}. Redis is not accessible. All Redis-dependent operations will fail.`,
        context: {
          provider: 'redis-health-check',
          check: 'connection-test',
          error: error?.message || 'Unknown error',
          responseTimeMs: duration,
          timestamp: moment().tz(TZ).toISOString()
        }
      });
    } catch (alertError) {
      logger.error('Failed to create Redis connection failure alert', {
        provider: 'redis-health-check',
        error: alertError.message
      });
    }
  }

  return {
    check: 'connection-test',
    success,
    response: pong,
    responseTimeMs: duration,
    error: error?.message,
    message: `Connection ${success ? 'successful' : 'failed'} (${duration}ms)`
  };
}

async function gatherMemoryUsage() {
  // Phase 2.1: Use INFO memory command instead of MEMORY USAGE (which requires a key)
  // This is consistent with other memory checks in the codebase
  let memoryUsageBytes = 0;
  try {
    const memoryInfo = await redis.info('memory');
    const usedMemoryMatch = memoryInfo.match(/used_memory:(\d+)/);
    memoryUsageBytes = usedMemoryMatch ? parseInt(usedMemoryMatch[1], 10) : 0;
    
    if (!usedMemoryMatch) {
      logger.warn('Could not parse used_memory from Redis INFO memory response', {
        provider: 'redis-health-check',
        check: 'memory-usage'
      });
    }
  } catch (error) {
    logger.error('Failed to retrieve Redis memory info', {
      provider: 'redis-health-check',
      check: 'memory-usage',
      error: error.message
    });
    // Return error state instead of throwing to allow other checks to continue
    return {
      check: 'memory-usage',
      success: false,
      error: error.message,
      message: `Failed to retrieve memory usage: ${error.message}`
    };
  }
  
  const [_, maxMemoryRaw] = await redis.config('get', 'maxmemory');
  const maxMemoryBytes = parseInt(maxMemoryRaw, 10) || 0;
  const percent = maxMemoryBytes > 0
    ? Math.round((memoryUsageBytes / maxMemoryBytes) * 10000) / 100
    : 0;

  const usedMemoryMB = Math.round(memoryUsageBytes / 1024 / 1024);
  const maxMemoryMB = Math.round(maxMemoryBytes / 1024 / 1024);

  // Phase 2: Alert on memory usage thresholds
  if (maxMemoryBytes > 0) {
    try {
      if (percent >= 85) {
        await alertManager.createAlert({
          type: 'redis-health-check-memory-critical',
          severity: 'critical',
          title: 'Redis Health Check - Memory Usage Critical',
          message: `Redis memory usage is at ${percent.toFixed(1)}% (${usedMemoryMB}MB of ${maxMemoryMB}MB). Memory usage exceeds 85% threshold. Redis may become unresponsive.`,
          context: {
            provider: 'redis-health-check',
            check: 'memory-usage',
            usagePercent: percent,
            usedMemoryMB,
            maxMemoryMB,
            timestamp: moment().tz(TZ).toISOString()
          }
        });
      } else if (percent >= 75) {
        await alertManager.createAlert({
          type: 'redis-health-check-memory-warning',
          severity: 'warning',
          title: 'Redis Health Check - Memory Usage High',
          message: `Redis memory usage is at ${percent.toFixed(1)}% (${usedMemoryMB}MB of ${maxMemoryMB}MB). Approaching critical threshold.`,
          context: {
            provider: 'redis-health-check',
            check: 'memory-usage',
            usagePercent: percent,
            usedMemoryMB,
            maxMemoryMB,
            timestamp: moment().tz(TZ).toISOString()
          }
        });
      }
    } catch (alertError) {
      logger.error('Failed to create Redis memory alert', {
        provider: 'redis-health-check',
        error: alertError.message
      });
    }
  }

  return {
    check: 'memory-usage',
    success: percent < 85, // soft warning threshold
    usedMemoryMB,
    maxMemoryMB,
    usagePercent: percent,
    message: `Memory usage at ${percent}% (${usedMemoryMB}MB of ${maxMemoryBytes > 0 ? maxMemoryMB : 'unbounded'}MB)`
  };
}

async function sampleKeyPatterns(mode) {
  const sampleLimit = mode === 'full' ? FULL_SAMPLE_LIMIT : LIGHT_SAMPLE_LIMIT;
  const keyStats = {};
  let sampled = 0;
  let cursor = '0';

  const totalKeys = await redis.dbsize();

  do {
    const [nextCursor, keys] = await redis.scan(cursor, 'COUNT', Math.min(200, sampleLimit));
    cursor = nextCursor;

    for (const key of keys) {
      sampled += 1;
      const prefix = key.includes(':') ? key.split(':')[0] : key;
      keyStats[prefix] = (keyStats[prefix] || 0) + 1;
      if (sampled >= sampleLimit) {
        cursor = '0';
        break;
      }
    }
  } while (cursor !== '0');

  return {
    check: 'key-count',
    success: true,
    totalKeys,
    sampledKeys: sampled,
    sampleLimit,
    keyPatterns: Object.keys(keyStats).length,
    keyStats,
    message: `Total keys: ${totalKeys}, sampled ${sampled} keys for distribution`
  };
}

async function gatherPersistenceStatus() {
  let error = null;
  let persistenceInfo, appendOnlyConfig, saveConfig;
  
  try {
    persistenceInfo = await redis.info('persistence');
    appendOnlyConfig = await redis.config('get', 'appendonly');
    saveConfig = await redis.config('get', 'save');
  } catch (err) {
    error = err;
  }

  if (error) {
    // Phase 2: Alert on persistence check failure
    try {
      await alertManager.createAlert({
        type: 'redis-health-check-persistence-failure',
        severity: 'critical',
        title: 'Redis Health Check - Persistence Status Failed',
        message: `Redis persistence check failed. Error: ${error.message}. Cannot verify data persistence configuration.`,
        context: {
          provider: 'redis-health-check',
          check: 'persistence-status',
          error: error.message,
          timestamp: moment().tz(TZ).toISOString()
        }
      });
    } catch (alertError) {
      logger.error('Failed to create Redis persistence failure alert', {
        provider: 'redis-health-check',
        error: alertError.message
      });
    }
    
    return {
      check: 'persistence-status',
      success: false,
      error: error.message,
      message: `Persistence check failed: ${error.message}`
    };
  }

  const lines = persistenceInfo.split('\r\n');
  const lastSaveLine = lines.find((line) => line.startsWith('rdb_last_save_time:'));
  const lastSaveEpoch = lastSaveLine ? parseInt(lastSaveLine.split(':')[1], 10) : null;

  return {
    check: 'persistence-status',
    success: true,
    appendOnly: appendOnlyConfig?.[1] === 'yes',
    saveConfig: saveConfig?.[1] || '',
    lastSaveTime: lastSaveEpoch ? new Date(lastSaveEpoch * 1000).toISOString() : null,
    message: `Persistence: AOF ${appendOnlyConfig?.[1] === 'yes' ? 'enabled' : 'disabled'}, save config "${saveConfig?.[1] || 'disabled'}"`
  };
}

async function gatherLatencyMetrics() {
  const latencyLatest = await safeCall('LATENCY', 'LATEST');
  const latencyDoctor = await safeCall('LATENCY', 'DOCTOR');

  if (!latencyLatest && !latencyDoctor) {
    return {
      check: 'latency-diagnostics',
      success: false,
      message: 'Latency diagnostics unavailable (command failed)'
    };
  }

  const formattedLatest = Array.isArray(latencyLatest)
    ? latencyLatest.map(([event, timestamp, latency]) => ({
        event,
        latestTs: timestamp,
        latestISO: new Date(timestamp * 1000).toISOString(),
        latencyMs: latency
      }))
    : [];

  return {
    check: 'latency-diagnostics',
    success: true,
    latestEvents: formattedLatest,
    doctorReport: latencyDoctor,
    message: 'Latency diagnostics collected'
  };
}

async function gatherSlowLog(limit = DEFAULT_SLOWLOG_LIMIT) {
  const slowlog = await safeCall('SLOWLOG', 'GET', limit);

  if (!slowlog) {
    return {
      check: 'slowlog-summary',
      success: false,
      message: 'Slowlog not available'
    };
  }

  const entries = slowlog.map(([id, timestamp, duration, command]) => ({
    id,
    timestamp,
    isoTime: new Date(timestamp * 1000).toISOString(),
    durationMicros: duration,
    command: Array.isArray(command) ? command.join(' ') : command
  }));

  return {
    check: 'slowlog-summary',
    success: true,
    entries,
    message: `Retrieved ${entries.length} slowlog entries`
  };
}

async function runChecks(options = {}) {
  const checks = Array.isArray(options.checks) && options.checks.length > 0
    ? options.checks
    : DEFAULT_CHECKS;
  const mode = (options.mode || DEFAULT_MODE).toLowerCase();
  const includeLatency = options.includeLatency !== false;
  const includeSlowlog = options.includeSlowlog !== false;

  const start = Date.now();
  const results = [];

  logger.info('Redis health check starting', {
    provider: 'redis-health-check',
    mode,
    checks
  });

  try {
    if (checks.includes('connection-test')) {
      results.push(await gatherConnectionMetrics());
    }

    if (checks.includes('memory-usage')) {
      results.push(await gatherMemoryUsage());
    }

    if (checks.includes('key-count')) {
      results.push(await sampleKeyPatterns(mode));
    }

    if (checks.includes('persistence-status')) {
      results.push(await gatherPersistenceStatus());
    }

    if (includeLatency) {
      results.push(await gatherLatencyMetrics());
    }

    if (includeSlowlog) {
      results.push(await gatherSlowLog(options.slowlogLimit || DEFAULT_SLOWLOG_LIMIT));
    }

    const totalTime = Date.now() - start;
    const passedChecks = results.filter((item) => item.success !== false).length;
    const failedChecks = results.length - passedChecks;

    // Phase 2: Alert on excessive key count
    const keyCountResult = results.find(r => r.check === 'key-count');
    if (keyCountResult && keyCountResult.totalKeys > 100000) {
      try {
        await alertManager.createAlert({
          type: 'redis-health-check-key-count-excessive',
          severity: 'warning',
          title: 'Redis Health Check - Excessive Key Count',
          message: `Redis contains ${keyCountResult.totalKeys} keys. This may indicate memory pressure or inefficient key management.`,
          context: {
            provider: 'redis-health-check',
            check: 'key-count',
            totalKeys: keyCountResult.totalKeys,
            sampledKeys: keyCountResult.sampledKeys,
            keyPatterns: keyCountResult.keyPatterns,
            timestamp: moment().tz(TZ).toISOString()
          }
        });
      } catch (alertError) {
        logger.error('Failed to create Redis key count alert', {
          provider: 'redis-health-check',
          error: alertError.message
        });
      }
    }

    // Phase 2: Alert on partial failure
    if (failedChecks > 0 && failedChecks < results.length) {
      try {
        const failedChecksList = results.filter(r => r.success === false).map(r => r.check);
        await alertManager.createAlert({
          type: 'redis-health-check-partial-failure',
          severity: 'warning',
          title: 'Redis Health Check - Partial Check Failure',
          message: `Redis health check completed with ${failedChecks} of ${results.length} checks failing. Some health metrics are unavailable.`,
          context: {
            provider: 'redis-health-check',
            failedCount: failedChecks,
            totalCount: results.length,
            failedChecks: failedChecksList,
            results,
            timestamp: moment().tz(TZ).toISOString()
          }
        });
      } catch (alertError) {
        logger.error('Failed to create Redis partial failure alert', {
          provider: 'redis-health-check',
          error: alertError.message
        });
      }
    }

    const summary = {
      success: failedChecks === 0,
      checksPerformed: results.length,
      checksPassed: passedChecks,
      checksFailed: failedChecks,
      totalTimeMs: totalTime,
      timestamp: moment().tz(TZ).toISOString(),
      results,
      mode
    };

    logger.info('Redis health check completed', {
      provider: 'redis-health-check',
      duration: totalTime,
      failedChecks,
      mode
    });

    return summary;
  } catch (error) {
    logger.error('Redis health check failed', {
      provider: 'redis-health-check',
      error: error.message
    });
    throw error;
  }
}

async function processJob(job) {
  const jobData = job?.data || {};

  try {
    return await runChecks(jobData);
  } catch (error) {
    logger.error('Redis health check worker failed', {
      provider: 'redis-health-check',
      error: error.message
    });
    throw error;
  }
}

module.exports = {
  jobConfig,
  processJob,
  runChecks
};
