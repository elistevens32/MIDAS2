'use strict';

/**
 * Farm Health Tests - Phase 4.5
 *
 * Tests per-farm status tracking.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('assert');
const { FarmHealthTracker, FarmStatus, FarmType } = require('../../src/broker/farm-health');

describe('FarmHealthTracker', () => {
  let tracker;

  beforeEach(() => {
    tracker = new FarmHealthTracker({ accountId: 'test-account' });
  });

  afterEach(() => {
    tracker.reset();
  });

  describe('Farm Updates', () => {
    it('updates farm status from IBKR message', () => {
      const result = tracker.updateFromMessage(2104, 'Market data farm connection is OK:usfarm');

      assert.ok(result);
      assert.strictEqual(result.farmName, 'usfarm');
      assert.strictEqual(result.newStatus, FarmStatus.OK);
      assert.strictEqual(result.isChange, true);
    });

    it('returns null for non-farm messages', () => {
      const result = tracker.updateFromMessage(326, 'Client ID already in use');
      assert.strictEqual(result, null);
    });

    it('tracks status changes', () => {
      // First update
      tracker.updateFarm('usfarm', 'ok');
      let farm = tracker.getFarm('usfarm');
      assert.strictEqual(farm.status, FarmStatus.OK);

      // Status change
      const result = tracker.updateFarm('usfarm', 'broken');
      assert.strictEqual(result.isChange, true);
      assert.strictEqual(result.previousStatus, FarmStatus.OK);
      assert.strictEqual(result.newStatus, FarmStatus.BROKEN);
    });

    it('emits statusChange events', () => {
      let eventFired = false;

      tracker.on('statusChange', (event) => {
        eventFired = true;
        assert.strictEqual(event.farmName, 'ushmds');
        assert.strictEqual(event.newStatus, FarmStatus.BROKEN);
      });

      tracker.updateFarm('ushmds', 'broken');
      assert.strictEqual(eventFired, true);
    });

    it('identifies farm types', () => {
      tracker.updateFarm('usfarm.nj', 'ok');
      tracker.updateFarm('ushmds', 'ok');
      tracker.updateFarm('secdefil', 'ok');

      assert.strictEqual(tracker.getFarm('usfarm.nj').type, FarmType.MARKET_DATA);
      assert.strictEqual(tracker.getFarm('ushmds').type, FarmType.HISTORICAL);
      assert.strictEqual(tracker.getFarm('secdefil').type, FarmType.SECURITY_DEF);
    });
  });

  describe('Per-Farm Tracking', () => {
    it('tracks farms independently', () => {
      // This tests the exit criterion:
      // "Unknown codes alert; farms tracked separately"

      tracker.updateFarm('usfarm', 'ok');
      tracker.updateFarm('ushmds', 'broken');
      tracker.updateFarm('secdefil', 'ok');

      const farms = tracker.getAllFarms();
      assert.strictEqual(farms.length, 3);

      const usfarm = tracker.getFarm('usfarm');
      const ushmds = tracker.getFarm('ushmds');

      assert.strictEqual(usfarm.status, FarmStatus.OK);
      assert.strictEqual(ushmds.status, FarmStatus.BROKEN);
    });

    it('filters farms by status', () => {
      tracker.updateFarm('farm1', 'ok');
      tracker.updateFarm('farm2', 'broken');
      tracker.updateFarm('farm3', 'ok');

      const okFarms = tracker.getFarmsByStatus(FarmStatus.OK);
      const brokenFarms = tracker.getFarmsByStatus(FarmStatus.BROKEN);

      assert.strictEqual(okFarms.length, 2);
      assert.strictEqual(brokenFarms.length, 1);
    });

    it('filters farms by type', () => {
      tracker.updateFarm('usfarm.nj', 'ok');
      tracker.updateFarm('usfarm.us', 'ok');
      tracker.updateFarm('ushmds', 'ok');

      const marketDataFarms = tracker.getFarmsByType(FarmType.MARKET_DATA);
      const historicalFarms = tracker.getFarmsByType(FarmType.HISTORICAL);

      assert.strictEqual(marketDataFarms.length, 2);
      assert.strictEqual(historicalFarms.length, 1);
    });
  });

  describe('Health Summary', () => {
    it('reports healthy when all farms OK', () => {
      tracker.updateFarm('usfarm', 'ok');
      tracker.updateFarm('ushmds', 'ok');

      assert.strictEqual(tracker.isHealthy(), true);
      assert.strictEqual(tracker.hasBrokenFarm(), false);
    });

    it('reports unhealthy when any farm broken', () => {
      tracker.updateFarm('usfarm', 'ok');
      tracker.updateFarm('ushmds', 'broken');

      assert.strictEqual(tracker.isHealthy(), false);
      assert.strictEqual(tracker.hasBrokenFarm(), true);
    });

    it('checks farm type health', () => {
      tracker.updateFarm('usfarm', 'ok');
      tracker.updateFarm('ushmds', 'broken');

      assert.strictEqual(tracker.isFarmTypeHealthy(FarmType.MARKET_DATA), true);
      assert.strictEqual(tracker.isFarmTypeHealthy(FarmType.HISTORICAL), false);
    });

    it('provides aggregated summary', () => {
      tracker.updateFarm('usfarm', 'ok');
      tracker.updateFarm('ushmds', 'broken');
      tracker.updateFarm('secdefil', 'ok');

      const summary = tracker.getHealthSummary();

      assert.strictEqual(summary.totalFarms, 3);
      assert.strictEqual(summary.healthy, false);
      assert.strictEqual(summary.hasBrokenFarm, true);
      assert.strictEqual(summary.byStatus[FarmStatus.OK], 2);
      assert.strictEqual(summary.byStatus[FarmStatus.BROKEN], 1);
    });
  });

  describe('History', () => {
    it('tracks status change history', () => {
      tracker.updateFarm('usfarm', 'ok');
      tracker.updateFarm('usfarm', 'broken');
      tracker.updateFarm('usfarm', 'ok');

      const history = tracker.getHistory();
      assert.strictEqual(history.length, 3);
      assert.strictEqual(history[0].newStatus, FarmStatus.OK);
      assert.strictEqual(history[1].newStatus, FarmStatus.BROKEN);
      assert.strictEqual(history[2].newStatus, FarmStatus.OK);
    });
  });

  describe('Status', () => {
    it('provides status for health endpoint', () => {
      tracker.updateFarm('usfarm', 'ok');

      const status = tracker.getStatus();
      assert.strictEqual(status.accountId, 'test-account');
      assert.ok(status.summary);
      assert.ok(status.farms);
      assert.ok(status.metrics);
    });
  });
});
