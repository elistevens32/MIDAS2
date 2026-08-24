/**
 * Scheduled Health Check Flow Orchestrator
 *
 * Executes hourly diagnostics and remediation across Redis, queues, and flow schedules.
 */

const moment = require('moment-timezone');

const { healthCheckQueue, getQueuePerformanceMetrics, sloMonitor } = require('../../queues');
const { logger } = require('../../../utils/logger');
const alertManager = require('../../../services/alerting/alert-manager');

const redisHealthCheck = require('./redis-health-check');
const failedJobsCleanup = require('./failed_jobs_cleanup');
const verifyFlowRecurrence = require('./verify-flow-recurrence');

const PROVIDER_NAME = 'scheduled-health-check';
const ALERT_TYPE = 'scheduled-health-check';
const TZ = 'America/New_York';
const TRADING_WINDOW_START_MINUTES = 8 * 60; // 08:00 EST
const TRADING_WINDOW_END_MINUTES = 18 * 60; // 18:00 EST

function isWithinTradingWindow(now) {
  const isoWeekday = now.isoWeekday();
  if (isoWeekday > 5) {
    return false;
  }

  const minutesSinceMidnight = now.hours() * 60 + now.minutes();
  return minutesSinceMidnight >= TRADING_WINDOW_START_MINUTES &&
    minutesSinceMidnight < TRADING_WINDOW_END_MINUTES;
}

async function createHealthAlert({ correlationId, severity, title, message, context = {} }) {
  try {
    const alert = await alertManager.createAlert({
      type: ALERT_TYPE,
      category: 'health-check',
      severity,
      title,
      message,
      context_data: {
        ...context,
        correlationId,
        channel: 'Health Check Alerts'
      },
      source: PROVIDER_NAME,
      correlation_id: correlationId
    });
    return alert;
  } catch (error) {
    logger.error('Failed to create scheduled health check alert', {
      provider: PROVIDER_NAME,
      severity,
      error: error.message
    });
    return null;
  }
}

function mapSLOSeverity(severity) {
  switch (severity) {
    case 'high':
      return 'critical';
    case 'medium':
      return 'warning';
    default:
      return 'info';
  }
}

async function collectQueueMetrics() {
  const metrics = await getQueuePerformanceMetrics();
  const sloBreaches = sloMonitor.checkSLOs(metrics);

  return {
    metrics,
    sloBreaches
  };
}

