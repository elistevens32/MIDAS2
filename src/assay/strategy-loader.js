'use strict';

/**
 * Strategy Loader - Phase 10.2
 *
 * Loads and validates strategy modules.
 *
 * CRITICAL VALIDATIONS:
 * - Strategies must be PURE FUNCTIONS (no base class)
 * - Async strategies are REJECTED AT LOAD with clear message
 * - Signature must be evaluate(context) returning { targetPosition, nextState }
 *
 * Strategies are pure functions. There is NO base-strategy.js.
 * There is NO signal-emitter.js. The path is ONE SYNCHRONOUS CALL STACK.
 */

const path = require('path');
const fs = require('fs');
const clock = require('../core/clock');

// Registry of loaded strategies
const loadedStrategies = new Map();

// Default strategy directory
let strategyDirectory = null;

/**
 * Set the strategy directory.
 *
 * @param {string} dir - Path to strategies directory
 */
function setDirectory(dir) {
  strategyDirectory = dir;
}

/**
 * Load a strategy module.
 *
 * @param {string} name - Strategy name (module name)
 * @returns {Object} Loaded strategy with metadata
 * @throws {Error} If strategy is invalid
 */
function load(name) {
  // Check cache
  if (loadedStrategies.has(name)) {
    return loadedStrategies.get(name);
  }

  // Resolve module path
  const modulePath = resolveStrategyPath(name);
  if (!modulePath) {
    throw new Error(`Strategy not found: ${name}`);
  }

  // Load the module
  let strategyModule;
  try {
    strategyModule = require(modulePath);
  } catch (err) {
    throw new Error(`Failed to load strategy ${name}: ${err.message}`);
  }

  // Validate the strategy
  const validation = validateStrategy(strategyModule, name);
  if (!validation.valid) {
    throw new Error(`Strategy ${name} validation failed: ${validation.error}`);
  }

  // Create the wrapped strategy
  const strategy = {
    name,
    modulePath,
    evaluate: strategyModule.evaluate,
    // Optional: initial state for stateful strategies (Control harness)
    createInitialState: typeof strategyModule.createInitialState === 'function'
      ? strategyModule.createInitialState
      : undefined,
    metadata: strategyModule.metadata || {},
    loadedAt: clock.now()
  };

  // Cache it
  loadedStrategies.set(name, strategy);

  return strategy;
}

/**
 * Resolve strategy module path.
 */
function resolveStrategyPath(name) {
  if (!strategyDirectory) {
    // Try to find in default locations
    const candidates = [
      path.join(process.cwd(), 'strategies', name),
      path.join(process.cwd(), 'strategies', `${name}.js`),
      path.join(process.cwd(), 'src', 'strategies', name),
      path.join(process.cwd(), 'src', 'strategies', `${name}.js`)
    ];

    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
      if (fs.existsSync(`${candidate}.js`)) {
        return `${candidate}.js`;
      }
    }

    return null;
  }

  const fullPath = path.join(strategyDirectory, name);
  if (fs.existsSync(fullPath)) {
    return fullPath;
  }
  if (fs.existsSync(`${fullPath}.js`)) {
    return `${fullPath}.js`;
  }

  return null;
}

/**
 * Validate a strategy module.
 *
 * @param {Object} module - Strategy module
 * @param {string} name - Strategy name
 * @returns {Object} Validation result
 */
function validateStrategy(module, name) {
  // Must have evaluate function
  if (!module.evaluate) {
    return {
      valid: false,
      error: 'Strategy must export an evaluate function'
    };
  }

  if (typeof module.evaluate !== 'function') {
    return {
      valid: false,
      error: 'evaluate must be a function'
    };
  }

  // Check for async function - REJECT AT LOAD
  if (isAsyncFunction(module.evaluate)) {
    return {
      valid: false,
      error: 'ASYNC STRATEGY REJECTED: Strategy evaluate() must be synchronous. ' +
             'Async strategies violate the synchronous call stack constraint. ' +
             `Strategy ${name} declares async evaluate() and cannot be loaded.`
    };
  }

  // Check function signature (should accept exactly 1 parameter)
  if (module.evaluate.length !== 1) {
    return {
      valid: false,
      error: `evaluate() must accept exactly 1 parameter (context), got ${module.evaluate.length}`
    };
  }

  // Warn if extending a base class (strategies should be pure functions)
  if (module.prototype && Object.getPrototypeOf(module.prototype) !== Object.prototype) {
    return {
      valid: false,
      error: 'Strategies must be pure functions, not classes. No base class allowed.'
    };
  }

  return { valid: true };
}

/**
 * Check if a function is async.
 *
 * @param {Function} fn - Function to check
 * @returns {boolean} True if async
 */
function isAsyncFunction(fn) {
  // Check if it's an async function
  if (fn.constructor.name === 'AsyncFunction') {
    return true;
  }

  // Check function string for async keyword
  const fnStr = fn.toString();
  if (fnStr.startsWith('async ')) {
    return true;
  }

  return false;
}

/**
 * Validate strategy return value.
 *
 * Called after evaluate() to verify the return structure.
 *
 * @param {*} result - Result from evaluate()
 * @param {string} name - Strategy name
 * @returns {Object} Validation result
 */
function validateResult(result, name) {
  if (!result || typeof result !== 'object') {
    return {
      valid: false,
      error: `Strategy ${name} must return an object with { targetPosition, nextState }`
    };
  }

  // Must have targetPosition
  if (result.targetPosition === undefined) {
    return {
      valid: false,
      error: `Strategy ${name} must return targetPosition`
    };
  }

  // targetPosition must be normalized -1.0 to +1.0
  const tp = result.targetPosition;
  if (typeof tp !== 'number' || tp < -1.0 || tp > 1.0) {
    return {
      valid: false,
      error: `Strategy ${name} targetPosition must be a number between -1.0 and +1.0, got ${tp}`
    };
  }

  // Must have nextState
  if (result.nextState === undefined) {
    return {
      valid: false,
      error: `Strategy ${name} must return nextState (can be empty object {})`
    };
  }

  if (typeof result.nextState !== 'object' || result.nextState === null) {
    return {
      valid: false,
      error: `Strategy ${name} nextState must be an object`
    };
  }

  return { valid: true };
}

/**
 * Unload a strategy (for testing/reloading).
 *
 * @param {string} name - Strategy name
 */
function unload(name) {
  loadedStrategies.delete(name);

  // Clear from require cache
  const modulePath = resolveStrategyPath(name);
  if (modulePath) {
    delete require.cache[require.resolve(modulePath)];
  }
}

/**
 * Get all loaded strategies.
 *
 * @returns {Array<string>} Strategy names
 */
function getLoaded() {
  return Array.from(loadedStrategies.keys());
}

/**
 * Check if a strategy is loaded.
 *
 * @param {string} name - Strategy name
 * @returns {boolean} True if loaded
 */
function isLoaded(name) {
  return loadedStrategies.has(name);
}

/**
 * Reset loader state (for testing).
 */
function reset() {
  loadedStrategies.clear();
  strategyDirectory = null;
}

module.exports = {
  load,
  unload,
  setDirectory,
  validateStrategy,
  validateResult,
  isAsyncFunction,
  getLoaded,
  isLoaded,
  reset
};
