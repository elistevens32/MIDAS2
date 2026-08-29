'use strict';

/**
 * Instance Drawdown Rule - Phase 11.6
 *
 * Vetoes new entries when an instance's attribution drawdown exceeds
 * its declared max_drawdown.
 *
 * CRITICAL:
 * - Instance past its declared drawdown STOPS OPENING positions
 * - That same instance CAN STILL EXIT - framework-level exit guard ensures this
 * - Crossing the threshold sends a notification
 */

module.exports = {
  id: 'instance-drawdown',
  version: '1.0.0',
  description: 'Vetoes entries when instance drawdown exceeds declared limit',
  enabled: true,

  parameters: {
    // No configurable parameters - uses instance's declared max_drawdown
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
   * @param {Object} context - Context with instance attribution
   * @param {Object} params - Resolved parameters (unused)
   * @returns {Object} Veto result
   */
  evaluate(signal, context, params) {
    // Determine if this is a new entry
    const currentQty = context.position?.quantity || 0;
    const targetQty = signal.targetPosition;
    const isNewEntry = currentQty === 0 && targetQty !== 0;

    // Only applies to new entries
    // (Exit guard will handle exits at framework level)
    if (!isNewEntry) {
      return { veto: false };
    }

    // Get instance attribution data
    const attribution = context.instance?.attribution;

    if (!attribution) {
      // No attribution data - cannot evaluate, fail open
      return { veto: false };
    }

    // Get declared max_drawdown from instance config
    const maxDrawdown = context.instance?.config?.max_drawdown;

    if (maxDrawdown === undefined || maxDrawdown === null) {
      // No max_drawdown declared - rule doesn't apply
      return { veto: false };
    }

    // Get current drawdown (should be a positive number representing loss)
    const currentDrawdown = attribution.drawdown || 0;

    // Check if drawdown exceeds limit
    if (currentDrawdown >= maxDrawdown) {
      return {
        veto: true,
        reason: 'instance_drawdown_exceeded',
        detail: {
          instanceId: context.instanceId,
          currentDrawdown,
          maxDrawdown,
          exceededBy: currentDrawdown - maxDrawdown
        }
      };
    }

    // Check if close to limit (warning threshold at 80%)
    const warningThreshold = maxDrawdown * 0.8;
    if (currentDrawdown >= warningThreshold) {
      // Still permit, but include warning in detail
      return {
        veto: false,
        detail: {
          warning: 'approaching_drawdown_limit',
          currentDrawdown,
          maxDrawdown,
          remainingBuffer: maxDrawdown - currentDrawdown,
          percentUsed: (currentDrawdown / maxDrawdown) * 100
        }
      };
    }

    return { veto: false };
  }
};
