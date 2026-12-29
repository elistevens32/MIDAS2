'use strict';

/**
 * Strategy Evaluator - Phase 10.3, 10.4, 10.5
 *
 * Evaluates strategy instances with:
 * - Pure function signature: evaluate(context) -> { targetPosition, nextState }
 * - Determinism: same input produces IDENTICAL output
 * - Instance isolation: one instance throwing does not affect others
 * - Circuit breaker: trips after N consecutive failures
 *
 * THE PATH IS ONE SYNCHRONOUS CALL STACK.
 * NO event bus. NO signal emitter.
 */

const clock = require('../core/clock');
const strategyLoader = require('./strategy-loader');
const strategyContext = require('./strategy-context');
const stateManager = require('./state-manager');
const circuitBreaker = require('./circuit-breaker');

/**
 * Evaluate a strategy instance.
 *
 * This is the SINGLE ENTRY POINT for strategy evaluation.
 * ONE SYNCHRONOUS CALL STACK.
 *
 * @param {Object} params - Evaluation parameters
 * @param {string} params.instanceId - Instance ID
 * @param {string} params.strategyName - Strategy module name
 * @param {string} params.symbol - Symbol
 * @param {number} params.conId - Contract ID
 * @param {number} params.timestamp - Bar timestamp (the ONLY time source)
 * @param {Object} params.instanceConfig - Instance configuration
 * @returns {Object} Evaluation result
 */
function evaluate({
  instanceId,
  strategyName,
  symbol,
  conId,
  timestamp,
  instanceConfig
}) {
  const startTime = clock.now();
  const result = {
    instanceId,
    strategyName,
    symbol,
    timestamp,
    targetPosition: null,
    nextState: null,
    bracket: null, // optional { stopPriceCents, targetPriceCents } for an entry
    reason: null,  // optional, for the decision log
    outcome: null,
    error: null,
    durationMs: null
  };

  // Check circuit breaker FIRST
  const circuitState = circuitBreaker.getState(instanceId);
  if (circuitState.state === 'open') {
    result.outcome = 'circuit_open';
    result.error = `Circuit breaker open for ${instanceId}: ${circuitState.reason}`;
    result.durationMs = clock.now() - startTime;
    return result;
  }

  // Load strategy (will use cache)
  let strategy;
  try {
    strategy = strategyLoader.load(strategyName);
  } catch (err) {
    result.outcome = 'load_error';
    result.error = err.message;
    result.durationMs = clock.now() - startTime;
    circuitBreaker.recordFailure(instanceId, err.message);
    return result;
  }

  // First evaluation of a stateful strategy: seed its state from the
  // strategy's own createInitialState (e.g. the Control harness needs its
  // phase, timeouts and seed; with an empty state it never leaves "unknown").
  try {
    seedInitialState(strategy, instanceId, instanceConfig, timestamp);
  } catch (err) {
    result.outcome = 'state_error';
    result.error = `Failed to seed initial state: ${err.message}`;
    result.durationMs = clock.now() - startTime;
    circuitBreaker.recordFailure(instanceId, err.message);
    return result;
  }

  // Get last evaluation timestamp
  const lastEvaluationAt = stateManager.getLastEvaluationAt(instanceId);

  // Build context
  let context;
  try {
    context = strategyContext.build({
      timestamp,
      instanceId,
      symbol,
      conId,
      instanceConfig,
      lastEvaluationAt
    });
  } catch (err) {
    result.outcome = 'context_error';
    result.error = `Failed to build context: ${err.message}`;
    result.durationMs = clock.now() - startTime;
    circuitBreaker.recordFailure(instanceId, err.message);
    return result;
  }

  // EVALUATE - in isolated try/catch
  // ONE SYNCHRONOUS CALL
  let evalResult;
  try {
    evalResult = strategy.evaluate(context);
  } catch (err) {
    // INSTANCE ISOLATION: This error does NOT propagate
    // Other instances continue evaluating
    result.outcome = 'evaluation_error';
    result.error = `Strategy threw: ${err.message}`;
    result.durationMs = clock.now() - startTime;
    circuitBreaker.recordFailure(instanceId, err.message);
    return result;
  }

  // Validate result
  const validation = strategyLoader.validateResult(evalResult, strategyName);
  if (!validation.valid) {
    result.outcome = 'invalid_result';
    result.error = validation.error;
    result.durationMs = clock.now() - startTime;
    circuitBreaker.recordFailure(instanceId, validation.error);
    return result;
  }

  // Save state (with 64KB cap check)
  try {
    stateManager.saveState(instanceId, evalResult.nextState, timestamp);
  } catch (err) {
    // State save failed (likely 64KB cap exceeded)
    result.outcome = 'state_error';
    result.error = err.message;
    result.durationMs = clock.now() - startTime;
    circuitBreaker.recordFailure(instanceId, err.message);
    return result;
  }

  // SUCCESS
  result.targetPosition = evalResult.targetPosition;
  result.shares = Number.isInteger(evalResult.shares) && evalResult.shares > 0 ? evalResult.shares : null;
  result.nextState = evalResult.nextState;
  result.bracket = evalResult.bracket || null;
  result.reason = evalResult.reason || null;
  result.outcome = 'success';
  result.durationMs = clock.now() - startTime;

  // Record success for circuit breaker
  circuitBreaker.recordSuccess(instanceId);

  return result;
}

