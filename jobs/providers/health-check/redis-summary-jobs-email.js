/**
 * Redis Summary Jobs Email Provider
 * Queue: health-check-queue
 *
 * Collects BullMQ queue metrics, renders the redis-summary email,
 * and sends it with retry protection before the daily queue reset.
 */

const moment = require('moment-timezone');
const pRetryLib = require('p-retry');

const {
  healthCheckQueue,
  dataIngestionQueue,
  calculationQueue,
  emailQueue,
  tradeQueue,
  dataValidationQueue,
  basicQueue,
  flowSchedulerQueue
} = require('../../queues');

const { logger } = require('../../../utils/logger');
const alertManager = require('../../../services/alerting/alert-manager');
const { renderEmailContent, sendEmailWithRetry, categorizeEmailError } = require('../../../config/email/emailService');

const pRetry = typeof pRetryLib === 'function' ? pRetryLib : pRetryLib.default;

const TZ = 'America/New_York';
const EMAIL_TYPE = 'redis-summary-jobs-email';
const EMAIL_SUBJECT = 'Redis Queue Summary & Pre-Clearance Report';
const RETRY_DELAYS_MS = [60_000, 60_000, 60_000];

const QUEUE_TARGETS = [
  { key: 'data-ingestion-queue', label: 'Data Ingestion Queue', queue: dataIngestionQueue },
  { key: 'calculation-queue', label: 'Calculation Queue', queue: calculationQueue },
  { key: 'email-queue', label: 'Email Queue', queue: emailQueue },
  { key: 'trade-queue', label: 'Trade Queue', queue: tradeQueue },
  { key: 'health-check-queue', label: 'Health Check Queue', queue: healthCheckQueue },
  { key: 'data-validation-queue', label: 'Data Validation Queue', queue: dataValidationQueue },
  { key: 'basic-queue', label: 'Basic Queue', queue: basicQueue },
  { key: 'flow-scheduler-queue', label: 'Flow Scheduler Queue', queue: flowSchedulerQueue }
];

const DEFAULT_OPTIONS = Object.freeze({
  queueTargets: QUEUE_TARGETS,
  timezone: TZ,
  now: () => new Date()
});

function formatEst(dateInput, format = 'MMM D, YYYY h:mm:ss A') {
  if (!dateInput) {
    return 'N/A';
  }

  const m = moment(dateInput);
  if (!m.isValid()) {
    return 'N/A';
  }

  return m.tz(TZ).format(`${format} z`);
}

async function safeCall(queue, method, ...args) {
  if (typeof queue[method] !== 'function') {
    return null;
  }

  try {
    return await queue[method](...args);
  } catch (error) {
    logger.warn(`Queue ${queue.name} failed to execute ${method}`, {
      provider: 'redis-summary-jobs-email',
      method,
      error: error.message
    });
    
    // Phase 2.8: Alert on queue connection failure
    try {
      await alertManager.createAlert({
        type: 'redis-summary-queue-connection-failure',
        category: 'health-check',
        severity: 'warning',
        title: 'Redis Summary Email - Queue Connection Failed',
        message: `Failed to connect to queue '${queue.name}' for metrics collection. Error: ${error.message}. Metrics for this queue will be missing from report.`,
        context_data: {
          provider: 'redis-summary-jobs-email',
          queueName: queue.name,
          method,
          error: error.message,
          timestamp: new Date().toISOString()
        },
        source: 'redis-summary-jobs-email'
      });
    } catch (alertError) {
      logger.error('Failed to create alert for queue connection failure', {
        provider: 'redis-summary-jobs-email',
        error: alertError.message
      });
    }
    
    return null;
  }
}

function formatDuration(ms) {
  if (!ms || Number.isNaN(ms)) {
    return '0s';
  }

  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) {
    return `${seconds}s`;
  }

  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    const remainingSeconds = seconds % 60;
    return remainingSeconds > 0 ? `${minutes}m ${remainingSeconds}s` : `${minutes}m`;
  }

  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return remainingMinutes > 0 ? `${hours}h ${remainingMinutes}m` : `${hours}h`;
}

function computeWaitStats(jobs = [], nowTs) {
  if (!Array.isArray(jobs) || jobs.length === 0) {
    return { maxWaitMs: 0, avgWaitMs: 0, maxWaitFormatted: '0s', avgWaitFormatted: '0s' };
  }

  const waits = jobs
    .map((job) => {
      const timestamp = typeof job.timestamp === 'number' ? job.timestamp : job.timestamp && job.timestamp.getTime?.();
      if (!timestamp) return 0;
      return Math.max(0, nowTs - timestamp);
    })
    .filter((value) => typeof value === 'number' && !Number.isNaN(value));

  if (waits.length === 0) {
    return { maxWaitMs: 0, avgWaitMs: 0, maxWaitFormatted: '0s', avgWaitFormatted: '0s' };
  }

  const total = waits.reduce((acc, val) => acc + val, 0);
  const maxWaitMs = Math.max(...waits);
  const avgWaitMs = total / waits.length;

  return {
    maxWaitMs,
    avgWaitMs,
    maxWaitFormatted: formatDuration(maxWaitMs),
    avgWaitFormatted: formatDuration(avgWaitMs)
  };
}

