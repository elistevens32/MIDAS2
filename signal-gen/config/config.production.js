/**
 * Production Configuration Loader
 * 
 * Loads production-specific configuration overrides
 * Merges with base config.json for production environment
 */

const fs = require('fs');
const path = require('path');
const configLoader = require('./configLoader');

/**
 * Load production configuration
 * 
 * Merges base config.json with production.config.json overrides
 * 
 * @returns {Object} Production configuration object
 */
function loadProductionConfig() {
  const baseConfig = configLoader.loadConfig();
  const productionConfigPath = path.join(__dirname, 'production.config.json');
  
  // If production config exists, merge it
  if (fs.existsSync(productionConfigPath)) {
    try {
      const productionConfigData = fs.readFileSync(productionConfigPath, 'utf8');
      const productionOverrides = JSON.parse(productionConfigData);
      
      // Deep merge production overrides into base config
      const mergedConfig = deepMerge(baseConfig, productionOverrides);
      
      // Remove comment fields
      removeComments(mergedConfig);
      
      return mergedConfig;
    } catch (error) {
      console.warn('Error loading production config, using base config:', error.message);
      return baseConfig;
    }
  }
  
  return baseConfig;
}

/**
 * Deep merge two objects
 * 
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
 * 
 * @param {*} value - Value to check
 * @returns {boolean} True if object
 */
function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Remove comment fields from config object
 * 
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
 * Get production-specific config value
 * 
 * @param {string} key - Config key (dot notation, e.g., 'cache.ttlMinutes')
 * @returns {*} Config value
 */
function getProductionConfig(key) {
  const config = loadProductionConfig();
  const keys = key.split('.');
  let value = config;
  
  for (const k of keys) {
    if (value && typeof value === 'object' && k in value) {
      value = value[k];
    } else {
      return undefined;
    }
  }
  
  return value;
}

module.exports = {
  loadProductionConfig,
  getProductionConfig
};

