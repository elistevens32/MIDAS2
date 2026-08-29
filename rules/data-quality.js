'use strict';

/**
 * Data Quality Rule - Phase 11.4
 *
 * Blocks signals when data quality is compromised:
 * - Bar gaps detected
 * - Backfill incomplete
 * - Data delayed beyond threshold
 *
 * This catches a genuine failure mode - a signal generated from bars
 * with a gap is computed from incomplete data, and nothing else in
 * the pipeline would notice.
 */

module.exports = {
  id: 'data-quality',
  version: '1.0.0',
  description: 'Blocks signals when data quality is compromised',
  enabled: true,

  parameters: {
    maxDelayMs: {
      type: 'integer',
      default: 30000, // 30 seconds
      min: 1000,
      max: 300000,
      description: 'Maximum acceptable data delay in milliseconds'
    },
    allowWithGaps: {
      type: 'boolean',
      default: false,
      description: 'Allow signals when gaps are present (dangerous)'
    },
    allowDuringBackfill: {
      type: 'boolean',
      default: false,
      description: 'Allow signals while backfill is in progress'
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
   * @param {Object} context - Context with data quality info
   * @param {Object} params - Resolved parameters
   * @returns {Object} Veto result
   */
  evaluate(signal, context, params) {
    const issues = [];

    // Check for bar gaps
    if (context.dataQuality?.hasGaps && !params.allowWithGaps) {
      issues.push({
        type: 'bar_gaps',
        detail: context.dataQuality.gapCount || 'unknown'
      });
    }

    // Check backfill status
    if (context.dataQuality?.backfillInProgress && !params.allowDuringBackfill) {
      issues.push({
        type: 'backfill_incomplete',
        detail: {
          progress: context.dataQuality.backfillProgress || 'unknown'
        }
      });
    }

    // Check data delay
    const dataAge = context.dataQuality?.dataAgeMs;
    if (dataAge !== undefined && dataAge > params.maxDelayMs) {
      issues.push({
        type: 'data_delayed',
        detail: {
          ageMs: dataAge,
          thresholdMs: params.maxDelayMs
        }
      });
    }

    // Check feed status
    if (context.dataQuality?.feedStatus === 'stale') {
      issues.push({
        type: 'feed_stale',
        detail: context.dataQuality.feedDetail || {}
      });
    }

    // Veto if any issues found
    if (issues.length > 0) {
      return {
        veto: true,
        reason: 'data_quality_issues',
        detail: {
          issues,
          issueCount: issues.length
        }
      };
    }

    return { veto: false };
  }
};
