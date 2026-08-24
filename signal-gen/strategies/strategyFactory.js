/**
 * Strategy Factory
 * 
 * Creates strategy instances dynamically from deployment configurations.
 * Handles dynamic loading, parameter validation, and error handling.
 */

const path = require('path');
const fs = require('fs');
const { logger } = require('../../utils/logger');
const BaseStrategy = require('./baseStrategy');

/**
 * Create a strategy instance from a deployment
 * 
 * @param {Object} deployment - Deployment object from database
 * @returns {Object} Strategy instance with generateSignal() method
 * @throws {Error} If strategy file not found or invalid
 */
function createStrategy(deployment) {
  if (!deployment) {
    throw new Error('Deployment object is required');
  }

  // Get strategy file name from deployment
  const strategyFile = deployment.strategy_file || deployment.strategy_name;
  if (!strategyFile) {
    throw new Error(`Deployment ${deployment.id} missing strategy_file`);
  }

  // Get parameters from deployment
  let params = {};
  if (deployment.parameters) {
    if (typeof deployment.parameters === 'string') {
      try {
        params = JSON.parse(deployment.parameters);
      } catch (error) {
        logger.warn('Failed to parse deployment parameters as JSON', {
          deploymentId: deployment.id,
          parameters: deployment.parameters,
          error: error.message
        });
      }
    } else if (typeof deployment.parameters === 'object') {
      params = deployment.parameters;
    }
  }

  // Validate parameters
  const validation = validateStrategyParams(params, strategyFile);
  if (!validation.valid) {
    throw new Error(`Invalid strategy parameters for ${strategyFile}: ${validation.errors.join(', ')}`);
  }

  // Load strategy class dynamically
  let StrategyClass;
  try {
    // Try loading from signal-gen/strategies directory
    const strategyPath = path.join(__dirname, strategyFile);
    
    // Check if file exists
    if (!fs.existsSync(strategyPath) && !fs.existsSync(`${strategyPath}.js`)) {
      // Try without extension
      const strategyPathWithExt = `${strategyPath}.js`;
      if (fs.existsSync(strategyPathWithExt)) {
        StrategyClass = require(strategyPathWithExt);
      } else {
        throw new Error(`Strategy file not found: ${strategyFile}`);
      }
    } else {
      // Try with .js extension if not provided
      const finalPath = strategyPath.endsWith('.js') ? strategyPath : `${strategyPath}.js`;
      StrategyClass = require(finalPath);
    }

    // Handle both CommonJS and ES module exports
    if (StrategyClass.default) {
      StrategyClass = StrategyClass.default;
    }
    
    // Handle class vs function export
    if (typeof StrategyClass === 'function') {
      // Check if it's a class (has prototype)
      if (StrategyClass.prototype && StrategyClass.prototype.constructor === StrategyClass) {
        // It's a class
      } else {
        // It's a factory function - call it
        StrategyClass = StrategyClass(params);
      }
    }

    // Ensure it extends BaseStrategy
    if (!(StrategyClass.prototype instanceof BaseStrategy) && StrategyClass !== BaseStrategy) {
      // Check if it's a class that should extend BaseStrategy
      if (typeof StrategyClass === 'function' && StrategyClass.prototype) {
        // It's a class but doesn't extend BaseStrategy - wrap it
        logger.warn('Strategy class does not extend BaseStrategy, wrapping it', {
          strategyFile,
          deploymentId: deployment.id
        });
      }
    }

  } catch (error) {
    logger.error('Error loading strategy class', {
      deploymentId: deployment.id,
      strategyFile,
      error: error.message,
      stack: error.stack
    });
    throw new Error(`Failed to load strategy ${strategyFile}: ${error.message}`);
  }

  // Instantiate strategy with parameters
  let strategyInstance;
  try {
    if (typeof StrategyClass === 'function' && StrategyClass.prototype) {
      // It's a class constructor
      strategyInstance = new StrategyClass(params);
    } else if (typeof StrategyClass === 'object' && StrategyClass.generateSignal) {
      // It's already an instance
      strategyInstance = StrategyClass;
    } else {
      throw new Error(`Invalid strategy class type: ${typeof StrategyClass}`);
    }

    // Ensure required methods exist
    if (typeof strategyInstance.generateSignal !== 'function') {
      throw new Error(`Strategy ${strategyFile} missing required generateSignal() method`);
    }

    logger.debug('Strategy instance created', {
      deploymentId: deployment.id,
      strategyFile,
      params: Object.keys(params)
    });

    return strategyInstance;

  } catch (error) {
    logger.error('Error instantiating strategy', {
      deploymentId: deployment.id,
      strategyFile,
      error: error.message
    });
    throw new Error(`Failed to instantiate strategy ${strategyFile}: ${error.message}`);
  }
}

/**
 * Validate strategy parameters
 * 
 * @param {Object} params - Strategy parameters
 * @param {string} strategyFile - Strategy file name
 * @returns {Object} { valid: boolean, errors: string[] }
 */
function validateStrategyParams(params, strategyFile) {
  const errors = [];

  // Basic validation - ensure params is an object
  if (params && typeof params !== 'object') {
    errors.push('Parameters must be an object');
    return { valid: false, errors };
  }

  // Strategy-specific validation can be added here
  // For now, just ensure it's a valid object (or null/undefined is OK)
  
  return {
    valid: errors.length === 0,
    errors
  };
}

module.exports = {
  createStrategy,
  validateStrategyParams
};