/**
 * Evaluate multiple instances in a tick.
 *
 * INSTANCE ISOLATION: One failing does not affect others.
 *
 * @param {Array<Object>} instances - Instances to evaluate
 * @param {number} timestamp - Common bar timestamp
 * @returns {Array<Object>} Results for each instance
 */
function seedInitialState(strategy, instanceId, instanceConfig, timestamp) {
  if (typeof strategy.createInitialState !== 'function') return false;
  const existing = stateManager.getState(instanceId);
  if (existing && typeof existing === 'object' && Object.keys(existing).length > 0) return false;

  const params = (instanceConfig && instanceConfig.params) || {};
  const day = new Date(timestamp).toISOString().slice(0, 10);
  const initial = strategy.createInitialState({
    ...params,
    seed: params.seed !== undefined ? params.seed : `${instanceId}:${day}`,
    timestamp
  });
  stateManager.saveState(instanceId, initial, timestamp);
  return true;
}

function evaluateTick(instances, timestamp) {
  const results = [];

  for (const instance of instances) {
    // Each evaluation is ISOLATED
    // Errors don't propagate between instances
    const result = evaluate({
      instanceId: instance.id,
      strategyName: instance.strategyName,
      symbol: instance.symbol,
      conId: instance.conId,
      timestamp,
      instanceConfig: instance.config
    });

    results.push(result);
  }

  return results;
}

/**
 * Test determinism: run same input twice, verify identical output.
 *
 * @param {Object} params - Same params as evaluate()
 * @returns {Object} Determinism test result
 */
function testDeterminism(params) {
  // Capture initial state
  const initialState = stateManager.getState(params.instanceId);

  // First evaluation
  stateManager.saveState(params.instanceId, initialState, 0);
  const result1 = evaluate(params);

  // Reset to initial state
  stateManager.saveState(params.instanceId, initialState, 0);

  // Second evaluation with IDENTICAL input
  const result2 = evaluate(params);

  // Compare results
  const targetMatch = result1.targetPosition === result2.targetPosition;
  const stateMatch = JSON.stringify(result1.nextState) === JSON.stringify(result2.nextState);
  const outcomeMatch = result1.outcome === result2.outcome;

  return {
    deterministic: targetMatch && stateMatch && outcomeMatch,
    targetMatch,
    stateMatch,
    outcomeMatch,
    result1,
    result2
  };
}

/**
 * Reset evaluator state (for testing).
 */
function reset() {
  strategyLoader.reset();
  strategyContext.reset();
  stateManager.reset();
  circuitBreaker.reset();
}

module.exports = {
  evaluate,
  evaluateTick,
  testDeterminism,
  reset
};
