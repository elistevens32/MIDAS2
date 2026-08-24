/**
 * Daily Summary Data Utilities
 *
 * Provides data access helpers used by the daily summary email flow,
 * workers, and metrics endpoints.
 */

const moment = require('moment-timezone');
const pool = require('../../../config/dbConfig');
const { logger } = require('../../../utils/logger');
const {
  dataIngestionQueue,
  calculationQueue,
  emailQueue,
  healthCheckQueue,
  tradeQueue,
  flowSchedulerQueue
} = require('../../queues');
const { dashboardManager } = require('../../dashboard');

const TZ = 'America/New_York';
const DAILY_FLOW_NAME = 'daily-summary-email-flow';

const queueReferences = [
  { name: 'data-ingestion-queue', ref: dataIngestionQueue },
  { name: 'calculation-queue', ref: calculationQueue },
  { name: 'email-queue', ref: emailQueue },
  { name: 'health-check-queue', ref: healthCheckQueue },
  { name: 'trade-queue', ref: tradeQueue },
  { name: 'flow-scheduler-queue', ref: flowSchedulerQueue }
];

const STATUS_DISPLAY = {
  healthy: { label: 'Healthy', tone: 'success' },
  warning: { label: 'Warning', tone: 'warning' },
  critical: { label: 'Critical', tone: 'failed' },
  passing: { label: 'Passing', tone: 'success' },
  failure: { label: 'Failure', tone: 'failed' },
  failed: { label: 'Failure', tone: 'failed' },
  warning_alt: { label: 'Warning', tone: 'warning' },
  stale: { label: 'Stale', tone: 'warning' },
  fresh: { label: 'Fresh', tone: 'success' },
  'no-data': { label: 'No Data', tone: 'warning' },
  null: { label: 'Unknown', tone: 'warning' },
  unknown: { label: 'Unknown', tone: 'warning' }
};

function mapStatus(status) {
  if (!status) {
    return STATUS_DISPLAY.unknown;
  }
  const key = status.toLowerCase();
  return STATUS_DISPLAY[key] || STATUS_DISPLAY.unknown;
}

/**
 * Convert input date (Date object or string) into an EST day range.
 */
