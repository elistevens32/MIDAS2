'use strict';

/**
 * Rules Engine - Phase 11.2
 *
 * Evaluates ALL applicable rules and collects every veto.
 *
 * CRITICAL CONSTRAINTS:
 * 1. ALL applicable rules are evaluated - NO short-circuit on first veto
 * 2. Order independence: same rule set in reverse order = identical outcome
 * 3. A rule that throws = VETO (fail closed)
 * 4. A DISABLED rule (circuit breaker) = SKIPPED, not veto
 * 5. Exit guard applied AFTER evaluation - exits never blocked
 * 6. A rule in mode 'log_only' is evaluated and its veto recorded
 *    (logOnlyVetoes), but it does not veto (Hookup Plan V2, H3.4)
 *
 * The signal is vetoed if ANY rule vetoes.
 * The decision log records ALL vetoers and ALL passers.
 */

const clock = require('../core/clock');
const scoping = require('./scoping');
const circuitBreaker = require('./circuit-breaker');
const exitGuard = require('./exit-guard');
const validator = require('./validator');

// Default rule timeout (ms)
const DEFAULT_TIMEOUT_MS = 100;

// Module state
let rules = [];
let config = {
  defaultTimeoutMs: DEFAULT_TIMEOUT_MS
};

/**
 * Initialize the rules engine.
 *
 * @param {Object} options - Options
 * @param {Array<Object>} options.rules - Rules to use
 * @param {number} [options.defaultTimeoutMs] - Default timeout for rules
 */
function init(options = {}) {
  if (options.rules) {
    rules = options.rules;
  }
  if (options.defaultTimeoutMs !== undefined) {
    config.defaultTimeoutMs = options.defaultTimeoutMs;
  }
}

/**
 * Reset engine state (for testing).
 */
function reset() {
  rules = [];
  config = { defaultTimeoutMs: DEFAULT_TIMEOUT_MS };
}

/**
 * Set the active rules.
 *
 * @param {Array<Object>} newRules - Rules to use
 */
function setRules(newRules) {
  rules = newRules;
}

/**
 * Evaluate a signal against all applicable rules.
 *
 * CRITICAL: Evaluates ALL rules, collects ALL vetoes.
 * Order does not affect outcome by construction (veto-only).
 *
 * @param {Object} signal - The signal to evaluate
 * @param {Object} context - Evaluation context
 * @param {Object} [paramOverrides] - Per-rule parameter overrides
 * @param {Object} [options]
 * @param {Array<Object>} [options.rules] - Rule set to use instead of the
 *   engine's own (the rules runtime passes each instance's effective set)
 * @returns {Object} Evaluation result
 */
