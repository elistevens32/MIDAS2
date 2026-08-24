/**
 * Audit Provider Factory
 *
 * Wraps existing audit scripts with standardized provider behavior:
 * - Consistent logging with correlation IDs
 * - Optional cadence enforcement (daily/weekly/custom)
 * - Structured BullMQ job creation for audit summaries
 * - Alert routing for warnings/critical findings
 */

const moment = require('moment-timezone');
const { logger } = require('../../../utils/logger');
const alertManager = require('../../../services/alerting/alert-manager');
const { healthCheckQueue } = require('../../queues');
const { buildAuditAlertMessage, buildGenericAlertMessage } = require('./audit-message-builders');

const EST_TIMEZONE = 'America/New_York';

/**
 * Normalize severity string
 * @param {string} severity
 * @returns {'critical'|'warning'|'healthy'|'info'|'error'}
 */
function normalizeSeverity(severity) {
  if (!severity) {
    return 'healthy';
  }

  const value = String(severity).toLowerCase();
  if (['critical', 'warning', 'healthy', 'info', 'error'].includes(value)) {
    return value;
  }

  return 'warning';
}

/**
 * Determine if a provider should run for a given cadence
 * @param {Object} cadence
 * @param {Date|string} executionDate
 * @param {Object} parameters
 * @returns {boolean}
 */
function shouldRunCadence(cadence, executionDate = new Date(), parameters = {}) {
  if (!cadence || cadence.type === 'daily') {
    return true;
  }

  const date = moment(executionDate).tz(EST_TIMEZONE);

  if (cadence.type === 'weekly') {
    const allowedDays = (cadence.days || ['monday']).map((day) => day.toLowerCase());
    const currentDay = date.format('dddd').toLowerCase();
    return allowedDays.includes(currentDay);
  }

  if (cadence.type === 'custom' && typeof cadence.shouldRun === 'function') {
    return cadence.shouldRun(date, parameters);
  }

  return true;
}

/**
 * Create a provider around an audit script
 * @param {Object} options
 * @param {string} options.name
 * @param {string} options.description
 * @param {Function} options.runAudit - async function returning audit result
 * @param {string} options.alertType - alert type identifier
 * @param {string} [options.alertCategory='audit']
 * @param {Function} [options.evaluateSeverity] - returns severity string
 * @param {Function} [options.extractSummary] - reduces audit result for storage
 * @param {Function} [options.extractAlertContext] - reduces audit result for alert payload
 * @param {Object} [options.cadence]
 * @param {Object} [options.jobOptions]
 * @returns {Object} Provider definition
 */
