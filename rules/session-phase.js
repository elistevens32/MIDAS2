'use strict';

/**
 * Session Phase Rule - Phase 11.4
 *
 * Blocks signals during certain session phases.
 *
 * Session phases:
 * - pre_market: Before regular trading hours
 * - open: First N minutes after open
 * - core: Main trading session
 * - close: Last N minutes before close
 * - post_market: After regular trading hours
 */

module.exports = {
  id: 'session-phase',
  version: '1.0.0',
  description: 'Blocks new entries during specified session phases',
  enabled: true,

  parameters: {
    blockedPhases: {
      type: 'array',
      default: ['pre_market', 'post_market'],
      description: 'Session phases during which new entries are blocked'
    },
    allowExits: {
      type: 'boolean',
      default: true,
      description: 'Allow exits during blocked phases'
    }
  },

  applies_to: {
    instances: ['*'],
    categories: ['dayTrade', 'swing', 'wheel'],
    symbols: ['*'],
    directions: ['long', 'short']
  },

  /**
   * Pure evaluation function.
   *
   * @param {Object} signal - The signal with targetPosition
   * @param {Object} context - Context with session info
   * @param {Object} params - Resolved parameters
   * @returns {Object} Veto result
   */
  evaluate(signal, context, params) {
    // Get current session phase
    const currentPhase = context.session?.phase;

    if (!currentPhase) {
      // No session info - cannot evaluate, fail open
      return { veto: false };
    }

    // Check if we're in a blocked phase
    const isBlockedPhase = params.blockedPhases.includes(currentPhase);

    if (!isBlockedPhase) {
      return { veto: false };
    }

    // Determine if this is an exit
    const currentQty = context.position?.quantity || 0;
    const targetQty = signal.targetPosition;
    const isExit = (currentQty !== 0 && targetQty === 0) ||
                   (currentQty > 0 && targetQty >= 0 && targetQty < currentQty) ||
                   (currentQty < 0 && targetQty <= 0 && targetQty > currentQty);

    // Allow exits if configured
    if (isExit && params.allowExits) {
      return { veto: false };
    }

    // Check if this is a new entry
    const isNewEntry = currentQty === 0 && targetQty !== 0;

    if (isNewEntry) {
      return {
        veto: true,
        reason: 'blocked_session_phase',
        detail: {
          currentPhase,
          blockedPhases: params.blockedPhases,
          isNewEntry: true
        }
      };
    }

    // Position increase in blocked phase
    const isIncrease = (currentQty > 0 && targetQty > currentQty) ||
                       (currentQty < 0 && targetQty < currentQty);

    if (isIncrease) {
      return {
        veto: true,
        reason: 'blocked_session_phase',
        detail: {
          currentPhase,
          blockedPhases: params.blockedPhases,
          isIncrease: true
        }
      };
    }

    return { veto: false };
  }
};
