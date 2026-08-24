const { createAuditProvider } = require('./audit-provider-factory');
const {
  auditDailySummaryEmail
} = require('../../../scripts/audits/daily-summary-email-audit');

const baseProvider = createAuditProvider({
  name: 'daily-summary-email-audit',
  description: 'Daily summary email audit - triggers email flow execution',
  runAudit: (parameters) => {
    // Extract flowId from parameters if available (passed from audit-health-check-flow)
    const flowId = parameters.flowId || null;
    return auditDailySummaryEmail(flowId);
  },
  alertType: 'email-audit',
  alertCategory: 'audit-communication',
  evaluateSeverity: (result) => {
    if (!result) {
      return 'warning';
    }

    // Check if email was successfully triggered
    if (result.emailTriggered) {
      if (result.emailTriggered.success) {
        // Email job created successfully - healthy
        return 'healthy';
      } else if (result.emailTriggered.skipped) {
        // Email trigger skipped due to prerequisites - warning
        return 'warning';
      } else {
        // Email trigger failed - critical
        return 'critical';
      }
    }

    // Fallback: check recommendations for issues
    if ((result.recommendations || []).length > 0) {
      // Check if there are critical issues (email config invalid, etc.)
      const hasCriticalIssues = result.recommendations.some(rec => 
        rec.includes('Email configuration error') || 
        rec.includes('Cannot trigger email')
      );
      return hasCriticalIssues ? 'critical' : 'warning';
    }

    return 'healthy';
  },
  extractSummary: (result) => ({
    emailSystemStatus: result.emailSystemStatus || {},
    emailConfiguration: result.emailConfiguration || {},
    emailTriggered: result.emailTriggered || {},
    recommendations: result.recommendations || []
  }),
  extractAlertContext: (result) => ({
    emailSystemStatus: result.emailSystemStatus || {},
    emailConfiguration: result.emailConfiguration || {},
    emailTriggered: result.emailTriggered || {},
    recommendations: result.recommendations || []
  })
});

// Override createJobs to pass flowId through parameters
module.exports = {
  ...baseProvider,
  async createJobs(parameters = {}, flowId = null, overrideOptions = {}) {
    // Include flowId in parameters so runAudit can access it
    const parametersWithFlowId = {
      ...parameters,
      flowId
    };
    return baseProvider.createJobs(parametersWithFlowId, flowId, overrideOptions);
  }
};


