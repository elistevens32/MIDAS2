const { createAuditProvider } = require('./audit-provider-factory');
const {
  reviewAlertingThresholds
} = require('../../../scripts/audits/alerting-thresholds-review');

module.exports = createAuditProvider({
  name: 'alerting-thresholds-review',
  description: 'Alerting thresholds compliance audit',
  runAudit: () => reviewAlertingThresholds(),
  alertType: 'alerting-thresholds',
  alertCategory: 'audit-compliance',
  evaluateSeverity: (report) => {
    if (!report) {
      return 'warning';
    }

    if (report.status === 'error') {
      return 'critical';
    }

    if ((report.warnings || []).length > 0) {
      return 'warning';
    }

    if ((report.recommendations || []).length > 0) {
      return 'warning';
    }

    return 'healthy';
  },
  extractSummary: (report) => ({
    status: report.status,
    warnings: report.warnings || [],
    recommendations: report.recommendations || [],
    memory: report.currentThresholds?.memory,
    jobFailures: report.currentThresholds?.jobFailures,
    queueDepth: report.currentThresholds?.queueDepth,
    metrics: {
      maxWaitingJobs: report.phase2Metrics?.maxWaitingJobs || 0,
      maxFailedJobs: report.phase2Metrics?.maxFailedJobs || 0,
      dailySummarySuccessRate:
        report.phase2Metrics?.dailySummaryMetrics?.successRate ?? null
    }
  }),
  extractAlertContext: (report) => ({
    warnings: report.warnings || [],
    recommendations: report.recommendations || [],
    metrics: {
      maxWaitingJobs: report.phase2Metrics?.maxWaitingJobs || 0,
      maxFailedJobs: report.phase2Metrics?.maxFailedJobs || 0
    }
  }),
  cadence: {
    type: 'weekly',
    days: ['monday']
  }
});


