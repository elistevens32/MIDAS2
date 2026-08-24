/**
 * Daily Summary Email Audit Script
 * 
 * This script triggers the daily-summary-email flow to execute and send the email.
 * It no longer checks if the email has already been sent - it always triggers it.
 */

const path = require('path');
const { logger } = require('../../utils/logger');
const emailSettings = require('../../config/email/emailSettings');
const { transporter } = require('../../config/email/emailConfig');
const dailySummaryEmailProvider = require('../../jobs/providers/email/daily-summary-email');

async function auditDailySummaryEmail(flowId = null) {
  console.log('\n========================================');
  console.log('Daily Summary Email Audit');
  console.log('========================================\n');

  const auditResults = {
    emailSystemStatus: null,
    emailConfiguration: null,
    emailTriggered: null,
    recommendations: []
  };

  // 1. Check if email system is enabled
  console.log('1. Checking email system status...');
  const isEnabled = emailSettings.isEmailSystemEnabled();
  const recipients = emailSettings.getRecipients('daily-summary-email');
  
  auditResults.emailSystemStatus = {
    enabled: isEnabled,
    recipients: recipients,
    recipientCount: recipients.length
  };
  
  console.log(`   Email System Enabled: ${isEnabled}`);
  console.log(`   Recipients: ${recipients.length > 0 ? recipients.join(', ') : 'NONE CONFIGURED'}`);
  
  if (!isEnabled) {
    auditResults.recommendations.push('Email system is disabled in email-settings.json');
  }
  if (recipients.length === 0) {
    auditResults.recommendations.push('No recipients configured for daily-summary-email');
  }

  // 2. Check email configuration
  console.log('\n2. Checking email configuration...');
  try {
    const verified = await transporter.verify();
    auditResults.emailConfiguration = {
      valid: verified,
      hasTransporter: !!transporter,
      hasOptions: !!transporter.options,
      hasHost: !!transporter.options?.host
    };
    console.log(`   Email Config Valid: ${verified ? '✅' : '❌'}`);
    console.log(`   Transporter Configured: ${!!transporter}`);
    console.log(`   SMTP Host: ${transporter.options?.host || 'NOT SET'}`);
  } catch (error) {
    auditResults.emailConfiguration = {
      valid: false,
      error: error.message
    };
    console.log(`   Email Config Valid: ❌ (${error.message})`);
    auditResults.recommendations.push(`Email configuration error: ${error.message}`);
  }

  // 3. Trigger daily-summary-email flow to execute and send email
  console.log('\n3. Triggering daily-summary-email flow...');
  
  // Use flowId from audit-health-check-flow if provided, otherwise generate one
  const triggerFlowId = flowId || `audit-triggered-${Date.now()}`;
  
  try {
    if (!isEnabled || recipients.length === 0 || !auditResults.emailConfiguration.valid) {
      console.log(`   ⚠️  Skipping email trigger (prerequisites not met)`);
      auditResults.emailTriggered = {
        success: false,
        skipped: true,
        reason: 'Prerequisites not met (email disabled, no recipients, or invalid config)'
      };
      auditResults.recommendations.push('Cannot trigger email: prerequisites not met');
    } else {
      console.log(`   Flow ID: ${triggerFlowId}`);
      console.log(`   Triggering email job creation...`);
      
      // Trigger the daily-summary-email provider to create a job
      const result = await dailySummaryEmailProvider.createJobs({}, triggerFlowId);
      
      if (result.success && result.totalJobsCreated > 0) {
        console.log(`   ✅ Email job created successfully`);
        console.log(`   Job ID: ${result.jobId}`);
        console.log(`   Jobs Created: ${result.totalJobsCreated}`);
        
        auditResults.emailTriggered = {
          success: true,
          jobId: result.jobId,
          totalJobsCreated: result.totalJobsCreated,
          flowId: triggerFlowId
        };
      } else {
        console.log(`   ❌ Failed to create email job`);
        console.log(`   Error: ${result.error || 'Unknown error'}`);
        
        auditResults.emailTriggered = {
          success: false,
          error: result.error || 'Failed to create email job',
          flowId: triggerFlowId
        };
        auditResults.recommendations.push(`Failed to trigger email: ${result.error || 'Unknown error'}`);
      }
    }
  } catch (error) {
    console.log(`   ❌ Error triggering email flow: ${error.message}`);
    auditResults.emailTriggered = {
      success: false,
      error: error.message,
      stack: error.stack,
      flowId: triggerFlowId
    };
    auditResults.recommendations.push(`Error triggering email flow: ${error.message}`);
  }

  // Summary
  console.log('\n========================================');
  console.log('Audit Summary');
  console.log('========================================\n');
  
  console.log('Findings:');
  if (auditResults.emailTriggered?.success) {
    console.log('  ✅ Daily summary email flow triggered successfully');
  } else if (auditResults.emailTriggered?.skipped) {
    console.log(`  ⚠️  Email trigger skipped: ${auditResults.emailTriggered.reason}`);
  } else {
    console.log(`  ❌ Email trigger failed: ${auditResults.emailTriggered?.error || 'Unknown error'}`);
  }
  
  auditResults.recommendations.forEach((rec, idx) => {
    console.log(`  ${idx + 1}. ${rec}`);
  });
  
  console.log('\nRecommendations:');
  if (auditResults.recommendations.length === 0) {
    console.log('  ✅ No issues found - email flow triggered successfully');
  } else {
    console.log('  1. Fix email system configuration issues');
    console.log('  2. Ensure recipients are configured');
    console.log('  3. Verify email configuration is valid');
  }
  
  return auditResults;
}

// Run audit
if (require.main === module) {
  auditDailySummaryEmail()
    .then((results) => {
      console.log('\n✅ Audit completed');
      process.exit(0);
    })
    .catch((error) => {
      console.error('\n❌ Audit failed:', error);
      process.exit(1);
    });
}

module.exports = { auditDailySummaryEmail };
