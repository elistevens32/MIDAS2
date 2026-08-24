const handlebars = require('handlebars');
const fs = require('fs').promises;
const path = require('path');
const { convert } = require('html-to-text');
const validator = require('validator');
const os = require('os');
const { 
  transporter, 
  checkConnectionHealth, 
  resetConnectionPool, 
  getConnectionPoolState 
} = require('./emailConfig');
const emailSettings = require('./emailSettings');

// Lazy load logger to handle path issues
let logger = null;
function getLogger() {
  if (!logger) {
    try {
      logger = require('../../utils/logger').logger;
    } catch (err) {
      // Fallback: create a simple logger if utils/logger not available
      logger = {
        info: console.log,
        warn: console.warn,
        error: console.error,
        debug: console.log
      };
    }
  }
  return logger;
}

// Phase 2 Step 8: Email sending configuration
const EMAIL_CONFIG = {
  MAX_RETRIES: 3,
  RETRY_DELAYS: [1000, 2000, 4000], // Exponential backoff: 1s, 2s, 4s
  SMTP_TIMEOUT: 30000, // 30 seconds timeout for SMTP operations
  RATE_LIMIT_RETRY_DELAY: 60000, // 1 minute delay for rate limit retries
  MAX_RATE_LIMIT_RETRIES: 3,
  // Connection error retry configuration (longer delays for connection issues)
  CONNECTION_ERROR_RETRIES: 5,
  CONNECTION_ERROR_DELAYS: [5000, 10000, 20000, 30000, 60000], // 5s, 10s, 20s, 30s, 60s
  // Health check before sending
  ENABLE_HEALTH_CHECK: true,
  // Pool reset threshold
  POOL_RESET_FAILURE_THRESHOLD: 3
};

// Phase 2 Step 8: Enhanced error categorization
function categorizeEmailError(error) {
  const errorCode = error.code || error.responseCode || 'unknown';
  const responseCode = error.responseCode;
  const errorMessage = error.message || '';
  
  // Determine connection error subcategory for better diagnostics
  let connectionSubcategory = null;
  if (error.code === 'ECONNREFUSED') {
    connectionSubcategory = 'refused';
  } else if (error.code === 'ETIMEDOUT') {
    connectionSubcategory = 'timeout';
  } else if (error.code === 'ENOTFOUND') {
    connectionSubcategory = 'dns_resolution';
  } else if (error.code === 'ECONNRESET') {
    connectionSubcategory = 'reset';
  }
  
  // Extract host/port from error message for diagnostics
  const hostPortMatch = errorMessage.match(/(\d+\.\d+\.\d+\.\d+):(\d+)|([\w.-]+):(\d+)/);
  const host = hostPortMatch ? (hostPortMatch[1] || hostPortMatch[3]) : process.env.SMTP_HOST;
  const port = hostPortMatch ? (hostPortMatch[2] || hostPortMatch[4]) : process.env.SMTP_PORT;
  
  return {
    category: 
      // Connection errors
      (error.code === 'ECONNREFUSED' || error.code === 'ETIMEDOUT' || error.code === 'ENOTFOUND' || error.code === 'ECONNRESET') ? 'connection' :
      // Authentication errors
      (responseCode === 535 || responseCode === 534 || error.code === 'EAUTH') ? 'authentication' :
      // Rate limit errors
      (responseCode === 421 || responseCode === 450 || responseCode === 452 || errorMessage.toLowerCase().includes('rate limit')) ? 'rate_limit' :
      // Validation errors
      (responseCode === 550 || responseCode === 551 || responseCode === 552 || responseCode === 553) ? 'validation' :
      // Server errors
      (responseCode >= 500) ? 'server' :
      // Timeout errors
      (error.code === 'ETIMEDOUT' || errorMessage.toLowerCase().includes('timeout')) ? 'timeout' :
      // Unknown
      'unknown',
    errorCode,
    responseCode,
    connectionSubcategory,
    host,
    port,
    isRetryable: 
      error.code === 'ECONNREFUSED' || 
      error.code === 'ETIMEDOUT' || 
      error.code === 'ENOTFOUND' ||
      error.code === 'ECONNRESET' ||
      responseCode === 421 ||
      responseCode === 450 ||
      responseCode === 452 ||
      (responseCode >= 500 && responseCode < 600),
    isRateLimit: responseCode === 421 || responseCode === 450 || responseCode === 452 || errorMessage.toLowerCase().includes('rate limit'),
    // Diagnostic suggestions based on error type
    diagnosticSuggestion: 
      error.code === 'ECONNREFUSED' ? 
        `Connection refused to ${host}:${port}. Check: 1) SMTP server is running, 2) Firewall allows port ${port}, 3) Network connectivity, 4) IP reputation (may be blocked by Gmail)` :
      error.code === 'ETIMEDOUT' ? 
        `Connection timeout to ${host}:${port}. Check: 1) Network latency, 2) Firewall rules, 3) SMTP server response time` :
      error.code === 'ENOTFOUND' ? 
        `DNS resolution failed for ${host}. Check: 1) Hostname is correct, 2) DNS server accessibility, 3) Network connectivity` :
      null
  };
}

