/**
 * Signal Generator Configuration Loader
 * 
 * Loads and validates configuration from config.json
 * Supports hot-reloading in development mode
 * Supports production-specific overrides via production.config.json
 */

const fs = require('fs');
const path = require('path');

let config = null;
let watchHandle = null;

/**
 * Load configuration from config.json
 * In production, merges with production.config.json overrides
 * @returns {Object} Configuration object
 */
function loadConfig() {
  if (config) {
    return config;
  }

  const configPath = path.join(__dirname, 'config.json');
  
  if (!fs.existsSync(configPath)) {
    throw new Error(`Configuration file not found: ${configPath}`);
  }

  const configData = fs.readFileSync(configPath, 'utf8');
  config = JSON.parse(configData);

  // In production, merge with production.config.json if it exists
  if (process.env.NODE_ENV === 'production') {
    const productionConfigPath = path.join(__dirname, 'production.config.json');
    if (fs.existsSync(productionConfigPath)) {
      try {
        const productionConfigData = fs.readFileSync(productionConfigPath, 'utf8');
        const productionOverrides = JSON.parse(productionConfigData);
        config = deepMerge(config, productionOverrides);
        // Remove comment fields
        removeComments(config);
      } catch (error) {
        console.warn('Warning: Error loading production config, using base config:', error.message);
      }
    }
  }

  // Validate configuration structure
  validateConfig(config);

  // Set up file watching in development mode
  if (process.env.NODE_ENV !== 'production' && !watchHandle) {
    setupFileWatcher(configPath);
  }

  return config;
}

/**
 * Deep merge two objects
 * @param {Object} target - Target object
 * @param {Object} source - Source object
 * @returns {Object} Merged object
 */
function deepMerge(target, source) {
  const output = { ...target };
  
  for (const key in source) {
    // Skip comment fields
    if (key.startsWith('_')) {
      continue;
    }
    
    if (isObject(source[key]) && isObject(target[key])) {
      output[key] = deepMerge(target[key], source[key]);
    } else {
      output[key] = source[key];
    }
  }
  
  return output;
}

/**
 * Check if value is an object
 * @param {*} value - Value to check
 * @returns {boolean} True if object
 */
function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Remove comment fields from config object
 * @param {Object} obj - Config object
 */
function removeComments(obj) {
  for (const key in obj) {
    if (key.startsWith('_')) {
      delete obj[key];
    } else if (isObject(obj[key])) {
      removeComments(obj[key]);
    }
  }
}

/**
 * Set up file watcher for hot-reloading in development
 * @param {string} configPath - Path to config file
 */
function setupFileWatcher(configPath) {
  try {
    watchHandle = fs.watchFile(configPath, { interval: 1000 }, (curr, prev) => {
      if (curr.mtime !== prev.mtime) {
        console.log('🔄 Signal Gen config file changed, reloading...');
        config = null; // Clear cache to force reload
        try {
          loadConfig();
          console.log('✅ Signal Gen configuration reloaded successfully');
        } catch (error) {
          console.error('❌ Failed to reload Signal Gen configuration:', error.message);
          // Keep old config on error
          config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        }
      }
    });
  } catch (error) {
    console.warn('⚠️  Could not set up config file watcher:', error.message);
  }
}

/**
 * Get configuration value by section and key
 * Supports dot notation for nested keys (e.g., 'tsnFilters.adx.minAdxGlobal')
 * @param {string} section - Configuration section name
 * @param {string} key - Configuration key (supports dot notation for nested keys)
 * @param {*} defaultValue - Default value if not found
 * @returns {*} Configuration value or default
 * @example
 * getConfig('tsnFilters', 'adx.minAdxGlobal') → 20
 * getConfig('cache', 'defaultLookback') → 500
 * getConfig('invalid', 'key', 'default') → 'default'
 */
function getConfig(section, key = null, defaultValue = null) {
  const cfg = loadConfig();
  
  if (!cfg[section]) {
    return defaultValue;
  }

  if (!key) {
    return cfg[section];
  }

  // Support dot notation for nested keys
  const keys = key.split('.');
  let value = cfg[section];

  for (const k of keys) {
    if (value && typeof value === 'object' && k in value) {
      value = value[k];
    } else {
      return defaultValue;
    }
  }

  return value;
}

/**
 * Validate configuration structure and values
 * @param {Object} cfg - Configuration object
 * @throws {Error} If configuration is invalid
 */
