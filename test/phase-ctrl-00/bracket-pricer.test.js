'use strict';

/**
 * Bracket Pricer Tests - Phase 0.5.3
 *
 * Tests stop/target computation with snapshot age tracking.
 */

const { describe, it, beforeEach } = require('node:test');
const assert = require('assert');
const {
  BracketPricer,
  computeBracketPrices,
  computeEntryPrice,
  roundToTick,
  DEFAULT_STOP_OFFSET_PERCENT,
  DEFAULT_TARGET_OFFSET_PERCENT
} = require('../../src/trading/bracket-pricer');

describe('BracketPricer', () => {

  describe('computeBracketPrices', () => {
    // Phase 0.5.2: hasPricingData required (bid + ask mandatory, last optional)
    const mockSnapshot = {
      bid: 450.50,
      ask: 450.55,
      last: 450.52,
      snapshotAgeMs: 150,
      capturedAt: Date.now(),
      hasPricingData: true,
      missingFields: []
    };

    it('computes stop/target for LONG position', () => {
      const result = computeBracketPrices({
        entryPrice: 450.00,
        direction: 'long',
        snapshot: mockSnapshot
      });

      assert.strictEqual(result.valid, true);
      assert.strictEqual(result.entryPrice, 450.00);
      assert.strictEqual(result.direction, 'long');

      // Stop: 2% below entry = 450 * 0.98 = 441
      assert.strictEqual(result.stopPrice, 441.00);

      // Target: 4% above entry = 450 * 1.04 = 468
      assert.strictEqual(result.targetPrice, 468.00);
    });

    it('computes stop/target for SHORT position', () => {
      const result = computeBracketPrices({
        entryPrice: 450.00,
        direction: 'short',
        snapshot: mockSnapshot
      });

      assert.strictEqual(result.valid, true);

      // Stop: 2% above entry = 450 * 1.02 = 459
      assert.strictEqual(result.stopPrice, 459.00);

      // Target: 4% below entry = 450 * 0.96 = 432
      assert.strictEqual(result.targetPrice, 432.00);
    });

    it('records snapshot age', () => {
      const result = computeBracketPrices({
        entryPrice: 450.00,
        direction: 'long',
        snapshot: mockSnapshot
      });

      assert.strictEqual(result.snapshot.snapshotAgeMs, 150);
    });

    it('uses configurable offsets', () => {
      const result = computeBracketPrices({
        entryPrice: 100.00,
        direction: 'long',
        snapshot: mockSnapshot,
        stopOffsetPercent: 0.05,  // 5%
        targetOffsetPercent: 0.10 // 10%
      });

      assert.strictEqual(result.stopPrice, 95.00);  // 5% below
      assert.strictEqual(result.targetPrice, 110.00); // 10% above
    });

    it('rounds to tick size', () => {
      const result = computeBracketPrices({
        entryPrice: 100.33,
        direction: 'long',
        snapshot: mockSnapshot,
        tickSize: 0.05
      });

      // Prices should be rounded to nearest 0.05
      assert.strictEqual(result.stopPrice % 0.05 < 0.001, true);
      assert.strictEqual(result.targetPrice % 0.05 < 0.001, true);
    });

    it('fails with invalid entry price', () => {
      const result = computeBracketPrices({
        entryPrice: 0,
        direction: 'long',
        snapshot: mockSnapshot
      });

      assert.strictEqual(result.valid, false);
      assert.ok(result.error.includes('Invalid entry price'));
    });

    it('fails with invalid direction', () => {
      const result = computeBracketPrices({
        entryPrice: 450.00,
        direction: 'sideways',
        snapshot: mockSnapshot
      });

      assert.strictEqual(result.valid, false);
      assert.ok(result.error.includes('Invalid direction'));
    });

    it('fails without snapshot', () => {
      const result = computeBracketPrices({
        entryPrice: 450.00,
        direction: 'long',
        snapshot: null
      });

      assert.strictEqual(result.valid, false);
      assert.ok(result.error.includes('No price snapshot'));
    });
  });

  describe('computeEntryPrice', () => {
    it('uses ask for long entry', () => {
      // Phase 0.5.2: hasPricingData required
      const snapshot = { bid: 450.50, ask: 450.55, last: 450.52, hasPricingData: true, missingFields: [] };
      const result = computeEntryPrice(snapshot, 'long');

      assert.strictEqual(result.valid, true);
      assert.strictEqual(result.price, 450.55); // ask
      assert.strictEqual(result.source, 'ask');
    });

    it('uses bid for short entry', () => {
      // Phase 0.5.2: hasPricingData required
      const snapshot = { bid: 450.50, ask: 450.55, last: 450.52, hasPricingData: true, missingFields: [] };
      const result = computeEntryPrice(snapshot, 'short');

      assert.strictEqual(result.valid, true);
      assert.strictEqual(result.price, 450.50); // bid
      assert.strictEqual(result.source, 'bid');
    });

    // Phase 0.5.2: Fallback paths REMOVED — bid and ask are MANDATORY
    // The previous tests "falls back to last for long if ask missing" and
    // "falls back to last for short if bid missing" are no longer valid.
    // computeEntryPrice now THROWS if hasPricingData is false.

    it('THROWS if ask missing (no fallback to last)', () => {
      // Phase 0.5.2: bid AND ask mandatory, last optional
      const snapshot = { bid: 450.50, ask: null, last: 450.52, hasPricingData: false, missingFields: ['ask'] };

      assert.throws(
        () => computeEntryPrice(snapshot, 'long'),
        /Invariant violated/
      );
    });

    it('THROWS if bid missing (no fallback to last)', () => {
      // Phase 0.5.2: bid AND ask mandatory, last optional
      const snapshot = { bid: null, ask: 450.55, last: 450.52, hasPricingData: false, missingFields: ['bid'] };

      assert.throws(
        () => computeEntryPrice(snapshot, 'short'),
        /Invariant violated/
      );
    });

    it('THROWS if no valid prices (invariant violation)', () => {
      // Phase 0.5.2: Caller must verify hasPricingData; if they don't, we throw
      const snapshot = { bid: null, ask: null, last: null, hasPricingData: false, missingFields: ['bid', 'ask'] };

      assert.throws(
        () => computeEntryPrice(snapshot, 'long'),
        /Invariant violated/
      );
    });
  });

  describe('roundToTick', () => {
    it('rounds to 0.01', () => {
      assert.strictEqual(roundToTick(100.123, 0.01), 100.12);
      assert.strictEqual(roundToTick(100.125, 0.01), 100.13); // rounds up
      assert.strictEqual(roundToTick(100.124, 0.01), 100.12);
    });

    it('rounds to 0.05', () => {
      // Use approximate comparison due to floating point
      assert.ok(Math.abs(roundToTick(100.12, 0.05) - 100.10) < 0.001);
      assert.ok(Math.abs(roundToTick(100.13, 0.05) - 100.15) < 0.001);
      assert.ok(Math.abs(roundToTick(100.17, 0.05) - 100.15) < 0.001);
    });

    it('rounds to 1.00', () => {
      assert.strictEqual(roundToTick(100.4, 1.0), 100);
      assert.strictEqual(roundToTick(100.6, 1.0), 101);
    });
  });

  describe('BracketPricer class', () => {
    let pricer;

    beforeEach(() => {
      pricer = new BracketPricer();
    });

    it('uses configured defaults', () => {
      pricer = new BracketPricer({
        stopOffsetPercent: 0.05,
        targetOffsetPercent: 0.10
      });

      const status = pricer.getStatus();
      assert.strictEqual(status.stopOffsetPercent, 0.05);
      assert.strictEqual(status.targetOffsetPercent, 0.10);
    });

    it('tracks computation history', () => {
      // Phase 0.5.2: hasPricingData required
      const snapshot = { bid: 100, ask: 100.05, last: 100.02, snapshotAgeMs: 100, hasPricingData: true, missingFields: [] };

      pricer.compute({
        entryPrice: 100,
        direction: 'long',
        snapshot,
        symbol: 'SPY',
        cycleNumber: 1
      });

      pricer.compute({
        entryPrice: 100,
        direction: 'short',
        snapshot,
        symbol: 'SPY',
        cycleNumber: 2
      });

      const recent = pricer.getRecentComputations(10);
      assert.strictEqual(recent.length, 2);
    });

    it('computes snapshot age statistics', () => {
      // Phase 0.5.2: hasPricingData required
      const snapshot1 = { bid: 100, ask: 100.05, last: 100.02, snapshotAgeMs: 100, hasPricingData: true, missingFields: [] };
      const snapshot2 = { bid: 100, ask: 100.05, last: 100.02, snapshotAgeMs: 200, hasPricingData: true, missingFields: [] };
      const snapshot3 = { bid: 100, ask: 100.05, last: 100.02, snapshotAgeMs: 150, hasPricingData: true, missingFields: [] };

      pricer.compute({ entryPrice: 100, direction: 'long', snapshot: snapshot1 });
      pricer.compute({ entryPrice: 100, direction: 'long', snapshot: snapshot2 });
      pricer.compute({ entryPrice: 100, direction: 'long', snapshot: snapshot3 });

      const stats = pricer.getSnapshotAgeStats();
      assert.strictEqual(stats.count, 3);
      assert.strictEqual(stats.minAgeMs, 100);
      assert.strictEqual(stats.maxAgeMs, 200);
      assert.strictEqual(stats.avgAgeMs, 150);
    });
  });

  describe('Default Offsets Match Plan', () => {
    it('default stop is 2%', () => {
      assert.strictEqual(DEFAULT_STOP_OFFSET_PERCENT, 0.02);
    });

    it('default target is 4%', () => {
      assert.strictEqual(DEFAULT_TARGET_OFFSET_PERCENT, 0.04);
    });
  });
});
