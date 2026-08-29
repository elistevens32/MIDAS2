'use strict';

/**
 * Blackout Rule - Phase 11.5
 *
 * Blocks signals within a window around high-impact market events.
 * Generic - reads context.session.marketEvents rather than hardcoding
 * specific events like FOMC.
 *
 * DISABLED by default - must be explicitly enabled.
 */

module.exports = {
  id: 'blackout',
  version: '1.0.0',
  description: 'Blocks signals around high-impact market events',
  enabled: false, // Disabled by default

  parameters: {
    minutesBefore: {
      type: 'integer',
      default: 30,
      min: 0,
      max: 240,
      description: 'Minutes before event to start blackout'
    },
    minutesAfter: {
      type: 'integer',
      default: 30,
      min: 0,
      max: 240,
      description: 'Minutes after event to end blackout'
    },
    eventTypes: {
      type: 'array',
      default: ['FOMC', 'CPI', 'NFP', 'GDP', 'EARNINGS'],
      description: 'Event types that trigger blackout'
    },
    blockExits: {
      type: 'boolean',
      default: false,
      description: 'Also block exits during blackout (dangerous)'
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
   * @param {Object} context - Context with market events
   * @param {Object} params - Resolved parameters
   * @returns {Object} Veto result
   */
  evaluate(signal, context, params) {
    // Get market events from context
    const marketEvents = context.session?.marketEvents;

    if (!marketEvents || !Array.isArray(marketEvents)) {
      return { veto: false };
    }

    // Check if this is an exit
    if (!params.blockExits) {
      const currentQty = context.position?.quantity || 0;
      const targetQty = signal.targetPosition;
      const isExit = (currentQty !== 0 && targetQty === 0) ||
                     (currentQty > 0 && targetQty >= 0 && targetQty < currentQty) ||
                     (currentQty < 0 && targetQty <= 0 && targetQty > currentQty);

      if (isExit) {
        return { veto: false };
      }
    }

    // Check for active blackouts
    const now = context.timestamp;
    const beforeMs = params.minutesBefore * 60 * 1000;
    const afterMs = params.minutesAfter * 60 * 1000;

    for (const event of marketEvents) {
      // Check if this event type triggers blackout
      if (!params.eventTypes.includes(event.type)) {
        continue;
      }

      const eventTime = event.timestamp;
      const blackoutStart = eventTime - beforeMs;
      const blackoutEnd = eventTime + afterMs;

      // Check if we're in the blackout window
      if (now >= blackoutStart && now <= blackoutEnd) {
        const isBeforeEvent = now < eventTime;
        const minutesUntilEvent = Math.ceil((eventTime - now) / 60000);
        const minutesSinceEvent = Math.ceil((now - eventTime) / 60000);

        return {
          veto: true,
          reason: 'blackout_active',
          detail: {
            eventType: event.type,
            eventName: event.name || event.type,
            eventTimestamp: eventTime,
            isBeforeEvent,
            minutesUntilEvent: isBeforeEvent ? minutesUntilEvent : null,
            minutesSinceEvent: isBeforeEvent ? null : minutesSinceEvent,
            blackoutWindow: {
              minutesBefore: params.minutesBefore,
              minutesAfter: params.minutesAfter
            }
          }
        };
      }
    }

    return { veto: false };
  }
};
