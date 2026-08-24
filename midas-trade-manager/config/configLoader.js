/**
 * Trade Manager Configuration Loader
 * Phase 1.1: Loads and validates configuration from config.json
 * 
 * Provides access to all Trade Manager configuration settings including:
 * - Portfolio heat limits
 * - Drawdown thresholds
 * - Correlation/factor exposure limits
 * - Sector exposure limits
 * - Volatility scaling parameters
 * - Session kill-switch rules
 * - Position sizing rules
 */

const fs = require('fs');
const path = require('path');

let config = null;

/**
 * Load configuration from config.json
 * @returns {Object} Configuration object
 */
function loadConfig() {
  if (config) {
    return config;
  }

  const configPath = path.join(__dirname, 'config.json');
  
  if (!fs.existsSync(configPath)) {
    throw new Error(`Trade Manager configuration file not found: ${configPath}`);
  }

  const configData = fs.readFileSync(configPath, 'utf8');
  config = JSON.parse(configData);

  // Validate critical configuration values
  validateConfig(config);

  return config;
}

/**
 * Validate configuration values
 * @param {Object} cfg - Configuration object
 */
function validateConfig(cfg) {
  // Validate portfolio heat thresholds
  if (!cfg.portfolioHeat) {
    throw new Error('Missing portfolioHeat configuration');
  }
  if (cfg.portfolioHeat.softHaltThreshold < 0 || cfg.portfolioHeat.softHaltThreshold > 1) {
    throw new Error('portfolioHeat.softHaltThreshold must be between 0 and 1');
  }
  if (cfg.portfolioHeat.hardHaltThreshold < 0 || cfg.portfolioHeat.hardHaltThreshold > 1) {
    throw new Error('portfolioHeat.hardHaltThreshold must be between 0 and 1');
  }
  if (cfg.portfolioHeat.softHaltThreshold >= cfg.portfolioHeat.hardHaltThreshold) {
    throw new Error('portfolioHeat.softHaltThreshold must be less than hardHaltThreshold');
  }

  // Validate drawdown thresholds
  if (!cfg.drawdown) {
    throw new Error('Missing drawdown configuration');
  }
  if (cfg.drawdown.alertThreshold < 0 || cfg.drawdown.alertThreshold > 1) {
    throw new Error('drawdown.alertThreshold must be between 0 and 1');
  }
  if (cfg.drawdown.haltThreshold < 0 || cfg.drawdown.haltThreshold > 1) {
    throw new Error('drawdown.haltThreshold must be between 0 and 1');
  }

  // Validate correlation/factor exposure
  if (!cfg.correlation) {
    throw new Error('Missing correlation configuration');
  }
  if (cfg.correlation.maxFactorExposure < 0 || cfg.correlation.maxFactorExposure > 1) {
    throw new Error('correlation.maxFactorExposure must be between 0 and 1');
  }

  // Validate max concurrent positions
  if (!cfg.maxConcurrentPositions || cfg.maxConcurrentPositions.limit < 1) {
    throw new Error('maxConcurrentPositions.limit must be >= 1');
  }

  // Validate position sizing
  if (!cfg.positionSizing) {
    throw new Error('Missing positionSizing configuration');
  }
  if (cfg.positionSizing.kelly && cfg.positionSizing.kelly.fractionMin >= cfg.positionSizing.kelly.fractionMax) {
    throw new Error('positionSizing.kelly.fractionMin must be less than fractionMax');
  }

  // Validate daily loss limit
  if (!cfg.dailyLossLimit) {
    throw new Error('Missing dailyLossLimit configuration');
  }
  if (cfg.dailyLossLimit.multiplier <= 0) {
    throw new Error('dailyLossLimit.multiplier must be > 0');
  }
}

/**
 * Get portfolio heat configuration
 * @returns {Object} Portfolio heat configuration
 */
function getPortfolioHeatConfig() {
  const cfg = loadConfig();
  return cfg.portfolioHeat;
}

/**
 * Get drawdown configuration
 * @returns {Object} Drawdown configuration
 */