function createAuditProvider({
  name,
  description,
  runAudit,
  alertType,
  alertCategory = 'audit',
  evaluateSeverity,
  extractSummary,
  extractAlertContext,
  cadence,
  jobOptions = {}
}) {
  if (typeof runAudit !== 'function') {
    throw new Error(`runAudit must be a function for provider ${name}`);
  }

  const defaultJobOptions = {
    removeOnComplete: 200,
    removeOnFail: 50,
    priority: 3,
    attempts: 1,
    backoff: {
      type: 'fixed',
      delay: 1000
    }
  };

  const provider = {
    jobConfig: {
      name,
      description,
      queue: 'health-check-queue',
      data: {
        type: 'audit-health-check',
        audit: name
      },
      options: {
        priority: 3,
        attempts: 1
      }
    },

    /**
     * Cadence helper exposed for orchestrators/tests
     */
    shouldRun(executionDate = new Date(), parameters = {}) {
      if (parameters.forceRun === true) {
        return true;
      }

      if (
        Array.isArray(parameters.forceProviders) &&
        parameters.forceProviders.includes(name)
      ) {
        return true;
      }

      return shouldRunCadence(cadence, executionDate, parameters);
    },

    /**
     * Execute audit and create summary job
     */
    async createJobs(parameters = {}, flowId = null, overrideOptions = {}) {
      const start = Date.now();
      const correlationId = logger.generateCorrelationId();
      logger.setCorrelationId(correlationId);

      const dryRun = Boolean(parameters.dryRun || overrideOptions.dryRun);
      const executionDate = parameters.executionDate
        ? new Date(parameters.executionDate)
        : new Date();

      try {
        const auditResult = await runAudit(parameters);
        const severity = normalizeSeverity(
          evaluateSeverity ? evaluateSeverity(auditResult, parameters) : auditResult?.status
        );

        const summary =
          typeof extractSummary === 'function'
            ? extractSummary(auditResult, parameters)
            : auditResult;

        const jobPayload = {
          flowId,
          provider: name,
          executedAt: new Date().toISOString(),
          correlationId,
          severity,
          status: auditResult?.status || severity,
          cadenceType: cadence?.type || 'daily',
          executionDate: moment(executionDate).tz(EST_TIMEZONE).format(),
          summary
        };

        let job = null;

        if (!dryRun) {
          const queueOptions = {
            ...defaultJobOptions,
            ...jobOptions,
            ...overrideOptions.jobOptions
          };

          job = await healthCheckQueue.add(`audit-${name}`, jobPayload, queueOptions);
        }

        const issuesDetected = ['warning', 'critical', 'error'].includes(severity);

        if (issuesDetected && !dryRun) {
          const alertContext =
            typeof extractAlertContext === 'function'
              ? extractAlertContext(auditResult, parameters)
              : summary;

          // Phase 3.4 & 4.1: Build specific message based on audit result using reusable builders
          const specificAlert = buildAuditAlertMessage(name, auditResult, severity);
          
          // Use specific message/title if available, otherwise use generic
          const title = specificAlert?.title || 
            (severity === 'warning'
              ? `${description} Warning`
              : `${description} Critical Finding`);

          const message = specificAlert?.message || 
            (severity === 'warning'
              ? `Audit ${name} reported warnings requiring attention.`
              : `Audit ${name} reported critical issues that need immediate action.`);

          try {
            await alertManager.createAlert({
              type: alertType,
              category: alertCategory,
              severity: severity === 'error' ? 'critical' : severity,
              title,
              message,
              context_data: {
                provider: name,
                severity,
                summary: alertContext,
                flowId,
                correlationId
              },
              source: name,
              correlation_id: correlationId
            });
          } catch (alertError) {
            logger.error('Failed to create audit alert', {
              provider: name,
              error: alertError.message,
              correlationId
            });
          }
        }

        const duration = Date.now() - start;

        logger.info(`${description} audit completed`, {
          provider: name,
          severity,
          duration,
          issuesDetected,
          correlationId,
          dryRun
        });

        return {
          success: !['critical', 'error'].includes(severity),
          totalJobsCreated: job ? 1 : 0,
          failedJobs: ['critical', 'error'].includes(severity) ? 1 : 0,
          duration,
          jobs: job ? [job] : [],
          severity,
          summary,
          correlationId,
          dryRun
        };
      } catch (error) {
        logger.error(`${description} audit failed`, {
          provider: name,
          error: error.message,
          stack: error.stack,
          correlationId
        });

        if (!dryRun) {
          try {
            await alertManager.createAlert({
              type: alertType,
              category: alertCategory,
              severity: 'critical',
              title: `${description} Audit Failure`,
              message: error.message,
              context_data: {
                provider: name,
                flowId,
                correlationId
              },
              source: name,
              correlation_id: correlationId
            });
          } catch (alertError) {
            logger.error('Failed to create audit failure alert', {
              provider: name,
              error: alertError.message,
              correlationId
            });
          }
        }

        return {
          success: false,
          totalJobsCreated: 0,
          failedJobs: 1,
          error: error.message,
          severity: 'critical',
          correlationId,
          dryRun
        };
      } finally {
        logger.setCorrelationId(null);
      }
    }
  };

  return provider;
}

module.exports = {
  createAuditProvider,
  shouldRunCadence,
  normalizeSeverity
};


