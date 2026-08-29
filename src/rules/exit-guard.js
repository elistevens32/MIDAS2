'use strict';

/**
 * Exit Guard - Phase 11.3
 *
 * CRITICAL FRAMEWORK GUARANTEE:
 * NO RULE MAY BLOCK A MOVE TOWARD FLAT.
 *
 * A rule vetoing everything still permits an exit.
 * This is enforced at the framework level, not per rule.
 *
 * The exit guard wraps the engine's evaluation result and:
 * 1. Detects if the signal moves toward flat
 * 2. If so, overrides any veto and permits the signal
 * 3. Records that the exit guard was invoked
 */

/**
 * Determine if a signal moves toward flat (reduces position size).
 *
 * @param {Object} signal - The signal with targetPosition
 * @param {Object} context - Context with position info
 * @returns {boolean} True if signal reduces absolute position size
 */
function isMovingTowardFlat(signal, context) {
  const currentQty = context.position?.quantity || 0;
  const targetQty = signal.targetPosition;

  // Flat to flat is not a move
  if (currentQty === 0 && targetQty === 0) {
    return false;
  }

  // Moving from non-flat to flat
  if (currentQty !== 0 && targetQty === 0) {
    return true;
  }

  // Reducing long position
  if (currentQty > 0 && targetQty >= 0 && targetQty < currentQty) {
    return true;
  }

  // Reducing short position (absolute value decreases)
  if (currentQty < 0 && targetQty <= 0 && targetQty > currentQty) {
    return true;
  }

  return false;
}

/**
 * Determine if a signal is a full exit (to flat).
 *
 * @param {Object} signal - The signal
 * @param {Object} context - Context with position info
 * @returns {boolean} True if this is a full exit to flat
 */
function isFullExit(signal, context) {
  const currentQty = context.position?.quantity || 0;
  const targetQty = signal.targetPosition;

  return currentQty !== 0 && targetQty === 0;
}

/**
 * Determine if a signal is a partial exit (reduces but doesn't close).
 *
 * @param {Object} signal - The signal
 * @param {Object} context - Context with position info
 * @returns {boolean} True if this is a partial exit
 */
function isPartialExit(signal, context) {
  return isMovingTowardFlat(signal, context) && !isFullExit(signal, context);
}

/**
 * Apply exit guard to evaluation result.
 *
 * If the signal moves toward flat, overrides any veto.
 *
 * @param {Object} evaluationResult - Result from engine.evaluate()
 * @param {Object} signal - The signal
 * @param {Object} context - Evaluation context
 * @returns {Object} Modified result with exit guard applied
 */
function applyExitGuard(evaluationResult, signal, context) {
  const movingTowardFlat = isMovingTowardFlat(signal, context);

  // If not moving toward flat, return result unchanged
  if (!movingTowardFlat) {
    return {
      ...evaluationResult,
      exitGuardApplied: false,
      exitGuardReason: null
    };
  }

  // If already permitted, no override needed
  if (!evaluationResult.vetoed) {
    return {
      ...evaluationResult,
      exitGuardApplied: false,
      exitGuardReason: 'not_needed_signal_permitted'
    };
  }

  // OVERRIDE: Signal moves toward flat, so we MUST permit it
  const exitType = isFullExit(signal, context) ? 'full_exit' : 'partial_exit';
  const overriddenVetoes = evaluationResult.vetoingRules || [];

  return {
    ...evaluationResult,
    vetoed: false,
    permitted: true,
    exitGuardApplied: true,
    exitGuardReason: `exit_guard_override_${exitType}`,
    exitGuardOverriddenVetoes: overriddenVetoes.map(r => r.id),
    exitGuardDetail: {
      exitType,
      currentPosition: context.position?.quantity || 0,
      targetPosition: signal.targetPosition,
      vetoesOverridden: overriddenVetoes.length,
      originalReasons: overriddenVetoes.map(r => ({
        ruleId: r.id,
        reason: r.reason
      }))
    }
  };
}

/**
 * Check if a signal should bypass rule evaluation entirely.
 *
 * Emergency exits (e.g., from a kill switch) might want to skip rules.
 * This is separate from the exit guard, which still evaluates rules
 * but overrides vetoes.
 *
 * @param {Object} signal - The signal
 * @returns {boolean} True if should bypass rules
 */
function shouldBypassRules(signal) {
  // Emergency flag bypasses rules
  if (signal.emergency === true) {
    return true;
  }

  // Forced exits bypass rules
  if (signal.source === 'kill_switch' || signal.source === 'flatten_all') {
    return true;
  }

  return false;
}

/**
 * Get exit guard metadata for recording.
 *
 * @param {Object} signal - The signal
 * @param {Object} context - Evaluation context
 * @returns {Object} Metadata about exit guard applicability
 */
function getExitGuardMetadata(signal, context) {
  const currentQty = context.position?.quantity || 0;
  const targetQty = signal.targetPosition;

  return {
    currentPosition: currentQty,
    targetPosition: targetQty,
    isMovingTowardFlat: isMovingTowardFlat(signal, context),
    isFullExit: isFullExit(signal, context),
    isPartialExit: isPartialExit(signal, context),
    wouldBypassRules: shouldBypassRules(signal)
  };
}

module.exports = {
  isMovingTowardFlat,
  isFullExit,
  isPartialExit,
  applyExitGuard,
  shouldBypassRules,
  getExitGuardMetadata
};
