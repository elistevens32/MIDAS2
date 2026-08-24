#!/usr/bin/env node
/**
 * Redis Health CLI
 * Phase 12 – Consolidated Redis audit
 *
 * Covers:
 *  - Configuration checks (persistence, eviction policy, replication, version)
 *  - Memory utilisation & queue correlation
 *  - Connection resilience settings
 *  - Queue depth snapshot
 *
 * Usage:
 *   node scripts/audits/redis-health.js                # run all checks
 *   node scripts/audits/redis-health.js --memory       # run specific check(s)
 *   node scripts/audits/redis-health.js --checks=config,queues --json-only
 */

require('dotenv').config();

const fs = require('fs');
const path = require('path');

const redis = require('../../config/redisConfig');
const { collectQueueMetrics } = require('../../utils/metrics');
const { logger } = require('../../utils/logger');

const DEFAULT_CHECKS = ['config', 'memory', 'connection', 'queues'];

function parseArgs(argv = process.argv.slice(2)) {
  const options = {
    checks: new Set(),
    json: false,
    jsonOnly: false,
    outputPath: null,
    help: false
  };

  argv.forEach((arg) => {
    if (arg === '--json') {
      options.json = true;
    } else if (arg === '--json-only') {
      options.json = true;
      options.jsonOnly = true;
    } else if (arg === '--config' || arg === '--memory' || arg === '--connection' || arg === '--queues') {
      options.checks.add(arg.slice(2));
    } else if (arg.startsWith('--checks=')) {
      arg
        .slice('--checks='.length)
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
        .forEach((item) => options.checks.add(item));
    } else if (arg.startsWith('--output=')) {
      options.outputPath = arg.slice('--output='.length);
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    }
  });

  if (options.checks.size === 0) {
    DEFAULT_CHECKS.forEach((check) => options.checks.add(check));
  }

  return options;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return 'N/A';
  if (bytes === 0) return '0B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const index = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / Math.pow(1024, index)).toFixed(2)}${units[index]}`;
}

async function runConfigCheck() {
  const result = {
    status: 'healthy',
    warnings: [],
    errors: [],
    recommendations: [],
    details: {}
  };

  try {
    await redis.ping();
    result.details.connection = { status: 'healthy' };
  } catch (error) {
    result.status = 'error';
    const message = `Redis connection failed: ${error.message}`;
    result.errors.push(message);
    result.details.connection = { status: 'error', error: error.message };
    return result;
  }

  try {
    const appendonly = await redis.config('GET', 'appendonly');
    const appendonlyValue = appendonly[1];
    result.details.appendOnly = appendonlyValue;
    if (appendonlyValue !== 'yes') {
      result.status = 'error';
      const message = 'AOF persistence is disabled';
      result.errors.push(message);
      result.recommendations.push('Enable AOF persistence: CONFIG SET appendonly yes');
    }
  } catch (error) {
    const message = `Could not read appendonly config: ${error.message}`;
    result.status = result.status === 'healthy' ? 'warning' : result.status;
    result.warnings.push(message);
  }

  try {
    const policyConfig = await redis.config('GET', 'maxmemory-policy');
    const policy = policyConfig[1];
    result.details.memoryPolicy = policy;
    if (policy !== 'noeviction') {
      result.status = 'error';
      const message = `Memory policy is "${policy}" (expected "noeviction")`;
      result.errors.push(message);
      result.recommendations.push('Set memory policy: CONFIG SET maxmemory-policy noeviction');
    }
  } catch (error) {
    const message = `Could not read memory policy: ${error.message}`;
    result.status = result.status === 'healthy' ? 'warning' : result.status;
    result.warnings.push(message);
  }

  try {
    const replicationInfo = await redis.info('replication');
    const roleMatch = replicationInfo.match(/role:(\w+)/);
    const role = roleMatch ? roleMatch[1] : 'unknown';
    result.details.role = role;
    if (role === 'master') {
      const connectedSlavesMatch = replicationInfo.match(/connected_slaves:(\d+)/);
      const connectedSlaves = connectedSlavesMatch ? parseInt(connectedSlavesMatch[1], 10) : 0;
      result.details.connectedSlaves = connectedSlaves;
      if (connectedSlaves === 0) {
        result.status = result.status === 'healthy' ? 'warning' : result.status;
        result.warnings.push('Redis master has no replicas configured');
        result.recommendations.push('Consider configuring replication for high availability');
      }
    }
  } catch (error) {
    const message = `Could not fetch replication info: ${error.message}`;
    result.status = result.status === 'healthy' ? 'warning' : result.status;
    result.warnings.push(message);
  }

  try {
    const serverInfo = await redis.info('server');
    const versionMatch = serverInfo.match(/redis_version:([^\s]+)/);
    const version = versionMatch ? versionMatch[1] : 'unknown';
    result.details.version = version;
    const majorVersion = parseInt(version.split('.')[0], 10);
    if (!Number.isNaN(majorVersion) && majorVersion < 7) {
      result.status = result.status === 'healthy' ? 'warning' : result.status;
      result.warnings.push(`Redis version ${version} is older than 7.x`);
      result.recommendations.push('Plan upgrade to Redis 7.x or newer');
    }
  } catch (error) {
    const message = `Could not fetch Redis version: ${error.message}`;
    result.status = result.status === 'healthy' ? 'warning' : result.status;
    result.warnings.push(message);
  }

  return result;
}

