'use strict';

/**
 * Loss Cooldown Rule - Phase 11.5
 *
 * No new entry for N minutes after a losing exit.
 * Prevents revenge trading and emotional decisions.
 *
 * DISABLED by default - must be explicitly enabled.
 */

module.exports = {
  id: 'loss-cooldown',
  version: '1.0.0',
  description: 'No new entry for N minutes after a losing exit',
  enabled: false, // Disabled by default

  parameters: {
    cooldownMinutes: {
      type: 'integer',
      default: 15,
      min: 1,
      max: 120,
      description: 'Minutes to wait after a losing exit'
    },
    minLossAmount: {
      type: 'number',
      default: 0,
      min: 0,
      description: 'Minimum loss amount to trigger cooldown (0 = any loss)'
    }
  },

  applies_to: {
    instances: ['*'],
    categories: ['dayTrade'],
    symbols: ['*'],
    directions: ['long', 'short']
  },

  /**
   * Pure evaluation function.
   *
   * @param {Object} signal - The signal with targetPosition
   * @param {Object} context - Context with last trade info
   * @param {Object} params - Resolved parameters
   * @returns {Object} Veto result
   */
  evaluate(signal, context, params) {
    // Determine if this is a new entry
    const currentQty = context.position?.quantity || 0;
    const targetQty = signal.targetPosition;
    const isNewEntry = currentQty === 0 && targetQty !== 0;

    // Only applies to new entries
    if (!isNewEntry) {
      return { veto: false };
    }

    // Get last exit info for this instance
    const lastExit = context.instance?.lastExit;

    if (!lastExit) {
      // No previous exit - no cooldown applies
      return { veto: false };
    }

    // Check if last exit was a loss
    if (lastExit.pnl >= 0) {
      // Was a winner or break-even - no cooldown
      return { veto: false };
    }

    // Check if loss exceeds minimum threshold
    const lossAmount = Math.abs(lastExit.pnl);
    if (lossAmount < params.minLossAmount) {
      return { veto: false };
    }

    // Check if cooldown period has passed
    const cooldownMs = params.cooldownMinutes * 60 * 1000;
    const timeSinceExit = context.timestamp - lastExit.timestamp;

    if (timeSinceExit < cooldownMs) {
      const remainingMs = cooldownMs - timeSinceExit;
      const remainingMinutes = Math.ceil(remainingMs / 60000);

      return {
        veto: true,
        reason: 'loss_cooldown_active',
        detail: {
          lastLoss: lastExit.pnl,
          exitTimestamp: lastExit.timestamp,
          cooldownMinutes: params.cooldownMinutes,
          remainingMinutes
        }
      };
    }

    return { veto: false };
  }
};