function evaluate(signal, context, paramOverrides = {}, options = {}) {
  const ruleSet = options.rules || rules;
  const startTime = clock.now();
  const startNs = process.hrtime.bigint();

  // Check if this should bypass rules entirely (emergency/kill switch)
  if (exitGuard.shouldBypassRules(signal)) {
    return {
      vetoed: false,
      permitted: true,
      bypassedRules: true,
      bypassReason: signal.source || 'emergency',
      rulesEvaluated: 0,
      vetoingRules: [],
      passingRules: [],
      skippedRules: [],
      evaluationMs: 0,
      timestamp: startTime
    };
  }

  // Get applicable rules (respects scoping and enabled state)
  const scopingSummary = scoping.getScopingSummary(ruleSet, context, signal);
  let applicableRules = scopingSummary.applicable;

  // Sort for deterministic evaluation order (priority then ID)
  applicableRules = scoping.sortRulesByPriority(applicableRules);

  // Track results
  const vetoingRules = [];
  const passingRules = [];
  const skippedRules = [];
  const timedOutRules = [];
  const erroredRules = [];
  const logOnlyVetoes = [];

  // Evaluate ALL applicable rules - NO SHORT CIRCUIT
  for (const rule of applicableRules) {
    const ruleId = rule.id;

    // Check circuit breaker - DISABLED rule is SKIPPED (not veto)
    if (circuitBreaker.isDisabled(ruleId)) {
      skippedRules.push({
        id: ruleId,
        reason: 'circuit_breaker_open',
        version: rule.version,
        contentHash: rule._contentHash
      });
      continue;
    }

    // Resolve parameters
    const ruleParamOverrides = paramOverrides[ruleId] || {};
    const params = validator.resolveParameters(rule, ruleParamOverrides);

    // Execute rule with timeout
    const ruleResult = executeRule(rule, signal, context, params);

    if (ruleResult.timedOut) {
      // Timeout = FAILURE (not veto) - consistent with circuit breaker behavior
      timedOutRules.push({
        id: ruleId,
        version: rule.version,
        contentHash: rule._contentHash,
        timeoutMs: rule.timeout || config.defaultTimeoutMs
      });
      circuitBreaker.recordFailure(ruleId, new Error('Rule evaluation timed out'));
      continue;
    }

    if (ruleResult.error) {
      // Error/throw = VETO (fail closed)
      erroredRules.push({
        id: ruleId,
        version: rule.version,
        contentHash: rule._contentHash,
        error: ruleResult.error.message
      });
      circuitBreaker.recordFailure(ruleId, ruleResult.error);

      if (rule.mode === 'log_only') {
        logOnlyVetoes.push({
          id: ruleId,
          version: rule.version,
          contentHash: rule._contentHash,
          reason: 'rule_threw_exception',
          detail: { error: ruleResult.error.message }
        });
        continue;
      }

      // Add to vetoing rules
      vetoingRules.push({
        id: ruleId,
        version: rule.version,
        contentHash: rule._contentHash,
        reason: 'rule_threw_exception',
        detail: { error: ruleResult.error.message }
      });
      continue;
    }

    // Normal evaluation completed
    circuitBreaker.recordSuccess(ruleId);

    if (ruleResult.result.veto && rule.mode === 'log_only') {
      logOnlyVetoes.push({
        id: ruleId,
        version: rule.version,
        contentHash: rule._contentHash,
        reason: ruleResult.result.reason || 'veto',
        detail: ruleResult.result.detail || {}
      });
      passingRules.push({
        id: ruleId,
        version: rule.version,
        contentHash: rule._contentHash,
        logOnlyVeto: true
      });
    } else if (ruleResult.result.veto) {
      vetoingRules.push({
        id: ruleId,
        version: rule.version,
        contentHash: rule._contentHash,
        reason: ruleResult.result.reason || 'veto',
        detail: ruleResult.result.detail || {}
      });
    } else {
      passingRules.push({
        id: ruleId,
        version: rule.version,
        contentHash: rule._contentHash
      });
    }
  }

  // Build base result
  const endNs = process.hrtime.bigint();
  const evaluationMs = Number((endNs - startNs) / 1_000_000n);

  const baseResult = {
    vetoed: vetoingRules.length > 0,
    permitted: vetoingRules.length === 0,
    rulesEvaluated: applicableRules.length - skippedRules.length,
    vetoingRules,
    passingRules,
    skippedRules,
    timedOutRules,
    erroredRules,
    logOnlyVetoes,
    filteredRules: scopingSummary.filtered,
    disabledRules: scopingSummary.disabled,
    evaluationMs,
    timestamp: startTime
  };

  // Apply exit guard - exits are NEVER blocked
  return exitGuard.applyExitGuard(baseResult, signal, context);
}

/**
 * Execute a single rule with timeout protection.
 *
 * @param {Object} rule - The rule to execute
 * @param {Object} signal - The signal
 * @param {Object} context - Evaluation context
 * @param {Object} params - Resolved parameters
 * @returns {Object} Execution result
 */
