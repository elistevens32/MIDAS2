/**
 * Audit Alert Message Builders
 * Phase 4.1: Reusable helper functions for building specific alert messages
 * 
 * This module provides provider-specific message builders that generate
 * human-readable, actionable alert messages based on audit results.
 */

/**
 * Build specific alert message for daily-summary-email-audit
 * 
 * @param {Object} auditResult - The audit result object
 * @param {string} severity - The severity level ('critical', 'warning', 'healthy')
 * @returns {Object} Object with {message, title} or null if no specific message
 */
function buildDailySummaryEmailAuditMessage(auditResult, severity) {
  // Email trigger failed - critical
  if (auditResult.emailTriggered && !auditResult.emailTriggered.success && !auditResult.emailTriggered.skipped) {
    const errorMsg = auditResult.emailTriggered.error || 'Unknown error';
    const errorTruncated = errorMsg.length > 200 ? errorMsg.substring(0, 200) + '...' : errorMsg;
    return {
      message: `Failed to trigger daily summary email: ${errorTruncated}`,
      title: `Daily summary email audit Critical Finding: Email Trigger Failed`
    };
  }
  
  // Email trigger skipped - warning
  if (auditResult.emailTriggered && auditResult.emailTriggered.skipped) {
    const reason = auditResult.emailTriggered.reason || 'Unknown reason';
    return {
      message: `Email trigger skipped: ${reason}`,
      title: `Daily summary email audit Warning: Email Trigger Skipped`
    };
  }
  
  // Email configuration invalid - critical
  if (auditResult.emailConfiguration && !auditResult.emailConfiguration.valid) {
    const configError = auditResult.emailConfiguration.error || 'Invalid email configuration';
    return {
      message: `Email configuration error: ${configError}`,
      title: `Daily summary email audit Critical Finding: Email Configuration Error`
    };
  }
  
  // Email system disabled - warning
  if (auditResult.emailSystemStatus && !auditResult.emailSystemStatus.enabled) {
    return {
      message: 'Email system is disabled in email-settings.json',
      title: `Daily summary email audit Warning: Email System Disabled`
    };
  }
  
  // No recipients configured - warning
  if (auditResult.emailSystemStatus && auditResult.emailSystemStatus.recipientCount === 0) {
    return {
      message: 'No recipients configured for daily-summary-email',
      title: `Daily summary email audit Warning: No Recipients Configured`
    };
  }
  
  return null;
}

/**
 * Build specific alert message for any audit provider
 * 
 * @param {string} providerName - The name of the audit provider
 * @param {Object} auditResult - The audit result object
 * @param {string} severity - The severity level ('critical', 'warning', 'healthy')
 * @returns {Object} Object with {message, title} or null if no specific message builder exists
 */
function buildAuditAlertMessage(providerName, auditResult, severity) {
  // Provider-specific message builders
  if (providerName === 'daily-summary-email-audit') {
    return buildDailySummaryEmailAuditMessage(auditResult, severity);
  }
  
  // Add other providers as needed...
  // if (providerName === 'other-provider') {
  //   return buildOtherProviderMessage(auditResult, severity);
  // }
  
  return null;
}

/**
 * Build generic fallback alert message
 * 
 * @param {string} providerName - The name of the audit provider
 * @param {string} severity - The severity level ('critical', 'warning', 'healthy')
 * @returns {Object} Object with {message, title}
 */
function buildGenericAlertMessage(providerName, severity) {
  const message = severity === 'warning'
    ? `Audit ${providerName} reported warnings requiring attention.`
    : `Audit ${providerName} reported critical issues that need immediate action.`;
  
  const title = severity === 'warning'
    ? `${providerName} Warning`
    : `${providerName} Critical Finding`;
  
  return { message, title };
}

module.exports = {
  buildDailySummaryEmailAuditMessage,
  buildAuditAlertMessage,
  buildGenericAlertMessage
};

