'use strict';

/**
 * Rule Validator - Phase 11.1
 *
 * Static validation at load - reports ALL errors, not the first.
 *
 * CRITICAL:
 * - Validates entire rule set before any rule runs
 * - Duplicate rule IDs refuse startup
 * - A rule scoped to a non-existent symbol fails validation
 * - Reports ALL errors so operator can fix everything at once
 */

/**
 * Validate the complete rule set.
 *
 * @param {Object} params - Validation parameters
 * @param {Array<Object>} params.rules - Rules to validate
 * @param {Array<string>} params.validInstances - Valid instance IDs
 * @param {Array<string>} params.validSymbols - Valid symbols
 * @param {Array<string>} params.validCategories - Valid categories
 * @returns {Object} Validation result with errors array
 */
function validateRuleSet({ rules, validInstances = [], validSymbols = [], validCategories = ['dayTrade', 'swing', 'wheel'] }) {
  const errors = [];
  const seenIds = new Map(); // id -> first occurrence index

  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    const rulePrefix = `Rule '${rule.id || `[index ${i}]`}'`;

    // Check for duplicate IDs
    if (rule.id) {
      if (seenIds.has(rule.id)) {
        const firstIndex = seenIds.get(rule.id);
        errors.push(`${rulePrefix}: Duplicate rule ID (first seen at index ${firstIndex})`);
      } else {
        seenIds.set(rule.id, i);
      }
    }

    // Validate applies_to scoping
    if (rule.applies_to) {
      const scopeErrors = validateAppliesTo(rule.applies_to, {
        ruleId: rule.id,
        validInstances,
        validSymbols,
        validCategories
      });
      errors.push(...scopeErrors);
    }

    // Validate parameters schema if present
    if (rule.parameters) {
      const paramErrors = validateParameters(rule.parameters, rule.id);
      errors.push(...paramErrors);
    }

    // Check for enabled:true with empty applies_to
    if (rule.enabled !== false && rule.applies_to) {
      if (isEmptyScope(rule.applies_to)) {
        errors.push(`${rulePrefix}: enabled but applies_to is effectively empty (matches nothing)`);
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    ruleCount: rules.length,
    uniqueIds: seenIds.size
  };
}

/**
 * Validate applies_to scoping configuration.
 *
 * @param {Object} appliesTo - The applies_to configuration
 * @param {Object} context - Validation context
 * @returns {Array<string>} List of errors
 */
function validateAppliesTo(appliesTo, { ruleId, validInstances, validSymbols, validCategories }) {
  const errors = [];
  const prefix = `Rule '${ruleId}'`;

  // Validate instances
  if (appliesTo.instances && Array.isArray(appliesTo.instances)) {
    for (const inst of appliesTo.instances) {
      if (inst !== '*' && validInstances.length > 0 && !validInstances.includes(inst)) {
        errors.push(`${prefix}: applies_to.instances references unknown instance '${inst}'`);
      }
    }
  }

  // Validate symbols
  if (appliesTo.symbols && Array.isArray(appliesTo.symbols)) {
    for (const sym of appliesTo.symbols) {
      if (sym !== '*' && validSymbols.length > 0 && !validSymbols.includes(sym)) {
        errors.push(`${prefix}: applies_to.symbols references unknown symbol '${sym}'`);
      }
    }
  }

  // Validate categories
  if (appliesTo.categories && Array.isArray(appliesTo.categories)) {
    for (const cat of appliesTo.categories) {
      if (!validCategories.includes(cat)) {
        errors.push(`${prefix}: applies_to.categories references unknown category '${cat}'`);
      }
    }
  }

  // Validate directions
  if (appliesTo.directions && Array.isArray(appliesTo.directions)) {
    const validDirections = ['long', 'short'];
    for (const dir of appliesTo.directions) {
      if (!validDirections.includes(dir)) {
        errors.push(`${prefix}: applies_to.directions contains invalid direction '${dir}'`);
      }
    }
  }

  return errors;
}

/**
 * Validate parameter definitions.
 *
 * @param {Object} parameters - Parameter definitions
 * @param {string} ruleId - Rule ID for error messages
 * @returns {Array<string>} List of errors
 */
function validateParameters(parameters, ruleId) {
  const errors = [];
  const prefix = `Rule '${ruleId}'`;

  for (const [name, def] of Object.entries(parameters)) {
    if (typeof def !== 'object' || def === null) {
      errors.push(`${prefix}: parameter '${name}' must be an object`);
      continue;
    }

    // Check required parameter fields
    if (def.type === undefined) {
      errors.push(`${prefix}: parameter '${name}' missing required field 'type'`);
    } else {
      const validTypes = ['integer', 'number', 'boolean', 'string', 'array'];
      if (!validTypes.includes(def.type)) {
        errors.push(`${prefix}: parameter '${name}' has invalid type '${def.type}'`);
      }
    }

    // Validate min/max for numeric types
    if ((def.type === 'integer' || def.type === 'number') && def.min !== undefined && def.max !== undefined) {
      if (def.min > def.max) {
        errors.push(`${prefix}: parameter '${name}' has min (${def.min}) > max (${def.max})`);
      }
    }

    // Validate default against min/max
    if (def.default !== undefined && def.min !== undefined && def.default < def.min) {
      errors.push(`${prefix}: parameter '${name}' default (${def.default}) < min (${def.min})`);
    }
    if (def.default !== undefined && def.max !== undefined && def.default > def.max) {
      errors.push(`${prefix}: parameter '${name}' default (${def.default}) > max (${def.max})`);
    }
  }

  return errors;
}

/**
 * Check if an applies_to scope is effectively empty.
 *
 * @param {Object} appliesTo - The applies_to configuration
 * @returns {boolean} True if scope matches nothing
 */
function isEmptyScope(appliesTo) {
  // Empty arrays mean matches nothing
  if (appliesTo.instances && Array.isArray(appliesTo.instances) && appliesTo.instances.length === 0) {
    return true;
  }
  if (appliesTo.symbols && Array.isArray(appliesTo.symbols) && appliesTo.symbols.length === 0) {
    return true;
  }
  if (appliesTo.categories && Array.isArray(appliesTo.categories) && appliesTo.categories.length === 0) {
    return true;
  }
  if (appliesTo.directions && Array.isArray(appliesTo.directions) && appliesTo.directions.length === 0) {
    return true;
  }

  return false;
}

/**
 * Validate a single rule's parameter values against its schema.
 *
 * @param {Object} rule - The rule
 * @param {Object} values - Parameter values to validate
 * @returns {Object} Result with valid flag and errors
 */
function validateParameterValues(rule, values) {
  const errors = [];

  if (!rule.parameters) {
    return { valid: true, errors };
  }

  for (const [name, def] of Object.entries(rule.parameters)) {
    const value = values[name] !== undefined ? values[name] : def.default;

    if (value === undefined && def.required) {
      errors.push(`Missing required parameter '${name}'`);
      continue;
    }

    if (value === undefined) continue;

    // Type check
    if (def.type === 'integer' && (!Number.isInteger(value))) {
      errors.push(`Parameter '${name}' must be an integer, got ${typeof value}`);
    } else if (def.type === 'number' && typeof value !== 'number') {
      errors.push(`Parameter '${name}' must be a number, got ${typeof value}`);
    } else if (def.type === 'boolean' && typeof value !== 'boolean') {
      errors.push(`Parameter '${name}' must be a boolean, got ${typeof value}`);
    } else if (def.type === 'string' && typeof value !== 'string') {
      errors.push(`Parameter '${name}' must be a string, got ${typeof value}`);
    } else if (def.type === 'array' && !Array.isArray(value)) {
      errors.push(`Parameter '${name}' must be an array, got ${typeof value}`);
    }

    // Range check for numeric types
    if ((def.type === 'integer' || def.type === 'number') && typeof value === 'number') {
      if (def.min !== undefined && value < def.min) {
        errors.push(`Parameter '${name}' value ${value} is below minimum ${def.min}`);
      }
      if (def.max !== undefined && value > def.max) {
        errors.push(`Parameter '${name}' value ${value} is above maximum ${def.max}`);
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors
  };
}

/**
 * Get resolved parameter values with defaults applied.
 *
 * @param {Object} rule - The rule
 * @param {Object} overrides - Parameter overrides
 * @returns {Object} Resolved parameter values
 */
function resolveParameters(rule, overrides = {}) {
  const resolved = {};

  if (!rule.parameters) {
    return resolved;
  }

  for (const [name, def] of Object.entries(rule.parameters)) {
    resolved[name] = overrides[name] !== undefined ? overrides[name] : def.default;
  }

  return resolved;
}

module.exports = {
  validateRuleSet,
  validateAppliesTo,
  validateParameters,
  validateParameterValues,
  resolveParameters,
  isEmptyScope
};
