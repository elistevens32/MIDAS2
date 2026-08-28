'use strict';

/**
 * Risk Gate - Phase 9.2
 *
 * THIN (NOT STUB): One real check - trading mode.
 * A stub would return true; this performs a real check.
 *
 * Phase 12 expands this to the full ordered check set.
 *
 * The single check:
 * - Is trading mode allowing new entries?
 *
 * Standing Constraint 18: No condition ever blocks an exit.
 * - Exits always pass regardless of mode.
 */

const tradingModes = require('../safety/trading-modes');

/**
 * Check if signal passes the risk gate.
 *
 * ONE REAL CHECK: Trading mode.
 *
 * @param {Object} context - Evaluation context
 * @param {Object} signal - Signal with normalizedTarget
 * @returns {Object} Gate result
 */
function check(context, signal) {
  const checks = [];
  let passed = true;
  let blockReason = null;

  // Determine if this is an entry or exit
  const currentQty = context.position?.quantity || 0;
  const targetQty = signal.normalizedTarget; // -1 to +1

  // Is this an exit (moving toward flat)?
  const isExit = isExitSignal(currentQty, targetQty);

  // Standing Constraint 18: Exits are NEVER blocked
  if (isExit) {
    checks.push({
      name: 'exit_always_allowed',
      passed: true,
      reason: 'Exits never blocked (Standing Constraint 18)'
    });
    return {
      passed: true,
      checks,
      isExit: true
    };
  }

  // ONE REAL CHECK: Trading mode
  const modeCheck = checkTradingMode();
  checks.push(modeCheck);

  if (!modeCheck.passed) {
    passed = false;
    blockReason = modeCheck.reason;
  }

  return {
    passed,
    checks,
    blockReason,
    isExit: false
  };
}

/**
 * Determine if signal is an exit (moving toward flat).
 *
 * @param {number} currentQty - Current position quantity
 * @param {number} targetNormalized - Normalized target (-1 to +1)
 * @returns {boolean} True if exit
 */
function isExitSignal(currentQty, targetNormalized) {
  // Flat to flat is not an exit
  if (currentQty === 0 && targetNormalized === 0) {
    return false;
  }

  // Flat to position is entry
  if (currentQty === 0 && targetNormalized !== 0) {
    return false;
  }

  // Long reducing to flat or less is exit
  if (currentQty > 0 && targetNormalized <= 0) {
    return true;
  }

  // Short reducing to flat or less negative is exit
  if (currentQty < 0 && targetNormalized >= 0) {
    return true;
  }

  // Long reducing position
  if (currentQty > 0 && targetNormalized < 1.0) {
    return true;
  }

  // Short reducing position
  if (currentQty < 0 && targetNormalized > -1.0) {
    return true;
  }

  return false;
}

/**
 * ONE REAL CHECK: Trading mode.
 *
 * @returns {Object} Check result
 */
function checkTradingMode() {
  const result = tradingModes.isActionAllowed('open');

  return {
    name: 'trading_mode',
    passed: result.allowed,
    currentMode: result.mode,
    reason: result.reason || `Mode ${result.mode} allows entries`
  };
}

/**
 * Get current gate status.
 *
 * @returns {Object} Gate status
 */
function getStatus() {
  const modeStatus = tradingModes.getModeStatus();

  return {
    canEnter: modeStatus.canOpen,
    canExit: true, // Always true - Standing Constraint 18
    currentMode: modeStatus.mode,
    activeCauses: modeStatus.activeCauses.length
  };
}

module.exports = {
  check,
  isExitSignal,
  getStatus
};
