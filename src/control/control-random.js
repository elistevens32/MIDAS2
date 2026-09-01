'use strict';

/**
 * Control-Random Strategy - Phase 17.2
 *
 * A seeded PRNG-based strategy for reproducible random decisions.
 * Used for control experiments and A/B testing.
 *
 * CRITICAL:
 * - Same seed = IDENTICAL sequence of decisions
 * - PRNG state advances deterministically
 * - No external randomness (no Math.random, no Date.now for randomness)
 */

const clock = require('../core/clock');

/**
 * Mulberry32 - Simple, fast 32-bit PRNG.
 *
 * Properties:
 * - Period: 2^32
 * - Fast: ~30 ops per number
 * - Deterministic: same seed = same sequence
 *
 * @param {number} seed - 32-bit integer seed
 * @returns {Function} Generator function returning [0,1)
 */
function mulberry32(seed) {
  // Ensure seed is a 32-bit integer
  let state = seed >>> 0;

  return function() {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Seeded Random Generator.
 *
 * Provides deterministic random number generation with various
 * utility methods for common use cases.
 */
class SeededRandom {
  /**
   * Create a seeded random generator.
   *
   * @param {number|string} seed - Seed value (number or string)
   */
  constructor(seed) {
    // Convert string seed to number using simple hash
    if (typeof seed === 'string') {
      seed = this._hashString(seed);
    }

    // Validate seed
    if (typeof seed !== 'number' || Number.isNaN(seed)) {
      throw new Error('Seed must be a number or string');
    }

    this._initialSeed = seed;
    this._callCount = 0;
    this._generator = mulberry32(seed);
  }

  /**
   * Hash a string to a 32-bit integer.
   *
   * @param {string} str - String to hash
   * @returns {number} 32-bit hash
   */
  _hashString(str) {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      const char = str.charCodeAt(i);
      hash = ((hash << 5) - hash) + char;
      hash = hash & hash; // Convert to 32bit integer
    }
    return hash >>> 0; // Ensure unsigned
  }

  /**
   * Get next random number in [0, 1).
   *
   * @returns {number} Random number [0, 1)
   */
  next() {
    this._callCount++;
    return this._generator();
  }

  /**
   * Get random integer in [min, max] (inclusive).
   *
   * @param {number} min - Minimum value (inclusive)
   * @param {number} max - Maximum value (inclusive)
   * @returns {number} Random integer
   */
  nextInt(min, max) {
    min = Math.ceil(min);
    max = Math.floor(max);
    return Math.floor(this.next() * (max - min + 1)) + min;
  }

  /**
   * Get random boolean with given probability of true.
   *
   * @param {number} probability - Probability of true [0, 1]
   * @returns {boolean} Random boolean
   */
  nextBool(probability = 0.5) {
    return this.next() < probability;
  }

  /**
   * Choose random element from array.
   *
   * @param {Array} array - Array to choose from
   * @returns {*} Random element
   */
  choice(array) {
    if (!Array.isArray(array) || array.length === 0) {
      return undefined;
    }
    return array[this.nextInt(0, array.length - 1)];
  }

  /**
   * Shuffle array in place using Fisher-Yates.
   *
   * @param {Array} array - Array to shuffle
   * @returns {Array} Same array, shuffled
   */
  shuffle(array) {
    for (let i = array.length - 1; i > 0; i--) {
      const j = this.nextInt(0, i);
      [array[i], array[j]] = [array[j], array[i]];
    }
    return array;
  }

  /**
   * Get random sample from array without replacement.
   *
   * @param {Array} array - Array to sample from
   * @param {number} count - Number of elements to sample
   * @returns {Array} Sample array
   */
  sample(array, count) {
    if (count >= array.length) {
      return this.shuffle([...array]);
    }

    const copy = [...array];
    const result = [];

    for (let i = 0; i < count; i++) {
      const idx = this.nextInt(0, copy.length - 1);
      result.push(copy[idx]);
      copy.splice(idx, 1);
    }

    return result;
  }

  /**
   * Get random number from normal distribution.
   * Uses Box-Muller transform.
   *
   * @param {number} mean - Mean of distribution
   * @param {number} stdDev - Standard deviation
   * @returns {number} Random number from normal distribution
   */
  nextGaussian(mean = 0, stdDev = 1) {
    const u1 = this.next();
    const u2 = this.next();

    const z0 = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
    return z0 * stdDev + mean;
  }

  /**
   * Get current call count (how many random numbers generated).
   *
   * @returns {number} Call count
   */
  getCallCount() {
    return this._callCount;
  }

  /**
   * Get initial seed.
   *
   * @returns {number} Initial seed
   */
  getSeed() {
    return this._initialSeed;
  }

  /**
   * Get state snapshot for serialization.
   *
   * @returns {Object} State snapshot
   */
  getState() {
    return {
      seed: this._initialSeed,
      callCount: this._callCount
    };
  }

  /**
   * Restore from state snapshot.
   * Re-creates generator and advances to same position.
   *
   * @param {Object} state - State snapshot
   * @returns {SeededRandom} Restored generator
   */
  static fromState(state) {
    const rng = new SeededRandom(state.seed);
    // Advance to same position
    for (let i = 0; i < state.callCount; i++) {
      rng.next();
    }
    return rng;
  }
}

/**
 * Control-Random Strategy.
 *
 * Makes random trading decisions in a reproducible way.
 * Useful for:
 * - Control experiments (comparing against real strategies)
 * - A/B testing
 * - Stress testing with random inputs
 * - Benchmarking
 */
class ControlRandomStrategy {
  /**
   * Create a control-random strategy.
   *
   * @param {Object} options - Strategy options
   * @param {number|string} options.seed - PRNG seed
   * @param {number} [options.entryProbability=0.1] - Probability of entry per bar
   * @param {number} [options.exitProbability=0.2] - Probability of exit when in position
   * @param {number} [options.longBias=0.5] - Bias toward long (1.0 = always long)
   * @param {Object} [options.positionSizing] - Position sizing config
   */
  constructor(options) {
    if (!options || (options.seed === undefined && options.seed !== 0)) {
      throw new Error('ControlRandomStrategy requires a seed');
    }

    this.id = 'control-random';
    this.version = '1.0.0';

    // Initialize PRNG
    this.rng = new SeededRandom(options.seed);
    this._initialSeed = options.seed;

    // Strategy parameters
    this.entryProbability = options.entryProbability ?? 0.1;
    this.exitProbability = options.exitProbability ?? 0.2;
    this.longBias = options.longBias ?? 0.5;

    // Position sizing
    this.positionSizing = {
      fixed: options.positionSizing?.fixed ?? 100, // Fixed quantity
      useRandom: options.positionSizing?.useRandom ?? false,
      minSize: options.positionSizing?.minSize ?? 1,
      maxSize: options.positionSizing?.maxSize ?? 100
    };

    // Tracking
    this._decisions = [];
  }

  /**
   * Generate signal for given context.
   *
   * @param {Object} context - Bar context
   * @param {string} context.symbol - Symbol
   * @param {Object} context.bar - Current bar data
   * @param {Object} [context.position] - Current position
   * @returns {Object} Signal with targetPosition
   */
  generateSignal(context) {
    const currentQty = context.position?.quantity || 0;
    const isInPosition = currentQty !== 0;

    const decision = {
      timestamp: context.bar?.timestamp || clock.now(),
      symbol: context.symbol,
      currentPosition: currentQty,
      rngState: this.rng.getState()
    };

    let targetPosition;

    if (isInPosition) {
      // Consider exit
      const shouldExit = this.rng.nextBool(this.exitProbability);

      if (shouldExit) {
        targetPosition = 0;
        decision.action = 'exit';
        decision.reason = `Random exit (p=${this.exitProbability})`;
      } else {
        targetPosition = currentQty; // Hold
        decision.action = 'hold';
        decision.reason = 'Random hold';
      }
    } else {
      // Consider entry
      const shouldEnter = this.rng.nextBool(this.entryProbability);

      if (shouldEnter) {
        // Determine direction
        const goLong = this.rng.nextBool(this.longBias);

        // Determine size
        let size;
        if (this.positionSizing.useRandom) {
          size = this.rng.nextInt(
            this.positionSizing.minSize,
            this.positionSizing.maxSize
          );
        } else {
          size = this.positionSizing.fixed;
        }

        targetPosition = goLong ? size : -size;
        decision.action = 'entry';
        decision.direction = goLong ? 'long' : 'short';
        decision.size = size;
        decision.reason = `Random entry (p=${this.entryProbability}, bias=${this.longBias})`;
      } else {
        targetPosition = 0; // Stay flat
        decision.action = 'flat';
        decision.reason = 'Random stay flat';
      }
    }

    decision.targetPosition = targetPosition;
    this._decisions.push(decision);

    return {
      source: this.id,
      symbol: context.symbol,
      targetPosition,
      timestamp: decision.timestamp,
      meta: {
        action: decision.action,
        reason: decision.reason,
        rngCallCount: this.rng.getCallCount()
      }
    };
  }

  /**
   * Get all decisions made by this strategy.
   *
   * @returns {Array} Decision log
   */
  getDecisionLog() {
    return [...this._decisions];
  }

  /**
   * Get strategy state for serialization.
   *
   * @returns {Object} State
   */
  getState() {
    return {
      id: this.id,
      version: this.version,
      seed: this._initialSeed,
      rngState: this.rng.getState(),
      parameters: {
        entryProbability: this.entryProbability,
        exitProbability: this.exitProbability,
        longBias: this.longBias,
        positionSizing: this.positionSizing
      },
      decisionCount: this._decisions.length
    };
  }

  /**
   * Restore strategy from state.
   *
   * @param {Object} state - Saved state
   * @returns {ControlRandomStrategy} Restored strategy
   */
  static fromState(state) {
    const strategy = new ControlRandomStrategy({
      seed: state.seed,
      entryProbability: state.parameters.entryProbability,
      exitProbability: state.parameters.exitProbability,
      longBias: state.parameters.longBias,
      positionSizing: state.parameters.positionSizing
    });

    // Restore RNG state
    strategy.rng = SeededRandom.fromState(state.rngState);

    return strategy;
  }
}

/**
 * Create a deterministic seed from multiple inputs.
 * Useful for creating unique but reproducible seeds per symbol/date/etc.
 *
 * @param {...(string|number)} inputs - Values to combine into seed
 * @returns {number} Combined seed
 */
function combineSeed(...inputs) {
  let hash = 0;

  for (const input of inputs) {
    const str = String(input);
    for (let i = 0; i < str.length; i++) {
      const char = str.charCodeAt(i);
      hash = ((hash << 5) - hash) + char;
      hash = hash & hash;
    }
  }

  return hash >>> 0;
}

module.exports = {
  SeededRandom,
  ControlRandomStrategy,
  mulberry32,
  combineSeed
};
