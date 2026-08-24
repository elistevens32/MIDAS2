const json5 = require('json5');
const fs = require('fs');
const path = require('path');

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

const SETTINGS_PATH = path.join(__dirname, 'json', 'email-settings.json');
let settings = null;

/**
 * Load email settings from JSON5 file
 * @returns {Object} Settings object with enabled flag and emailTypes
 */
function loadSettings() {
  try {
    if (!fs.existsSync(SETTINGS_PATH)) {
      getLogger().warn('Email settings file not found, using default disabled state', {
        type: 'email_settings_file_missing',
        path: SETTINGS_PATH
      });
      return { enabled: false, emailTypes: {} };
    }

    const content = fs.readFileSync(SETTINGS_PATH, 'utf-8');
    settings = json5.parse(content);
    
    getLogger().debug('Email settings loaded successfully', {
      type: 'email_settings_loaded',
      enabled: settings.enabled,
      emailTypeCount: Object.keys(settings.emailTypes || {}).length
    });
    
    return settings;
  } catch (error) {
    getLogger().error('Error loading email settings', {
      type: 'email_settings_load_error',
      error: error.message,
      stack: error.stack,
      path: SETTINGS_PATH
    });
    // Return default disabled state on error
    return { enabled: false, emailTypes: {} };
  }
}

/**
 * Check if email system is enabled
 * @returns {boolean} True if email system is enabled
 */
function isEmailSystemEnabled() {
  if (!settings) loadSettings();
  return settings?.enabled === true;
}

/**
 * Get recipients array for specific email type
 * @param {string} emailType - Email type identifier (e.g., 'daily-summary-email')
 * @returns {Array<string>} Array of recipient email addresses
 */
function getRecipients(emailType) {
  if (!settings) loadSettings();
  if (!isEmailSystemEnabled()) return [];
  return settings?.emailTypes?.[emailType]?.recipients || [];
}

/**
 * Phase 3: Get template filename for specific email type
 * @param {string} emailType - Email type identifier (e.g., 'daily-summary-email')
 * @returns {string|null} Template filename (e.g., 'daily-summary.html') or null if not found
 */
function getTemplate(emailType) {
  if (!settings) loadSettings();
  if (!isEmailSystemEnabled()) return null;
  const template = settings?.emailTypes?.[emailType]?.template;
  
  if (template) {
    getLogger().debug('Template retrieved for email type', {
      type: 'email_template_retrieved',
      emailType,
      template
    });
  } else {
    getLogger().warn('No template found for email type', {
      type: 'email_template_not_found',
      emailType
    });
  }
  
  return template || null;
}

/**
 * Manually reload settings from file
 */
function reloadSettings() {
  getLogger().info('Reloading email settings', {
    type: 'email_settings_reload'
  });
  const newSettings = loadSettings();
  
  getLogger().info('Email settings reloaded', {
    type: 'email_settings_reloaded',
    enabled: newSettings.enabled,
    emailTypeCount: Object.keys(newSettings.emailTypes || {}).length
  });
}

/**
 * Initialize email settings module with file watching
 * Uses chokidar for robust file watching (better than fs.watchFile)
 * @returns {Promise<void>}
 */
function initializeSettings() {
  // Load settings initially
  const initialSettings = loadSettings();
  const isEnabled = isEmailSystemEnabled();
  
  getLogger().info('Email settings initialized', {
    type: 'email_settings_initialized',
    enabled: isEnabled,
    emailTypeCount: Object.keys(initialSettings.emailTypes || {}).length
  });
  
  // Use chokidar for robust file watching
  try {
    const chokidar = require('chokidar');
    
    const watcher = chokidar.watch(SETTINGS_PATH, {
      persistent: true,
      ignoreInitial: true,
      awaitWriteFinish: {
        stabilityThreshold: 500, // Wait 500ms for file write to complete
        pollInterval: 100
      }
    });

    watcher.on('change', () => {
      getLogger().info('Email settings file changed, reloading', {
        type: 'email_settings_file_changed'
      });
      const reloadedSettings = loadSettings();
      const newEnabled = isEmailSystemEnabled();
      
      getLogger().info('Email settings reloaded after file change', {
        type: 'email_settings_reloaded',
        enabled: newEnabled,
        emailTypeCount: Object.keys(reloadedSettings.emailTypes || {}).length
      });
    });

    watcher.on('error', (error) => {
      getLogger().error('Error watching email settings file', {
        type: 'email_settings_watcher_error',
        error: error.message,
        stack: error.stack
      });
    });

    getLogger().info('Email settings file watcher initialized', {
      type: 'email_settings_watcher_initialized',
      path: SETTINGS_PATH
    });
    
    // Handle graceful shutdown
    process.on('SIGINT', () => {
      getLogger().debug('Closing email settings watcher on SIGINT', {
        type: 'email_settings_watcher_shutdown'
      });
      watcher.close();
    });
    
    process.on('SIGTERM', () => {
      getLogger().debug('Closing email settings watcher on SIGTERM', {
        type: 'email_settings_watcher_shutdown'
      });
      watcher.close();
    });
    
  } catch (error) {
    getLogger().warn('Failed to initialize file watcher, hot-reload disabled', {
      type: 'email_settings_watcher_init_failed',
      error: error.message,
      note: 'Email settings will work but hot-reload is disabled'
    });
  }
}

module.exports = {
  isEmailSystemEnabled,
  getRecipients,
  getTemplate, // Phase 3: Get template filename for email type
  reloadSettings,
  initializeSettings
};