function summariseFailedJobs(failedJobs = []) {
  if (!Array.isArray(failedJobs) || failedJobs.length === 0) {
    return {
      totalFailed: 0,
      totalAttempts: 0,
      averageAttempts: 0,
      topFailures: []
    };
  }

  const totalAttempts = failedJobs.reduce((acc, job) => acc + (job.attemptsMade || 0), 0);
  const averageAttempts = totalAttempts / failedJobs.length;

  const topFailures = failedJobs.slice(0, 5).map((job) => ({
    id: job.id,
    name: job.name,
    failedReason: job.failedReason || 'Unknown',
    attemptsMade: job.attemptsMade || 0,
    failedAt: formatEst(job.finishedOn || job.timestamp),
    stacktrace: Array.isArray(job.stacktrace) ? job.stacktrace[0] : undefined
  }));

  return {
    totalFailed: failedJobs.length,
    totalAttempts,
    averageAttempts,
    topFailures
  };
}

async function buildQueueSummary(queueTarget, nowTs) {
  const { key, label, queue } = queueTarget;

  const [counts, waitingJobs, delayedJobs, failedJobs, metrics] = await Promise.all([
    safeCall(queue, 'getJobCounts'),
    safeCall(queue, 'getWaiting', 0, 50),
    safeCall(queue, 'getDelayed', 0, 50),
    safeCall(queue, 'getFailed', 0, 50),
    safeCall(queue, 'getMetrics')
  ]);

  const isPaused = await safeCall(queue, 'isPaused');
  const waitStats = computeWaitStats(waitingJobs, nowTs);
  const failureSummary = summariseFailedJobs(failedJobs);

  return {
    key,
    label,
    queueName: queue.name,
    isPaused: Boolean(isPaused),
    counts: {
      waiting: counts?.waiting ?? 0,
      active: counts?.active ?? 0,
      completed: counts?.completed ?? 0,
      failed: counts?.failed ?? 0,
      delayed: counts?.delayed ?? 0,
      paused: counts?.paused ?? 0
    },
    wait: {
      maxMs: waitStats.maxWaitMs,
      avgMs: waitStats.avgWaitMs,
      maxFormatted: waitStats.maxWaitFormatted,
      avgFormatted: waitStats.avgWaitFormatted
    },
    metrics,
    backlogSample: (waitingJobs || []).slice(0, 5).map((job) => ({
      id: job.id,
      name: job.name,
      addedAt: formatEst(job.timestamp),
      attempts: job.attemptsMade || 0
    })),
    delayedSample: (delayedJobs || []).slice(0, 5).map((job) => ({
      id: job.id,
      name: job.name,
      runAt: formatEst(job.timestamp),
      attempts: job.attemptsMade || 0
    })),
    failures: failureSummary
  };
}

async function collectQueueSummaries(queueTargets, now, flowId = null) {
  const nowTs = now.getTime();
  const summaries = [];
  const failedQueues = [];

  for (const target of queueTargets) {
    if (!target?.queue) {
      failedQueues.push(target?.key || 'unknown');
      continue;
    }
    try {
      const summary = await buildQueueSummary(target, nowTs);
      summaries.push(summary);
    } catch (error) {
      logger.error(`Failed to collect summary for queue ${target.key}`, {
        provider: 'redis-summary-jobs-email',
        queueKey: target.key,
        error: error.message
      });
      failedQueues.push(target.key);
    }
  }

  // Phase 2.8: Alert on partial metrics collection
  if (failedQueues.length > 0 && summaries.length > 0) {
    try {
      await alertManager.createAlert({
        type: 'redis-summary-partial-metrics',
        category: 'health-check',
        severity: 'warning',
        title: 'Redis Summary Email - Partial Metrics Collected',
        message: `Collected metrics for ${summaries.length} of ${queueTargets.length} queues. Some queue metrics are missing from the report.`,
        context_data: {
          provider: 'redis-summary-jobs-email',
          flowId,
          collectedCount: summaries.length,
          totalCount: queueTargets.length,
          failedQueues,
          timestamp: new Date().toISOString()
        },
        source: 'redis-summary-jobs-email'
      });
    } catch (alertError) {
      logger.error('Failed to create alert for partial metrics', {
        provider: 'redis-summary-jobs-email',
        error: alertError.message
      });
    }
  }

  return summaries;
}

