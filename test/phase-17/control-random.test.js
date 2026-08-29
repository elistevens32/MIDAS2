'use strict';

const {
  SeededRandom,
  ControlRandomStrategy,
  mulberry32,
  combineSeed
} = require('../../src/control/control-random');

describe('Phase 17.2: Control-Random Strategy', () => {

  describe('mulberry32 PRNG', () => {
    test('same seed = same sequence', () => {
      const gen1 = mulberry32(12345);
      const gen2 = mulberry32(12345);

      for (let i = 0; i < 100; i++) {
        expect(gen1()).toBe(gen2());
      }
    });

    test('different seeds = different sequences', () => {
      const gen1 = mulberry32(12345);
      const gen2 = mulberry32(54321);

      // Very unlikely all 10 match by chance
      let matches = 0;
      for (let i = 0; i < 10; i++) {
        if (gen1() === gen2()) matches++;
      }
      expect(matches).toBeLessThan(10);
    });

    test('returns values in [0, 1)', () => {
      const gen = mulberry32(42);

      for (let i = 0; i < 1000; i++) {
        const val = gen();
        expect(val).toBeGreaterThanOrEqual(0);
        expect(val).toBeLessThan(1);
      }
    });

    test('distribution is reasonably uniform', () => {
      const gen = mulberry32(98765);
      const buckets = [0, 0, 0, 0, 0];
      const n = 10000;

      for (let i = 0; i < n; i++) {
        const val = gen();
        const bucket = Math.floor(val * 5);
        buckets[bucket]++;
      }

      // Each bucket should have ~20% (2000), allow 15-25%
      for (const count of buckets) {
        expect(count).toBeGreaterThan(n * 0.15);
        expect(count).toBeLessThan(n * 0.25);
      }
    });
  });

  describe('SeededRandom', () => {
    test('accepts numeric seed', () => {
      const rng = new SeededRandom(12345);
      expect(rng.getSeed()).toBe(12345);
    });

    test('accepts string seed', () => {
      const rng = new SeededRandom('my-seed-string');
      expect(typeof rng.getSeed()).toBe('number');
    });

    test('same seed = same sequence', () => {
      const rng1 = new SeededRandom(42);
      const rng2 = new SeededRandom(42);

      for (let i = 0; i < 100; i++) {
        expect(rng1.next()).toBe(rng2.next());
      }
    });

    test('string seeds produce same sequence', () => {
      const rng1 = new SeededRandom('test-seed');
      const rng2 = new SeededRandom('test-seed');

      for (let i = 0; i < 50; i++) {
        expect(rng1.next()).toBe(rng2.next());
      }
    });

    test('tracks call count', () => {
      const rng = new SeededRandom(123);

      expect(rng.getCallCount()).toBe(0);
      rng.next();
      expect(rng.getCallCount()).toBe(1);
      rng.next();
      rng.next();
      expect(rng.getCallCount()).toBe(3);
    });

    test('nextInt returns integers in range', () => {
      const rng = new SeededRandom(456);

      for (let i = 0; i < 100; i++) {
        const val = rng.nextInt(5, 10);
        expect(Number.isInteger(val)).toBe(true);
        expect(val).toBeGreaterThanOrEqual(5);
        expect(val).toBeLessThanOrEqual(10);
      }
    });

    test('nextBool respects probability', () => {
      const rng = new SeededRandom(789);
      let trueCount = 0;
      const n = 10000;

      for (let i = 0; i < n; i++) {
        if (rng.nextBool(0.3)) trueCount++;
      }

      // Should be around 30%, allow 25-35%
      const ratio = trueCount / n;
      expect(ratio).toBeGreaterThan(0.25);
      expect(ratio).toBeLessThan(0.35);
    });

    test('nextBool(0) always false', () => {
      const rng = new SeededRandom(111);
      for (let i = 0; i < 100; i++) {
        expect(rng.nextBool(0)).toBe(false);
      }
    });

    test('nextBool(1) always true', () => {
      const rng = new SeededRandom(222);
      for (let i = 0; i < 100; i++) {
        expect(rng.nextBool(1)).toBe(true);
      }
    });

    test('choice returns element from array', () => {
      const rng = new SeededRandom(333);
      const arr = ['a', 'b', 'c'];

      for (let i = 0; i < 50; i++) {
        const choice = rng.choice(arr);
        expect(arr).toContain(choice);
      }
    });

    test('choice returns undefined for empty array', () => {
      const rng = new SeededRandom(444);
      expect(rng.choice([])).toBeUndefined();
    });

    test('shuffle is deterministic', () => {
      const rng1 = new SeededRandom(555);
      const rng2 = new SeededRandom(555);

      const arr1 = [1, 2, 3, 4, 5];
      const arr2 = [1, 2, 3, 4, 5];

      rng1.shuffle(arr1);
      rng2.shuffle(arr2);

      expect(arr1).toEqual(arr2);
    });

    test('shuffle changes order', () => {
      const rng = new SeededRandom(666);
      const original = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
      const arr = [...original];

      rng.shuffle(arr);

      // Very unlikely to be identical after shuffle
      expect(arr).not.toEqual(original);
      // But should contain same elements
      expect(arr.sort((a, b) => a - b)).toEqual(original);
    });

    test('sample returns correct count', () => {
      const rng = new SeededRandom(777);
      const arr = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

      const sample = rng.sample(arr, 3);
      expect(sample).toHaveLength(3);

      // All elements from original array
      for (const el of sample) {
        expect(arr).toContain(el);
      }
    });

    test('sample without replacement has unique elements', () => {
      const rng = new SeededRandom(888);
      const arr = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

      const sample = rng.sample(arr, 5);
      const unique = new Set(sample);

      expect(unique.size).toBe(5);
    });

    test('nextGaussian produces normal-ish distribution', () => {
      const rng = new SeededRandom(999);
      const values = [];

      for (let i = 0; i < 1000; i++) {
        values.push(rng.nextGaussian(0, 1));
      }

      // Mean should be close to 0
      const mean = values.reduce((a, b) => a + b, 0) / values.length;
      expect(Math.abs(mean)).toBeLessThan(0.1);

      // StdDev should be close to 1
      const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length;
      const stdDev = Math.sqrt(variance);
      expect(stdDev).toBeGreaterThan(0.8);
      expect(stdDev).toBeLessThan(1.2);
    });

    test('getState captures position', () => {
      const rng = new SeededRandom(1234);

      // Advance some
      for (let i = 0; i < 10; i++) rng.next();

      const state = rng.getState();

      expect(state.seed).toBe(1234);
      expect(state.callCount).toBe(10);
    });

    test('fromState restores exact position', () => {
      const rng1 = new SeededRandom(5678);

      // Advance and capture values
      for (let i = 0; i < 50; i++) rng1.next();
      const state = rng1.getState();

      // Get next 10 values from original
      const expected = [];
      for (let i = 0; i < 10; i++) {
        expected.push(rng1.next());
      }

      // Restore and verify same values
      const rng2 = SeededRandom.fromState(state);
      for (let i = 0; i < 10; i++) {
        expect(rng2.next()).toBe(expected[i]);
      }
    });

    test('rejects invalid seed', () => {
      expect(() => new SeededRandom(undefined)).toThrow();
      expect(() => new SeededRandom(NaN)).toThrow();
    });
  });

  describe('ControlRandomStrategy', () => {
    test('requires seed', () => {
      expect(() => new ControlRandomStrategy({})).toThrow('requires a seed');
      expect(() => new ControlRandomStrategy()).toThrow();
    });

    test('same seed = same decisions', () => {
      const strategy1 = new ControlRandomStrategy({ seed: 42 });
      const strategy2 = new ControlRandomStrategy({ seed: 42 });

      const context = { symbol: 'AAPL', bar: { timestamp: 1000 } };

      for (let i = 0; i < 20; i++) {
        const signal1 = strategy1.generateSignal(context);
        const signal2 = strategy2.generateSignal(context);
        expect(signal1.targetPosition).toBe(signal2.targetPosition);
      }
    });

    test('generates entry signals', () => {
      // High entry probability to ensure entries
      const strategy = new ControlRandomStrategy({
        seed: 12345,
        entryProbability: 1.0 // Always enter
      });

      const context = { symbol: 'AAPL', bar: { timestamp: 1000 } };
      const signal = strategy.generateSignal(context);

      expect(signal.targetPosition).not.toBe(0);
      expect(signal.meta.action).toBe('entry');
    });

    test('generates exit signals', () => {
      const strategy = new ControlRandomStrategy({
        seed: 54321,
        exitProbability: 1.0 // Always exit
      });

      const context = {
        symbol: 'AAPL',
        bar: { timestamp: 1000 },
        position: { quantity: 100 } // In position
      };

      const signal = strategy.generateSignal(context);

      expect(signal.targetPosition).toBe(0);
      expect(signal.meta.action).toBe('exit');
    });

    test('respects longBias', () => {
      // All entries should be long
      const longStrategy = new ControlRandomStrategy({
        seed: 11111,
        entryProbability: 1.0,
        longBias: 1.0
      });

      // All entries should be short
      const shortStrategy = new ControlRandomStrategy({
        seed: 22222,
        entryProbability: 1.0,
        longBias: 0.0
      });

      const context = { symbol: 'AAPL', bar: { timestamp: 1000 } };

      for (let i = 0; i < 10; i++) {
        const longSignal = longStrategy.generateSignal({ ...context });
        const shortSignal = shortStrategy.generateSignal({ ...context });

        expect(longSignal.targetPosition).toBeGreaterThan(0);
        expect(shortSignal.targetPosition).toBeLessThan(0);
      }
    });

    test('uses fixed position sizing', () => {
      const strategy = new ControlRandomStrategy({
        seed: 33333,
        entryProbability: 1.0,
        positionSizing: { fixed: 50 }
      });

      const context = { symbol: 'AAPL', bar: { timestamp: 1000 } };
      const signal = strategy.generateSignal(context);

      expect(Math.abs(signal.targetPosition)).toBe(50);
    });

    test('uses random position sizing when enabled', () => {
      const strategy = new ControlRandomStrategy({
        seed: 44444,
        entryProbability: 1.0,
        positionSizing: {
          useRandom: true,
          minSize: 10,
          maxSize: 100
        }
      });

      const sizes = new Set();
      const context = { symbol: 'AAPL', bar: { timestamp: 1000 } };

      for (let i = 0; i < 50; i++) {
        const signal = strategy.generateSignal(context);
        const size = Math.abs(signal.targetPosition);
        expect(size).toBeGreaterThanOrEqual(10);
        expect(size).toBeLessThanOrEqual(100);
        sizes.add(size);
      }

      // Should have some variation
      expect(sizes.size).toBeGreaterThan(5);
    });

    test('tracks decision log', () => {
      const strategy = new ControlRandomStrategy({
        seed: 55555,
        entryProbability: 0.5
      });

      const context = { symbol: 'AAPL', bar: { timestamp: 1000 } };

      strategy.generateSignal(context);
      strategy.generateSignal(context);
      strategy.generateSignal(context);

      const log = strategy.getDecisionLog();
      expect(log).toHaveLength(3);
      expect(log[0].symbol).toBe('AAPL');
    });

    test('getState captures full state', () => {
      const strategy = new ControlRandomStrategy({
        seed: 66666,
        entryProbability: 0.3,
        exitProbability: 0.4,
        longBias: 0.6
      });

      // Make some decisions
      const context = { symbol: 'SPY', bar: { timestamp: 1000 } };
      strategy.generateSignal(context);
      strategy.generateSignal(context);

      const state = strategy.getState();

      expect(state.id).toBe('control-random');
      expect(state.seed).toBe(66666);
      expect(state.parameters.entryProbability).toBe(0.3);
      expect(state.parameters.exitProbability).toBe(0.4);
      expect(state.parameters.longBias).toBe(0.6);
      expect(state.decisionCount).toBe(2);
    });

    test('fromState restores strategy', () => {
      const original = new ControlRandomStrategy({
        seed: 77777,
        entryProbability: 0.2
      });

      const context = { symbol: 'QQQ', bar: { timestamp: 1000 } };

      // Make decisions
      for (let i = 0; i < 10; i++) {
        original.generateSignal(context);
      }

      // Capture state and next values
      const state = original.getState();
      const expected = [];
      for (let i = 0; i < 5; i++) {
        expected.push(original.generateSignal(context).targetPosition);
      }

      // Restore and verify
      const restored = ControlRandomStrategy.fromState(state);
      for (let i = 0; i < 5; i++) {
        const signal = restored.generateSignal(context);
        expect(signal.targetPosition).toBe(expected[i]);
      }
    });

    test('signal includes source and timestamp', () => {
      const strategy = new ControlRandomStrategy({ seed: 88888 });
      const context = { symbol: 'TSLA', bar: { timestamp: 12345678 } };

      const signal = strategy.generateSignal(context);

      expect(signal.source).toBe('control-random');
      expect(signal.symbol).toBe('TSLA');
      expect(signal.timestamp).toBe(12345678);
    });

    test('signal meta includes rng call count', () => {
      const strategy = new ControlRandomStrategy({ seed: 99999 });
      const context = { symbol: 'AMD', bar: { timestamp: 1000 } };

      strategy.generateSignal(context);
      const signal = strategy.generateSignal(context);

      expect(typeof signal.meta.rngCallCount).toBe('number');
      expect(signal.meta.rngCallCount).toBeGreaterThan(0);
    });
  });

  describe('combineSeed', () => {
    test('same inputs = same seed', () => {
      const seed1 = combineSeed('AAPL', '2024-01-15', 1);
      const seed2 = combineSeed('AAPL', '2024-01-15', 1);
      expect(seed1).toBe(seed2);
    });

    test('different inputs = different seeds', () => {
      const seed1 = combineSeed('AAPL', '2024-01-15');
      const seed2 = combineSeed('MSFT', '2024-01-15');
      const seed3 = combineSeed('AAPL', '2024-01-16');
      expect(seed1).not.toBe(seed2);
      expect(seed1).not.toBe(seed3);
    });

    test('returns positive integer', () => {
      const seed = combineSeed('test', 123, 'abc');
      expect(Number.isInteger(seed)).toBe(true);
      expect(seed).toBeGreaterThanOrEqual(0);
    });

    test('works with numbers', () => {
      const seed1 = combineSeed(12345);
      const seed2 = combineSeed(12345);
      expect(seed1).toBe(seed2);
    });

    test('order matters', () => {
      const seed1 = combineSeed('a', 'b', 'c');
      const seed2 = combineSeed('c', 'b', 'a');
      expect(seed1).not.toBe(seed2);
    });
  });

  describe('Reproducibility across runs', () => {
    test('full decision sequence is reproducible', () => {
      // Simulate a "run" with specific seed and parameters
      function runSimulation(seed) {
        const strategy = new ControlRandomStrategy({
          seed,
          entryProbability: 0.2,
          exitProbability: 0.3,
          longBias: 0.6
        });

        const decisions = [];
        let position = 0;

        for (let i = 0; i < 100; i++) {
          const context = {
            symbol: 'SPY',
            bar: { timestamp: i * 60000 },
            position: position !== 0 ? { quantity: position } : undefined
          };

          const signal = strategy.generateSignal(context);
          decisions.push(signal.targetPosition);
          position = signal.targetPosition;
        }

        return decisions;
      }

      // Run twice with same seed
      const run1 = runSimulation(12345678);
      const run2 = runSimulation(12345678);

      // Must be identical
      expect(run1).toEqual(run2);

      // Different seed should be different
      const run3 = runSimulation(87654321);
      expect(run1).not.toEqual(run3);
    });
  });
});
