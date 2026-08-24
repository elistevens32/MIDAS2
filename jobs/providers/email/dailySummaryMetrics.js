/**
 * Daily Summary Metrics Helpers
 *
 * Centralises the logic for retrieving, aggregating, and persisting
 * metrics related to the daily summary email flow. The exports from this
 * module are used by the Express metrics routes, queue processors, and
 * audit scripts.
 */

const moment = require('moment-timezone');
const pool = require('../../../config/dbConfig');
const redis = require('../../../config/redisConfig');
const { logger } = require('../../../utils/logger');
const {
  getDailyFlowExecutions,
  getDailyFailedJobs,
  aggregateSummaryData
} = require('./dailySummaryData');

const TZ = 'America/New_York';
const FLOW_NAME = 'daily-summary-email-flow';
const METRICS_KEY_PREFIX = 'daily_summary_email:metrics';

function getSingleDayRange(date) {
  const base = date
    ? moment.tz(date, TZ)
    : moment.tz(TZ);

  if (!base.isValid()) {
    throw new Error('Invalid date supplied');
  }

  const start = base.clone().startOf('day');
  const end = start.clone().add(1, 'day');

  return {
    start,
    end,
    startUtc: start.clone().utc().toDate(),
    endUtc: end.clone().utc().toDate(),
    dateKey: start.format('YYYY-MM-DD'),
    displayDate: start.format('MMMM D, YYYY')
  };
}

function getRange(fromDate, toDate) {
  const startRange = getSingleDayRange(fromDate);
  const endRange = toDate ? getSingleDayRange(toDate) : startRange;

  return {
    startUtc: startRange.startUtc,
    endUtc: endRange.endUtc,
    startDisplay: startRange.displayDate,
    endDisplay: endRange.displayDate,
    start: startRange.start,
    end: endRange.end
  };
}

function toNumber(value) {
  if (value === null || value === undefined) return 0;
  const num = Number(value);
  return Number.isNaN(num) ? 0 : num;
}

function parseExecutionResult(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch (_) {
    return null;
  }
}

async function getLatestExecution() {
  const query = `
    SELECT
      id,
      flow_id,
      flow_name,
      execution_id,
      flow_start_time,
      flow_end_time,
      execution_status,
      providers_completed,
      providers_failed,
      providers_total,
      total_jobs_created,
      total_jobs_completed,
      total_jobs_failed,
      execution_result
    FROM flow_execution_history
    WHERE flow_name = $1
    ORDER BY flow_start_time DESC
    LIMIT 1
  `;

  try {
    const result = await pool.query(query, [FLOW_NAME]);
    const record = result.rows[0];
    if (!record) return null;

    return {
      ...record,
      flow_start_time: moment(record.flow_start_time).tz(TZ).format('YYYY-MM-DD HH:mm:ss z'),
      flow_end_time: record.flow_end_time
        ? moment(record.flow_end_time).tz(TZ).format('YYYY-MM-DD HH:mm:ss z')
        : null,
      execution_result: parseExecutionResult(record.execution_result)
    };
  } catch (error) {
    logger.warn('Failed to fetch latest daily summary execution', {
      type: 'daily_summary_latest_execution_error',
      error: error.message
    });
    return null;
  }
}

async function getConsecutiveFailures(limit = 30) {
  const query = `
    SELECT execution_status
    FROM flow_execution_history
    WHERE flow_name = $1
    ORDER BY flow_start_time DESC
    LIMIT $2
  `;

  try {
    const result = await pool.query(query, [FLOW_NAME, limit]);
    let count = 0;
    for (const row of result.rows) {
      if (row.execution_status === 'completed') break;
      count += 1;
    }
    return count;
  } catch (error) {
    logger.warn('Failed to calculate consecutive failures', {
      type: 'daily_summary_consecutive_failures_error',
      error: error.message
    });
    return 0;
  }
}

async function getFlowExecutionsBetween(startUtc, endUtc) {
  const query = `
    SELECT
      id,
      flow_id,
      flow_name,
      execution_id,
      flow_start_time,
      flow_end_time,
      execution_status,
      status,
      providers_completed,
      providers_failed,
      providers_total,
      total_jobs_created,
      total_jobs_completed,
      total_jobs_failed,
      execution_result
    FROM flow_execution_history
    WHERE flow_name = $1
      AND flow_start_time >= $2
      AND flow_start_time < $3
    ORDER BY flow_start_time DESC
  `;

  const result = await pool.query(query, [FLOW_NAME, startUtc, endUtc]);
  return result.rows.map((row) => ({
    ...row,
    execution_result: parseExecutionResult(row.execution_result)
  }));
}