function buildHighlights(queueSummaries) {
  if (!queueSummaries.length) {
    return {};
  }

  const busiest = [...queueSummaries].sort((a, b) => (b.counts.active || 0) - (a.counts.active || 0))[0];
  const backlog = [...queueSummaries].sort((a, b) => (b.counts.waiting || 0) - (a.counts.waiting || 0))[0];
  const failureHotspot = [...queueSummaries].sort((a, b) => (b.counts.failed || 0) - (a.counts.failed || 0))[0];

  return {
    busiestQueue: busiest?.label,
    backlogQueue: backlog?.label,
    backlogCount: backlog?.counts.waiting || 0,
    failureHotspot: failureHotspot?.label,
    failureCount: failureHotspot?.counts.failed || 0
  };
}

function aggregateTotals(queueSummaries) {
  return queueSummaries.reduce(
    (acc, summary) => {
      acc.waiting += summary.counts.waiting;
      acc.active += summary.counts.active;
      acc.completed += summary.counts.completed;
      acc.failed += summary.counts.failed;
      acc.delayed += summary.counts.delayed;
      acc.paused += summary.counts.paused;
      acc.failedJobs += summary.failures.totalFailed;
      acc.failedAttempts += summary.failures.totalAttempts;
      return acc;
    },
    {
      queues: queueSummaries.length,
      waiting: 0,
      active: 0,
      completed: 0,
      failed: 0,
      delayed: 0,
      paused: 0,
      failedJobs: 0,
      failedAttempts: 0
    }
  );
}

async function sendRedisSummaryEmail(emailData, options = {}, flowId = null) {
  const retryOptions = {
    maxRetries: 2, // total attempts = 3
    delays: RETRY_DELAYS_MS,
    ...options.retryOptions
  };

  let html;
  try {
    html = await renderEmailContent(EMAIL_TYPE, emailData);
  } catch (error) {
    // Phase 2.8: Alert on email rendering failure
    try {
      await alertManager.createAlert({
        type: 'redis-summary-email-rendering-failure',
        category: 'health-check',
        severity: 'critical',
        title: 'Redis Summary Email - Rendering Failed',
        message: `Failed to render Redis summary email content. Error: ${error.message}. Email template rendering failed.`,
        context_data: {
          provider: 'redis-summary-jobs-email',
          flowId,
          error: error.message,
          queueMetrics: emailData?.totals,
          timestamp: new Date().toISOString()
        },
        source: 'redis-summary-jobs-email'
      });
    } catch (alertError) {
      logger.error('Failed to create alert for email rendering failure', {
        provider: 'redis-summary-jobs-email',
        error: alertError.message
      });
    }
    throw error;
  }

  return sendEmailWithRetry(
    {
      emailType: EMAIL_TYPE,
      subject: EMAIL_SUBJECT,
      html
    },
    retryOptions
  );
}

async function notifyFailure(message, context = {}) {
  logger.error(message, {
    provider: 'redis-summary-jobs-email',
    ...context
  });

  try {
    await alertManager.createAlert({
      type: 'redis-summary-email',
      category: 'health-check',
      severity: 'critical',
      title: 'Redis Summary Email Failure',
      message,
      context_data: context,
      source: 'redis-summary-jobs-email'
    });
  } catch (alertError) {
    logger.error('Failed to create alert for redis summary email failure', {
      provider: 'redis-summary-jobs-email',
      error: alertError.message
    });
  }
}

async function executeSummary(options = {}) {
  const { queueTargets, now, flowId = null } = {
    ...DEFAULT_OPTIONS,
    ...options
  };

  const executionTime = now();
  
  let queueSummaries;
  try {
    queueSummaries = await collectQueueSummaries(queueTargets, executionTime, flowId);
  } catch (error) {
    // Phase 2.8: Alert on queue metrics collection failure
    try {
      await alertManager.createAlert({
        type: 'redis-summary-metrics-collection-failure',
        category: 'health-check',
        severity: 'critical',
        title: 'Redis Summary Email - Metrics Collection Failed',
        message: `Failed to collect queue metrics for Redis summary email. Error: ${error.message}. Email report cannot be generated.`,
        context_data: {
          provider: 'redis-summary-jobs-email',
          flowId,
          error: error.message,
          queueTargets: queueTargets.map(t => t.key),
          timestamp: new Date().toISOString()
        },
        source: 'redis-summary-jobs-email'
      });
    } catch (alertError) {
      logger.error('Failed to create alert for metrics collection failure', {
        provider: 'redis-summary-jobs-email',
        error: alertError.message
      });
    }
    throw error;
  }
  
  const highlights = buildHighlights(queueSummaries);
  const totals = aggregateTotals(queueSummaries);

  const emailData = {
    generatedAt: formatEst(executionTime),
    // Phase 3: Use EST timezone for date calculations
    windowStart: formatEst(moment.tz(executionTime, 'America/New_York').subtract(24, 'hours')),
    queues: queueSummaries,
    highlights,
    totals
  };

  return { executionTime, queueSummaries, emailData };
}

