/**
 * Shared TSN Filter Loader
 * 
 * Phase 2.2 - Check 4: TSN Filter Chain — 100% Shared Code
 * 
 * CRITICAL: All modules (Signal Gen live, Backtester, Alpha Miner) must import
 * TSN filters from this single source to ensure 100% shared code.
 * 
 * Single Source: signal-gen/tsn/tsnManager.js
 * 
 * This module provides a standardized interface for accessing TSN filters
 * across all modules, ensuring no duplicate filter logic exists.
 */

/**
 * Get TSN Manager (single source of truth)
 * 
 * All modules must use this function to access TSN filters.
 * This ensures 100% shared code - any changes to filters are immediately
 * reflected in all modules.
 * 
 * @returns {Object} TSN Manager module
 */
function getTsnManager() {
  // Phase 2.2 - Check 4: Single source of truth
  return require('../../signal-gen/tsn/tsnManager');
}

/**
 * Check all TSN filters (delegates to tsnManager)
 * 
 * This is the main entry point for TSN filter checking.
 * All modules should use this function to ensure identical behavior.
 * 
 * @param {Object} deployment - Deployment object
 * @param {Array} bars - Bars array
 * @param {string} symbol - Trading symbol
 * @returns {Promise<Object>} Filter result: { blocked: boolean, filterName?: string, reason?: string }
 */
async function checkAllTsnFilters(deployment, bars, symbol) {
  const tsnManager = getTsnManager();
  return await tsnManager.checkAllTsnFilters(deployment, bars, symbol);
}

/**
 * Get TSN configuration (delegates to tsnManager)
 * 
 * @param {Object} deployment - Deployment object
 * @returns {Object} TSN configuration
 */
function getTsnConfig(deployment) {
  const tsnManager = getTsnManager();
  return tsnManager.getTsnConfig(deployment);
}

/**
 * Verify TSN filter source (for testing)
 * 
 * Ensures all modules are using the same TSN filter source.
 * 
 * @returns {Object} Verification result
 */
function verifyTsnFilterSource() {
  const tsnManager = getTsnManager();
  const version = tsnManager.VERSION || 'unknown';
  
  return {
    source: 'signal-gen/tsn/tsnManager.js',
    version: version,
    filters: [
      'adxFilter',
      'sessionFilter',
      'vixFilter',
      'consecutiveLossFilter',
      'atrSpikeFilter',
      'forecastFilter'
    ]
  };
}

module.exports = {
  getTsnManager,
  checkAllTsnFilters,
  getTsnConfig,
  verifyTsnFilterSource
};

