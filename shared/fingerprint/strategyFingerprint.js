/**
 * Shared Strategy Fingerprint Generator
 * 
 * Phase 2.2 - Check 6: Strategy Fingerprint & Silent Drift Protection
 * 
 * CRITICAL: Every strategy includes a 32-byte fingerprint covering:
 * - Parameters
 * - TSN filter versions
 * - Forecast Engine version
 * - Bar construction version (dataPreResampler Git SHA)
 * 
 * Fingerprint mismatches block deployment and force re-backtesting.
 * 
 * Single Source: This is the shared fingerprint generator used by all modules.
 */

const crypto = require('crypto');
const { 
  TSN_VERSION, 
  FORECAST_VERSION, 
  DATA_PRE_RESAMPLER_GIT_SHA 
} = require('../constants/versions');

/**
 * Normalize parameters for consistent hashing
 * 
 * Sorts keys and converts to JSON string for consistent hashing.
 * 
 * @param {Object} parameters - Strategy parameters object
 * @returns {string} Normalized parameters string
 */
function normalizeParameters(parameters) {
  if (!parameters || typeof parameters !== 'object') {
    return '{}';
  }
  
  // Sort keys for consistent hashing
  const sortedKeys = Object.keys(parameters).sort();
  const normalized = {};
  
  for (const key of sortedKeys) {
    const value = parameters[key];
    // Convert to string for consistent comparison
    normalized[key] = typeof value === 'number' ? value : String(value);
  }
  
  return JSON.stringify(normalized);
}

/**
 * Generate strategy fingerprint
 * 
 * Phase 2.2 - Check 6: Enhanced fingerprint includes all required components.
 * 
 * Creates a 32-byte hash (64 hex characters) from all strategy components:
 * 1. Strategy parameters (normalized)
 * 2. TSN filter version (TSN_VERSION)
 * 3. Forecast Engine version (FORECAST_VERSION)
 * 4. Bar construction version (DATA_PRE_RESAMPLER_GIT_SHA)
 * 5. Strategy identification (name, file)
 * 6. Symbol and timeframe
 * 
 * @param {Object} config - Strategy configuration:
 *   - {string} strategyName - Strategy name (optional)
 *   - {string} strategyFile - Strategy file name (optional)
 *   - {Object} parameters - Strategy parameters (required)
 *   - {string} symbol - Trading symbol (optional)
 *   - {string} timeframe - Timeframe (optional)
 *   - {Object} tsnOverrides - TSN filter overrides (optional)
 * @returns {string} 32-byte fingerprint (64 hex characters)
 */
function generateStrategyFingerprint(config) {
  const {
    strategyName,
    strategyFile,
    parameters = {},
    symbol,
    timeframe,
    tsnOverrides = {}
  } = config;
  
  try {
    // Component 1: Strategy identification
    const strategyId = `${strategyName || strategyFile || 'unknown'}:${strategyFile || 'unknown'}`;
    
    // Component 2: Normalized parameters
    const normalizedParams = normalizeParameters(parameters);
    
    // Component 3: TSN filter version (Phase 2.2 - Check 6)
    const tsnVersion = TSN_VERSION || 'unknown';
    
    // Component 4: Forecast Engine version (Phase 2.2 - Check 6)
    const forecastVersion = FORECAST_VERSION || 'unknown';
    
    // Component 5: Bar construction version (Phase 2.2 - Check 6)
    const barConstructionVersion = DATA_PRE_RESAMPLER_GIT_SHA || 'unknown';
    
    // Component 6: TSN filter overrides (if any)
    const tsnOverridesStr = normalizeParameters(tsnOverrides);
    
    // Component 7: Symbol and timeframe (affects bar construction)
    const symbolTimeframe = `${symbol || 'unknown'}:${timeframe || 'unknown'}`;
    
    // Combine all components into fingerprint data
    // Order matters - must be consistent across all modules
    const fingerprintData = [
      strategyId,
      normalizedParams,
      tsnVersion,
      forecastVersion,
      barConstructionVersion,
      tsnOverridesStr,
      symbolTimeframe
    ].join('|');
    
    // Generate SHA-256 hash and truncate to 32 bytes (64 hex characters)
    const hash = crypto.createHash('sha256')
      .update(fingerprintData)
      .digest('hex')
      .substring(0, 64); // 32 bytes = 64 hex characters
    
    return hash;
    
  } catch (error) {
    console.error('Error generating strategy fingerprint:', error.message);
    throw error;
  }
}

/**
 * Compare fingerprints
 * 
 * Compares two fingerprints and returns whether they match.
 * 
 * @param {string} fingerprint1 - First fingerprint
 * @param {string} fingerprint2 - Second fingerprint
 * @returns {Object} Comparison result: { match: boolean, changed: boolean, reason: string }
 */
function compareFingerprints(fingerprint1, fingerprint2) {
  if (!fingerprint1 || !fingerprint2) {
    return {
      match: false,
      changed: true,
      reason: 'One or both fingerprints are missing'
    };
  }
  
  const match = fingerprint1 === fingerprint2;
  
  return {
    match,
    changed: !match,
    reason: match ? 'Fingerprints match' : 'Fingerprints differ - strategy configuration changed'
  };
}

/**
 * Validate fingerprint format
 * 
 * Ensures fingerprint is a valid 32-byte hex string (64 characters).
 * 
 * @param {string} fingerprint - Fingerprint to validate
 * @returns {Object} Validation result: { valid: boolean, reason?: string }
 */
function validateFingerprint(fingerprint) {
  if (!fingerprint || typeof fingerprint !== 'string') {
    return {
      valid: false,
      reason: 'Fingerprint is missing or not a string'
    };
  }
  
  if (fingerprint.length !== 64) {
    return {
      valid: false,
      reason: `Fingerprint length is ${fingerprint.length}, expected 64 characters (32 bytes)`
    };
  }
  
  // Check if it's a valid hex string
  if (!/^[0-9a-f]{64}$/i.test(fingerprint)) {
    return {
      valid: false,
      reason: 'Fingerprint is not a valid hex string'
    };
  }
  
  return {
    valid: true
  };
}

/**
 * Get fingerprint components (for debugging)
 * 
 * Returns the components that make up the fingerprint without generating the hash.
 * Useful for debugging fingerprint mismatches.
 * 
 * @param {Object} config - Strategy configuration
 * @returns {Object} Fingerprint components
 */
function getFingerprintComponents(config) {
  const {
    strategyName,
    strategyFile,
    parameters = {},
    symbol,
    timeframe,
    tsnOverrides = {}
  } = config;
  
  return {
    strategyId: `${strategyName || strategyFile || 'unknown'}:${strategyFile || 'unknown'}`,
    parameters: normalizeParameters(parameters),
    tsnVersion: TSN_VERSION || 'unknown',
    forecastVersion: FORECAST_VERSION || 'unknown',
    barConstructionVersion: DATA_PRE_RESAMPLER_GIT_SHA || 'unknown',
    tsnOverrides: normalizeParameters(tsnOverrides),
    symbolTimeframe: `${symbol || 'unknown'}:${timeframe || 'unknown'}`
  };
}

module.exports = {
  generateStrategyFingerprint,
  compareFingerprints,
  validateFingerprint,
  getFingerprintComponents,
  normalizeParameters
};