async function runMemoryCheck() {
  const result = {
    status: 'healthy',
    warnings: [],
    errors: [],
    recommendations: [],
    details: {}
  };

  const WARNING_THRESHOLD = 0.75;
  const CRITICAL_THRESHOLD = 0.80;

  try {
    const memoryInfo = await redis.info('memory');
    const usedMatch = memoryInfo.match(/used_memory:(\d+)/);
    const maxMatch = memoryInfo.match(/maxmemory:(\d+)/);
    const humanMatch = memoryInfo.match(/used_memory_human:([^\s]+)/);

    if (usedMatch) {
      const usedBytes = parseInt(usedMatch[1], 10);
      const maxBytes = maxMatch ? parseInt(maxMatch[1], 10) : 0;
      const usagePct = maxBytes > 0 ? (usedBytes / maxBytes) : null;

      result.details.usedBytes = usedBytes;
      result.details.usedHuman = humanMatch ? humanMatch[1] : formatBytes(usedBytes);
      result.details.maxBytes = maxBytes;
      result.details.maxHuman = maxBytes > 0 ? formatBytes(maxBytes) : 'unlimited';
      result.details.usagePercentage = usagePct !== null ? usagePct * 100 : null;

      if (usagePct !== null) {
        if (usagePct >= CRITICAL_THRESHOLD) {
          result.status = 'critical';
          result.errors.push(`Memory usage ${ (usagePct * 100).toFixed(2) }% exceeds ${CRITICAL_THRESHOLD * 100}%`);
          result.recommendations.push('Increase Redis memory limit or prune historical job data immediately');
        } else if (usagePct >= WARNING_THRESHOLD) {
          result.status = 'warning';
          result.warnings.push(`Memory usage ${ (usagePct * 100).toFixed(2) }% exceeds ${WARNING_THRESHOLD * 100}% warning threshold`);
          result.recommendations.push('Review BullMQ job retention (removeOnComplete/removeOnFail) or expand memory');
        }
      } else {
        result.warnings.push('Max memory is unlimited; unable to calculate usage percentage');
      }
    }
  } catch (error) {
    result.status = 'error';
    const message = `Failed to fetch memory info: ${error.message}`;
    result.errors.push(message);
    return result;
  }

  try {
    const queueMetrics = await collectQueueMetrics();
    result.details.queueMetrics = queueMetrics;
  } catch (error) {
    result.warnings.push(`Failed to fetch queue metrics for correlation: ${error.message}`);
  }

  return result;
}

async function runConnectionCheck() {
  const result = {
    status: 'healthy',
    warnings: [],
    errors: [],
    recommendations: [],
    details: {}
  };

  try {
    const pingResult = await redis.ping();
    result.details.ping = pingResult;
  } catch (error) {
    result.status = 'error';
    const message = `Redis ping failed: ${error.message}`;
    result.errors.push(message);
    return result;
  }

  const options = redis.options || {};
  result.details.options = {
    maxRetriesPerRequest: options.maxRetriesPerRequest,
    enableOfflineQueue: options.enableOfflineQueue,
    connectTimeout: options.connectTimeout,
    commandTimeout: options.commandTimeout
  };

  if (options.maxRetriesPerRequest !== null && options.maxRetriesPerRequest !== undefined) {
    result.status = 'warning';
    result.warnings.push('maxRetriesPerRequest should be null for BullMQ workers');
    result.recommendations.push('Set maxRetriesPerRequest=null in Redis configuration');
  }

  if (options.enableOfflineQueue === false && process.env.NODE_ENV !== 'production') {
    result.warnings.push('Offline queue is disabled outside production');
  }

  result.details.status = redis.status;
  if (redis.status !== 'ready') {
    result.status = result.status === 'healthy' ? 'warning' : result.status;
    result.warnings.push(`Redis connection status is "${redis.status}"`);
  }

  return result;
}

