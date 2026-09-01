'use strict';

/**
 * Rule Loader - Phase 11.1
 *
 * Loads rule modules from the rules directory.
 *
 * CRITICAL:
 * - Rejects async rules at load (evaluate must be synchronous)
 * - Validates rule shape (id, version, evaluate function)
 * - Computes content hash for versioning
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const clock = require('../core/clock');

const REQUIRED_FIELDS = ['id', 'version', 'evaluate'];
const OPTIONAL_FIELDS = ['description', 'parameters', 'applies_to', 'enabled', 'timeout'];

/**
 * Validate a single rule module shape.
 *
 * @param {Object} rule - Rule module
 * @returns {Array<string>} List of errors (empty if valid)
 */
function validateRuleShape(rule) {
  const errors = [];

  // Check required fields
  for (const field of REQUIRED_FIELDS) {
    if (rule[field] === undefined) {
      errors.push(`Missing required field: ${field}`);
    }
  }

  // Validate field types if present
  if (rule.id !== undefined && typeof rule.id !== 'string') {
    errors.push(`Field 'id' must be a string, got ${typeof rule.id}`);
  }

  if (rule.version !== undefined && typeof rule.version !== 'string') {
    errors.push(`Field 'version' must be a string, got ${typeof rule.version}`);
  }

  if (rule.evaluate !== undefined) {
    if (typeof rule.evaluate !== 'function') {
      errors.push(`Field 'evaluate' must be a function, got ${typeof rule.evaluate}`);
    } else {
      // Check if evaluate is async by examining its constructor
      const isAsync = rule.evaluate.constructor.name === 'AsyncFunction';
      if (isAsync) {
        errors.push(`Rule 'evaluate' function must be synchronous, not async`);
      }

      // Also check if it returns a Promise by invoking with dummy args
      // (Only do this if basic validation passes)
      if (errors.length === 0) {
        try {
          const result = rule.evaluate({}, {}, {});
          if (result && typeof result.then === 'function') {
            errors.push(`Rule 'evaluate' function returns a Promise - must be synchronous`);
          }
        } catch (e) {
          // Rule threw during probe - that's fine, we'll handle throws at runtime
        }
      }
    }
  }

  if (rule.parameters !== undefined && typeof rule.parameters !== 'object') {
    errors.push(`Field 'parameters' must be an object, got ${typeof rule.parameters}`);
  }

  if (rule.applies_to !== undefined && typeof rule.applies_to !== 'object') {
    errors.push(`Field 'applies_to' must be an object, got ${typeof rule.applies_to}`);
  }

  if (rule.timeout !== undefined && typeof rule.timeout !== 'number') {
    errors.push(`Field 'timeout' must be a number, got ${typeof rule.timeout}`);
  }

  return errors;
}

/**
 * Compute content hash of a rule module.
 *
 * @param {Object} rule - Rule module
 * @returns {string} SHA-256 hash of rule content
 */
function computeContentHash(rule) {
  const content = JSON.stringify({
    id: rule.id,
    version: rule.version,
    parameters: rule.parameters || {},
    applies_to: rule.applies_to || {},
    evaluate: rule.evaluate.toString()
  });

  return crypto.createHash('sha256').update(content).digest('hex').slice(0, 16);
}

/**
 * Load a single rule module.
 *
 * @param {string} modulePath - Path to rule module
 * @returns {Object} Result with rule or errors
 */
function loadRule(modulePath) {
  const result = {
    path: modulePath,
    rule: null,
    errors: [],
    contentHash: null
  };

  try {
    // Clear require cache to ensure fresh load
    delete require.cache[require.resolve(modulePath)];

    const rule = require(modulePath);

    // Validate shape
    const shapeErrors = validateRuleShape(rule);
    if (shapeErrors.length > 0) {
      result.errors = shapeErrors;
      return result;
    }

    // Compute content hash
    result.contentHash = computeContentHash(rule);

    // Attach metadata
    result.rule = {
      ...rule,
      _contentHash: result.contentHash,
      _loadedFrom: modulePath,
      _loadedAt: clock.now()
    };

  } catch (err) {
    result.errors.push(`Failed to load module: ${err.message}`);
  }

  return result;
}

/**
 * Load all rules from a directory.
 *
 * @param {string} rulesDir - Directory containing rule modules
 * @returns {Object} Result with rules array and all errors
 */
function loadRulesFromDirectory(rulesDir) {
  const result = {
    rules: [],
    errors: [],
    loadedCount: 0,
    failedCount: 0
  };

  if (!fs.existsSync(rulesDir)) {
    result.errors.push(`Rules directory does not exist: ${rulesDir}`);
    return result;
  }

  const files = fs.readdirSync(rulesDir);
  const jsFiles = files.filter(f => f.endsWith('.js') && !f.startsWith('_'));

  for (const file of jsFiles) {
    const modulePath = path.join(rulesDir, file);
    const loadResult = loadRule(modulePath);

    if (loadResult.errors.length > 0) {
      // Prefix errors with filename
      for (const error of loadResult.errors) {
        result.errors.push(`${file}: ${error}`);
      }
      result.failedCount++;
    } else {
      result.rules.push(loadResult.rule);
      result.loadedCount++;
    }
  }

  return result;
}

/**
 * Load built-in rules and custom rules.
 *
 * @param {Object} options - Options
 * @param {string} options.builtinDir - Built-in rules directory
 * @param {string} [options.customDir] - Custom rules directory
 * @returns {Object} Combined result
 */
function loadAllRules(options) {
  const { builtinDir, customDir } = options;

  const result = {
    rules: [],
    errors: [],
    builtin: { loaded: 0, failed: 0 },
    custom: { loaded: 0, failed: 0 }
  };

  // Load built-in rules
  if (builtinDir && fs.existsSync(builtinDir)) {
    const builtinResult = loadRulesFromDirectory(builtinDir);
    result.rules.push(...builtinResult.rules);
    result.errors.push(...builtinResult.errors.map(e => `[builtin] ${e}`));
    result.builtin.loaded = builtinResult.loadedCount;
    result.builtin.failed = builtinResult.failedCount;
  }

  // Load custom rules
  if (customDir && fs.existsSync(customDir)) {
    const customResult = loadRulesFromDirectory(customDir);
    result.rules.push(...customResult.rules);
    result.errors.push(...customResult.errors.map(e => `[custom] ${e}`));
    result.custom.loaded = customResult.loadedCount;
    result.custom.failed = customResult.failedCount;
  }

  return result;
}

/**
 * Validate that evaluate function is truly synchronous by checking result.
 *
 * @param {Function} evaluateFn - The evaluate function
 * @returns {boolean} True if synchronous
 */
function isEvaluateSynchronous(evaluateFn) {
  if (evaluateFn.constructor.name === 'AsyncFunction') {
    return false;
  }

  // Test with minimal args
  try {
    const result = evaluateFn(
      { targetPosition: 0 },
      { timestamp: clock.now(), position: { quantity: 0 } },
      {}
    );
    return !(result && typeof result.then === 'function');
  } catch (e) {
    // Throws are fine - we only care if it returns a Promise
    return true;
  }
}

module.exports = {
  loadRule,
  loadRulesFromDirectory,
  loadAllRules,
  validateRuleShape,
  computeContentHash,
  isEvaluateSynchronous,
  REQUIRED_FIELDS,
  OPTIONAL_FIELDS
};