// Cache compiled templates for performance
const templateCache = new Map();

// Register Handlebars helpers
handlebars.registerHelper('eq', function(a, b) {
  return a === b;
});

/**
 * Get environment domain for email display
 * Follows hostname-based pattern similar to dbConfig.js
 * @returns {string} Environment domain (e.g., 'localhost:3000', 'live.midasapp.xyz')
 */
function getEnvironmentDomain() {
  // Check for explicit environment variable first
  if (process.env.EMAIL_ENVIRONMENT_DOMAIN) {
    return process.env.EMAIL_ENVIRONMENT_DOMAIN;
  }

  // Use hostname-based detection (similar to dbConfig.js pattern)
  const hostname = os.hostname();
  
  // Determine environment based on hostname
  if (hostname.includes('localhost') || hostname.includes('127.0.0.1')) {
    return process.env.PORT ? `localhost:${process.env.PORT}` : 'localhost:3000';
  } else if (hostname.includes('ip-') || process.env.HOSTNAME === 'production') {
    return 'live.midasapp.xyz';
  } else if (process.env.HOSTNAME === 'paper' || hostname.includes('paper')) {
    return 'paper.localhost:3000';
  } else {
    // Fallback to hostname or default
    return hostname || 'unknown';
  }
}

/**
 * Load and compile Handlebars template (cached for performance)
 * @param {string} templateName - Name of template file (without .html extension)
 * @param {Object} data - Data object to pass to template
 * @returns {Promise<string>} Rendered HTML string
 */
