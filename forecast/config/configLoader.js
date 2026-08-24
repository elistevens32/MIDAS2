/**
 * Forecast Engine Configuration Loader
 * 
 * Loads and validates configuration from forecast-config.json
 * Provides typed accessors for all configuration sections
 */

const fs = require('fs');
const path = require('path');

let configCache = null;
let configPath = null;

/**
 * Load configuration from JSON file
 * @returns {Object} Configuration object
 */
function loadConfig() {
  if (configCache) {
    return configCache;
  }

  if (!configPath) {
    configPath = path.join(__dirname, 'forecast-config.json');
  }

  try {
    if (!fs.existsSync(configPath)) {
      throw new Error(`Configuration file not found: ${configPath}`);
    }

    const configData = fs.readFileSync(configPath, 'utf8');
    const config = JSON.parse(configData);

    // Validate required sections
    validateConfig(config);

    configCache = config;
    console.log('✅ Forecast Engine configuration loaded successfully');
    return config;
  } catch (error) {
    console.error('❌ Failed to load Forecast Engine configuration:', error.message);
    throw error;
  }
}

/**
 * Validate configuration structure
 * @param {Object} config - Configuration object
 */
function validateConfig(config) {
  const requiredSections = [
    'regimeThresholds',
    'updateConfiguration',
    'cacheConfiguration',
    'calculationParameters',
    'vixConfiguration',
    'defaultInstruments',
    'regimeChangeDetection'
  ];

  for (const section of requiredSections) {
    if (!config[section]) {
      throw new Error(`Missing required configuration section: ${section}`);
    }
  }
}

/**
 * Get configuration value by section and key
 * @param {string} section - Configuration section name
 * @param {string} key - Configuration key (supports dot notation for nested keys)
 * @param {*} defaultValue - Default value if not found
 * @returns {*} Configuration value or default
 */
function getConfig(section, key = null, defaultValue = null) {
  const config = loadConfig();
  
  if (!config[section]) {
    return defaultValue;
  }

  if (!key) {
    return config[section];
  }

  // Support dot notation for nested keys
  const keys = key.split('.');
  let value = config[section];
  
  for (const k of keys) {
    if (value && typeof value === 'object' && k in value) {
      value = value[k];
    } else {
      return defaultValue;
    }
  }

  return value !== undefined ? value : defaultValue;
}

/**
 * Get regime thresholds configuration
 * @returns {Object} Regime thresholds
 */
function getRegimeThresholds() {
  return getConfig('regimeThresholds');
}

/**
 * Get update configuration (offsets and frequencies)
 * @returns {Object} Update configuration
 */
function getUpdateConfig() {
  return getConfig('updateConfiguration');
}

/**
 * Get cache configuration
 * @returns {Object} Cache configuration
 */
function getCacheConfig() {
  return getConfig('cacheConfiguration');
}

/**
 * Get calculation parameters
 * @returns {Object} Calculation parameters
 */
function getCalculationParams() {
  return getConfig('calculationParameters');
}

/**
 * Get VIX configuration
 * @returns {Object} VIX configuration
 */
function getVixConfig() {
  return getConfig('vixConfiguration');
}

/**
 * Get regime change detection rules
 * @returns {Array} Significant regime change rules
 */
function getRegimeChangeRules() {
  return getConfig('regimeChangeDetection', 'significantChanges', []);
}

/**
 * Get default instruments
 * @returns {Array} Default instrument roots
 */
function getDefaultInstruments() {
  return getConfig('defaultInstruments', 'roots', ['ES', 'NQ', 'RTY', 'CL', 'GC']);
}

/**
 * Reload configuration (useful for dev/testing)
 */
function reloadConfig() {
  configCache = null;
  return loadConfig();
}

/**
 * Get session configuration (TIER-0 UPGRADE)
 * @returns {Object} Session configuration
 */
function getSessionConfig() {
  return getConfig('sessionConfig');
}

/**
 * Get rollover configuration (TIER-0 UPGRADE)
 * @returns {Object} Rollover configuration
 */
function getRolloverConfig() {
  return getConfig('rolloverConfig');
}

/**
 * Get Efficiency Ratio configuration (TIER-1 UPGRADE)
 * @returns {Object} ER configuration
 */
function getErConfig() {
  return getConfig('erConfig');
}

/**
 * Get VIX term structure configuration (TIER-0 UPGRADE)
 * @returns {Object} VIX term structure configuration
 */
function getVixTermConfig() {
  return getConfig('vixTermConfig');
}

/**
 * Get Regime Persistence Filter configuration (Phase 5.2: TIER-1 UPGRADE)
 * Prevents one-bar wonder flips by requiring regime stable for minimum N bars
 * @returns {Object} Persistence configuration with minStableBars per timeframe
 */
function getPersistenceConfig() {
  return getConfig('persistenceConfig', null, {
    minStableBars: {
      '5min': 5,
      '15min': 4,
      '1hour': 3,
      '4hour': 3,
      'daily': 3,
      'weekly': 2,
      'monthly': 2,
      'quarterly': 2,
      'yearly': 1
    }
  });
}

module.exports = {
  loadConfig,
  getConfig,
  getRegimeThresholds,
  getUpdateConfig,
  getCacheConfig,
  getCalculationParams,
  getVixConfig,
  getRegimeChangeRules,
  getDefaultInstruments,
  getSessionConfig,
  getRolloverConfig,
  getErConfig,
  getPersistenceConfig,
  getVixTermConfig,
  reloadConfig
};

