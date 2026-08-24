/**
 * Strategy Fingerprint Validator
 * 
 * Phase 2.2 - Check 6: Strategy Fingerprint & Silent Drift Protection
 * 
 * Validates strategy fingerprints and blocks deployment if fingerprint mismatches.
 * Forces re-backtesting when fingerprint changes.
 */

const pool = require('../../config/dbConfig');
const { logger } = require('../../utils/logger');
const { generateStrategyFingerprint, compareFingerprints, validateFingerprint } = require('./strategyFingerprint');

/**
 * Validate fingerprint for deployment
 * 
 * Checks if current fingerprint matches stored fingerprint from backtest.
 * Blocks deployment if fingerprint mismatches.
 * 
 * @param {Object} config - Validation configuration:
 *   - {number} backtestRunId - Backtest run ID (to get stored fingerprint)
 *   - {Object} deploymentConfig - Deployment configuration for fingerprint generation
 * @returns {Promise<Object>} Validation result:
 *   {
 *     valid: boolean,
 *     blocked: boolean,
 *     reason: string,
 *     storedFingerprint: string|null,
 *     currentFingerprint: string,
 *     components?: Object (if mismatch, for debugging)
 *   }
 */
async function validateFingerprintForDeployment(config) {
  const { backtestRunId, deploymentConfig } = config;
  
  try {
    // Generate current fingerprint
    const currentFingerprint = generateStrategyFingerprint(deploymentConfig);
    
    // Validate fingerprint format
    const formatValidation = validateFingerprint(currentFingerprint);
    if (!formatValidation.valid) {
      return {
        valid: false,
        blocked: true,
        reason: `Invalid fingerprint format: ${formatValidation.reason}`,
        storedFingerprint: null,
        currentFingerprint
      };
    }
    
    // Get stored fingerprint from backtest run
    if (!backtestRunId) {
      // No backtest run ID - allow deployment but warn
      logger.warn('No backtest run ID provided for fingerprint validation', {
        deploymentConfig
      });
      return {
        valid: true,
        blocked: false,
        reason: 'No backtest run ID - fingerprint validation skipped',
        storedFingerprint: null,
        currentFingerprint
      };
    }
    
    const result = await pool.query(
      `SELECT fingerprint FROM backtest_runs WHERE id = $1`,
      [backtestRunId]
    );
    
    if (result.rows.length === 0) {
      return {
        valid: false,
        blocked: true,
        reason: 'Backtest run not found',
        storedFingerprint: null,
        currentFingerprint
      };
    }
    
    const storedFingerprint = result.rows[0].fingerprint;
    
    // Compare fingerprints
    const comparison = compareFingerprints(storedFingerprint, currentFingerprint);
    
    if (!comparison.match) {
      // Fingerprint mismatch - block deployment
      logger.error('Fingerprint mismatch detected - deployment blocked', {
        backtestRunId,
        storedFingerprint,
        currentFingerprint,
        reason: comparison.reason
      });
      
      return {
        valid: false,
        blocked: true,
        reason: `Fingerprint mismatch: ${comparison.reason}. Strategy configuration changed. Re-backtest required.`,
        storedFingerprint,
        currentFingerprint,
        components: require('./strategyFingerprint').getFingerprintComponents(deploymentConfig)
      };
    }
    
    // Fingerprints match - allow deployment
    return {
      valid: true,
      blocked: false,
      reason: 'Fingerprints match',
      storedFingerprint,
      currentFingerprint
    };
    
  } catch (error) {
    logger.error('Error validating fingerprint for deployment', {
      backtestRunId,
      error: error.message,
      stack: error.stack
    });
    
    // On error, block deployment (fail closed for safety)
    return {
      valid: false,
      blocked: true,
      reason: `Fingerprint validation error: ${error.message}`,
      storedFingerprint: null,
      currentFingerprint: null
    };
  }
}

/**
 * Validate fingerprint for strategy (from Alpha Miner)
 * 
 * Checks if strategy fingerprint matches expected format.
 * Used when Alpha Miner writes strategies to registry.
 * 
 * @param {Object} strategy - Strategy object
 * @returns {Object} Validation result
 */
function validateStrategyFingerprint(strategy) {
  const { generateStrategyFingerprint, validateFingerprint } = require('./strategyFingerprint');
  
  try {
    // Generate fingerprint
    const fingerprint = generateStrategyFingerprint({
      strategyName: strategy.name,
      strategyFile: strategy.strategy_file,
      parameters: strategy.parameters || {},
      symbol: strategy.symbol || null,
      timeframe: strategy.bar_type || null,
      tsnOverrides: strategy.tsn_overrides || {}
    });
    
    // Validate format
    const formatValidation = validateFingerprint(fingerprint);
    
    return {
      valid: formatValidation.valid,
      fingerprint: formatValidation.valid ? fingerprint : null,
      reason: formatValidation.reason || null
    };
  } catch (error) {
    return {
      valid: false,
      fingerprint: null,
      reason: `Error generating fingerprint: ${error.message}`
    };
  }
}

module.exports = {
  validateFingerprintForDeployment,
  validateStrategyFingerprint
};

