'use strict';

/**
 * Phase 17.5: Chaos Injector Tests
 *
 * Verifies:
 * - Chaos injector is seeded and reproducible
 * - Paper-only enforcement
 * - Fault injection works correctly
 * - Probabilities are respected
 */

const {
  ChaosInjector,
  ChaosInjectorError,
  FaultType,
  RejectionReason,
  createTestChaosInjector
} = require('../../src/testing/chaos-injector');

describe('Phase 17.5: Chaos Injector', () => {
  describe('Construction and safety', () => {
    test('requires a seed', () => {
      expect(() => new ChaosInjector()).toThrow(ChaosInjectorError);
      expect(() => new ChaosInjector({})).toThrow('requires a seed');
    });

    test('accepts numeric seed', () => {
      const injector = createTestChaosInjector({ seed: 12345 });
      expect(injector.getStats().seed).toBe(12345);
    });

    test('accepts string seed', () => {
      const injector = createTestChaosInjector({ seed: 'my-seed' });
      expect(injector.getStats().seed).toBe('my-seed');
    });

    test('seed 0 is valid', () => {
      const injector = createTestChaosInjector({ seed: 0 });
      expect(injector.getStats().seed).toBe(0);
    });

    test('paper verification required before production use', async () => {
      const injector = new ChaosInjector({ seed: 123 });

      // Without account config, should refuse
      await expect(injector.verifyPaperAccount())
        .rejects.toThrow('No account config provided');
    });

    test('refuses live account', async () => {
      const liveConfig = {
        accountId: 'U12345', // Live account (no D prefix)
        port: 7496,
        getAccountType: () => 'live'
      };

      const injector = new ChaosInjector({
        seed: 123,
        accountConfig: liveConfig
      });

      await expect(injector.verifyPaperAccount())
        .rejects.toThrow('Live account detected');
    });

    test('accepts paper account', async () => {
      const paperConfig = {
        accountId: 'DU12345', // Paper account
        port: 4001,
        getAccountType: () => 'paper'
      };

      const injector = new ChaosInjector({
        seed: 123,
        accountConfig: paperConfig
      });

      const verified = await injector.verifyPaperAccount();
      expect(verified).toBe(true);
      expect(injector.getStats().paperVerified).toBe(true);
    });
  });

  describe('Reproducibility - same seed = same faults', () => {
    test('two runs with same seed produce identical fault decisions', () => {
      function runSession(seed) {
        const injector = createTestChaosInjector({
          seed,
          probabilities: {
            [FaultType.ORDER_REJECTED]: 0.2
          }
        });

        const decisions = [];
        for (let i = 0; i < 100; i++) {
          const decision = injector.shouldInject(FaultType.ORDER_REJECTED);
          decisions.push({
            shouldInject: decision.shouldInject,
            roll: decision.roll
          });
        }

        return decisions;
      }

      const run1 = runSession(99999);
      const run2 = runSession(99999);

      expect(run1.length).toBe(run2.length);
      for (let i = 0; i < run1.length; i++) {
        expect(run1[i].shouldInject).toBe(run2[i].shouldInject);
        expect(run1[i].roll).toBe(run2[i].roll);
      }
    });

    test('different seeds produce different fault patterns', () => {
      function runSession(seed) {
        const injector = createTestChaosInjector({
          seed,
          probabilities: {
            [FaultType.ORDER_REJECTED]: 0.2
          }
        });

        const decisions = [];
        for (let i = 0; i < 100; i++) {
          const decision = injector.shouldInject(FaultType.ORDER_REJECTED);
          decisions.push(decision.shouldInject);
        }

        return decisions;
      }

      const run1 = runSession(11111);
      const run2 = runSession(22222);

      // Should have some different decisions
      const hasDifference = run1.some((d, i) => d !== run2[i]);
      expect(hasDifference).toBe(true);
    });

    test('state restoration produces identical continuation', () => {
      const injector1 = createTestChaosInjector({
        seed: 77777,
        probabilities: { [FaultType.ORDER_REJECTED]: 0.3 }
      });

      // Generate some decisions
      const firstHalf = [];
      for (let i = 0; i < 50; i++) {
        const decision = injector1.shouldInject(FaultType.ORDER_REJECTED);
        firstHalf.push(decision.shouldInject);
      }

      // Save state
      const savedState = injector1.getState();

      // Continue first injector
      const secondHalf1 = [];
      for (let i = 0; i < 50; i++) {
        const decision = injector1.shouldInject(FaultType.ORDER_REJECTED);
        secondHalf1.push(decision.shouldInject);
      }

      // Restore from state
      const injector2 = ChaosInjector.fromState(savedState);
      injector2._paperVerified = true; // For testing

      // Generate same number of decisions
      const secondHalf2 = [];
      for (let i = 0; i < 50; i++) {
        const decision = injector2.shouldInject(FaultType.ORDER_REJECTED);
        secondHalf2.push(decision.shouldInject);
      }

      // Must be identical
      for (let i = 0; i < 50; i++) {
        expect(secondHalf1[i]).toBe(secondHalf2[i]);
      }
    });
  });

  describe('Fault injection methods', () => {
    test('injectConnectionDrop returns fault or null', () => {
      const injector = createTestChaosInjector({
        seed: 123,
        probabilities: { [FaultType.CONNECTION_DROP]: 1.0 } // Always inject
      });

      const fault = injector.injectConnectionDrop();

      expect(fault).not.toBeNull();
      expect(fault.type).toBe(FaultType.CONNECTION_DROP);
      expect(fault.reconnectDelay).toBeDefined();
      expect(fault.faultId).toBeDefined();
    });

    test('injectCallbackDelay returns delay value', () => {
      const injector = createTestChaosInjector({
        seed: 456,
        probabilities: { [FaultType.CALLBACK_DELAYED]: 1.0 }
      });

      const fault = injector.injectCallbackDelay();

      expect(fault).not.toBeNull();
      expect(fault.type).toBe(FaultType.CALLBACK_DELAYED);
      expect(fault.delay).toBeGreaterThanOrEqual(100);
      expect(fault.delay).toBeLessThanOrEqual(3000);
    });

    test('injectOrderRejection returns rejection reason', () => {
      const injector = createTestChaosInjector({
        seed: 789,
        probabilities: { [FaultType.ORDER_REJECTED]: 1.0 }
      });

      const fault = injector.injectOrderRejection();

      expect(fault).not.toBeNull();
      expect(fault.type).toBe(FaultType.ORDER_REJECTED);
      expect(Object.values(RejectionReason)).toContain(fault.reason);
    });

    test('injectPartialFill returns fill quantities', () => {
      const injector = createTestChaosInjector({
        seed: 111,
        probabilities: { [FaultType.ORDER_PARTIAL_FILL]: 1.0 }
      });

      const originalQty = 100;
      const fault = injector.injectPartialFill(originalQty);

      expect(fault).not.toBeNull();
      expect(fault.type).toBe(FaultType.ORDER_PARTIAL_FILL);
      expect(fault.originalQuantity).toBe(originalQty);
      expect(fault.filledQuantity).toBeGreaterThan(0);
      expect(fault.filledQuantity).toBeLessThan(originalQty);
      expect(fault.remainingQuantity).toBe(originalQty - fault.filledQuantity);
    });

    test('injectDuplicateExecution returns duplicate report', () => {
      const injector = createTestChaosInjector({
        seed: 222,
        probabilities: { [FaultType.ORDER_DUPLICATE]: 1.0 }
      });

      const originalReport = { orderId: 123, status: 'filled', quantity: 100 };
      const fault = injector.injectDuplicateExecution(originalReport);

      expect(fault).not.toBeNull();
      expect(fault.type).toBe(FaultType.ORDER_DUPLICATE);
      expect(fault.duplicateReport.orderId).toBe(123);
      expect(fault.duplicateReport.isDuplicate).toBe(true);
    });

    test('injectDataSpike returns spiked price', () => {
      const injector = createTestChaosInjector({
        seed: 333,
        probabilities: { [FaultType.DATA_SPIKE]: 1.0 }
      });

      const originalPrice = 100;
      const fault = injector.injectDataSpike(originalPrice);

      expect(fault).not.toBeNull();
      expect(fault.type).toBe(FaultType.DATA_SPIKE);
      expect(fault.originalPrice).toBe(originalPrice);
      expect(Math.abs(fault.spikedPrice - originalPrice)).toBeGreaterThan(50);
    });

    test('injectDataGap returns gap duration', () => {
      const injector = createTestChaosInjector({
        seed: 444,
        probabilities: { [FaultType.DATA_GAP]: 1.0 }
      });

      const fault = injector.injectDataGap();

      expect(fault).not.toBeNull();
      expect(fault.type).toBe(FaultType.DATA_GAP);
      expect(fault.gapBars).toBeGreaterThanOrEqual(1);
    });
  });

  describe('Probability controls', () => {
    test('probability 0 never injects', () => {
      const injector = createTestChaosInjector({
        seed: 123,
        probabilities: { [FaultType.ORDER_REJECTED]: 0 }
      });

      let injectedCount = 0;
      for (let i = 0; i < 100; i++) {
        const fault = injector.injectOrderRejection();
        if (fault) injectedCount++;
      }

      expect(injectedCount).toBe(0);
    });

    test('probability 1 always injects', () => {
      const injector = createTestChaosInjector({
        seed: 123,
        probabilities: { [FaultType.ORDER_REJECTED]: 1.0 }
      });

      let injectedCount = 0;
      for (let i = 0; i < 100; i++) {
        const fault = injector.injectOrderRejection();
        if (fault) injectedCount++;
      }

      expect(injectedCount).toBe(100);
    });

    test('probability 0.5 produces roughly 50% injection rate', () => {
      const injector = createTestChaosInjector({
        seed: 12345,
        probabilities: { [FaultType.ORDER_REJECTED]: 0.5 }
      });

      let injectedCount = 0;
      const iterations = 1000;

      for (let i = 0; i < iterations; i++) {
        const decision = injector.shouldInject(FaultType.ORDER_REJECTED);
        if (decision.shouldInject) injectedCount++;
      }

      // Should be roughly 50% (within 10% tolerance)
      const rate = injectedCount / iterations;
      expect(rate).toBeGreaterThan(0.4);
      expect(rate).toBeLessThan(0.6);
    });

    test('setProbability updates fault probability', () => {
      const injector = createTestChaosInjector({
        seed: 123,
        probabilities: { [FaultType.ORDER_REJECTED]: 0 }
      });

      // Initially should never inject
      expect(injector.shouldInject(FaultType.ORDER_REJECTED).shouldInject).toBe(false);

      // Update to always inject
      injector.setProbability(FaultType.ORDER_REJECTED, 1.0);

      // Now should always inject
      expect(injector.shouldInject(FaultType.ORDER_REJECTED).shouldInject).toBe(true);
    });

    test('setProbability rejects invalid values', () => {
      const injector = createTestChaosInjector({ seed: 123 });

      expect(() => injector.setProbability(FaultType.ORDER_REJECTED, -0.1))
        .toThrow('Probability must be between 0 and 1');

      expect(() => injector.setProbability(FaultType.ORDER_REJECTED, 1.1))
        .toThrow('Probability must be between 0 and 1');
    });
  });

  describe('Enable/disable controls', () => {
    test('disabled injector never injects', () => {
      const injector = createTestChaosInjector({
        seed: 123,
        enabled: false,
        probabilities: { [FaultType.ORDER_REJECTED]: 1.0 }
      });

      const decision = injector.shouldInject(FaultType.ORDER_REJECTED);

      expect(decision.shouldInject).toBe(false);
      expect(decision.reason).toBe('disabled');
    });

    test('setEnabled toggles injection', () => {
      const injector = createTestChaosInjector({
        seed: 123,
        enabled: true,
        probabilities: { [FaultType.ORDER_REJECTED]: 1.0 }
      });

      // Initially enabled
      expect(injector.shouldInject(FaultType.ORDER_REJECTED).shouldInject).toBe(true);

      // Disable
      injector.setEnabled(false);
      expect(injector.shouldInject(FaultType.ORDER_REJECTED).shouldInject).toBe(false);

      // Re-enable
      injector.setEnabled(true);
      expect(injector.shouldInject(FaultType.ORDER_REJECTED).shouldInject).toBe(true);
    });
  });

  describe('Session fault limits', () => {
    test('respects maxFaultsPerSession', () => {
      const injector = createTestChaosInjector({
        seed: 123,
        maxFaultsPerSession: 5,
        probabilities: { [FaultType.ORDER_REJECTED]: 1.0 }
      });

      // Should inject 5 times
      for (let i = 0; i < 5; i++) {
        const fault = injector.injectOrderRejection();
        expect(fault).not.toBeNull();
      }

      // 6th should be blocked
      const decision = injector.shouldInject(FaultType.ORDER_REJECTED);
      expect(decision.shouldInject).toBe(false);
      expect(decision.reason).toBe('max_faults_reached');
    });

    test('resetSession clears fault count', () => {
      const injector = createTestChaosInjector({
        seed: 123,
        maxFaultsPerSession: 2,
        probabilities: { [FaultType.ORDER_REJECTED]: 1.0 }
      });

      // Use up the limit
      injector.injectOrderRejection();
      injector.injectOrderRejection();

      expect(injector.shouldInject(FaultType.ORDER_REJECTED).shouldInject).toBe(false);

      // Reset session
      injector.resetSession();

      // Should work again
      expect(injector.shouldInject(FaultType.ORDER_REJECTED).shouldInject).toBe(true);
    });
  });

  describe('Fault tracking', () => {
    test('tracks injected faults', () => {
      const injector = createTestChaosInjector({
        seed: 123,
        probabilities: { [FaultType.ORDER_REJECTED]: 1.0 }
      });

      injector.injectOrderRejection();
      injector.injectOrderRejection();
      injector.injectOrderRejection();

      const faults = injector.getInjectedFaults();

      expect(faults.length).toBe(3);
      expect(faults[0].type).toBe(FaultType.ORDER_REJECTED);
      expect(faults[1].faultId).not.toBe(faults[0].faultId);
    });

    test('tracks all fault decisions', () => {
      const injector = createTestChaosInjector({
        seed: 123,
        probabilities: { [FaultType.ORDER_REJECTED]: 0.5 }
      });

      for (let i = 0; i < 10; i++) {
        injector.shouldInject(FaultType.ORDER_REJECTED);
      }

      const decisions = injector.getFaultDecisions();

      expect(decisions.length).toBe(10);
      expect(decisions.every(d => d.faultType === FaultType.ORDER_REJECTED)).toBe(true);
      expect(decisions.every(d => d.roll !== undefined)).toBe(true);
    });

    test('getStats provides session statistics', () => {
      const injector = createTestChaosInjector({
        seed: 55555,
        probabilities: {
          [FaultType.ORDER_REJECTED]: 1.0,
          [FaultType.DATA_SPIKE]: 1.0
        }
      });

      injector.injectOrderRejection();
      injector.injectOrderRejection();
      injector.injectDataSpike(100);

      const stats = injector.getStats();

      expect(stats.seed).toBe(55555);
      expect(stats.totalFaultsInjected).toBe(3);
      expect(stats.faultsByType[FaultType.ORDER_REJECTED]).toBe(2);
      expect(stats.faultsByType[FaultType.DATA_SPIKE]).toBe(1);
    });
  });

  describe('checkFault generic interface', () => {
    test('checks all applicable faults for event type', () => {
      const injector = createTestChaosInjector({
        seed: 123,
        probabilities: {
          [FaultType.ORDER_REJECTED]: 1.0,
          [FaultType.ORDER_PARTIAL_FILL]: 1.0
        }
      });

      const fault = injector.checkFault('order', { orderId: 123 });

      // Should get first applicable fault (rejection)
      expect(fault).not.toBeNull();
      expect(fault.type).toBe(FaultType.ORDER_REJECTED);
    });

    test('returns null when no faults injected', () => {
      const injector = createTestChaosInjector({
        seed: 123,
        probabilities: {
          [FaultType.ORDER_REJECTED]: 0,
          [FaultType.ORDER_PARTIAL_FILL]: 0
        }
      });

      const fault = injector.checkFault('order');

      expect(fault).toBeNull();
    });

    test('handles unknown event type', () => {
      const injector = createTestChaosInjector({
        seed: 123,
        probabilities: { [FaultType.ORDER_REJECTED]: 1.0 }
      });

      const fault = injector.checkFault('unknown');

      expect(fault).toBeNull();
    });
  });

  describe('FaultType constants', () => {
    test('all fault types are defined', () => {
      expect(FaultType.CONNECTION_DROP).toBe('connection.drop');
      expect(FaultType.ORDER_REJECTED).toBe('order.rejected');
      expect(FaultType.DATA_SPIKE).toBe('data.spike');
      expect(FaultType.CALLBACK_DELAYED).toBe('callback.delayed');
      expect(FaultType.SYSTEM_PAUSE).toBe('system.pause');
    });
  });

  describe('RejectionReason constants', () => {
    test('all rejection reasons are defined', () => {
      expect(RejectionReason.INSUFFICIENT_FUNDS).toBeDefined();
      expect(RejectionReason.SYMBOL_NOT_FOUND).toBeDefined();
      expect(RejectionReason.HARD_TO_BORROW).toBeDefined();
      expect(RejectionReason.RATE_LIMIT).toBeDefined();
    });
  });
});