function validateConfig(cfg) {
  // Required sections
  const requiredSections = [
    'tsnFilters',
    'barValidation',
    'cache',
    'signal',
    'position',
    'strategy',
    'monitoring',
    'deployment'
  ];

  for (const section of requiredSections) {
    if (!cfg[section]) {
      throw new Error(`Missing required configuration section: ${section}`);
    }
  }

  // Validate TSN Filters
  if (!cfg.tsnFilters.adx || typeof cfg.tsnFilters.adx.defaultThreshold !== 'number') {
    throw new Error('Missing or invalid tsnFilters.adx.defaultThreshold');
  }
  if (cfg.tsnFilters.adx.defaultThreshold < 0 || cfg.tsnFilters.adx.defaultThreshold > 100) {
    throw new Error('tsnFilters.adx.defaultThreshold must be between 0 and 100');
  }

  if (!cfg.tsnFilters.session || typeof cfg.tsnFilters.session.skipFirstMins !== 'number') {
    throw new Error('Missing or invalid tsnFilters.session.skipFirstMins');
  }
  if (cfg.tsnFilters.session.skipFirstMins < 0 || cfg.tsnFilters.session.skipLastMins < 0) {
    throw new Error('tsnFilters.session.skipFirstMins and skipLastMins must be >= 0');
  }

  if (!cfg.tsnFilters.vix || typeof cfg.tsnFilters.vix.maxVix !== 'number') {
    throw new Error('Missing or invalid tsnFilters.vix.maxVix');
  }
  if (cfg.tsnFilters.vix.maxVix < 0) {
    throw new Error('tsnFilters.vix.maxVix must be >= 0');
  }

  if (!cfg.tsnFilters.consecutiveLoss || typeof cfg.tsnFilters.consecutiveLoss.maxLosses !== 'number') {
    throw new Error('Missing or invalid tsnFilters.consecutiveLoss.maxLosses');
  }
  if (cfg.tsnFilters.consecutiveLoss.maxLosses < 1) {
    throw new Error('tsnFilters.consecutiveLoss.maxLosses must be >= 1');
  }

  if (!cfg.tsnFilters.atrSpike || typeof cfg.tsnFilters.atrSpike.maxAtrRatio !== 'number') {
    throw new Error('Missing or invalid tsnFilters.atrSpike.maxAtrRatio');
  }
  if (cfg.tsnFilters.atrSpike.maxAtrRatio < 1) {
    throw new Error('tsnFilters.atrSpike.maxAtrRatio must be >= 1');
  }
  const validActions = ['BLOCK', 'HALVE_SIZE', 'PAUSE'];
  if (!validActions.includes(cfg.tsnFilters.atrSpike.action)) {
    throw new Error(`tsnFilters.atrSpike.action must be one of: ${validActions.join(', ')}`);
  }

  // Validate forecast filter config (Phase 11.3)
  if (cfg.tsnFilters.forecast) {
    if (typeof cfg.tsnFilters.forecast.enabled !== 'boolean') {
      throw new Error('Missing or invalid tsnFilters.forecast.enabled');
    }
    
    if (cfg.tsnFilters.forecast.session) {
      if (typeof cfg.tsnFilters.forecast.session.avoidOpenCloseMinutes !== 'number') {
        throw new Error('Missing or invalid tsnFilters.forecast.session.avoidOpenCloseMinutes');
      }
      if (cfg.tsnFilters.forecast.session.avoidOpenCloseMinutes < 0) {
        throw new Error('tsnFilters.forecast.session.avoidOpenCloseMinutes must be >= 0');
      }
      if (typeof cfg.tsnFilters.forecast.session.avoidGlobex !== 'boolean') {
        throw new Error('Missing or invalid tsnFilters.forecast.session.avoidGlobex');
      }
    }
    
    if (cfg.tsnFilters.forecast.rollover) {
      if (typeof cfg.tsnFilters.forecast.rollover.volumeThreshold !== 'number') {
        throw new Error('Missing or invalid tsnFilters.forecast.rollover.volumeThreshold');
      }
      if (cfg.tsnFilters.forecast.rollover.volumeThreshold < 0 || cfg.tsnFilters.forecast.rollover.volumeThreshold > 1) {
        throw new Error('tsnFilters.forecast.rollover.volumeThreshold must be between 0 and 1');
      }
    }
    
    if (cfg.tsnFilters.forecast.blockingRegimes && !Array.isArray(cfg.tsnFilters.forecast.blockingRegimes)) {
      throw new Error('tsnFilters.forecast.blockingRegimes must be an array');
    }
    
    if (cfg.tsnFilters.forecast.highVolAtrThreshold && (typeof cfg.tsnFilters.forecast.highVolAtrThreshold !== 'number' || cfg.tsnFilters.forecast.highVolAtrThreshold < 0)) {
      throw new Error('tsnFilters.forecast.highVolAtrThreshold must be a number >= 0');
    }
  }

  // Validate Bar Validation
  if (!cfg.barValidation.maxAge) {
    throw new Error('Missing barValidation.maxAge');
  }
  const requiredTimeframes = ['1m', '5m', '15m', '1h', 'daily', 'weekly'];
  for (const tf of requiredTimeframes) {
    if (typeof cfg.barValidation.maxAge[tf] !== 'number' || cfg.barValidation.maxAge[tf] < 0) {
      throw new Error(`barValidation.maxAge.${tf} must be a positive number`);
    }
  }

  // Validate Cache
  if (typeof cfg.cache.defaultLookback !== 'number' || cfg.cache.defaultLookback < 1) {
    throw new Error('cache.defaultLookback must be >= 1');
  }
  if (typeof cfg.cache.warmupBars !== 'number' || cfg.cache.warmupBars < 1) {
    throw new Error('cache.warmupBars must be >= 1');
  }
  if (typeof cfg.cache.ttlMinutes !== 'number' || cfg.cache.ttlMinutes < 1) {
    throw new Error('cache.ttlMinutes must be >= 1');
  }

  // Validate Signal
  if (typeof cfg.signal.minConfidenceThreshold !== 'number') {
    throw new Error('Missing or invalid signal.minConfidenceThreshold');
  }
  if (cfg.signal.minConfidenceThreshold < 0 || cfg.signal.minConfidenceThreshold > 100) {
    throw new Error('signal.minConfidenceThreshold must be between 0 and 100');
  }

  // Validate Position
  if (typeof cfg.position.defaultMaxBars !== 'number' || cfg.position.defaultMaxBars < 1) {
    throw new Error('position.defaultMaxBars must be >= 1');
  }
  if (typeof cfg.position.watchdogBuffer !== 'number' || cfg.position.watchdogBuffer < 0) {
    throw new Error('position.watchdogBuffer must be >= 0');
  }

  // Validate Strategy
  if (typeof cfg.strategy.minBarsRequired !== 'number' || cfg.strategy.minBarsRequired < 1) {
    throw new Error('strategy.minBarsRequired must be >= 1');
  }

  // Validate Monitoring
  if (!Array.isArray(cfg.monitoring.qualityMetricsWindows) || cfg.monitoring.qualityMetricsWindows.length === 0) {
    throw new Error('monitoring.qualityMetricsWindows must be a non-empty array');
  }
  if (typeof cfg.monitoring.refreshIntervalSeconds !== 'number' || cfg.monitoring.refreshIntervalSeconds < 1) {
    throw new Error('monitoring.refreshIntervalSeconds must be >= 1');
  }

  // Validate Deployment
  if (!cfg.deployment.schedules) {
    throw new Error('Missing deployment.schedules');
  }
  const requiredSchedules = ['1m', '5m', '15m', '1h', 'daily'];
  for (const schedule of requiredSchedules) {
    if (!cfg.deployment.schedules[schedule]) {
      throw new Error(`Missing deployment.schedules.${schedule}`);
    }
  }
  if (!cfg.deployment.timezone) {
    throw new Error('Missing deployment.timezone');
  }
}

/**
 * Get TSN filter configuration section
 * @returns {Object} TSN filter configuration
 */
/**
 * Get TSN (Thou Shalt Not) filters configuration
 * 
 * Phase 5.6: Returns global TSN filter configuration from config.json
 * This is merged with deployment-specific overrides in tsnManager.getTsnConfig()
 * 
 * @returns {Object} TSN filters configuration object
 */
function getTsnConfig() {
  return getConfig('tsnFilters');
}

/**
 * Get bar timestamp validation configuration
 * @returns {Object} Bar validation configuration
 */
function getBarValidationConfig() {
  return getConfig('barValidation');
}

/**
 * Reload configuration (useful for testing or manual reload)
 * @returns {Object} Reloaded configuration object
 */
function reloadConfig() {
  config = null;
  return loadConfig();
}

/**
 * Clean up file watcher (useful for testing)
 */
function cleanup() {
  if (watchHandle) {
    fs.unwatchFile(watchHandle);
    watchHandle = null;
  }
  config = null;
}

module.exports = {
  loadConfig,
  getConfig,
  validateConfig,
  getTsnConfig,
  getBarValidationConfig,
  reloadConfig,
  cleanup
};