function getDrawdownConfig() {
  const cfg = loadConfig();
  return cfg.drawdown;
}

/**
 * Get correlation/factor exposure configuration
 * @returns {Object} Correlation configuration
 */
function getCorrelationConfig() {
  const cfg = loadConfig();
  return cfg.correlation;
}

/**
 * Get sector exposure limits
 * @returns {Object} Sector exposure limits
 */
function getSectorExposureLimits() {
  const cfg = loadConfig();
  return cfg.sectorExposure.limits;
}

/**
 * Get volatility scaling configuration
 * @returns {Object} Volatility scaling configuration
 */
function getVolatilityScalingConfig() {
  const cfg = loadConfig();
  return cfg.volatilityScaling;
}

/**
 * Get session kill-switch configuration
 * @returns {Object} Session kill-switch configuration
 */
function getSessionKillConfig() {
  const cfg = loadConfig();
  return cfg.sessionKill;
}

/**
 * Get position sizing configuration
 * @returns {Object} Position sizing configuration
 */
function getPositionSizingConfig() {
  const cfg = loadConfig();
  return cfg.positionSizing;
}

/**
 * Get pyramiding rules
 * @returns {Object} Pyramiding rules
 */
function getPyramidingConfig() {
  const cfg = loadConfig();
  return cfg.pyramiding;
}

/**
 * Get daily loss limit configuration
 * @returns {Object} Daily loss limit configuration
 */
function getDailyLossLimitConfig() {
  const cfg = loadConfig();
  return cfg.dailyLossLimit;
}

/**
 * Get max concurrent positions limit
 * @returns {number} Max concurrent positions
 */
function getMaxConcurrentPositions() {
  const cfg = loadConfig();
  return cfg.maxConcurrentPositions.limit;
}

/**
 * Get One-Cancels-All (OCA) configuration
 * @returns {Object} OCA configuration
 */
function getOcaConfig() {
  const cfg = loadConfig();
  return cfg.oneCancelsAll;
}

/**
 * Get emergency controls configuration
 * @returns {Object} Emergency controls configuration
 */
function getEmergencyControlsConfig() {
  const cfg = loadConfig();
  return cfg.emergencyControls;
}

/**
 * Get hotkey binding configuration
 * Phase 7.2: Physical Hotkey Binding
 * @returns {Object} Hotkey binding configuration
 */
function getHotkeyBindingConfig() {
  const cfg = loadConfig();
  return cfg.emergencyControls?.hotkeyBinding || {
    enabled: false,
    keybinding: 'Ctrl+Shift+F',
    description: 'Physical hotkey binding for emergency flatten (optional)'
  };
}

/**
 * Get Dark Forest integration configuration
 * @returns {Object} Dark Forest integration configuration
 */
function getDarkForestIntegrationConfig() {
  const cfg = loadConfig();
  return cfg.darkForestIntegration;
}

/**
 * Get portfolio state configuration
 * @returns {Object} Portfolio state configuration
 */
function getPortfolioStateConfig() {
  const cfg = loadConfig();
  return cfg.portfolioState;
}

/**
 * Get equity tracking configuration
 * @returns {Object} Equity tracking configuration
 */
function getEquityTrackingConfig() {
  const cfg = loadConfig();
  return cfg.equityTracking;
}

/**
 * Reload configuration (useful for testing or hot-reloading)
 */
function reloadConfig() {
  config = null;
  return loadConfig();
}

module.exports = {
  loadConfig,
  getPortfolioHeatConfig,
  getDrawdownConfig,
  getCorrelationConfig,
  getSectorExposureLimits,
  getVolatilityScalingConfig,
  getSessionKillConfig,
  getPositionSizingConfig,
  getPyramidingConfig,
  getDailyLossLimitConfig,
  getMaxConcurrentPositions,
  getOcaConfig,
  getEmergencyControlsConfig,
  getHotkeyBindingConfig, // Phase 7.2: Hotkey binding configuration
  getDarkForestIntegrationConfig,
  getPortfolioStateConfig,
  getEquityTrackingConfig,
  reloadConfig
};

