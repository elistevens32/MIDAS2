'use strict';

/**
 * Assay Engine - Phase 10
 *
 * The main entry point for strategy evaluation.
 * Replaces hardcoded-signal.js from Phase 9.
 *
 * THE PATH IS ONE SYNCHRONOUS CALL STACK:
 * context → evaluate(context) → { targetPosition, nextState }
 *
 * NO base class. NO event bus. NO signal emitter.
 * Strategies are PURE FUNCTIONS.
 */

const strategyEvaluator = require('./strategy-evaluator');
const strategyLoader = require('./strategy-loader');
const strategyContext = require('./strategy-context');
const stateManager = require('./state-manager');
const circuitBreaker = require('./circuit-breaker');
const configManager = require('./config-manager');

// Initialized flag
let initialized = false;

/**
 * Initialize the assay engine.
 *
 * @param {Object} options - Initialization options
 */
function init(options = {}) {
  // Set strategy directory if provided
  if (options.strategyDirectory) {
    strategyLoader.setDirectory(options.strategyDirectory);
  }

  // Set dependencies for strategy context
  if (options.positionTracker) {
    strategyContext.setPositionTracker(options.positionTracker);
  }
  if (options.instrumentCache) {
    strategyContext.setInstrumentCache(options.instrumentCache);
  }
  if (options.sessionCalculator) {
    strategyContext.setSessionCalculator(options.sessionCalculator);
  }

  // Configure circuit breaker if options provided
  if (options.circuitBreaker) {
    circuitBreaker.configure(options.circuitBreaker);
  }

  // Set state manager reference in strategy context
  strategyContext.setStateManager(stateManager);

  initialized = true;
}

/**
 * Evaluate a strategy for the signal pipeline.
 *
 * This method provides the same interface as hardcoded-signal.js
 * to work with the existing pipeline.
 *
 * @param {Object} context - Pipeline context (built by context-builder.js)
 * @returns {Object} Signal result with normalizedTarget
 */
function evaluate(context) {
  if (!initialized) {
    throw new Error('Assay engine not initialized');
  }

  // Get instance configuration
  const instanceConfig = configManager.getConfig(context.instanceId);
  if (!instanceConfig) {
    return {
      normalizedTarget: null,
      reason: 'Instance not found or not configured',
      source: 'assay-engine'
    };
  }

  // Check if instance is enabled
  if (!instanceConfig.enabled) {
    return {
      normalizedTarget: null,
      reason: 'Instance is disabled',
      source: 'assay-engine'
    };
  }

  // Get the bar timestamp from context
  const timestamp = context.barTimestamp || context.timestamp || context.now;

  // Evaluate using the strategy evaluator
  const result = strategyEvaluator.evaluate({
    instanceId: context.instanceId,
    strategyName: instanceConfig.strategyName,
    symbol: context.symbol,
    conId: context.conId,
    timestamp,
    instanceConfig
  });

  // Handle position opening (freeze config)
  if (result.outcome === 'success' &&
      result.targetPosition !== 0 &&
      context.position && context.position.quantity === 0) {
    // Going from flat to a position - freeze config
    configManager.freezeConfig(context.instanceId);
  }

  // Handle position closing (unfreeze config)
  if (result.outcome === 'success' &&
      result.targetPosition === 0 &&
      context.position && context.position.quantity !== 0) {
    // Going from a position to flat - unfreeze config
    configManager.unfreezeConfig(context.instanceId);
  }

  // Convert to pipeline-expected format
  return {
    normalizedTarget: result.targetPosition,
    reason: result.outcome === 'success'
      ? `Strategy ${instanceConfig.strategyName} signal`
      : result.error,
    source: 'assay-engine',
    strategyName: instanceConfig.strategyName,
    evaluationOutcome: result.outcome,
    durationMs: result.durationMs
  };
}

/**
 * Evaluate multiple instances for a tick.
 *
 * INSTANCE ISOLATION: One failing does not affect others.
 *
 * @param {number} timestamp - Bar timestamp
 * @returns {Array<Object>} Results for each enabled instance
 */
function evaluateTick(timestamp) {
  if (!initialized) {
    throw new Error('Assay engine not initialized');
  }

  const enabledInstances = configManager.getEnabledInstances();
  const results = [];

  for (const instanceConfig of enabledInstances) {
    // Each instance is evaluated in isolation
    const result = strategyEvaluator.evaluate({
      instanceId: instanceConfig.instanceId,
      strategyName: instanceConfig.strategyName,
      symbol: instanceConfig.symbols[0], // Primary symbol
      conId: null, // Would need to resolve from instrument cache
      timestamp,
      instanceConfig
    });

    results.push(result);
  }

  return results;
}

/**
 * Preload a strategy (for faster first evaluation).
 *
 * @param {string} strategyName - Strategy module name
 * @returns {Object} Load result
 */
function preloadStrategy(strategyName) {
  try {
    strategyLoader.load(strategyName);
    return { loaded: true, strategyName };
  } catch (err) {
    return { loaded: false, strategyName, error: err.message };
  }
}

/**
 * Get engine status.
 *
 * @returns {Object} Status
 */
function getStatus() {
  return {
    initialized,
    loadedStrategies: strategyLoader.getLoaded(),
    openCircuits: circuitBreaker.getOpenCircuits(),
    frozenConfigs: configManager.getFrozenInstances()
  };
}

/**
 * Reset engine state (for testing).
 */
function reset() {
  initialized = false;
  strategyEvaluator.reset();
  strategyLoader.reset();
  strategyContext.reset();
  stateManager.reset();
  circuitBreaker.reset();
  configManager.reset();
}

module.exports = {
  init,
  evaluate,
  evaluateTick,
  preloadStrategy,
  getStatus,
  reset
};
