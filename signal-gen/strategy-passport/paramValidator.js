/**
 * Parameter Validator
 * 
 * Validates Strategy Passport parameters match strategy class expectations
 * 
 * Phase 1.4: Parameter Validator
 * 
 * Uses existing strategyFactory to load strategy class and validate parameters
 * by attempting to instantiate the strategy with the provided parameters.
 * 
 * Usage:
 *   const validator = require('./paramValidator');
 *   const result = await validator.validateParameters(parameters, strategyFilePath);
 *   if (!result.valid) {
 *     console.error('Validation errors:', result.errors);
 *   }
 */

const path = require('path');
const fs = require('fs');
const { createStrategy } = require('../strategies/strategyFactory');
const { logger } = require('../../utils/logger');

/**
 * Validate parameters against strategy class
 * 
 * Attempts to instantiate the strategy class with the provided parameters.
 * If instantiation succeeds, parameters are valid. If it throws an error,
 * parameters are invalid.
 * 
 * @param {Object} parameters - Strategy parameters from passport
 * @param {string} strategyFilePath - Full path to strategy file (e.g., "/path/to/tripleMaRsi.js")
 * @returns {Promise<Object>} Validation result:
 *   {
 *     valid: boolean,
 *     errors: string[] - Array of error messages if validation fails
 *   }
 * 
 * @example
 *   const result = await validateParameters(
 *     { fast_ma: 12, mid_ma: 45, slow_ma: 150 },
 *     '/path/to/signal-gen/strategies/tripleMaRsi.js'
 *   );
 *   
 *   if (!result.valid) {
 *     console.error('Invalid parameters:', result.errors);
 *   }
 */
async function validateParameters(parameters, strategyFilePath) {
  const errors = [];
  
  // Input validation
  if (!strategyFilePath || typeof strategyFilePath !== 'string') {
    return {
      valid: false,
      errors: ['strategyFilePath must be a valid string']
    };
  }
  
  // Check if file exists
  if (!fs.existsSync(strategyFilePath)) {
    return {
      valid: false,
      errors: [`Strategy file not found: ${strategyFilePath}`]
    };
  }
  
  // Ensure parameters is an object (can be empty object)
  if (parameters && typeof parameters !== 'object') {
    return {
      valid: false,
      errors: ['Parameters must be an object']
    };
  }
  
  // Normalize parameters (ensure it's an object, not null/undefined)
  const params = parameters || {};
  
  // Extract strategy file name from path
  const strategyFileName = path.basename(strategyFilePath, '.js');
  
  // Create a mock deployment object for strategyFactory
  // The factory expects a deployment object with strategy_file and parameters
  const mockDeployment = {
    id: 'validation-deployment',
    strategy_file: strategyFileName,
    parameters: params
  };
  
  try {
    // Attempt to create strategy instance
    // This will validate parameters by trying to instantiate the strategy
    const strategyInstance = createStrategy(mockDeployment);
    
    // If we get here, instantiation succeeded
    // Verify the instance has required methods
    if (!strategyInstance || typeof strategyInstance.generateSignal !== 'function') {
      errors.push('Strategy instance missing required generateSignal() method');
      return {
        valid: false,
        errors
      };
    }
    
    // Validation successful
    return {
      valid: true,
      errors: []
    };
    
  } catch (error) {
    // Instantiation failed - parameters are invalid
    logger.debug('Parameter validation failed', {
      strategyFilePath,
      error: error.message,
      parameters: Object.keys(params)
    });
    
    return {
      valid: false,
      errors: [error.message || 'Failed to instantiate strategy with provided parameters']
    };
  }
}

/**
 * Validate parameters synchronously (for simple validation)
 * 
 * Note: This is a wrapper that makes the async function synchronous.
 * Use only when you're sure the strategy loading won't cause issues.
 * 
 * @param {Object} parameters - Strategy parameters from passport
 * @param {string} strategyFilePath - Full path to strategy file
 * @returns {Object} Validation result: { valid: boolean, errors: string[] }
 */
function validateParametersSync(parameters, strategyFilePath) {
  // For synchronous validation, we'll do basic checks only
  const errors = [];
  
  if (!strategyFilePath || typeof strategyFilePath !== 'string') {
    return {
      valid: false,
      errors: ['strategyFilePath must be a valid string']
    };
  }
  
  if (!fs.existsSync(strategyFilePath)) {
    return {
      valid: false,
      errors: [`Strategy file not found: ${strategyFilePath}`]
    };
  }
  
  if (parameters && typeof parameters !== 'object') {
    return {
      valid: false,
      errors: ['Parameters must be an object']
    };
  }
  
  // Basic validation passed
  // For full validation, use async validateParameters()
  return {
    valid: true,
    errors: [],
    warning: 'Sync validation only checks file existence and parameter type. Use validateParameters() for full validation.'
  };
}

module.exports = {
  validateParameters,
  validateParametersSync
};
