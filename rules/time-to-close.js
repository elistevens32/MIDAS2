'use strict';

/**
 * Time to Close Rule - Phase 11.4
 *
 * Blocks new entries within N minutes of the session close.
 * This prevents opening positions that would have little time to develop.
 */

module.exports = {
  id: 'time-to-close',
  version: '1.0.0',
  description: 'Blocks new entries near the session close',
  enabled: true,

  parameters: {
    minutesBeforeClose: {
      type: 'integer',
      default: 20,
      min: 0,
      max: 240,
      description: 'Block new entries within this many minutes of the close'
    }
  },

  applies_to: {
    instances: ['*'],
    categories: ['dayTrade'],  // Only applies to day trades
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
    // Determine if this is a new entry
    const currentQty = context.position?.quantity || 0;
    const targetQty = signal.targetPosition;
    const isNewEntry = currentQty === 0 && targetQty !== 0;

    // Only applies to new entries
    if (!isNewEntry) {
      return { veto: false };
    }

    // Get minutes to close
    const minutesToClose = context.session?.minutesToClose;

    if (minutesToClose === undefined || minutesToClose === null) {
      // No session info - cannot evaluate, fail open
      return { veto: false };
    }

    // Check threshold
    if (minutesToClose < params.minutesBeforeClose) {
      return {
        veto: true,
        reason: 'too_close_to_session_end',
        detail: {
          minutesToClose,
          threshold: params.minutesBeforeClose
        }
      };
    }

    return { veto: false };
  }
};
