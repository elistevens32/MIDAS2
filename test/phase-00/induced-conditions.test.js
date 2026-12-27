'use strict';

/**
 * Phase 0.8 - Induced Conditions Test
 *
 * Verifies that the UI reflects IBKR connection state changes.
 * Tests the health aggregator and stateStore integration.
 */

const { strict: assert } = require('assert');
const { stateStore, NAMESPACES } = require('../../src/core/state-store');
const healthCollector = require('../../src/ui/health-collector');
const healthAggregator = require('../../src/ui/health-aggregator');

describe('Phase 0.8: Induced Conditions', function() {
  beforeEach(function() {
    // Reset stateStore state
    stateStore.clear(NAMESPACES.IBKR);
  });

  describe('IBKR connection state changes', function() {
    it('should show disconnected state by default', function() {
      // Collect defaults
      healthCollector.collect();

      const health = healthAggregator.getIbkrHealth();

      assert.strictEqual(health.connected, false);
      assert.strictEqual(health.account, 'Not Connected');
      assert.strictEqual(health.status, 'red');
    });

    it('should reflect connected state after updateIbkrState', function() {
      healthCollector.updateIbkrState({
        connected: true,
        latencyMs: 15,
        account: 'DUR000001',
        marketDataType: 'LIVE',
        farms: ['usfarm'],
        clockDrift: 0,
        reconnecting: false,
        disconnectsToday: 0
      });

      const health = healthAggregator.getIbkrHealth();

      assert.strictEqual(health.connected, true);
      assert.strictEqual(health.account, 'DUR000001');
      assert.strictEqual(health.status, 'green');
      assert.strictEqual(health.latencyMs, 15);
    });

    it('should reflect disconnected state after updateIbkrState', function() {
      // First connect
      healthCollector.updateIbkrState({
        connected: true,
        latencyMs: 15,
        account: 'DUR000001',
        marketDataType: 'LIVE',
        farms: ['usfarm'],
        clockDrift: 0,
        reconnecting: false,
        disconnectsToday: 0
      });

      // Verify connected
      let health = healthAggregator.getIbkrHealth();
      assert.strictEqual(health.connected, true);

      // Disconnect
      healthCollector.updateIbkrState({
        connected: false,
        latencyMs: 0,
        account: 'Disconnected',
        marketDataType: 'N/A',
        farms: [],
        clockDrift: 0,
        reconnecting: false,
        disconnectsToday: 1
      });

      // Verify disconnected
      health = healthAggregator.getIbkrHealth();
      assert.strictEqual(health.connected, false);
      assert.strictEqual(health.account, 'Disconnected');
      assert.strictEqual(health.status, 'red');
      assert.strictEqual(health.disconnectsToday, 1);
    });

    it('should show reconnecting state', function() {
      healthCollector.updateIbkrState({
        connected: false,
        latencyMs: 0,
        account: 'Reconnecting...',
        marketDataType: 'N/A',
        farms: [],
        clockDrift: 0,
        reconnecting: true,
        disconnectsToday: 1
      });

      const health = healthAggregator.getIbkrHealth();

      assert.strictEqual(health.connected, false);
      assert.strictEqual(health.reconnecting, true);
      // Reconnecting should show amber, not red
      assert.strictEqual(health.status, 'amber');
    });
  });

  describe('Overall health reflects IBKR state', function() {
    it('should show overall red when IBKR disconnected', function() {
      healthCollector.updateIbkrState({
        connected: false,
        account: 'Disconnected'
      });

      const health = healthAggregator.getAllHealth();

      // IBKR organ should be red
      assert.strictEqual(health.organs.ibkr.status, 'red');
    });

    it('should show overall green when IBKR connected', function() {
      // Set all organs to healthy state
      healthCollector.collect();
      healthCollector.updateIbkrState({
        connected: true,
        latencyMs: 15,
        account: 'DUR000001',
        marketDataType: 'LIVE',
        farms: ['usfarm'],
        clockDrift: 0,
        reconnecting: false,
        disconnectsToday: 0
      });

      const health = healthAggregator.getAllHealth();

      // IBKR organ should be green
      assert.strictEqual(health.organs.ibkr.status, 'green');
    });
  });

  describe('Topbar data reflects IBKR state', function() {
    it('should provide data for topbar IBKR dropdown', function() {
      healthCollector.updateIbkrState({
        connected: true,
        latencyMs: 23,
        account: 'DUR000001',
        marketDataType: 'LIVE',
        farms: ['usfarm', 'usfuture'],
        clockDrift: 5,
        reconnecting: false,
        disconnectsToday: 0
      });

      const health = healthAggregator.getAllHealth();
      const ibkr = health.organs.ibkr;

      // Verify all fields that topbar displays
      assert.strictEqual(ibkr.connected, true);
      assert.strictEqual(ibkr.latencyMs, 23);
      assert.strictEqual(ibkr.account, 'DUR000001');
      assert.strictEqual(ibkr.marketDataType, 'LIVE');
      assert.deepStrictEqual(ibkr.farms, ['usfarm', 'usfuture']);
      assert.strictEqual(ibkr.clockDrift, 5);
      assert.strictEqual(ibkr.disconnectsToday, 0);
    });
  });
});