async function loadEmailTemplate(templateName, data) {
  try {
    // Check cache first
    if (!templateCache.has(templateName)) {
      const templatePath = path.join(__dirname, 'templates', `${templateName}.html`);
      
      getLogger().info('Loading email template', {
        type: 'template_load',
        templateName,
        templatePath
      });
      
      const templateContent = await fs.readFile(templatePath, 'utf-8');
      const compiledTemplate = handlebars.compile(templateContent);
      templateCache.set(templateName, compiledTemplate);
      
      getLogger().info('Email template loaded and cached', {
        type: 'template_cached',
        templateName,
        templateSize: templateContent.length
      });
    }
    
    // Use cached compiled template
    getLogger().debug('Rendering email template', {
      type: 'template_render',
      templateName,
      dataKeys: Object.keys(data || {})
    });
    
    const renderedHtml = templateCache.get(templateName)(data);
    
    getLogger().debug('Email template rendered successfully', {
      type: 'template_render_success',
      templateName,
      htmlLength: renderedHtml.length
    });
    
    return renderedHtml;
  } catch (error) {
    getLogger().error('Error loading or rendering email template', {
      type: 'template_error',
      templateName,
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Clear template cache (useful for development)
 * @param {string|null} templateName - Specific template to clear, or null to clear all
 */
function clearTemplateCache(templateName = null) {
  if (templateName) {
    templateCache.delete(templateName);
    console.log(`🗑️  Cleared template cache for: ${templateName}`);
  } else {
    templateCache.clear();
    console.log('🗑️  Cleared all template cache');
  }
}

/**
 * Generate plain text version from HTML content
 * Uses html-to-text library for robust conversion
 * @param {string} html - HTML content
 * @returns {string} Plain text version
 */
function generatePlainTextFromHTML(html) {
  try {
    return convert(html, {
      wordwrap: 80,
      selectors: [
        { selector: 'a', options: { ignoreHref: false } },
        { selector: 'img', format: 'skip' }
      ]
    });
  } catch (error) {
    console.error('❌ Error converting HTML to plain text:', error.message);
    // Fallback: simple text extraction
    return html.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
  }
}

/**
 * Validate email address format
 * @param {string} email - Email address to validate
 * @returns {boolean} True if email is valid
 */
function validateEmailAddress(email) {
  return validator.isEmail(email);
}

/**
 * Generic email sending function (always multipart: HTML + plain text)
 * @param {Object} options - Email options
 * @param {string} options.subject - Email subject
 * @param {string} options.html - HTML email content
 * @param {string} [options.text] - Optional plain text (auto-generated if not provided)
 * @param {string|Array} [options.to] - Recipient email(s) - overridden by emailType if provided
 * @param {string} [options.emailType] - Email type identifier (e.g., 'daily-summary-email')
 * @param {string} [options.cc] - CC recipient(s)
 * @param {string} [options.bcc] - BCC recipient(s)
 * @returns {Promise<Object>} Result object with success, messageId, or error
 */
async function sendEmail(options) {
  const emailSendStartTime = Date.now();
  
  try {
    // Check if email system is enabled
    if (!emailSettings.isEmailSystemEnabled()) {
      getLogger().warn('Email system is disabled in email-settings.json', {
        type: 'email_send_disabled',
        emailType: options.emailType
      });
      return { success: false, message: 'Email system disabled', skipped: true };
    }

    // Get recipients from settings if emailType is provided, otherwise use options
    let recipients = options.to;
    if (options.emailType) {
      const settingsRecipients = emailSettings.getRecipients(options.emailType);
      if (settingsRecipients.length > 0) {
        recipients = settingsRecipients;
        getLogger().info('Using recipients from email-settings.json', {
          type: 'email_recipients',
          emailType: options.emailType,
          recipientCount: settingsRecipients.length
        });
      } else if (!recipients) {
        // Fallback to environment variables if no settings recipients
        recipients = process.env.EMAIL_TO;
        getLogger().info('No settings recipients found, using EMAIL_TO env var', {
          type: 'email_recipients_fallback',
          emailType: options.emailType
        });
      }
    } else {
      // Fallback to environment variables if no emailType specified
      recipients = recipients || process.env.EMAIL_TO;
      getLogger().info('Using recipients from options or EMAIL_TO env var', {
        type: 'email_recipients',
        fromOptions: !!options.to
      });
    }

    // Validate recipients
    if (!recipients || (Array.isArray(recipients) && recipients.length === 0)) {
      getLogger().warn('No recipients configured for email', {
        type: 'email_no_recipients',
        emailType: options.emailType
      });
      return { success: false, message: 'No recipients configured', skipped: true };
    }

    // Validate email addresses before sending
    const recipientList = Array.isArray(recipients) ? recipients : recipients.split(',').map(r => r.trim());
    const invalidEmails = recipientList.filter(email => !validateEmailAddress(email));
    if (invalidEmails.length > 0) {
      getLogger().error('Invalid email addresses detected', {
        type: 'email_validation_error',
        invalidEmails,
        emailType: options.emailType
      });
      throw new Error(`Invalid email addresses: ${invalidEmails.join(', ')}`);
    }

    getLogger().info('Sending email', {
      type: 'email_send_start',
      emailType: options.emailType,
      recipientCount: recipientList.length,
      subject: options.subject
    });

    // Generate plain text from HTML if not provided
    let plainText;
    try {
      plainText = options.text || generatePlainTextFromHTML(options.html);
      getLogger().debug('Plain text generated', {
        type: 'email_plain_text',
        generated: !options.text,
        textLength: plainText.length
      });
    } catch (error) {
      getLogger().warn('Failed to generate plain text, using fallback', {
        type: 'email_plain_text_error',
        error: error.message
      });
      // Fallback: simple text extraction
      plainText = options.html.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
    }

    const mailOptions = {
      from: process.env.EMAIL_FROM || '"MIDAS System" <no-reply@midasapp.xyz>',
      to: Array.isArray(recipients) ? recipients.join(', ') : recipients,
      subject: options.subject,
      // Always include both HTML and plain text (multipart email)
      html: options.html,
      text: plainText,
    };

    // Add CC if provided
    if (options.cc) {
      mailOptions.cc = Array.isArray(options.cc) ? options.cc.join(', ') : options.cc;
      getLogger().debug('CC recipients added', {
        type: 'email_cc',
        count: Array.isArray(options.cc) ? options.cc.length : 1
      });
    }

    // Add BCC if provided
    if (options.bcc) {
      mailOptions.bcc = Array.isArray(options.bcc) ? options.bcc.join(', ') : options.bcc;
      getLogger().debug('BCC recipients added', {
        type: 'email_bcc',
        count: Array.isArray(options.bcc) ? options.bcc.length : 1
      });
    }

    // Check connection health before sending (if enabled)
    if (EMAIL_CONFIG.ENABLE_HEALTH_CHECK) {
      const healthCheck = await checkConnectionHealth();
      if (!healthCheck.healthy) {
        getLogger().warn('SMTP connection health check failed before sending', {
          type: 'email_health_check_failed',
          error: healthCheck.error.message,
          errorCode: healthCheck.error.code,
          consecutiveFailures: healthCheck.consecutiveFailures,
          emailType: options.emailType
        });
        
        // Reset pool if too many consecutive failures
        if (healthCheck.consecutiveFailures >= EMAIL_CONFIG.POOL_RESET_FAILURE_THRESHOLD) {
          getLogger().info('Resetting SMTP connection pool due to consecutive health check failures', {
            type: 'email_pool_reset_triggered',
            consecutiveFailures: healthCheck.consecutiveFailures
          });
          await resetConnectionPool();
        }
      }
    }

    // Get pool state for diagnostics
    const poolState = getConnectionPoolState();

    // Phase 2 Step 8: Send email with timeout and retry logic
    const smtpStartTime = Date.now();
    const info = await sendEmailWithTimeout(mailOptions, options.emailType);
    const smtpDuration = Date.now() - smtpStartTime;
    const totalDuration = Date.now() - emailSendStartTime;
    
    getLogger().info('Email sent successfully', {
      type: 'email_send_success',
      messageId: info.messageId,
      smtpDuration,
      totalDuration,
      emailType: options.emailType,
      recipientCount: recipientList.length
    });
    
    return { 
      success: true, 
      messageId: info.messageId,
      duration: totalDuration,
      smtpDuration
    };
  } catch (error) {
    const duration = Date.now() - emailSendStartTime;
    
    // Phase 2 Step 8: Enhanced error categorization
    const errorInfo = categorizeEmailError(error);
    
    // Get pool state for diagnostics
    const poolState = getConnectionPoolState();
    
    // Enhanced error logging with diagnostics
    getLogger().error('Error sending email', {
      type: 'email_send_error',
      error: error.message,
      errorCode: errorInfo.errorCode,
      errorCategory: errorInfo.category,
      connectionSubcategory: errorInfo.connectionSubcategory,
      host: errorInfo.host,
      port: errorInfo.port,
      responseCode: errorInfo.responseCode,
      isRetryable: errorInfo.isRetryable,
      isRateLimit: errorInfo.isRateLimit,
      diagnosticSuggestion: errorInfo.diagnosticSuggestion,
      duration,
      emailType: options.emailType,
      // Enhanced diagnostics
      poolState: {
        lastHealthCheck: poolState.lastHealthCheck,
        consecutiveFailures: poolState.consecutiveHealthCheckFailures,
        poolEnabled: poolState.poolEnabled
      },
      stack: error.stack
    });
    
    // Log diagnostic suggestion separately for visibility
    if (errorInfo.diagnosticSuggestion) {
      getLogger().warn('SMTP connection diagnostic', {
        type: 'smtp_diagnostic',
        errorCode: errorInfo.errorCode,
        suggestion: errorInfo.diagnosticSuggestion,
        host: errorInfo.host,
        port: errorInfo.port,
        poolState: poolState.pool
      });
    }
    
    // Reset connection pool on connection errors
    if (errorInfo.category === 'connection' && errorInfo.isRetryable) {
      getLogger().info('Resetting SMTP connection pool due to connection error', {
        type: 'email_pool_reset_on_error',
        errorCode: errorInfo.errorCode,
        connectionSubcategory: errorInfo.connectionSubcategory
      });
      
      try {
        await resetConnectionPool();
      } catch (resetError) {
        getLogger().warn('Failed to reset connection pool', {
          type: 'email_pool_reset_error',
          error: resetError.message
        });
      }
    }
    
    // Phase 2 Step 8: Handle rate limit errors gracefully
    if (errorInfo.isRateLimit) {
      getLogger().warn('Email sending rate limited, should retry later', {
        type: 'email_rate_limit',
        emailType: options.emailType,
        retryable: true
      });
      return {
        success: false,
        message: 'Email rate limit reached',
        rateLimited: true,
        retryable: true,
        errorCategory: errorInfo.category,
        retryAfter: EMAIL_CONFIG.RATE_LIMIT_RETRY_DELAY
      };
    }
    
    // Phase 2 Step 8: Return error info for better handling upstream
    error.emailCategory = errorInfo.category;
    error.isRetryable = errorInfo.isRetryable;
    error.poolState = poolState;
    throw error;
  }
}

/**
 * Phase 2 Step 8: Send email with timeout protection
 * @param {Object} mailOptions - Nodemailer mail options
 * @param {string} emailType - Email type identifier
 * @returns {Promise<Object>} Nodemailer sendMail result
 */
async function sendEmailWithTimeout(mailOptions, emailType) {
  return Promise.race([
    transporter.sendMail(mailOptions),
    new Promise((_, reject) => 
      setTimeout(() => reject(new Error(`SMTP timeout: exceeded ${EMAIL_CONFIG.SMTP_TIMEOUT}ms`)), EMAIL_CONFIG.SMTP_TIMEOUT)
    )
  ]);
}

/**
 * Phase 2 Step 8: Send email with built-in retry logic
 * This function wraps sendEmail() and adds retry logic for cases where sendEmail is called directly
 * Note: For daily summary emails, retry is already handled via executeEmailWithRetry wrapper
 * @param {Object} options - Email options (same as sendEmail)
 * @param {Object} retryOptions - Retry configuration
 * @param {number} retryOptions.maxRetries - Maximum retry attempts (default: 3)
 * @param {Array<number>} retryOptions.delays - Retry delay array in ms (default: [1000, 2000, 4000])
 * @returns {Promise<Object>} Result object with success, messageId, or error
 */
async function sendEmailWithRetry(options, retryOptions = {}) {
  // Determine retry configuration based on error type
  let maxRetries = retryOptions.maxRetries || EMAIL_CONFIG.MAX_RETRIES;
  let delays = retryOptions.delays || EMAIL_CONFIG.RETRY_DELAYS;
  
  let lastError;
  let lastResult;
  let isConnectionError = false;
  
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      // On retry after connection error, use connection-specific delays
      if (attempt > 0 && isConnectionError && !retryOptions.delays) {
        maxRetries = EMAIL_CONFIG.CONNECTION_ERROR_RETRIES;
        delays = EMAIL_CONFIG.CONNECTION_ERROR_DELAYS;
      }
      
      // Attempt to send email
      const result = await sendEmail(options);
      
      // If successful, return result
      if (result.success) {
        if (attempt > 0) {
          getLogger().info('Email sent successfully after retry', {
            type: 'email_send_retry_success',
            emailType: options.emailType,
            attempt,
            totalAttempts: attempt + 1
          });
        }
        return result;
      }
      
      // If skipped (e.g., email system disabled), return immediately
      if (result.skipped) {
        return result;
      }
      
      // If rate limited, handle specially
      if (result.rateLimited) {
        lastResult = result;
        
        // If this is not the last attempt, wait before retrying
        if (attempt < maxRetries) {
          const delay = result.retryAfter || EMAIL_CONFIG.RATE_LIMIT_RETRY_DELAY;
          getLogger().warn('Email rate limited, waiting before retry', {
            type: 'email_rate_limit_retry',
            emailType: options.emailType,
            attempt,
            maxRetries,
            delayMs: delay
          });
          await new Promise(resolve => setTimeout(resolve, delay));
          continue;
        } else {
          // Last attempt failed due to rate limit
          return result;
        }
      }
      
      // Other failures - continue to retry logic below
      lastError = new Error(result.message || 'Email sending failed');
      lastError.attempt = attempt;
      
    } catch (error) {
      lastError = error;
      const errorInfo = categorizeEmailError(error);
      
      // Determine if this is a connection error for retry strategy
      isConnectionError = errorInfo.category === 'connection' && errorInfo.isRetryable;
      
      // On first connection error, switch to connection-specific retry configuration
      if (isConnectionError && attempt === 0 && !retryOptions.delays) {
        maxRetries = EMAIL_CONFIG.CONNECTION_ERROR_RETRIES;
        delays = EMAIL_CONFIG.CONNECTION_ERROR_DELAYS;
        getLogger().info('Switching to connection error retry strategy', {
          type: 'email_retry_strategy_switch',
          emailType: options.emailType,
          newMaxRetries: maxRetries,
          newDelays: delays
        });
      }
      
      // Don't retry on non-retryable errors (auth, validation)
      if (!errorInfo.isRetryable) {
        getLogger().error('Email sending failed with non-retryable error', {
          type: 'email_send_non_retryable',
          emailType: options.emailType,
          errorCategory: errorInfo.category,
          error: error.message
        });
        throw error;
      }
      
      // Log retry attempt
      if (attempt < maxRetries) {
        const delay = delays[attempt] || delays[delays.length - 1];
        getLogger().warn('Email sending failed, retrying', {
          type: 'email_send_retry',
          emailType: options.emailType,
          attempt,
          maxRetries,
          delayMs: delay,
          errorCategory: errorInfo.category,
          connectionError: isConnectionError,
          error: error.message,
          errorCode: errorInfo.errorCode
        });
        
        // Wait before retry
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }
  }
  
  // All retries exhausted
  getLogger().error('Email sending failed after all retries', {
    type: 'email_send_retry_exhausted',
    emailType: options.emailType,
    maxRetries,
    lastError: lastError?.message,
    lastResult: lastResult
  });
  
  // Return last result if available (e.g., rate limit), otherwise throw error
  if (lastResult && !lastResult.success) {
    return lastResult;
  }
  
  throw lastError || new Error('Email sending failed after retries');
}

/**
 * Test SMTP configuration
 * @returns {Promise<boolean>} True if configuration is valid
 */
async function verifyEmailConfig() {
  try {
    await transporter.verify();
    console.log('✅ Email configuration verified successfully');
    return true;
  } catch (error) {
    console.error('❌ Email configuration verification failed:', error.message);
    return false;
  }
}

/**
 * Phase 3: Render email content using template (renamed from formatEmailContent)
 * Generic function that works with any email type by using template mapping
 * 
 * @param {string} emailType - Email type identifier (e.g., 'daily-summary-email')
 * @param {Object} data - Data object to pass to template
 * @returns {Promise<string>} Rendered HTML email content
 */
async function renderEmailContent(emailType, data) {
  try {
    getLogger().debug('Rendering email content', {
      type: 'email_render_start',
      emailType,
      dataKeys: Object.keys(data || {})
    });
    
    // Phase 3: Get template filename from email settings
    const templateFilename = emailSettings.getTemplate(emailType);
    
    if (!templateFilename) {
      throw new Error(`No template found for emailType: ${emailType}`);
    }
    
    // Extract template name (without .html extension) for loadEmailTemplate
    // loadEmailTemplate expects just the name, not the full filename
    const templateName = templateFilename.replace('.html', '');
    
    getLogger().debug('Template resolved', {
      type: 'email_template_resolved',
      emailType,
      templateFilename,
      templateName
    });
    
    // Add environment domain to template data
    const templateData = {
      ...data,
      environmentDomain: getEnvironmentDomain(),
      timestamp: new Date().toLocaleString('en-US', { 
        timeZone: 'America/New_York',
        dateStyle: 'full',
        timeStyle: 'short'
      })
    };

    getLogger().debug('Template data prepared', {
      type: 'email_template_data_prepared',
      emailType,
      environmentDomain: templateData.environmentDomain,
      dataKeys: Object.keys(templateData)
    });

    // Load and render template
    const htmlContent = await loadEmailTemplate(templateName, templateData);
    
    getLogger().debug('Email content rendered successfully', {
      type: 'email_render_success',
      emailType,
      templateName,
      htmlLength: htmlContent.length
    });
    
    return htmlContent;
  } catch (error) {
    getLogger().error('Error rendering email content', {
      type: 'email_render_error',
      emailType,
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

// Phase 3: sendDailySummary() function removed
// Use renderEmailContent() and sendEmail() directly instead
// This function was specific to daily summaries and is no longer needed
// The DailySummaryProcessor now uses the generic renderEmailContent() and sendEmail() functions

module.exports = {
  sendEmail,
  sendEmailWithRetry, // Phase 2 Step 8: Export retry wrapper for direct use
  renderEmailContent, // Phase 3: Renamed from formatEmailContent, now generic
  verifyEmailConfig,
  loadEmailTemplate,
  generatePlainTextFromHTML,
  validateEmailAddress,
  getEnvironmentDomain,
  clearTemplateCache,
  categorizeEmailError // Phase 2 Step 8: Export for use in other modules
  // Phase 3: sendDailySummary() removed - use renderEmailContent() and sendEmail() directly
  // Phase 3: formatEmailContent() removed - renamed to renderEmailContent()
};