async function runQueueCheck() {
  const result = {
    status: 'healthy',
    warnings: [],
    errors: [],
    recommendations: [],
    details: {}
  };

  try {
    const metrics = await collectQueueMetrics();
    result.details.metrics = metrics;

    let totalWaiting = 0;
    Object.values(metrics).forEach((queue) => {
      totalWaiting += queue.waiting || 0;
    });

    result.details.totalWaiting = totalWaiting;
    if (totalWaiting > 1000) {
      result.status = 'warning';
      result.warnings.push(`High backlog across queues: ${totalWaiting} waiting jobs`);
      result.recommendations.push('Investigate worker throughput or add capacity');
    }
  } catch (error) {
    result.status = 'error';
    result.errors.push(`Failed to collect queue metrics: ${error.message}`);
  }

  return result;
}

async function runRedisHealth(options = {}) {
  const checksToRun = options.checks ? Array.from(options.checks) : DEFAULT_CHECKS;
  const report = {
    timestamp: new Date().toISOString(),
    auditType: 'redis-health',
    status: 'healthy',
    checks: {},
    warnings: [],
    errors: [],
    recommendations: []
  };

  const statusOrder = { healthy: 0, warning: 1, error: 2, critical: 3 };

  try {
    for (const check of checksToRun) {
      let result;
      if (check === 'config') {
        result = await runConfigCheck();
      } else if (check === 'memory') {
        result = await runMemoryCheck();
      } else if (check === 'connection') {
        result = await runConnectionCheck();
      } else if (check === 'queues') {
        result = await runQueueCheck();
      } else {
        continue;
      }

      report.checks[check] = result;
      report.warnings.push(...(result.warnings || []));
      report.errors.push(...(result.errors || []));
      report.recommendations.push(...(result.recommendations || []));

      if (statusOrder[result.status] > statusOrder[report.status]) {
        report.status = result.status;
      }
    }
  } finally {
    try {
      await redis.quit();
    } catch (error) {
      logger.warn('Failed to close Redis connection after redis-health audit', {
        error: error.message
      });
    }
  }

  if (options.writeLog !== false) {
    try {
      const logsDir = path.resolve(__dirname, '../../logs');
      fs.mkdirSync(logsDir, { recursive: true });
      const timestamp = report.timestamp.replace(/[:.]/g, '-');
      const filePath = options.outputPath
        ? path.resolve(options.outputPath)
        : path.join(logsDir, `redis-health-${timestamp}.json`);
      fs.writeFileSync(filePath, JSON.stringify(report, null, 2), 'utf8');
      report.logFile = filePath;
    } catch (error) {
      logger.warn('Failed to write redis-health log file', { error: error.message });
    }
  }

  return {
    report,
    exitCode: report.status === 'critical' || report.status === 'error' ? 1 : 0
  };
}

function printUsage() {
  console.log(`
Redis Health CLI

Usage:
  node scripts/audits/redis-health.js [options]

Options:
  --config          Run configuration checks only
  --memory          Run memory checks only
  --connection      Run connection checks only
  --queues          Run queue backlog snapshot only
  --checks=a,b      Comma-separated list of checks to run
  --json            Output JSON report to stdout
  --json-only       Output JSON only (no console summary)
  --output=path     Write JSON report to specific path
  --help, -h        Show this help message

Checks default to all when no explicit option is provided.
`);
}

if (require.main === module) {
  const args = parseArgs();

  if (args.help) {
    printUsage();
    process.exit(0);
  }

  runRedisHealth({ checks: args.checks, writeLog: true })
    .then(({ report, exitCode }) => {
      if (args.json) {
        console.log(JSON.stringify(report, null, 2));
      }

      if (!args.jsonOnly) {
        console.log('='.repeat(60));
        console.log('Redis Health Summary');
        console.log('='.repeat(60));
        console.log(`Status: ${report.status.toUpperCase()}`);
        console.log(`Checks run: ${Object.keys(report.checks).join(', ')}`);
        if (report.logFile) {
          console.log(`Log file: ${report.logFile}`);
        }
        if (report.errors.length > 0) {
          console.log('\nErrors:');
          report.errors.forEach((err) => console.log(`  - ${err}`));
        }
        if (report.warnings.length > 0) {
          console.log('\nWarnings:');
          report.warnings.forEach((warn) => console.log(`  - ${warn}`));
        }
        if (report.recommendations.length > 0) {
          console.log('\nRecommendations:');
          report.recommendations.forEach((rec) => console.log(`  - ${rec}`));
        }
      }

      process.exit(exitCode);
    })
    .catch((error) => {
      console.error('Redis health audit failed:', error);
      process.exit(1);
    });
}

module.exports = {
  runRedisHealth,
  parseArgs
};