async function fetchRedisSnapshot(key) {
  try {
    const snapshot = await redis.hgetall(key);
    if (!snapshot || Object.keys(snapshot).length === 0) return {};
    return Object.entries(snapshot).reduce((acc, [field, value]) => {
      acc[field] = toNumber(value);
      return acc;
    }, {});
  } catch (error) {
    logger.warn('Failed to read daily summary metrics from Redis', {
      type: 'daily_summary_redis_read_error',
      error: error.message
    });
    return {};
  }
}

async function getMetricsSummary(date = null) {
  const range = getSingleDayRange(date);

  const summaryQuery = `
    SELECT
      COUNT(*)::INT AS total_executions,
      COUNT(*) FILTER (WHERE execution_status = 'completed')::INT AS successful_executions,
      COUNT(*) FILTER (WHERE execution_status <> 'completed')::INT AS failed_executions,
      COALESCE(AVG(execution_duration_ms), 0)::FLOAT AS average_duration_ms,
      COALESCE(SUM(total_jobs_created), 0)::INT AS total_jobs_created,
      COALESCE(SUM(total_jobs_completed), 0)::INT AS total_jobs_completed,
      COALESCE(SUM(total_jobs_failed), 0)::INT AS total_jobs_failed
    FROM flow_execution_history
    WHERE flow_name = $1
      AND flow_start_time >= $2
      AND flow_start_time < $3
  `;

  let dbSummary = {
    total_executions: 0,
    successful_executions: 0,
    failed_executions: 0,
    average_duration_ms: 0,
    total_jobs_created: 0,
    total_jobs_completed: 0,
    total_jobs_failed: 0
  };

  try {
    const result = await pool.query(summaryQuery, [
      FLOW_NAME,
      range.startUtc,
      range.endUtc
    ]);
    if (result.rows[0]) {
      dbSummary = result.rows[0];
    }
  } catch (error) {
    logger.warn('Failed to load daily summary metrics from database', {
      type: 'daily_summary_db_summary_error',
      error: error.message
    });
  }

  let summaryData = null;
  try {
    const [executions, failedJobs] = await Promise.all([
      getDailyFlowExecutions(date),
      getDailyFailedJobs(date)
    ]);
    summaryData = aggregateSummaryData(executions, failedJobs);
  } catch (error) {
    logger.warn('Failed to build detailed daily summary data', {
      type: 'daily_summary_aggregate_error',
      error: error.message
    });
  }

  const redisKey = `${METRICS_KEY_PREFIX}:${range.dateKey}`;
  const redisSnapshot = await fetchRedisSnapshot(redisKey);
  const latestExecution = await getLatestExecution();
  const consecutiveFailures = await getConsecutiveFailures();

  const totalExecutions = toNumber(dbSummary.total_executions);
  const successfulExecutions = toNumber(dbSummary.successful_executions);
  const failedExecutions = toNumber(dbSummary.failed_executions);
  const successRate = totalExecutions > 0
    ? (successfulExecutions / totalExecutions) * 100
    : 0;

  return {
    range: {
      start: range.startUtc.toISOString(),
      end: range.endUtc.toISOString(),
      date: range.displayDate
    },
    totals: {
      totalExecutions,
      successfulExecutions,
      failedExecutions,
      successRate,
      averageDurationMs: toNumber(dbSummary.average_duration_ms)
    },
    jobs: {
      totalJobsCreated: toNumber(dbSummary.total_jobs_created),
      totalJobsCompleted: toNumber(dbSummary.total_jobs_completed),
      totalJobsFailed: toNumber(dbSummary.total_jobs_failed)
    },
    redisSnapshot,
    consecutiveFailures,
    latestExecution,
    summary: summaryData,
    generatedAt: new Date().toISOString()
  };
}

