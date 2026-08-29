'use strict';

/**
 * Phase 17.4: 100-Trade Session Test
 *
 * Verifies:
 * - Control-random strategy produces trades reproducibly
 * - Seed is recorded in every decision log row
 * - Replaying with same seed = IDENTICAL trade sequence
 * - Session completes without errors
 */

const {
  SeededRandom,
  ControlRandomStrategy,
  combineSeed
} = require('../../src/control/control-random');

describe('Phase 17.4: 100-Trade Session Test', () => {
  // Generate simulated bars for testing
  function generateBars(count, seed) {
    const rng = new SeededRandom(seed);
    const bars = [];
    let price = 100.00;

    for (let i = 0; i < count; i++) {
      // Random walk
      const change = (rng.next() - 0.5) * 2; // -1 to +1
      price = Math.max(1, price + change);

      bars.push({
        timestamp: Date.now() + i * 60000, // 1 minute bars
        open: price - rng.next() * 0.5,
        high: price + rng.next() * 1,
        low: price - rng.next() * 1,
        close: price,
        volume: Math.floor(rng.next() * 10000) + 1000
      });
    }

    return bars;
  }

  describe('Session runs and produces trades', () => {
    test('100-trade session with control-random strategy', () => {
      const SEED = 12345;
      const bars = generateBars(2000, 999); // Plenty of bars to get 100+ trades

      const strategy = new ControlRandomStrategy({
        seed: SEED,
        entryProbability: 0.15, // 15% entry chance
        exitProbability: 0.30,  // 30% exit chance
        longBias: 0.5
      });

      // Track trades
      const trades = [];
      let position = 0;

      for (let i = 0; i < bars.length; i++) {
        const signal = strategy.generateSignal({
          symbol: 'TEST',
          bar: bars[i],
          position: { quantity: position }
        });

        // Check if this is a trade (position change)
        if (signal.targetPosition !== position) {
          trades.push({
            barIndex: i,
            from: position,
            to: signal.targetPosition,
            action: signal.meta.action,
            timestamp: signal.timestamp
          });
          position = signal.targetPosition;
        }

        // Stop early if we have enough trades
        if (trades.length >= 100) {
          break;
        }
      }

      // Verify we got at least 100 trades
      expect(trades.length).toBeGreaterThanOrEqual(100);

      // Verify seed is accessible
      expect(strategy.getState().seed).toBe(SEED);
    });

    test('seed is recorded in every decision', () => {
      const SEED = 54321;

      const strategy = new ControlRandomStrategy({
        seed: SEED,
        entryProbability: 0.5,
        exitProbability: 0.5
      });

      // Generate some decisions
      for (let i = 0; i < 10; i++) {
        strategy.generateSignal({
          symbol: 'TEST',
          bar: { timestamp: Date.now() + i * 60000, close: 100 },
          position: { quantity: 0 }
        });
      }

      const decisionLog = strategy.getDecisionLog();

      // Every decision must have RNG state which includes seed info
      for (const decision of decisionLog) {
        expect(decision.rngState).toBeDefined();
        expect(decision.rngState.seed).toBe(SEED);
      }
    });
  });

  describe('Reproducibility - same seed = identical sequence', () => {
    test('two runs with same seed produce identical trades', () => {
      const SEED = 98765;
      const bars = generateBars(500, 888);

      function runSession(seed) {
        const strategy = new ControlRandomStrategy({
          seed,
          entryProbability: 0.2,
          exitProbability: 0.25
        });

        const trades = [];
        let position = 0;

        for (const bar of bars) {
          const signal = strategy.generateSignal({
            symbol: 'TEST',
            bar,
            position: { quantity: position }
          });

          if (signal.targetPosition !== position) {
            trades.push({
              targetPosition: signal.targetPosition,
              action: signal.meta.action
            });
            position = signal.targetPosition;
          }
        }

        return trades;
      }

      // Run twice with same seed
      const run1 = runSession(SEED);
      const run2 = runSession(SEED);

      // Must be identical
      expect(run1.length).toBe(run2.length);
      expect(run1.length).toBeGreaterThan(0); // Sanity check

      for (let i = 0; i < run1.length; i++) {
        expect(run1[i].targetPosition).toBe(run2[i].targetPosition);
        expect(run1[i].action).toBe(run2[i].action);
      }
    });

    test('different seeds produce different trades', () => {
      const bars = generateBars(500, 888);

      function runSession(seed) {
        const strategy = new ControlRandomStrategy({
          seed,
          entryProbability: 0.2,
          exitProbability: 0.25
        });

        const trades = [];
        let position = 0;

        for (const bar of bars) {
          const signal = strategy.generateSignal({
            symbol: 'TEST',
            bar,
            position: { quantity: position }
          });

          if (signal.targetPosition !== position) {
            trades.push(signal.targetPosition);
            position = signal.targetPosition;
          }
        }

        return trades;
      }

      const run1 = runSession(11111);
      const run2 = runSession(22222);

      // Should have different trades
      // (technically could be same by chance, but probability is negligible)
      expect(run1.length).toBeGreaterThan(0);
      expect(run2.length).toBeGreaterThan(0);

      const isDifferent = run1.length !== run2.length ||
        run1.some((t, i) => t !== run2[i]);

      expect(isDifferent).toBe(true);
    });

    test('RNG state restoration produces identical continuation', () => {
      const SEED = 77777;
      const bars = generateBars(200, 666);

      // Run partial session and save state
      const strategy1 = new ControlRandomStrategy({
        seed: SEED,
        entryProbability: 0.2,
        exitProbability: 0.25
      });

      const partialTrades = [];
      let position = 0;

      // Process first 100 bars
      for (let i = 0; i < 100; i++) {
        const signal = strategy1.generateSignal({
          symbol: 'TEST',
          bar: bars[i],
          position: { quantity: position }
        });

        if (signal.targetPosition !== position) {
          partialTrades.push(signal.targetPosition);
          position = signal.targetPosition;
        }
      }

      // Save state
      const savedState = strategy1.getState();
      const positionAtSave = position;

      // Continue first session
      const remainingTrades1 = [];
      for (let i = 100; i < bars.length; i++) {
        const signal = strategy1.generateSignal({
          symbol: 'TEST',
          bar: bars[i],
          position: { quantity: position }
        });

        if (signal.targetPosition !== position) {
          remainingTrades1.push(signal.targetPosition);
          position = signal.targetPosition;
        }
      }

      // Restore from state and run remaining bars
      const strategy2 = ControlRandomStrategy.fromState(savedState);
      position = positionAtSave;
      const remainingTrades2 = [];

      for (let i = 100; i < bars.length; i++) {
        const signal = strategy2.generateSignal({
          symbol: 'TEST',
          bar: bars[i],
          position: { quantity: position }
        });

        if (signal.targetPosition !== position) {
          remainingTrades2.push(signal.targetPosition);
          position = signal.targetPosition;
        }
      }

      // Remaining trades must be identical
      expect(remainingTrades1.length).toBe(remainingTrades2.length);
      for (let i = 0; i < remainingTrades1.length; i++) {
        expect(remainingTrades1[i]).toBe(remainingTrades2[i]);
      }
    });
  });

  describe('combineSeed for unique but reproducible seeds', () => {
    test('same inputs produce same combined seed', () => {
      const seed1 = combineSeed('AAPL', '2024-01-15', 42);
      const seed2 = combineSeed('AAPL', '2024-01-15', 42);

      expect(seed1).toBe(seed2);
    });

    test('different inputs produce different seeds', () => {
      const seedAAPL = combineSeed('AAPL', '2024-01-15', 42);
      const seedGOOG = combineSeed('GOOG', '2024-01-15', 42);
      const seedNextDay = combineSeed('AAPL', '2024-01-16', 42);

      expect(seedAAPL).not.toBe(seedGOOG);
      expect(seedAAPL).not.toBe(seedNextDay);
    });

    test('can be used for per-symbol per-day seeds', () => {
      const baseSeed = 12345;
      const symbols = ['AAPL', 'GOOG', 'MSFT'];
      const date = '2024-01-15';

      const sessionSeeds = symbols.map(sym => ({
        symbol: sym,
        seed: combineSeed(baseSeed, sym, date)
      }));

      // All different
      const uniqueSeeds = new Set(sessionSeeds.map(s => s.seed));
      expect(uniqueSeeds.size).toBe(symbols.length);

      // But reproducible
      const reproduced = symbols.map(sym => ({
        symbol: sym,
        seed: combineSeed(baseSeed, sym, date)
      }));

      for (let i = 0; i < symbols.length; i++) {
        expect(sessionSeeds[i].seed).toBe(reproduced[i].seed);
      }
    });
  });

  describe('Session statistics', () => {
    test('generates expected trade distribution', () => {
      // Run many sessions and verify distribution is reasonable
      const SESSIONS = 10;
      const BARS_PER_SESSION = 500;
      const tradeCountsPerSession = [];

      for (let session = 0; session < SESSIONS; session++) {
        const bars = generateBars(BARS_PER_SESSION, session * 1000);
        const strategy = new ControlRandomStrategy({
          seed: session,
          entryProbability: 0.1,
          exitProbability: 0.2
        });

        let tradeCount = 0;
        let position = 0;

        for (const bar of bars) {
          const signal = strategy.generateSignal({
            symbol: 'TEST',
            bar,
            position: { quantity: position }
          });

          if (signal.targetPosition !== position) {
            tradeCount++;
            position = signal.targetPosition;
          }
        }

        tradeCountsPerSession.push(tradeCount);
      }

      // With 10% entry and 20% exit, we expect roughly:
      // - Entry when flat: 10% chance
      // - Exit when in: 20% chance
      // Average trades should be reasonable (not 0, not 500)
      const avgTrades = tradeCountsPerSession.reduce((a, b) => a + b, 0) / SESSIONS;

      expect(avgTrades).toBeGreaterThan(10);
      expect(avgTrades).toBeLessThan(200);
    });

    test('long/short bias affects direction distribution', () => {
      const bars = generateBars(1000, 123);

      // Run with 100% long bias
      const longOnlyStrategy = new ControlRandomStrategy({
        seed: 99999,
        entryProbability: 0.2,
        exitProbability: 0.3,
        longBias: 1.0
      });

      let longTrades = 0;
      let shortTrades = 0;
      let position = 0;

      for (const bar of bars) {
        const signal = longOnlyStrategy.generateSignal({
          symbol: 'TEST',
          bar,
          position: { quantity: position }
        });

        if (signal.targetPosition !== position) {
          if (signal.targetPosition > 0) longTrades++;
          if (signal.targetPosition < 0) shortTrades++;
          position = signal.targetPosition;
        }
      }

      // With 100% long bias, should have no short entries
      expect(longTrades).toBeGreaterThan(0);
      expect(shortTrades).toBe(0);
    });
  });

  describe('Full 100-trade simulation with logging', () => {
    test('complete session produces detailed decision log', () => {
      const SEED = 2024;
      const bars = generateBars(2000, 777);

      const strategy = new ControlRandomStrategy({
        seed: SEED,
        entryProbability: 0.15,
        exitProbability: 0.25,
        longBias: 0.6 // Slight long bias
      });

      let position = 0;
      let tradeCount = 0;
      const trades = [];

      for (let i = 0; i < bars.length && tradeCount < 100; i++) {
        const signal = strategy.generateSignal({
          symbol: 'CTRL-TEST',
          bar: bars[i],
          position: { quantity: position }
        });

        if (signal.targetPosition !== position) {
          trades.push({
            index: i,
            from: position,
            to: signal.targetPosition,
            meta: signal.meta
          });
          position = signal.targetPosition;
          tradeCount++;
        }
      }

      // Verify we got 100 trades
      expect(trades.length).toBe(100);

      // Verify decision log is complete
      const decisionLog = strategy.getDecisionLog();
      expect(decisionLog.length).toBeGreaterThan(0);

      // Verify state is serializable
      const state = strategy.getState();
      expect(state.id).toBe('control-random');
      expect(state.seed).toBe(SEED);
      expect(state.rngState).toBeDefined();
      expect(state.parameters).toBeDefined();

      // Verify we can restore and continue
      const restored = ControlRandomStrategy.fromState(state);
      expect(restored.getState().seed).toBe(SEED);
      expect(restored.rng.getCallCount()).toBe(state.rngState.callCount);
    });
  });
});