module.exports = {
  jobConfig: {
    name: PROVIDER_NAME,
    description: 'Orchestrates hourly health diagnostics and remediation across queues and flows',
    queue: 'health-check-queue',
    data: {
      type: PROVIDER_NAME
    },
    options: {
      priority: 1,
      attempts: 3,
      backoff: {
        type: 'fixed',
        delay: 3000
      }
    }
  },

  createJobs: async function(parameters = {}, flowId = null, overrideOptions = {}) {
    const correlationId = logger.generateCorrelationId();
    logger.setCorrelationId(correlationId);

    const startTime = Date.now();
    const now = overrideOptions.now
      ? moment(overrideOptions.now).tz(TZ)
      : moment().tz(TZ);
    const forceRun = Boolean(overrideOptions.force);

    const withinWindow = isWithinTradingWindow(now);

    const stages = [];
    const issues = [];

    const stageWrapper = async (name, fn, { alertSeverity = 'critical', evaluateSuccess, skipAlertOnSLOBreaches = false } = {}) => {
      const stageStart = Date.now();
      try {
        const result = await fn();
        const success = evaluateSuccess ? evaluateSuccess(result) : true;

        stages.push({
          name,
          status: success ? 'success' : 'issue',
          durationMs: Date.now() - stageStart,
          result
        });

        if (!success) {
          const message = `Stage "${name}" reported issues`;
          issues.push({
            stage: name,
            severity: alertSeverity,
            message,
            context: result
          });

          // Option 1: Skip generic alerts when SLO breaches exist (they'll be handled by recordSLOBreaches)
          // This prevents duplicate alerts for the same issue
          const hasSLOBreaches = result?.sloBreaches && result.sloBreaches.length > 0;
          const shouldCreateAlert = !(skipAlertOnSLOBreaches && hasSLOBreaches);

          if (shouldCreateAlert) {
            await createHealthAlert({
              correlationId,
              severity: alertSeverity,
              title: `Scheduled Health Check - ${name} issues`,
              message,
              context: { result }
            });
          }
        }

        return result;
      } catch (error) {
        const durationMs = Date.now() - stageStart;
        stages.push({
          name,
          status: 'failed',
          durationMs,
          error: error.message
        });

        const message = `Stage "${name}" failed: ${error.message}`;

        await createHealthAlert({
          correlationId,
          severity: alertSeverity,
          title: `Scheduled Health Check - ${name} failure`,
          message,
          context: { error: error.message }
        });

        throw error;
      }
    };

    // Track SLO breach alerts to enable resolution and consolidation
    const sloBreachAlerts = new Map(); // key: `${queue}-${type}`, value: { alertId, breach }

    const recordSLOBreaches = async (label, sloBreaches, previousBreaches = []) => {
      const resolvedAlertIds = [];
      
      // Create a map of previous breaches for comparison
      const previousBreachMap = new Map();
      previousBreaches.forEach(breach => {
        const key = `${breach.queue}-${breach.type}`;
        previousBreachMap.set(key, breach);
      });

      // Create a map of current breaches
      const currentBreachMap = new Map();
      sloBreaches.forEach(breach => {
        const key = `${breach.queue}-${breach.type}`;
        currentBreachMap.set(key, breach);
      });

      // Check for resolved breaches (existed before but not now)
      for (const [key, previousBreach] of previousBreachMap.entries()) {
        if (!currentBreachMap.has(key)) {
          // This breach was resolved
          const trackedAlert = sloBreachAlerts.get(key);
          if (trackedAlert && trackedAlert.alertId) {
            resolvedAlertIds.push(trackedAlert.alertId);
            sloBreachAlerts.delete(key);
          }
        }
      }

      // Resolve alerts for fixed breaches
      if (resolvedAlertIds.length > 0) {
        try {
          await alertManager.resolveMultipleAlerts(
            resolvedAlertIds,
            'scheduled-health-check',
            `SLO breach resolved after remediation - ${label}`
          );
          logger.info('Resolved SLO breach alerts after remediation', {
            provider: PROVIDER_NAME,
            correlationId,
            resolvedCount: resolvedAlertIds.length,
            label
          });
        } catch (error) {
          logger.error('Failed to resolve SLO breach alerts', {
            provider: PROVIDER_NAME,
            correlationId,
            error: error.message
          });
        }
      }

      // Create or update alerts for current breaches
      for (const breach of sloBreaches) {
        const key = `${breach.queue}-${breach.type}`;
        const severity = mapSLOSeverity(breach.severity);
        
        // Determine if this is a new breach or a persistent one
        const isNewBreach = !previousBreachMap.has(key);
        const isPersistent = !isNewBreach && label === 'post-remediation';
        
        // Consolidate pre/post remediation into a single alert message
        let title, message;
        if (label === 'pre-remediation') {
          title = `Queue SLO breach: ${breach.queue} - ${breach.type}`;
          message = `Queue "${breach.queue}" ${breach.type} breach detected: value=${breach.value}, threshold=${breach.threshold}. Monitoring through remediation...`;
        } else {
          // post-remediation
          if (isNewBreach) {
            title = `Queue SLO breach: ${breach.queue} - ${breach.type}`;
            message = `Queue "${breach.queue}" ${breach.type} breach detected after remediation: value=${breach.value}, threshold=${breach.threshold}`;
          } else {
            // Persistent breach
            title = `Queue SLO breach: ${breach.queue} - ${breach.type} (persistent)`;
            message = `Queue "${breach.queue}" ${breach.type} breach persists after remediation: value=${breach.value}, threshold=${breach.threshold}. Issue not resolved.`;
          }
        }

        issues.push({
          stage: `${label}-queue-metrics`,
          severity,
          message,
          context: { ...breach, isNewBreach, isPersistent }
        });

        // Only create alert for pre-remediation or new post-remediation breaches
        // Persistent breaches will have their pre-remediation alert remain active (we don't create a new one)
        if (label === 'pre-remediation' || isNewBreach) {
          const alert = await createHealthAlert({
            correlationId,
            severity,
            title,
            message,
            context: {
              ...breach,
              remediationPhase: label,
              isNewBreach,
              isPersistent
            }
          });

          // Track the alert for potential resolution
          if (alert && alert.id) {
            sloBreachAlerts.set(key, { alertId: alert.id, breach });
          }
        } else if (isPersistent) {
          // For persistent breaches, log that the issue persists
          // The pre-remediation alert remains active to indicate the issue
          logger.info('SLO breach persists after remediation', {
            provider: PROVIDER_NAME,
            correlationId,
            queue: breach.queue,
            type: breach.type,
            value: breach.value,
            threshold: breach.threshold,
            previousValue: previousBreachMap.get(key)?.value
          });
        }
      }
    };

    try {
      if (!withinWindow && !forceRun) {
        logger.info('Scheduled health check skipped - outside trading window', {
          provider: PROVIDER_NAME,
          now: now.toISOString()
        });

        return {
          success: true,
          skipped: true,
          reason: 'Outside trading window',
          totalJobsCreated: 0,
          failedJobs: 0,
          duration: Date.now() - startTime,
          correlationId
        };
      }

      logger.info('Scheduled health check started', {
        provider: PROVIDER_NAME,
        flowId,
        correlationId,
        tradingWindow: withinWindow,
        forced: forceRun
      });

      const redisResult = await stageWrapper(
        'redis-diagnostics',
        () => redisHealthCheck.runChecks({
          mode: parameters.redisMode || 'light',
          includeSlowlog: parameters.includeSlowlog !== false,
          includeLatency: parameters.includeLatency !== false,
          slowlogLimit: parameters.slowlogLimit
        }),
        {
          alertSeverity: 'warning',
          evaluateSuccess: (result) => result?.success !== false
        }
      );

      const queueMetricsBefore = await stageWrapper(
        'queue-metrics-before',
        () => collectQueueMetrics(),
        {
          alertSeverity: 'warning',
          evaluateSuccess: (result) => (result?.sloBreaches?.length || 0) === 0,
          skipAlertOnSLOBreaches: true // Skip generic alert, let recordSLOBreaches handle it
        }
      );

      const preRemediationBreaches = queueMetricsBefore?.sloBreaches || [];
      if (preRemediationBreaches.length > 0) {
        await recordSLOBreaches('pre-remediation', preRemediationBreaches, []);
      }

      const flowVerification = await stageWrapper(
        'verify-flow-recurrence',
        () => verifyFlowRecurrence.processJob({
          data: {
            type: 'verify-flow-recurrence',
            frequency: 'hourly',
            triggeredBy: PROVIDER_NAME
          }
        }),
        {
          alertSeverity: 'critical',
          evaluateSuccess: (result) => result?.success !== false && (result?.errors || 0) === 0
        }
      );

      if (flowVerification?.errors > 0) {
        issues.push({
          stage: 'verify-flow-recurrence',
          severity: 'warning',
          message: `${flowVerification.errors} flows required attention during verification`,
          context: flowVerification
        });
      }

      const remediationSummary = await stageWrapper(
        'failed-jobs-trim-retry',
        () => failedJobsCleanup.runLightCleanup(parameters.remediationOptions || {}),
        {
          alertSeverity: 'warning',
          evaluateSuccess: (result) => (result?.errors?.length || 0) === 0
        }
      );

      if (remediationSummary?.backlogWarnings?.length) {
        for (const warning of remediationSummary.backlogWarnings) {
          issues.push({
            stage: 'failed-jobs-trim-retry',
            severity: warning.severity,
            message: warning.message,
            context: warning
          });
        }
      }

      if (remediationSummary?.errors?.length) {
        for (const error of remediationSummary.errors) {
          issues.push({
            stage: 'failed-jobs-trim-retry',
            severity: 'warning',
            message: error.message || 'Light cleanup error',
            context: error
          });
        }
      }

      const queueMetricsAfter = await stageWrapper(
        'queue-metrics-after',
        () => collectQueueMetrics(),
        {
          alertSeverity: 'critical',
          evaluateSuccess: (result) => (result?.sloBreaches?.length || 0) === 0,
          skipAlertOnSLOBreaches: true // Skip generic alert, let recordSLOBreaches handle it
        }
      );

      const postRemediationBreaches = queueMetricsAfter?.sloBreaches || [];
      if (postRemediationBreaches.length > 0 || preRemediationBreaches.length > 0) {
        // Pass pre-remediation breaches for comparison to enable resolution
        await recordSLOBreaches('post-remediation', postRemediationBreaches, preRemediationBreaches);
      }

      const summaryJob = await healthCheckQueue.add(`${PROVIDER_NAME}-summary`, {
        flowId,
        provider: PROVIDER_NAME,
        executedAt: now.toISOString(),
        correlationId,
        tradingWindow: {
          startMinutes: TRADING_WINDOW_START_MINUTES,
          endMinutes: TRADING_WINDOW_END_MINUTES,
          withinWindow
        },
        stages,
        issues,
        redisResult,
        queueMetrics: {
          before: queueMetricsBefore,
          after: queueMetricsAfter
        },
        remediation: remediationSummary
      });

      const criticalIssues = issues.filter((issue) => issue.severity === 'critical');
      const success = criticalIssues.length === 0;

      const duration = Date.now() - startTime;

      logger.info('Scheduled health check completed', {
        provider: PROVIDER_NAME,
        correlationId,
        duration,
        issues: issues.length,
        criticalIssues: criticalIssues.length,
        totalJobsCreated: 1
      });

      return {
        success,
        totalJobsCreated: 1,
        failedJobs: success ? 0 : criticalIssues.length,
        duration,
        jobs: [summaryJob],
        correlationId,
        issues,
        stages
      };
    } catch (error) {
      logger.error('Scheduled health check failed', {
        provider: PROVIDER_NAME,
        correlationId,
        error: error.message,
        stack: error.stack
      });

      return {
        success: false,
        totalJobsCreated: 0,
        failedJobs: 1,
        error: error.message,
        correlationId,
        stages,
        issues
      };
    } finally {
      logger.setCorrelationId(null);
    }
  }
};
