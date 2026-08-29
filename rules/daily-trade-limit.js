'use strict';

/**
 * Daily Trade Limit Rule - Phase 11.5
 *
 * Limits the number of new entries per instance per session.
 * Prevents overtrading and helps maintain discipline.
 */

module.exports = {
  id: 'daily-trade-limit',
  version: '1.0.0',
  description: 'Limits new entries per instance per session',
  enabled: true,

  parameters: {
    maxTrades: {
      type: 'integer',
      default: 10,
      min: 1,
      max: 100,
      description: 'Maximum new entries per session'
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
   * @param {Object} context - Context with trade counts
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

    // Get today's trade count for this instance
    const todayTrades = context.instance?.todayTradeCount || 0;

    // Check limit
    if (todayTrades >= params.maxTrades) {
      return {
        veto: true,
        reason: 'daily_trade_limit_reached',
        detail: {
          currentCount: todayTrades,
          limit: params.maxTrades
        }
      };
    }

    return { veto: false };
  }
};
