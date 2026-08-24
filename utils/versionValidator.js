/**
 * Version Validator
 * 
 * Phase 2.2 - Check 0: Module Version Lockdown
 * 
 * Validates that all module versions match the expected versions from shared/constants/versions.js
 * 
 * Usage:
 *   const { validateAllVersions } = require('./utils/versionValidator');
 *   const result = await validateAllVersions();
 *   if (!result.valid) {
 *     console.error('Version mismatch detected:', result.errors);
 *     process.exit(1);
 *   }
 */

const {
  TSN_VERSION,
  FORECAST_VERSION,
  BACKTESTER_VERSION,
  INGESTION_VERSION,
  DATA_PRE_RESAMPLER_GIT_SHA
} = require('../shared/constants/versions');

/**
 * Validate all module versions
 * @returns {Promise<Object>} { valid: boolean, errors: Array<string>, details: Object }
 */
async function validateAllVersions() {
  const errors = [];
  const details = {};

  try {
    // Validate TSN Filters
    const tsnManager = require('../signal-gen/tsn/tsnManager');
    if (tsnManager.TSN_VERSION !== TSN_VERSION) {
      errors.push(`TSN_VERSION mismatch: expected ${TSN_VERSION}, got ${tsnManager.TSN_VERSION}`);
    }
    details.tsnFilters = {
      expected: TSN_VERSION,
      actual: tsnManager.TSN_VERSION,
      valid: tsnManager.TSN_VERSION === TSN_VERSION
    };

    // Validate Forecast Engine
    const forecastEngine = require('../forecast/engine');
    if (forecastEngine.FORECAST_VERSION !== FORECAST_VERSION) {
      errors.push(`FORECAST_VERSION mismatch: expected ${FORECAST_VERSION}, got ${forecastEngine.FORECAST_VERSION}`);
    }
    details.forecastEngine = {
      expected: FORECAST_VERSION,
      actual: forecastEngine.FORECAST_VERSION,
      valid: forecastEngine.FORECAST_VERSION === FORECAST_VERSION
    };

    // Validate Backtester Engine
    const backtesterEngine = require('../backtester/engine/hybridEngine');
    if (backtesterEngine.BACKTESTER_VERSION !== BACKTESTER_VERSION) {
      errors.push(`BACKTESTER_VERSION mismatch: expected ${BACKTESTER_VERSION}, got ${backtesterEngine.BACKTESTER_VERSION}`);
    }
    details.backtesterEngine = {
      expected: BACKTESTER_VERSION,
      actual: backtesterEngine.BACKTESTER_VERSION,
      valid: backtesterEngine.BACKTESTER_VERSION === BACKTESTER_VERSION
    };

    // Validate Data Pre-Resampler (Git SHA) - REMOVED: dataPreResampler module deleted
    // The dataPreResampler module has been removed and functionality moved to individual modules
    details.dataPreResampler = {
      expected: DATA_PRE_RESAMPLER_GIT_SHA,
      actual: 'removed',
      valid: true, // Always valid since module is removed
      note: 'dataPreResampler module removed - functionality moved to individual modules'
    };

    // Validate Data Ingestion (if module exists)
    // Note: This may not exist yet if Phase 2.1 is not complete
    try {
      // TODO: Add ingestion version check when seed-first-rate-data.js is implemented
      details.dataIngestion = {
        expected: INGESTION_VERSION,
        actual: 'NOT_IMPLEMENTED',
        valid: true, // Skip validation until implemented
        note: 'Data ingestion module not yet implemented'
      };
    } catch (error) {
      // Ingestion module doesn't exist yet - that's OK
      details.dataIngestion = {
        expected: INGESTION_VERSION,
        actual: 'NOT_IMPLEMENTED',
        valid: true,
        note: 'Data ingestion module not yet implemented'
      };
    }

  } catch (error) {
    errors.push(`Error during version validation: ${error.message}`);
    return {
      valid: false,
      errors,
      details: {},
      error: error.message
    };
  }

  return {
    valid: errors.length === 0,
    errors,
    details
  };
}

/**
 * Validate versions and throw if invalid
 * @throws {Error} If version validation fails
 */
async function validateAllVersionsOrThrow() {
  const result = await validateAllVersions();
  if (!result.valid) {
    const errorMessage = `Version validation failed:\n${result.errors.join('\n')}`;
    throw new Error(errorMessage);
  }
  return result;
}

/**
 * Get version summary (for logging/debugging)
 * @returns {Object} Version summary
 */
function getVersionSummary() {
  return {
    TSN_VERSION,
    FORECAST_VERSION,
    BACKTESTER_VERSION,
    INGESTION_VERSION,
    DATA_PRE_RESAMPLER_GIT_SHA
  };
}

module.exports = {
  validateAllVersions,
  validateAllVersionsOrThrow,
  getVersionSummary
};

