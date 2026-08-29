'use strict';

/**
 * Rule Scoping - Phase 11.2
 *
 * Determines which rules apply to a given signal and context.
 *
 * A rule applies if ALL declared dimensions match:
 * - instances: ["*"] or explicit instance IDs
 * - categories: ["dayTrade"] etc
 * - symbols: ["*"] or explicit symbols
 * - directions: ["long", "short"] or one
 */

/**
 * Check if a rule applies to the given context.
 *
 * @param {Object} rule - The rule with applies_to configuration
 * @param {Object} context - Evaluation context
 * @param {string} context.instanceId - Instance ID
 * @param {string} context.category - Instance category (dayTrade, swing, wheel)
 * @param {string} context.symbol - Symbol being traded
 * @param {Object} signal - The signal being evaluated
 * @returns {boolean} True if rule applies
 */
function ruleApplies(rule, context, signal) {
  const appliesTo = rule.applies_to;

  // If no applies_to, rule applies to everything
  if (!appliesTo) {
    return true;
  }

  // Check instances
  if (appliesTo.instances && appliesTo.instances.length > 0) {
    const matches = appliesTo.instances.includes('*') ||
                    appliesTo.instances.includes(context.instanceId);
    if (!matches) return false;
  }

  // Check categories
  if (appliesTo.categories && appliesTo.categories.length > 0) {
    if (!appliesTo.categories.includes(context.category)) {
      return false;
    }
  }

  // Check symbols
  if (appliesTo.symbols && appliesTo.symbols.length > 0) {
    const matches = appliesTo.symbols.includes('*') ||
                    appliesTo.symbols.includes(context.symbol);
    if (!matches) return false;
  }

  // Check directions
  if (appliesTo.directions && appliesTo.directions.length > 0) {
    const signalDirection = getSignalDirection(signal, context);
    if (signalDirection && !appliesTo.directions.includes(signalDirection)) {
      return false;
    }
  }

  return true;
}

/**
 * Determine the direction of a signal.
 *
 * @param {Object} signal - The signal
 * @param {Object} context - Evaluation context with position info
 * @returns {string|null} 'long', 'short', or null if flat-to-flat
 */
function getSignalDirection(signal, context) {
  const currentQty = context.position?.quantity || 0;
  const targetQty = signal.targetPosition;

  // Moving toward or holding long
  if (targetQty > 0 || (targetQty === 0 && currentQty > 0)) {
    return currentQty >= 0 ? 'long' : 'short'; // Closing short = short direction
  }

  // Moving toward or holding short
  if (targetQty < 0 || (targetQty === 0 && currentQty < 0)) {
    return currentQty <= 0 ? 'short' : 'long'; // Closing long = long direction
  }

  // Flat to flat - no direction
  return null;
}

/**
 * Filter rules to only those that apply to the given context.
 *
 * @param {Array<Object>} rules - All rules
 * @param {Object} context - Evaluation context
 * @param {Object} signal - The signal being evaluated
 * @returns {Array<Object>} Applicable rules
 */
function getApplicableRules(rules, context, signal) {
  return rules.filter(rule => {
    // Skip disabled rules
    if (rule.enabled === false) {
      return false;
    }

    return ruleApplies(rule, context, signal);
  });
}

/**
 * Sort rules by priority and then by ID for deterministic ordering.
 *
 * @param {Array<Object>} rules - Rules to sort
 * @returns {Array<Object>} Sorted rules (stable sort)
 */
function sortRulesByPriority(rules) {
  return [...rules].sort((a, b) => {
    // Higher priority number = evaluated first (descending)
    const priorityA = a.priority ?? 0;
    const priorityB = b.priority ?? 0;

    if (priorityA !== priorityB) {
      return priorityB - priorityA; // Descending
    }

    // Same priority: sort by ID for determinism
    return (a.id || '').localeCompare(b.id || '');
  });
}

/**
 * Get a summary of which rules applied and which were filtered.
 *
 * @param {Array<Object>} allRules - All available rules
 * @param {Object} context - Evaluation context
 * @param {Object} signal - The signal
 * @returns {Object} Summary with applicable, filtered, and disabled counts
 */
function getScopingSummary(allRules, context, signal) {
  const applicable = [];
  const filtered = [];
  const disabled = [];

  for (const rule of allRules) {
    if (rule.enabled === false) {
      disabled.push({
        id: rule.id,
        reason: 'disabled_in_config'
      });
    } else if (!ruleApplies(rule, context, signal)) {
      filtered.push({
        id: rule.id,
        reason: determineFilterReason(rule, context, signal)
      });
    } else {
      applicable.push(rule);
    }
  }

  return {
    applicable,
    filtered,
    disabled,
    total: allRules.length
  };
}

/**
 * Determine why a rule was filtered.
 *
 * @param {Object} rule - The rule
 * @param {Object} context - Evaluation context
 * @param {Object} signal - The signal
 * @returns {string} Reason for filtering
 */
function determineFilterReason(rule, context, signal) {
  const appliesTo = rule.applies_to;
  if (!appliesTo) return 'unknown';

  if (appliesTo.instances && appliesTo.instances.length > 0) {
    if (!appliesTo.instances.includes('*') && !appliesTo.instances.includes(context.instanceId)) {
      return `instance_mismatch: ${context.instanceId} not in [${appliesTo.instances.join(', ')}]`;
    }
  }

  if (appliesTo.categories && appliesTo.categories.length > 0) {
    if (!appliesTo.categories.includes(context.category)) {
      return `category_mismatch: ${context.category} not in [${appliesTo.categories.join(', ')}]`;
    }
  }

  if (appliesTo.symbols && appliesTo.symbols.length > 0) {
    if (!appliesTo.symbols.includes('*') && !appliesTo.symbols.includes(context.symbol)) {
      return `symbol_mismatch: ${context.symbol} not in [${appliesTo.symbols.join(', ')}]`;
    }
  }

  if (appliesTo.directions && appliesTo.directions.length > 0) {
    const signalDirection = getSignalDirection(signal, context);
    if (signalDirection && !appliesTo.directions.includes(signalDirection)) {
      return `direction_mismatch: ${signalDirection} not in [${appliesTo.directions.join(', ')}]`;
    }
  }

  return 'unknown';
}

module.exports = {
  ruleApplies,
  getApplicableRules,
  sortRulesByPriority,
  getSignalDirection,
  getScopingSummary,
  determineFilterReason
};
