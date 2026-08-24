/**
 * Unit Tests for R-Multiple Targets
 * Phase 2.5.7: R-Multiple Metrics & Targets (Elite Tier)
 * 
 * Tests the centralized R-Multiple target validation logic.
 */

const {
  ELITE_TIER_TARGETS,
  R_MULTIPLE_CATEGORIES,
  R_MULTIPLE_COLORS,
  getRMultipleColor,
  checkEliteTierTargets
} = require('./rMultipleTargets');

describe('R-Multiple Targets', () => {
  describe('ELITE_TIER_TARGETS', () => {
    test('should have correct average R-Multiple targets', () => {
      expect(ELITE_TIER_TARGETS.AVG_R_MULTIPLE).toBe(2.0);
      expect(ELITE_TIER_TARGETS.AVG_R_MULTIPLE_MIN).toBe(1.8);
    });

    test('should have correct distribution targets', () => {
      expect(ELITE_TIER_TARGETS.R2_PLUS_PERCENTAGE).toBe(35);
      expect(ELITE_TIER_TARGETS.R3_PLUS_PERCENTAGE).toBe(12);
    });

    test('should have correct consecutive loss target', () => {
      expect(ELITE_TIER_TARGETS.MAX_CONSECUTIVE_R_LESS_THAN_1).toBe(6);
    });

    test('should have correct high win rate filter', () => {
      expect(ELITE_TIER_TARGETS.HIGH_WIN_RATE_THRESHOLD).toBe(0.65);
      expect(ELITE_TIER_TARGETS.HIGH_WIN_RATE_MIN_R).toBe(2.2);
    });

    test('should have correct decay thresholds', () => {
      expect(ELITE_TIER_TARGETS.DECAY.HIGH_SEVERITY_THRESHOLD).toBe(1.7);
      expect(ELITE_TIER_TARGETS.DECAY.HIGH_SEVERITY_BACKTEST_MIN).toBe(2.0);
      expect(ELITE_TIER_TARGETS.DECAY.WARNING_PERCENTAGE).toBe(0.7);
    });
  });

  describe('getRMultipleColor', () => {
    test('should return elite color for R >= 2.0', () => {
      expect(getRMultipleColor(2.0)).toBe(R_MULTIPLE_COLORS.ELITE);
      expect(getRMultipleColor(2.5)).toBe(R_MULTIPLE_COLORS.ELITE);
      expect(getRMultipleColor(3.0)).toBe(R_MULTIPLE_COLORS.ELITE);
    });

    test('should return good color for 1.5 <= R < 2.0', () => {
      expect(getRMultipleColor(1.5)).toBe(R_MULTIPLE_COLORS.GOOD);
      expect(getRMultipleColor(1.8)).toBe(R_MULTIPLE_COLORS.GOOD);
      expect(getRMultipleColor(1.99)).toBe(R_MULTIPLE_COLORS.GOOD);
    });

    test('should return poor color for R < 1.5', () => {
      expect(getRMultipleColor(1.4)).toBe(R_MULTIPLE_COLORS.POOR);
      expect(getRMultipleColor(1.0)).toBe(R_MULTIPLE_COLORS.POOR);
      expect(getRMultipleColor(0.5)).toBe(R_MULTIPLE_COLORS.POOR);
      expect(getRMultipleColor(-1.0)).toBe(R_MULTIPLE_COLORS.POOR);
    });

    test('should return neutral color for null/undefined', () => {
      expect(getRMultipleColor(null)).toBe(R_MULTIPLE_COLORS.NEUTRAL);
      expect(getRMultipleColor(undefined)).toBe(R_MULTIPLE_COLORS.NEUTRAL);
    });
  });

  describe('checkEliteTierTargets', () => {
    test('should pass all targets for elite-tier strategy', () => {
      const strategy = {
        avg_r_multiple: 2.5,
        r_multiple_distribution: {
          R0_1: 10,
          R1_2: 20,
          R2_3: 30,
          R3plus: 40
        },
        total_trades: 100
      };

      const result = checkEliteTierTargets(strategy);

      expect(result.avgRMultiple.passed).toBe(true);
      expect(result.r2PlusPercentage.passed).toBe(true); // 70% >= 35%
      expect(result.r3PlusPercentage.passed).toBe(true); // 40% >= 12%
      expect(result.allTargetsMet).toBe(true);
    });

    test('should fail average R-Multiple target', () => {
      const strategy = {
        avg_r_multiple: 1.5,
        r_multiple_distribution: {
          R0_1: 10,
          R1_2: 20,
          R2_3: 30,
          R3plus: 40
        },
        total_trades: 100
      };

      const result = checkEliteTierTargets(strategy);

      expect(result.avgRMultiple.passed).toBe(false);
      expect(result.avgRMultiple.actual).toBe(1.5);
      expect(result.allTargetsMet).toBe(false);
    });

    test('should fail R2+ percentage target', () => {
      const strategy = {
        avg_r_multiple: 2.5,
        r_multiple_distribution: {
          R0_1: 50,
          R1_2: 30,
          R2_3: 15,
          R3plus: 5
        },
        total_trades: 100
      };

      const result = checkEliteTierTargets(strategy);

      expect(result.r2PlusPercentage.passed).toBe(false); // 20% < 35%
      expect(result.r2PlusPercentage.actual).toBe(20);
      expect(result.allTargetsMet).toBe(false);
    });

    test('should fail R3+ percentage target', () => {
      const strategy = {
        avg_r_multiple: 2.5,
        r_multiple_distribution: {
          R0_1: 10,
          R1_2: 20,
          R2_3: 60,
          R3plus: 10
        },
        total_trades: 100
      };

      const result = checkEliteTierTargets(strategy);

      expect(result.r3PlusPercentage.passed).toBe(false); // 10% < 12%
      expect(result.r3PlusPercentage.actual).toBe(10);
      expect(result.allTargetsMet).toBe(false);
    });

    test('should handle missing R-Multiple data gracefully', () => {
      const strategy = {
        avg_r_multiple: null,
        r_multiple_distribution: {},
        total_trades: 0
      };

      const result = checkEliteTierTargets(strategy);

      expect(result.avgRMultiple.passed).toBe(false);
      expect(result.allTargetsMet).toBe(false);
    });
  });
});

// Export for use in test runners
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ELITE_TIER_TARGETS,
    R_MULTIPLE_CATEGORIES,
    R_MULTIPLE_COLORS,
    getRMultipleColor,
    checkEliteTierTargets
  };
}