function executeRule(rule, signal, context, params) {
  const timeoutMs = rule.timeout || config.defaultTimeoutMs;
  const deadline = clock.deadline(timeoutMs);

  try {
    const result = rule.evaluate(signal, context, params);

    // Check for timeout (synchronous rules shouldn't timeout, but check anyway)
    if (deadline.isExpired()) {
      return { timedOut: true };
    }

    // Validate result shape
    if (typeof result !== 'object' || result === null) {
      return {
        error: new Error(`Rule returned invalid result: ${typeof result}`)
      };
    }

    if (typeof result.veto !== 'boolean') {
      return {
        error: new Error(`Rule result.veto must be boolean, got ${typeof result.veto}`)
      };
    }

    return { result };

  } catch (err) {
    return { error: err };
  }
}

/**
 * Verify order independence by evaluating in forward and reverse order.
 *
 * @param {Object} signal - The signal
 * @param {Object} context - Evaluation context
 * @returns {Object} Verification result
 */
function verifyOrderIndependence(signal, context) {
  // Get applicable rules
  const applicableRules = scoping.getApplicableRules(rules, context, signal);

  // Evaluate in forward order
  const forwardRules = scoping.sortRulesByPriority(applicableRules);
  const forwardResult = evaluateRuleList(forwardRules, signal, context);

  // Evaluate in reverse order
  const reverseRules = [...forwardRules].reverse();
  const reverseResult = evaluateRuleList(reverseRules, signal, context);

  // Compare outcomes
  const forwardVetoIds = new Set(forwardResult.vetoingRules.map(r => r.id));
  const reverseVetoIds = new Set(reverseResult.vetoingRules.map(r => r.id));

  const identical = forwardResult.vetoed === reverseResult.vetoed &&
                    forwardVetoIds.size === reverseVetoIds.size &&
                    [...forwardVetoIds].every(id => reverseVetoIds.has(id));

  return {
    identical,
    forwardVetoed: forwardResult.vetoed,
    reverseVetoed: reverseResult.vetoed,
    forwardVetoIds: [...forwardVetoIds],
    reverseVetoIds: [...reverseVetoIds],
    rulesEvaluated: forwardRules.length
  };
}

/**
 * Evaluate a specific list of rules (helper for order independence test).
 *
 * @param {Array<Object>} ruleList - Rules to evaluate
 * @param {Object} signal - The signal
 * @param {Object} context - Evaluation context
 * @returns {Object} Evaluation result
 */
function evaluateRuleList(ruleList, signal, context) {
  const vetoingRules = [];
  const passingRules = [];

  for (const rule of ruleList) {
    if (circuitBreaker.isDisabled(rule.id)) {
      continue;
    }

    const params = validator.resolveParameters(rule, {});
    const ruleResult = executeRule(rule, signal, context, params);

    if (ruleResult.error) {
      vetoingRules.push({ id: rule.id, reason: 'error' });
    } else if (ruleResult.result?.veto) {
      vetoingRules.push({ id: rule.id, reason: ruleResult.result.reason });
    } else {
      passingRules.push({ id: rule.id });
    }
  }

  return {
    vetoed: vetoingRules.length > 0,
    vetoingRules,
    passingRules
  };
}

/**
 * Get all loaded rules.
 *
 * @returns {Array<Object>} All rules
 */
function getRules() {
  return rules;
}

/**
 * Get engine status.
 *
 * @returns {Object} Status
 */
function getStatus() {
  return {
    totalRules: rules.length,
    enabledRules: rules.filter(r => r.enabled !== false).length,
    disabledByConfig: rules.filter(r => r.enabled === false).length,
    disabledByCircuitBreaker: circuitBreaker.getDisabledRules().length,
    defaultTimeoutMs: config.defaultTimeoutMs
  };
}

module.exports = {
  // Lifecycle
  init,
  reset,
  setRules,

  // Evaluation
  evaluate,
  executeRule,
  verifyOrderIndependence,

  // Access
  getRules,
  getStatus,

  // Constants
  DEFAULT_TIMEOUT_MS
};