async function getExecutionMetrics(fromDate, toDate = null) {
  const range = getRange(fromDate, toDate);

  const summaryQuery = `
    SELECT
      COUNT(*)::INT AS total_executions,
      COUNT(*) FILTER (WHERE execution_status = 'completed')::INT AS successful_executions,
      COUNT(*) FILTER (WHERE execution_status <> 'completed')::INT AS failed_executions,
      COALESCE(AVG(execution_duration_ms), 0)::FLOAT AS average_duration_ms,
      COALESCE(SUM(total_jobs_created), 0)::INT AS total_jobs_created,
      COALESCE(SUM(total_jobs_completed), 0)::INT AS total_jobs_completed,
      COALESCE(SUM(total_jobs_failed), 0)::INT AS total_jobs_failed
    FROM flow_execution_history
    WHERE flow_name = $1
      AND flow_start_time >= $2
      AND flow_start_time < $3
  `;

  const result = await pool.query(summaryQuery, [
    FLOW_NAME,
    range.startUtc,
    range.endUtc
  ]);

  const summary = result.rows[0] || {};
  const totalExecutions = toNumber(summary.total_executions);
  const successfulExecutions = toNumber(summary.successful_executions);
  const failedExecutions = toNumber(summary.failed_executions);
  const successRate = totalExecutions > 0
    ? (successfulExecutions / totalExecutions) * 100
    : 0;

  const executions = await getFlowExecutionsBetween(range.startUtc, range.endUtc);
  const history = executions.map((execution) => ({
    id: execution.id,
    flow_id: execution.flow_id,
    flow_name: execution.flow_name,
    execution_id: execution.execution_id,
    status: execution.execution_status,
    startedAt: moment(execution.flow_start_time).tz(TZ).format('YYYY-MM-DD HH:mm:ss z'),
    endedAt: execution.flow_end_time
      ? moment(execution.flow_end_time).tz(TZ).format('YYYY-MM-DD HH:mm:ss z')
      : null,
    providers_completed: execution.providers_completed || 0,
    providers_failed: execution.providers_failed || 0,
    providers_total: execution.providers_total || 0,
    total_jobs_created: execution.total_jobs_created || 0,
    total_jobs_completed: execution.total_jobs_completed || 0,
    total_jobs_failed: execution.total_jobs_failed || 0,
    execution_result: execution.execution_result
  }));

  const consecutiveFailures = await getConsecutiveFailures();

  return {
    range: {
      start: range.startUtc.toISOString(),
      end: range.endUtc.toISOString(),
      display: range.startDisplay === range.endDisplay
        ? range.startDisplay
        : `${range.startDisplay} - ${range.endDisplay}`
    },
    totals: {
      totalExecutions,
      successfulExecutions,
      failedExecutions,
      successRate,
      averageDurationMs: toNumber(summary.average_duration_ms)
    },
    jobs: {
      totalJobsCreated: toNumber(summary.total_jobs_created),
      totalJobsCompleted: toNumber(summary.total_jobs_completed),
      totalJobsFailed: toNumber(summary.total_jobs_failed)
    },
    consecutiveFailures,
    history,
    generatedAt: new Date().toISOString()
  };
}

async function trackExecutionMetrics(result = {}, options = {}) {
  const dateKey = getSingleDayRange(new Date()).dateKey;
  const key = `${METRICS_KEY_PREFIX}:${dateKey}`;

  try {
    const multi = redis.multi();
    multi.hincrby(key, 'totalExecutions', 1);
    multi.hincrbyfloat(key, 'totalDurationMs', toNumber(result.duration));
    multi.hset(key, 'lastExecutionAt', new Date().toISOString());

    if (result.success === true || result.emailSent === true) {
      multi.hincrby(key, 'successfulExecutions', 1);
      multi.hset(key, 'lastStatus', 'success');
      multi.hset(key, 'consecutiveFailures', 0);
    } else if (!result.skipped) {
      multi.hincrby(key, 'failedExecutions', 1);
      multi.hincrby(key, 'consecutiveFailures', 1);
      multi.hset(key, 'lastStatus', 'failed');
    } else {
      multi.hset(key, 'lastStatus', 'skipped');
    }

    if (options.retryAttempts) {
      multi.hincrby(key, 'retryAttempts', toNumber(options.retryAttempts));
    }

    multi.expire(key, 7 * 24 * 60 * 60);
    await multi.exec();
  } catch (error) {
    logger.warn('Failed to persist daily summary metrics to Redis', {
      type: 'daily_summary_redis_write_error',
      error: error.message
    });
  }
}

async function checkAndAlert(result, options = {}) {
  const failureThreshold = options.failureThreshold || 3;
  const dateKey = getSingleDayRange(new Date()).dateKey;
  const key = `${METRICS_KEY_PREFIX}:${dateKey}`;

  try {
    let consecutiveFailures = 0;

    if (result.success === true || result.emailSent === true) {
      await redis.hset(key, 'consecutiveFailures', 0);
    } else if (!result.skipped) {
      consecutiveFailures = await redis.hincrby(key, 'consecutiveFailures', 1);
    }

    if (consecutiveFailures >= failureThreshold) {
      logger.warn('Daily summary email consecutive failures threshold reached', {
        type: 'daily_summary_failure_alert',
        consecutiveFailures,
        failureThreshold
      });
    }
  } catch (error) {
    logger.warn('Failed to evaluate daily summary alerting conditions', {
      type: 'daily_summary_alert_error',
      error: error.message
    });
  }
}

module.exports = {
  getMetricsSummary,
  getExecutionMetrics,
  trackExecutionMetrics,
  checkAndAlert
};

