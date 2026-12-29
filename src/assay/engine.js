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

// Cycle verifier for Control Strategy tracking
let cycleVerifier = null;
try {
  cycleVerifier = require('../control/cycle-verifier');
} catch (err) {
  // Cycle verifier may not exist in tests
}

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

  // A paused instance opens nothing (the risk gate blocks its entries) but
  // keeps managing what it holds until it is flat. Stopping it outright could
  // leave a position whose stop was just cancelled for an exit.
  const enabled = context.enabled ?? instanceConfig.enabled;
  const holding = (context.position?.quantity || 0) !== 0 || (context.pendingQuantity || 0) !== 0;
  if (!enabled && !holding) {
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

  // ═══════════════════════════════════════════════════════════════════════════
  // Phase 4.5: Cycle verification for Control Strategy
  // Track phase transitions: IDLE→HOLDING creates cycle, *→IDLE finalizes
  // ═══════════════════════════════════════════════════════════════════════════
  if (cycleVerifier && result.nextState && instanceConfig.strategyName === 'test-harness') {
    try {
      trackCycleTransition(context.instanceId, instanceConfig, result.nextState, timestamp);
    } catch (err) {
      // Cycle tracking failure should not break evaluation
      console.error('[AssayEngine] Cycle tracking error:', err.message);
    }
  }

  // Convert to pipeline-expected format
  return {
    normalizedTarget: result.targetPosition,
    shares: result.shares || null, // a strategy that sizes its own trades
    reason: result.outcome === 'success'
      ? result.reason || `Strategy ${instanceConfig.strategyName} signal`
      : result.error,
    bracket: result.bracket,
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
  previousPhases.clear();
  activeCycleIds.clear();
  cycleStartTimes.clear();
  cycleFlipLegs.clear();
}

// ═══════════════════════════════════════════════════════════════════════════
// Phase 4.5: Cycle Verification Integration
// Track Control Strategy cycle transitions for self-verification
// ═══════════════════════════════════════════════════════════════════════════

// Track previous phase per instance for transition detection
const previousPhases = new Map();  // instanceId -> phase

// Track active cycle ID per instance
const activeCycleIds = new Map();  // instanceId -> cycleId

/**
 * Track cycle transitions for Control Strategy verification.
 *
 * Creates cycle on IDLE → HOLDING
 * Finalizes cycle on * → IDLE
 *
 * @param {string} instanceId - Strategy instance ID
 * @param {Object} instanceConfig - Instance configuration
 * @param {Object} newState - New state after evaluation
 * @param {number} timestamp - Evaluation timestamp
 */
const cycleStartTimes = new Map(); // instanceId -> timestamp of IDLE -> HOLDING
const cycleFlipLegs = new Map();   // instanceId -> highest flip leg seen

function trackCycleTransition(instanceId, instanceConfig, newState, timestamp) {
  if (!cycleVerifier) return;

  const prevPhase = previousPhases.get(instanceId) || 'IDLE';
  const newPhase = newState.phase || 'IDLE';

  // Update tracked phase
  previousPhases.set(instanceId, newPhase);

  // IDLE → HOLDING: New cycle starting
  if (prevPhase === 'IDLE' && newPhase === 'HOLDING') {
    const params = instanceConfig.params || {};
    const intendedQty = Number.isInteger(params.maxShares) ? params.maxShares
      : Number.isInteger(params.quantity) ? params.quantity : 1;
    const cycleId = cycleVerifier.createCycle({
      cycleNumber: newState.cycleNumber || 0,
      instanceId,
      accountId: instanceConfig.accountId,
      direction: newState.direction || 'unknown',
      seed: String(newState.seed || 'unknown'),
      intendedHoldMs: newState.holdDurationMs || 0,
      intendedQty
    });

    activeCycleIds.set(instanceId, cycleId);
    cycleStartTimes.set(instanceId, timestamp);
    cycleFlipLegs.set(instanceId, null);
    console.log(`[AssayEngine] Cycle ${newState.cycleNumber} created for ${instanceId} (id=${cycleId})`);
    return;
  }

  if (newState.flipLeg) {
    cycleFlipLegs.set(instanceId, Math.max(cycleFlipLegs.get(instanceId) || 0, newState.flipLeg));
  }

  // * → IDLE (cycle over) or → STUCK (timeout): finalize from the records
  const ended = (prevPhase !== 'IDLE' && newPhase === 'IDLE') ||
    (prevPhase !== 'STUCK' && newPhase === 'STUCK');
  if (!ended) return;

  const cycleId = activeCycleIds.get(instanceId);
  if (!cycleId) return;

  try {
    const startedAt = cycleStartTimes.get(instanceId) || timestamp;
    const clock = require('../core/clock');
    cycleVerifier.populateFromRecords(cycleId, {
      instanceId,
      startedAt,
      endedAt: Math.max(clock.now(), timestamp)
    });

    let positionQuantity = 0;
    try {
      const pos = require('../positions/tracker').getPosition(null, instanceId);
      positionQuantity = pos ? pos.quantity : 0;
    } catch (e) { /* fall back to flat */ }

    const flipLeg = cycleFlipLegs.get(instanceId) || null;
    const harnessOutcome = newPhase === 'STUCK' ? 'timeout' : (newState.lastOutcome || null);
    const checkResults = cycleVerifier.runChecks(cycleId, { positionQuantity, flipLeg, harnessOutcome });

    cycleVerifier.finalizeCycle(cycleId, checkResults, {
      stuckInPhase: newState.stuckInPhase || null,
      flipLeg
    });

    console.log(`[AssayEngine] Cycle finalized for ${instanceId}: ${checkResults.outcome}`);

    // CONTROL gaps MISSING 1: N consecutive failed cycles stop the harness
    require('../control/harness-recovery').checkCircuitBreaker(instanceId, instanceConfig.params || {});
  } catch (err) {
    // Record failure but don't crash
    console.error(`[AssayEngine] Failed to finalize cycle ${cycleId}:`, err.message);
  }

  activeCycleIds.delete(instanceId);
  cycleStartTimes.delete(instanceId);
  cycleFlipLegs.delete(instanceId);
}

module.exports = {
  init,
  evaluate,
  evaluateTick,
  preloadStrategy,
  getStatus,
  reset
};
