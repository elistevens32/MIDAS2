/**
 * Strategy Fingerprint Module
 * 
 * Phase 5 - Feature 5.7: Strategy Fingerprint
 * 
 * **Purpose:** Generate 32-byte hash of every parameter, filter version, and bar-construction method
 * **Why:** Prevents "silent drift" by detecting any changes to strategy configuration
 * 
 * **Key Features:**
 * - 32-byte hash (SHA-256, truncated to 32 bytes = 64 hex chars)
 * - Includes all strategy parameters
 * - Includes TSN filter versions
 * - Includes bar construction method
 * - Includes Trade Manager settings
 * - Auto-detects changes and forces re-backtest
 * 
 * **Components Included in Fingerprint:**
 * 1. Strategy parameters (all key-value pairs)
 * 2. TSN filter versions (from shared/constants/versions)
 * 3. Bar construction method (pre-resampled from Run Engine)
 * 4. Trade Manager settings (position sizing config, risk limits)
 * 5. Strategy file/name (to detect code changes)
 * 
 * @module backtester/fingerprint/strategyFingerprint
 */

const crypto = require('crypto');
const { logger } = require('../../utils/logger');
const { getPositionSizingConfig } = require('../../midas-trade-manager/config/configLoader');

/**
 * Get TSN filter version
 * 
 * Phase 2.2 - Check 6: Use shared fingerprint generator
 * 
 * @returns {string} TSN filter version
 */
function getTsnVersion() {
  try {
    const { TSN_VERSION } = require('../../shared/constants/versions');
    return TSN_VERSION || 'unknown';
  } catch (error) {
    // Fallback if version constant not available
    return 'unknown';
  }
}

/**
 * Get bar construction method identifier
 * 
 * Returns identifier for bar construction method used in backtesting.
 * Currently uses Run Engine's pre-resampled data (single source of truth).
 * 
 * @param {Object} options - Options:
 *   - {string} barSource - Bar source identifier (default: 'run-engine-pre-resampled')
 *   - {string} resamplingMethod - Resampling method (default: 'deterministic')
 * @returns {string} Bar construction method identifier
 */
function getBarConstructionMethod(options = {}) {
  const {
    barSource = 'run-engine-pre-resampled',
    resamplingMethod = 'deterministic'
  } = options;
  
  return `${barSource}:${resamplingMethod}`;
}

/**
 * Get Trade Manager settings hash
 * 
 * Extracts key Trade Manager settings that affect backtest results.
 * 
 * @returns {Promise<Object>} Trade Manager settings object
 */
async function getTradeManagerSettings() {
  try {
    const config = getPositionSizingConfig();
    
    return {
      kellyFractionMin: config.kelly?.fractionMin || 0.15,
      kellyFractionMax: config.kelly?.fractionMax || 0.35,
      kellyMultiplier: config.kelly?.multiplier || 0.25,
      baseRiskPerTrade: config.baseRisk?.maxRiskPerTrade || 0.01,
      maxContractsPerSymbol: config.maxContractsPerSymbol || 50,
      volatilityAdjustmentEnabled: config.volatilityAdjustment?.enabled !== false
    };
  } catch (error) {
    logger.warn('Error getting Trade Manager settings for fingerprint', {
      error: error.message
    });
    return {};
  }
}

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
 * Phase 2.2 - Check 6: Uses shared fingerprint generator to ensure consistency.
 * 
 * Creates a 32-byte hash (64 hex characters) from all strategy components:
 * - Parameters
 * - TSN filter versions
 * - Forecast Engine version
 * - Bar construction version (dataPreResampler Git SHA)
 * 
 * @param {Object} config - Strategy configuration:
 *   - {string} strategyName - Strategy name
 *   - {string} strategyFile - Strategy file name
 *   - {Object} parameters - Strategy parameters
 *   - {string} symbol - Trading symbol
 *   - {string} timeframe - Timeframe
 *   - {Object} tsnOverrides - TSN filter overrides (optional)
 *   - {Object} barConstruction - Bar construction options (optional)
 * @returns {Promise<string>} 32-byte fingerprint (64 hex characters)
 */
async function generateStrategyFingerprint(config) {
  // Phase 2.2 - Check 6: Use shared fingerprint generator
  const { generateStrategyFingerprint: generateSharedFingerprint } = require('../../shared/fingerprint/strategyFingerprint');
  
  // Generate fingerprint using shared generator (includes all required components)
  const fingerprint = generateSharedFingerprint({
    strategyName: config.strategyName,
    strategyFile: config.strategyFile,
    parameters: config.parameters || {},
    symbol: config.symbol,
    timeframe: config.timeframe,
    tsnOverrides: config.tsnOverrides || {}
  });
  
  logger.debug('Strategy fingerprint generated', {
    strategyName: config.strategyName,
    strategyFile: config.strategyFile,
    symbol: config.symbol,
    timeframe: config.timeframe,
    fingerprintLength: fingerprint.length
  });
  
  return fingerprint;
}

/**
 * Compare fingerprints
 * 
 * Compares two fingerprints and returns whether they match.
 * 
 * @param {string} fingerprint1 - First fingerprint
 * @param {string} fingerprint2 - Second fingerprint
 * @returns {Object} Comparison result: { match, changed }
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
 * Check if fingerprint has changed for a backtest run
 * 
 * Compares current fingerprint with stored fingerprint in database.
 * 
 * @param {string} backtestRunId - Backtest run ID
 * @param {string} currentFingerprint - Current fingerprint to compare
 * @returns {Promise<Object>} Change detection result
 */
async function checkFingerprintChange(backtestRunId, currentFingerprint) {
  try {
    const pool = require('../../config/dbConfig');
    
    // Get stored fingerprint from database
    const result = await pool.query(
      `SELECT fingerprint FROM backtest_runs WHERE id = $1`,
      [backtestRunId]
    );
    
    if (result.rows.length === 0) {
      return {
        changed: true,
        reason: 'Backtest run not found',
        storedFingerprint: null,
        currentFingerprint
      };
    }
    
    const storedFingerprint = result.rows[0].fingerprint;
    
    // Compare fingerprints
    const comparison = compareFingerprints(storedFingerprint, currentFingerprint);
    
    return {
      ...comparison,
      storedFingerprint,
      currentFingerprint,
      backtestRunId
    };
    
  } catch (error) {
    logger.error('Error checking fingerprint change', {
      backtestRunId,
      error: error.message
    });
    
    return {
      changed: true,
      reason: `Error checking fingerprint: ${error.message}`,
      storedFingerprint: null,
      currentFingerprint
    };
  }
}

/**
 * Store fingerprint in backtest run
 * 
 * @param {string} backtestRunId - Backtest run ID
 * @param {string} fingerprint - Fingerprint to store
 * @returns {Promise<void>}
 */
async function storeFingerprint(backtestRunId, fingerprint) {
  try {
    const pool = require('../../config/dbConfig');
    
    await pool.query(
      `UPDATE backtest_runs 
       SET fingerprint = $1, updated_at = NOW()
       WHERE id = $2`,
      [fingerprint, backtestRunId]
    );
    
    logger.debug('Fingerprint stored in backtest run', {
      backtestRunId,
      fingerprintLength: fingerprint.length
    });
    
  } catch (error) {
    logger.error('Error storing fingerprint', {
      backtestRunId,
      error: error.message
    });
    throw error;
  }
}

module.exports = {
  generateStrategyFingerprint,
  compareFingerprints,
  checkFingerprintChange,
  storeFingerprint,
  normalizeParameters,
  getTsnVersion,
  getBarConstructionMethod,
  getTradeManagerSettings
};