module.exports = {
  jobConfig: {
    name: 'redis-summary-jobs-email',
    description: 'Send Redis queue summary email before clearing queues',
    queue: 'health-check-queue',
    data: {
      type: 'health-check',
      script: 'redis-summary-jobs-email.js'
    },
    options: {
      priority: 1,
      attempts: 3
    }
  },

  createJobs: async function(parameters = {}, flowId = null, overrideOptions = {}) {
    const start = Date.now();
    const correlationId = logger.generateCorrelationId();
    logger.setCorrelationId(correlationId);

    try {
      logger.info("Redis summary email provider started", {
        provider: 'redis-summary-jobs-email',
        flowId,
        correlationId
      });

      const { executionTime, queueSummaries, emailData } = await executeSummary({
        ...overrideOptions,
        flowId
      });

      let emailResult;
      try {
        emailResult = await pRetry(
          async () => {
            const result = await sendRedisSummaryEmail(emailData, overrideOptions.emailRetry, flowId);
            if (!result.success && !result.skipped) {
              throw new Error(result.message || 'Email send reported unsuccessful');
            }
            return result;
          },
          {
            retries: 2,
            factor: 1,
            minTimeout: RETRY_DELAYS_MS[0],
            maxTimeout: RETRY_DELAYS_MS[0],
            onFailedAttempt: (error) => {
              logger.warn('Redis summary email send attempt failed', {
                provider: 'redis-summary-jobs-email',
                attemptNumber: error.attemptNumber,
                retriesLeft: error.retriesLeft,
                message: error.message
              });
            }
          }
        );
      } catch (error) {
        // Phase 2.8: Alert on email delivery failure after retries
        try {
          // Get diagnostic information from error categorization
          const errorInfo = categorizeEmailError(error);
          
          // Build enhanced error message with diagnostics
          let enhancedMessage = `Redis summary email failed to deliver after 3 retry attempts. Error: ${error.message}. Email was not sent.`;
          if (errorInfo.diagnosticSuggestion) {
            enhancedMessage += ` ${errorInfo.diagnosticSuggestion}`;
          }
          
          await alertManager.createAlert({
            type: 'redis-summary-email-delivery-failure',
            category: 'health-check',
            severity: 'critical',
            title: 'Redis Summary Email - Delivery Failed After Retries',
            message: enhancedMessage,
            context_data: {
              provider: 'redis-summary-jobs-email',
              flowId,
              retryCount: 3,
              error: error.message,
              errorCode: errorInfo.errorCode,
              errorCategory: errorInfo.category,
              connectionSubcategory: errorInfo.connectionSubcategory,
              host: errorInfo.host,
              port: errorInfo.port,
              isRetryable: errorInfo.isRetryable,
              diagnosticSuggestion: errorInfo.diagnosticSuggestion,
              retryDelays: RETRY_DELAYS_MS,
              timestamp: new Date().toISOString()
            },
            source: 'redis-summary-jobs-email'
          });
        } catch (alertError) {
          logger.error('Failed to create alert for email delivery failure', {
            provider: 'redis-summary-jobs-email',
            error: alertError.message
          });
        }
        throw error;
      }

      if (!emailResult.success && !emailResult.skipped) {
        throw new Error(emailResult.message || 'Unknown failure sending redis summary email');
      }

      const job = await healthCheckQueue.add('redis-summary-jobs-email', {
        flowId,
        provider: 'redis-summary-jobs-email',
        executedAt: executionTime.toISOString(),
        correlationId,
        totals: emailData.totals,
        highlights: emailData.highlights,
        queueCount: queueSummaries.length
      });

      const duration = Date.now() - start;

      logger.info('Redis summary email provider completed', {
        provider: 'redis-summary-jobs-email',
        duration,
        jobId: job.id,
        correlationId
      });

      return {
        success: true,
        totalJobsCreated: 1,
        failedJobs: 0,
        duration,
        jobs: [job],
        emailResult
      };
    } catch (error) {
      await notifyFailure(error.message, { flowId, correlationId });

      return {
        success: false,
        totalJobsCreated: 0,
        failedJobs: 1,
        error: error.message,
        correlationId
      };
    } finally {
      logger.setCorrelationId(null);
    }
  },

  helpers: {
    formatEst,
    collectQueueSummaries,
    buildHighlights,
    aggregateTotals,
    executeSummary,
    QUEUE_TARGETS
  }
};


