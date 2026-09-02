'use strict';

/**
 * Market Data Gate Tests - Phase 0.5.2
 *
 * Tests the HARD GATE: reqMarketDataType must return type 1 (LIVE).
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('assert');
const { MarketDataGate, GateStatus, MARKET_DATA_TYPES } = require('../../src/trading/market-data-gate');
const { dispatcher, EventType } = require('../../src/broker/event-dispatcher');

describe('MarketDataGate', () => {
  let gate;

  beforeEach(() => {
    gate = new MarketDataGate({ accountId: 'test-account' });
    gate.registerHandlers();
  });

  afterEach(() => {
    gate.unregisterHandlers();
    gate.reset();
  });

  describe('Initial State', () => {
    it('starts in UNKNOWN state', () => {
      assert.strictEqual(gate.status, GateStatus.UNKNOWN);
      assert.strictEqual(gate.hasPassed(), false);
      assert.strictEqual(gate.hasFailed(), false);
    });

    it('assertPassed throws when not checked', () => {
      assert.throws(() => {
        gate.assertPassed();
      }, /not been checked/);
    });
  });

  describe('HARD GATE: LIVE Data Required', () => {
    it('PASSES when market data type is LIVE (type 1)', () => {
      // Simulate LIVE market data type callback
      dispatcher.dispatch('test-account', EventType.MARKET_DATA_TYPE, {
        reqId: 1,
        marketDataType: MARKET_DATA_TYPES.LIVE
      });

      assert.strictEqual(gate.hasPassed(), true);
      assert.strictEqual(gate.hasFailed(), false);
      assert.strictEqual(gate.lastDataType, 1);
    });

    it('FAILS when market data type is DELAYED (type 3)', () => {
      dispatcher.dispatch('test-account', EventType.MARKET_DATA_TYPE, {
        reqId: 1,
        marketDataType: MARKET_DATA_TYPES.DELAYED
      });

      assert.strictEqual(gate.hasPassed(), false);
      assert.strictEqual(gate.hasFailed(), true);
      assert.ok(gate.failureReason.toLowerCase().includes('delayed'));
    });

    it('FAILS when market data type is FROZEN (type 2)', () => {
      dispatcher.dispatch('test-account', EventType.MARKET_DATA_TYPE, {
        reqId: 1,
        marketDataType: MARKET_DATA_TYPES.FROZEN
      });

      assert.strictEqual(gate.hasPassed(), false);
      assert.strictEqual(gate.hasFailed(), true);
      assert.ok(gate.failureReason.toLowerCase().includes('frozen'));
    });

    it('FAILS when market data type is DELAYED_FROZEN (type 4)', () => {
      dispatcher.dispatch('test-account', EventType.MARKET_DATA_TYPE, {
        reqId: 1,
        marketDataType: MARKET_DATA_TYPES.DELAYED_FROZEN
      });

      assert.strictEqual(gate.hasPassed(), false);
      assert.strictEqual(gate.hasFailed(), true);
    });
  });

  describe('assertPassed', () => {
    it('does not throw when gate has passed', () => {
      dispatcher.dispatch('test-account', EventType.MARKET_DATA_TYPE, {
        reqId: 1,
        marketDataType: MARKET_DATA_TYPES.LIVE
      });

      // Should not throw
      gate.assertPassed();
    });

    it('throws when gate has failed', () => {
      dispatcher.dispatch('test-account', EventType.MARKET_DATA_TYPE, {
        reqId: 1,
        marketDataType: MARKET_DATA_TYPES.DELAYED
      });

      assert.throws(() => {
        gate.assertPassed();
      }, /MARKET DATA GATE FAILED/);
    });
  });

  describe('Status Reporting', () => {
    it('reports passed status correctly', () => {
      dispatcher.dispatch('test-account', EventType.MARKET_DATA_TYPE, {
        reqId: 1,
        marketDataType: MARKET_DATA_TYPES.LIVE
      });

      const status = gate.getStatus();
      assert.strictEqual(status.passed, true);
      assert.strictEqual(status.failed, false);
      assert.strictEqual(status.dataType, 1);
      assert.strictEqual(status.typeName, 'live');
    });

    it('reports failed status with reason', () => {
      dispatcher.dispatch('test-account', EventType.MARKET_DATA_TYPE, {
        reqId: 1,
        marketDataType: MARKET_DATA_TYPES.DELAYED
      });

      const status = gate.getStatus();
      assert.strictEqual(status.passed, false);
      assert.strictEqual(status.failed, true);
      assert.ok(status.failureReason);
    });

    it('generates human-readable report', () => {
      dispatcher.dispatch('test-account', EventType.MARKET_DATA_TYPE, {
        reqId: 1,
        marketDataType: MARKET_DATA_TYPES.DELAYED
      });

      const report = gate.getReport();
      assert.ok(report.includes('FAILED'));
      assert.ok(report.includes('STOP'));
    });
  });

  describe('Check with Promise', () => {
    it('resolves check promise on LIVE data', async () => {
      const checkPromise = gate.check();

      // Simulate callback
      setImmediate(() => {
        dispatcher.dispatch('test-account', EventType.MARKET_DATA_TYPE, {
          reqId: 1,
          marketDataType: MARKET_DATA_TYPES.LIVE
        });
      });

      const result = await checkPromise;
      assert.strictEqual(result.passed, true);
      assert.strictEqual(result.dataType, 1);
    });

    it('resolves check promise on DELAYED data (but passed=false)', async () => {
      const checkPromise = gate.check();

      // Simulate callback
      setImmediate(() => {
        dispatcher.dispatch('test-account', EventType.MARKET_DATA_TYPE, {
          reqId: 1,
          marketDataType: MARKET_DATA_TYPES.DELAYED
        });
      });

      const result = await checkPromise;
      assert.strictEqual(result.passed, false);
      assert.ok(result.reason);
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // Phase 0.5.3: Continuous Monitoring and Mid-Session Degradation
  // ═══════════════════════════════════════════════════════════════════════════

  describe('Continuous Monitoring (Phase 0.5.3)', () => {
    it('starts continuous monitoring with requestFn', () => {
      let requestCount = 0;
      const mockRequestFn = () => { requestCount++; };

      gate.startContinuousMonitoring(mockRequestFn);

      assert.strictEqual(gate.isContinuouslyMonitoring(), true);

      gate.stopContinuousMonitoring();
      assert.strictEqual(gate.isContinuouslyMonitoring(), false);
    });

    it('does not start without requestFn', () => {
      gate.startContinuousMonitoring(null);
      assert.strictEqual(gate.isContinuouslyMonitoring(), false);
    });

    it('stops monitoring on reset', () => {
      const mockRequestFn = () => {};
      gate.startContinuousMonitoring(mockRequestFn);
      assert.strictEqual(gate.isContinuouslyMonitoring(), true);

      gate.reset();
      assert.strictEqual(gate.isContinuouslyMonitoring(), false);
    });
  });

  describe('Mid-Session Degradation Detection (Phase 0.5.3)', () => {
    it('detects degradation from LIVE to DELAYED', () => {
      let degradationEvent = null;
      gate.setOnDegradation((event) => { degradationEvent = event; });

      // First, establish LIVE state
      dispatcher.dispatch('test-account', EventType.MARKET_DATA_TYPE, {
        reqId: 1,
        marketDataType: MARKET_DATA_TYPES.LIVE
      });
      assert.strictEqual(gate.hasPassed(), true);
      assert.strictEqual(degradationEvent, null);

      // Now degrade to DELAYED
      dispatcher.dispatch('test-account', EventType.MARKET_DATA_TYPE, {
        reqId: 1,
        marketDataType: MARKET_DATA_TYPES.DELAYED
      });

      assert.strictEqual(gate.hasPassed(), false);
      assert.strictEqual(gate.hasFailed(), true);
      assert.notStrictEqual(degradationEvent, null);
      assert.strictEqual(degradationEvent.accountId, 'test-account');
      assert.strictEqual(degradationEvent.previousType, MARKET_DATA_TYPES.LIVE);
      assert.strictEqual(degradationEvent.currentType, MARKET_DATA_TYPES.DELAYED);
    });

    it('does NOT trigger degradation if never was LIVE', () => {
      let degradationEvent = null;
      gate.setOnDegradation((event) => { degradationEvent = event; });

      // Start with DELAYED (not a degradation, just initial failure)
      dispatcher.dispatch('test-account', EventType.MARKET_DATA_TYPE, {
        reqId: 1,
        marketDataType: MARKET_DATA_TYPES.DELAYED
      });

      assert.strictEqual(gate.hasFailed(), true);
      assert.strictEqual(degradationEvent, null); // Not a degradation
    });

    it('does NOT trigger degradation if state was already failed', () => {
      let degradationCount = 0;
      gate.setOnDegradation(() => { degradationCount++; });

      // Establish LIVE
      dispatcher.dispatch('test-account', EventType.MARKET_DATA_TYPE, {
        reqId: 1,
        marketDataType: MARKET_DATA_TYPES.LIVE
      });

      // Degrade to DELAYED (this triggers degradation)
      dispatcher.dispatch('test-account', EventType.MARKET_DATA_TYPE, {
        reqId: 1,
        marketDataType: MARKET_DATA_TYPES.DELAYED
      });
      assert.strictEqual(degradationCount, 1);

      // Another DELAYED event should NOT trigger again
      dispatcher.dispatch('test-account', EventType.MARKET_DATA_TYPE, {
        reqId: 1,
        marketDataType: MARKET_DATA_TYPES.FROZEN
      });
      assert.strictEqual(degradationCount, 1); // Still 1
    });
  });
});