function getDateRange(date) {
  const base = date
    ? moment.tz(date, TZ)
    : moment.tz(TZ);

  if (!base.isValid()) {
    throw new Error('Invalid date supplied to getDateRange');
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

/**
 * Safely parse execution_result JSONB field.
 */
function parseExecutionResult(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch (_) {
    return null;
  }
}

/**
 * Format timestamp for display in EST.
 */
function formatEst(timestamp) {
  if (!timestamp) return 'N/A';
  const m = moment(timestamp);
  if (!m.isValid()) return 'N/A';
  return m.tz(TZ).format('YYYY-MM-DD HH:mm:ss z');
}

/**
 * Aggregate provider execution details.
 */
function buildProviderSummary(flowExecutions) {
  const providerTotals = new Map();

  flowExecutions.forEach((execution) => {
    const parsed = parseExecutionResult(execution.execution_result);
    const providers = Array.isArray(parsed?.providers)
      ? parsed.providers
      : Array.isArray(parsed?.providers?.list)
        ? parsed.providers.list
        : null;

    if (providers && providers.length > 0) {
      providers.forEach((provider) => {
        const name = provider.name || provider.providerName || provider.type || 'daily-summary-email';
        if (!providerTotals.has(name)) {
          providerTotals.set(name, {
            name,
            totalExecutions: 0,
            successfulExecutions: 0,
            failedExecutions: 0,
            totalJobsCreated: 0,
            totalJobsCompleted: 0,
            totalJobsFailed: 0
          });
        }

        const summary = providerTotals.get(name);
        summary.totalExecutions += 1;

        const status = provider.status || provider.executionStatus;
        const successFlag = provider.success;

        if (successFlag === true || status === 'completed' || status === 'success') {
          summary.successfulExecutions += 1;
        } else if (successFlag === false || status === 'failed' || status === 'error') {
          summary.failedExecutions += 1;
        }

        summary.totalJobsCreated += provider.totalJobsCreated || provider.jobsCreated || 0;
        summary.totalJobsCompleted += provider.totalJobsCompleted || provider.jobsCompleted || 0;
        summary.totalJobsFailed += provider.totalJobsFailed || provider.jobsFailed || 0;
      });
    } else {
      // Fallback: treat entire flow execution as the provider
      const name = 'daily-summary-email';
      if (!providerTotals.has(name)) {
        providerTotals.set(name, {
          name,
          totalExecutions: 0,
          successfulExecutions: 0,
          failedExecutions: 0,
          totalJobsCreated: 0,
          totalJobsCompleted: 0,
          totalJobsFailed: 0
        });
      }

      const summary = providerTotals.get(name);
      summary.totalExecutions += 1;
      if (execution.execution_status === 'completed') {
        summary.successfulExecutions += 1;
      } else if (execution.execution_status) {
        summary.failedExecutions += 1;
      }
      summary.totalJobsCreated += execution.total_jobs_created || 0;
      summary.totalJobsCompleted += execution.total_jobs_completed || 0;
      summary.totalJobsFailed += execution.total_jobs_failed || 0;
    }
  });

  const providers = Array.from(providerTotals.values());

  return {
    providers,
    totalExecutions: providers.reduce((acc, p) => acc + p.totalExecutions, 0),
    successfulExecutions: providers.reduce((acc, p) => acc + p.successfulExecutions, 0),
    failedExecutions: providers.reduce((acc, p) => acc + p.failedExecutions, 0)
  };
}

/**
 * Fetch flow execution history for the target date.
 */
async function getDailyFlowExecutions(date = null) {
  let range;
  try {
    range = getDateRange(date);
  } catch (error) {
    logger.error('Invalid date provided to getDailyFlowExecutions', {
      type: 'daily_summary_invalid_date',
      error: error.message
    });
    throw error;
  }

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

  try {
    const result = await pool.query(query, [
      DAILY_FLOW_NAME,
      range.startUtc,
      range.endUtc
    ]);

    return result.rows.map((row) => ({
      ...row,
      execution_result: parseExecutionResult(row.execution_result)
    }));
  } catch (error) {
    logger.error('Failed to fetch daily flow executions', {
      type: 'daily_summary_flow_query_error',
      error: error.message
    });
    throw error;
  }
}

/**
 * Fetch failed jobs from BullMQ queues for the target date.
 */
async function getDailyFailedJobs(date = null) {
  let range;
  try {
    range = getDateRange(date);
  } catch (error) {
    logger.error('Invalid date provided to getDailyFailedJobs', {
      type: 'daily_summary_invalid_date',
      error: error.message
    });
    throw error;
  }

  const failedJobs = [];
  const startMoment = range.start.clone();
  const endMoment = range.end.clone();

  await Promise.all(queueReferences.map(async ({ name, ref }) => {
    if (!ref || typeof ref.getFailed !== 'function') {
      return;
    }

    try {
      const jobs = await ref.getFailed(0, 200);
      jobs.forEach((job) => {
        const failedMs = job.finishedOn || job.processedOn || job.timestamp;
        if (!failedMs) return;

        const failedMoment = moment(failedMs);
        if (!failedMoment.isValid()) return;

        const failedEst = failedMoment.tz(TZ);
        if (failedEst.isBefore(startMoment) || !failedEst.isBefore(endMoment)) {
          return;
        }

        failedJobs.push({
          queueName: name,
          jobId: job.id,
          jobName: job.name,
          attemptsMade: job.attemptsMade || 0,
          failedAt: failedEst.toISOString(),
          failedAtDisplay: failedEst.format('YYYY-MM-DD HH:mm:ss z'),
          errorMessage: job.failedReason || job.stacktrace?.[0] || 'Unknown error'
        });
      });
    } catch (error) {
      logger.warn('Failed to load failed jobs for queue', {
        type: 'daily_summary_queue_load_error',
        queue: name,
        error: error.message
      });
    }
  }));

  return failedJobs.sort((a, b) => {
    if (a.failedAt > b.failedAt) return -1;
    if (a.failedAt < b.failedAt) return 1;
    return 0;
  });
}

/**
 * Aggregate summary payload used by the email template and dashboards.
 */
function aggregateSummaryData(flowExecutions = [], failedJobs = []) {
  const totals = flowExecutions.reduce((acc, execution) => {
    acc.providersTotal += execution.providers_total || 0;
    acc.providersCompleted += execution.providers_completed || 0;
    acc.providersFailed += execution.providers_failed || 0;
    acc.jobsCreated += execution.total_jobs_created || 0;
    acc.jobsCompleted += execution.total_jobs_completed || 0;
    acc.jobsFailed += execution.total_jobs_failed || 0;
    return acc;
  }, {
    flows: flowExecutions.length,
    providersTotal: 0,
    providersCompleted: 0,
    providersFailed: 0,
    jobsCreated: 0,
    jobsCompleted: 0,
    jobsFailed: 0
  });

  const formattedExecutions = flowExecutions.map((execution) => ({
    ...execution,
    flow_start_time: formatEst(execution.flow_start_time),
    flow_end_time: formatEst(execution.flow_end_time)
  }));

  const providerDetails = buildProviderSummary(flowExecutions);

  const failedJobsByQueue = failedJobs.reduce((acc, job) => {
    if (!acc[job.queueName]) {
      acc[job.queueName] = {
        queueName: job.queueName,
        count: 0,
        jobs: []
      };
    }
    acc[job.queueName].count += 1;
    acc[job.queueName].jobs.push({
      jobId: job.jobId,
      jobName: job.jobName,
      errorMessage: job.errorMessage,
      failedAt: job.failedAtDisplay,
      attemptsMade: job.attemptsMade
    });
    return acc;
  }, {});

  const failedJobsSummary = Object.values(failedJobsByQueue).map((entry) => ({
    ...entry,
    jobs: entry.jobs.sort((a, b) => {
      if (a.failedAt > b.failedAt) return -1;
      if (a.failedAt < b.failedAt) return 1;
      return 0;
    })
  }));

  const successCount = flowExecutions.filter((execution) => execution.execution_status === 'completed').length;
  const failureCount = totals.flows - successCount;
  const successRate = totals.flows > 0 ? (successCount / totals.flows) * 100 : 0;

  return {
    date: flowExecutions[0]?.flow_start_time
      ? moment(flowExecutions[0].flow_start_time).tz(TZ).format('MMMM D, YYYY')
      : moment.tz(TZ).format('MMMM D, YYYY'),
    totals,
    flowExecutions: formattedExecutions,
    providerDetails,
    failedJobs: failedJobsSummary,
    failedJobsCount: failedJobs.length,
    successRate,
    failureCount,
    timestamp: moment.tz(TZ).format('MMMM D, YYYY h:mm:ss A z')
  };
}

async function getStockCoverageMetrics({ db = pool } = {}) {
  const query = `
    SELECT
      COUNT(*) FILTER (WHERE exclude IS DISTINCT FROM true) AS total_stocks,
      COUNT(*) FILTER (WHERE high_priority = true AND exclude IS DISTINCT FROM true) AS high_priority_stocks,
      COUNT(*) FILTER (WHERE high_priority = true AND active = true AND exclude IS DISTINCT FROM true) AS active_high_priority,
      COUNT(*) FILTER (WHERE high_priority = true AND daily_processed = true) AS daily_processed,
      COUNT(*) FILTER (WHERE high_priority = true AND min20_processed = true) AS min20_processed,
      COUNT(*) FILTER (WHERE high_priority = true AND (daily_processed IS NOT TRUE)) AS pending_daily,
      COUNT(*) FILTER (WHERE high_priority = true AND (min20_processed IS NOT TRUE)) AS pending_min20
    FROM stock_data
  `;

  try {
    const { rows } = await db.query(query);
    const row = rows?.[0] || {};

    const totalStocks = parseInt(row.total_stocks, 10) || 0;
    const highPriorityStocks = parseInt(row.high_priority_stocks, 10) || 0;
    const activeHighPriority = parseInt(row.active_high_priority, 10) || 0;
    const dailyProcessed = parseInt(row.daily_processed, 10) || 0;
    const min20Processed = parseInt(row.min20_processed, 10) || 0;
    const pendingDaily = parseInt(row.pending_daily, 10) || 0;
    const pendingMin20 = parseInt(row.pending_min20, 10) || 0;

    const coveragePercent = totalStocks > 0
      ? ((highPriorityStocks / totalStocks) * 100)
      : 0;

    const status = mapStatus(highPriorityStocks > 0 ? 'healthy' : 'warning');

    return {
      totalStocks,
      highPriorityStocks,
      activeHighPriority,
      dailyProcessed,
      min20Processed,
      pendingDaily,
      pendingMin20,
      coveragePercent: Number.isFinite(coveragePercent) ? Number(coveragePercent.toFixed(1)) : null,
      status,
      statusLabel: status.label,
      statusTone: status.tone,
      statusClass: `badge-${status.tone}`
    };
  } catch (error) {
    logger.warn('Failed to load stock coverage metrics', {
      type: 'daily_summary_stock_metrics_error',
      error: error.message
    });

    const status = mapStatus('warning');
    return {
      totalStocks: 0,
      highPriorityStocks: 0,
      activeHighPriority: 0,
      dailyProcessed: 0,
      min20Processed: 0,
      pendingDaily: 0,
      pendingMin20: 0,
      coveragePercent: null,
      status,
      statusLabel: status.label,
      statusTone: status.tone,
      statusClass: `badge-${status.tone}`
    };
  }
}

async function getJobMonitorOverview({ getOverview } = {}) {
  const resolver = typeof getOverview === 'function'
    ? getOverview
    : () => dashboardManager.getSystemOverview();

  try {
    const overview = await resolver();
    if (!overview) {
      throw new Error('System overview unavailable');
    }

    const status = mapStatus(overview.systemHealth);

    const timestamp = overview.timestamp || new Date().toISOString();
    const timestampDisplay = moment(timestamp).tz(TZ).format('MMMM D, YYYY h:mm:ss A z');

    return {
      status,
      statusLabel: status.label,
      statusTone: status.tone,
      statusClass: `badge-${status.tone}`,
      healthyQueues: overview.healthyQueues ?? 0,
      totalQueues: overview.totalQueues ?? 0,
      allTimeCompleted: overview.allTimeCompletedJobs ?? 0,
      allTimeFailed: overview.allTimeFailedJobs ?? 0,
      currentCompleted: overview.currentCompletedJobs ?? 0,
      currentFailed: overview.currentFailedJobs ?? 0,
      timestamp,
      timestampDisplay
    };
  } catch (error) {
    logger.warn('Failed to load job monitor overview', {
      type: 'daily_summary_job_monitor_error',
      error: error.message
    });

    const status = mapStatus('warning');
    const timestamp = new Date().toISOString();
    const timestampDisplay = moment(timestamp).tz(TZ).format('MMMM D, YYYY h:mm:ss A z');

    return {
      status,
      statusLabel: status.label,
      statusTone: status.tone,
      statusClass: `badge-${status.tone}`,
      healthyQueues: 0,
      totalQueues: 0,
      allTimeCompleted: 0,
      allTimeFailed: 0,
      currentCompleted: 0,
      currentFailed: 0,
      timestamp,
      timestampDisplay
    };
  }
}

async function getMassiveDataValidationSummary({ db = pool } = {}) {
  const summaryQuery = `
    SELECT 
      COUNT(*) AS total,
      COUNT(*) FILTER (WHERE error_code = 'OK') AS ok_count,
      COUNT(*) FILTER (WHERE error_code = 'MISSING_DAYS') AS missing_days_count,
      COUNT(*) FILTER (WHERE error_code = 'DUPLICATES_FOUND') AS duplicates_count,
      COUNT(*) FILTER (WHERE error_code = 'DATA_ANOMALIES') AS anomalies_count,
      COUNT(*) FILTER (WHERE error_code = 'STALE_DATA') AS stale_count,
      COUNT(*) FILTER (WHERE error_code = 'NO_DATA') AS no_data_count,
      MAX(validation_date) AS last_validation_date,
      AVG(percentage) AS average_completeness,
      MIN(percentage) AS lowest_completeness,
      SUM(gap_days_count) AS total_gap_days,
      SUM(duplicate_count) AS total_duplicate_rows,
      SUM(anomaly_count) AS total_anomaly_rows
    FROM data_validation_massive
  `;

  const recencyQuery = `
    SELECT 
      MAX(end_ingestion_date) AS latest_trade_date
    FROM data_validation_massive
  `;

  const expectedTradeQuery = `
    SELECT MAX(trade_date) AS latest_calendar_date
    FROM market_calendar
    WHERE is_open = true
  `;

  try {
    const [
      summaryResult,
      recencyResult,
      expectedResult
    ] = await Promise.all([
      db.query(summaryQuery),
      db.query(recencyQuery),
      db.query(expectedTradeQuery)
    ]);

    const summaryRow = summaryResult.rows?.[0] || {};
    const latestTradeDate = recencyResult.rows?.[0]?.latest_trade_date ? moment(recencyResult.rows[0].latest_trade_date) : null;
    const latestExpectedDate = expectedResult.rows?.[0]?.latest_calendar_date ? moment(expectedResult.rows[0].latest_calendar_date) : null;

    const lagDays = (() => {
      if (!latestTradeDate || !latestExpectedDate) return null;
      const trade = latestTradeDate.clone().tz(TZ).startOf('day');
      const expected = latestExpectedDate.clone().tz(TZ).startOf('day');
      return Math.max(0, expected.diff(trade, 'days'));
    })();

    const recencyStatusKey = (() => {
      if (lagDays === null) return 'unknown';
      if (lagDays === 0) return 'healthy';
      if (lagDays <= 2) return 'warning';
      return 'critical';
    })();

    const recencyStatus = mapStatus(recencyStatusKey);
    const lagLabel = lagDays === null ? 'N/A' : `${lagDays} ${lagDays === 1 ? 'day' : 'days'}`;

    const totals = {
      total: parseInt(summaryRow.total, 10) || 0,
      okCount: parseInt(summaryRow.ok_count, 10) || 0,
      missingDaysCount: parseInt(summaryRow.missing_days_count, 10) || 0,
      duplicatesCount: parseInt(summaryRow.duplicates_count, 10) || 0,
      anomaliesCount: parseInt(summaryRow.anomalies_count, 10) || 0,
      staleCount: parseInt(summaryRow.stale_count, 10) || 0,
      noDataCount: parseInt(summaryRow.no_data_count, 10) || 0,
      totalGapDays: parseInt(summaryRow.total_gap_days, 10) || 0,
      totalDuplicateRows: parseInt(summaryRow.total_duplicate_rows, 10) || 0,
      totalAnomalyRows: parseInt(summaryRow.total_anomaly_rows, 10) || 0
    };

    const averageCompleteness = summaryRow.average_completeness !== null && summaryRow.average_completeness !== undefined
      ? Number(summaryRow.average_completeness.toFixed(2))
      : null;

    const lowestCompleteness = summaryRow.lowest_completeness !== null && summaryRow.lowest_completeness !== undefined
      ? Number(Number(summaryRow.lowest_completeness).toFixed(2))
      : null;

    const lastValidationMoment = summaryRow.last_validation_date
      ? moment(summaryRow.last_validation_date).tz(TZ)
      : null;

    const highlightIssues = [];
    if (totals.missingDaysCount > 0) highlightIssues.push(`${totals.missingDaysCount} stocks with missing days`);
    if (totals.duplicatesCount > 0) highlightIssues.push(`${totals.duplicatesCount} stocks with duplicates`);
    if (totals.anomaliesCount > 0) highlightIssues.push(`${totals.anomaliesCount} anomaly flags`);
    if (totals.staleCount > 0) highlightIssues.push(`${totals.staleCount} stale data alerts`);
    if (highlightIssues.length === 0) highlightIssues.push('No outstanding validation issues');

    return {
      totals,
      averageCompleteness,
      lowestCompleteness,
      lastValidationDate: lastValidationMoment ? lastValidationMoment.format('MMMM D, YYYY') : 'N/A',
      recency: {
        status: recencyStatus,
        statusLabel: recencyStatus.label,
        statusTone: recencyStatus.tone,
        statusClass: `badge-${recencyStatus.tone}`,
        lagDays,
        lagLabel,
        latestTradeDate: latestTradeDate ? latestTradeDate.tz(TZ).format('YYYY-MM-DD') : null,
        latestExpectedDate: latestExpectedDate ? latestExpectedDate.tz(TZ).format('YYYY-MM-DD') : null
      },
      highlights: highlightIssues
    };
  } catch (error) {
    logger.warn('Failed to load massive data validation summary', {
      type: 'daily_summary_massive_validation_error',
      error: error.message
    });

    const recencyStatus = mapStatus('warning');
    const lagLabel = 'N/A';
    return {
      totals: {
        total: 0,
        okCount: 0,
        missingDaysCount: 0,
        duplicatesCount: 0,
        anomaliesCount: 0,
        staleCount: 0,
        noDataCount: 0,
        totalGapDays: 0,
        totalDuplicateRows: 0,
        totalAnomalyRows: 0
      },
      averageCompleteness: null,
      lowestCompleteness: null,
      lastValidationDate: 'N/A',
      recency: {
        status: recencyStatus,
        statusLabel: recencyStatus.label,
        statusTone: recencyStatus.tone,
        statusClass: `badge-${recencyStatus.tone}`,
        lagDays: null,
        lagLabel,
        latestTradeDate: null,
        latestExpectedDate: null
      },
      highlights: ['Validation summary unavailable']
    };
  }
}

async function attachSupplementalMetrics(summaryData = {}, options = {}) {
  const enriched = { ...summaryData };

  const [
    stockData,
    jobMonitor,
    massiveValidation
  ] = await Promise.all([
    getStockCoverageMetrics({ db: options.db }),
    getJobMonitorOverview({ getOverview: options.getSystemOverview }),
    getMassiveDataValidationSummary({ db: options.db })
  ]);

  enriched.stockData = stockData;
  enriched.jobMonitor = jobMonitor;
  enriched.massiveValidation = massiveValidation;

  return enriched;
}

module.exports = {
  getDailyFlowExecutions,
  getDailyFailedJobs,
  aggregateSummaryData,
  getStockCoverageMetrics,
  getJobMonitorOverview,
  getMassiveDataValidationSummary,
  attachSupplementalMetrics
};

