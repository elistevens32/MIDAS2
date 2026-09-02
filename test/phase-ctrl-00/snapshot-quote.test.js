'use strict';

/**
 * Snapshot Quote Tests - Phase 0.5.1
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('assert');
const { SnapshotQuoteManager, TickType } = require('../../src/trading/snapshot-quote');
const { dispatcher, EventType } = require('../../src/broker/event-dispatcher');
const clock = require('../../src/core/clock');

describe('SnapshotQuoteManager', () => {
  let manager;
  let originalNow;

  beforeEach(() => {
    manager = new SnapshotQuoteManager({ accountId: 'test-account' });
    manager.registerHandlers();
    originalNow = clock.now;
  });

  afterEach(() => {
    manager.unregisterHandlers();
    manager.reset();
    clock.now = originalNow;
  });

  describe('Subscription', () => {
    it('subscribes to a symbol', () => {
      let requestCalled = false;
      let requestParams = null;

      const result = manager.subscribe({
        symbol: 'SPY',
        conId: 756733,
        requestFn: (reqId, contract) => {
          requestCalled = true;
          requestParams = { reqId, contract };
        }
      });

      assert.strictEqual(result.subscribed, true);
      assert.strictEqual(result.symbol, 'SPY');
      assert.ok(result.reqId);
      assert.strictEqual(requestCalled, true);
      assert.strictEqual(requestParams.contract.symbol, 'SPY');
    });

    it('does not re-subscribe to already subscribed symbol', () => {
      manager.subscribe({ symbol: 'SPY', conId: 756733 });

      const result = manager.subscribe({ symbol: 'SPY', conId: 756733 });

      assert.strictEqual(result.subscribed, false);
      assert.strictEqual(result.alreadyActive, true);
    });

    it('unsubscribes from a symbol', () => {
      manager.subscribe({ symbol: 'SPY', conId: 756733 });

      let cancelCalled = false;
      manager.unsubscribe('SPY', (reqId) => {
        cancelCalled = true;
      });

      assert.strictEqual(cancelCalled, true);
      assert.strictEqual(manager.getSnapshot('SPY'), null);
    });
  });

  describe('Quote Updates', () => {
    it('updates bid price from tick event', () => {
      const result = manager.subscribe({ symbol: 'SPY', conId: 756733 });
      const reqId = result.reqId;

      // Simulate tick price event
      dispatcher.dispatch('test-account', EventType.TICK_PRICE, {
        tickerId: reqId,
        field: TickType.BID_PRICE,
        value: 450.50
      });

      const snapshot = manager.getSnapshot('SPY');
      assert.strictEqual(snapshot.bid, 450.50);
      assert.ok(snapshot.bidUpdatedAt);
    });

    it('updates ask price from tick event', () => {
      const result = manager.subscribe({ symbol: 'SPY', conId: 756733 });
      const reqId = result.reqId;

      dispatcher.dispatch('test-account', EventType.TICK_PRICE, {
        tickerId: reqId,
        field: TickType.ASK_PRICE,
        value: 450.55
      });

      const snapshot = manager.getSnapshot('SPY');
      assert.strictEqual(snapshot.ask, 450.55);
    });

    it('updates last price from tick event', () => {
      const result = manager.subscribe({ symbol: 'SPY', conId: 756733 });
      const reqId = result.reqId;

      dispatcher.dispatch('test-account', EventType.TICK_PRICE, {
        tickerId: reqId,
        field: TickType.LAST_PRICE,
        value: 450.52
      });

      const snapshot = manager.getSnapshot('SPY');
      assert.strictEqual(snapshot.last, 450.52);
    });

    it('tracks snapshot age', () => {
      const result = manager.subscribe({ symbol: 'SPY', conId: 756733 });
      const reqId = result.reqId;

      // Simulate update
      dispatcher.dispatch('test-account', EventType.TICK_PRICE, {
        tickerId: reqId,
        field: TickType.LAST_PRICE,
        value: 450.52
      });

      // Fast forward time
      const originalTime = clock.now();
      clock.now = () => originalTime + 5000;

      const snapshot = manager.getSnapshot('SPY');
      assert.ok(snapshot.snapshotAgeMs >= 5000);
    });
  });

  describe('Validation', () => {
    it('validates when all prices present', () => {
      const result = manager.subscribe({ symbol: 'SPY', conId: 756733 });
      const reqId = result.reqId;

      // Update all prices
      dispatcher.dispatch('test-account', EventType.TICK_PRICE, {
        tickerId: reqId, field: TickType.BID_PRICE, value: 450.50
      });
      dispatcher.dispatch('test-account', EventType.TICK_PRICE, {
        tickerId: reqId, field: TickType.ASK_PRICE, value: 450.55
      });
      dispatcher.dispatch('test-account', EventType.TICK_PRICE, {
        tickerId: reqId, field: TickType.LAST_PRICE, value: 450.52
      });

      const validation = manager.isValidForOrders('SPY');
      assert.strictEqual(validation.valid, true);
      assert.ok(validation.snapshot);
    });

    it('fails validation when prices missing', () => {
      manager.subscribe({ symbol: 'SPY', conId: 756733 });

      const validation = manager.isValidForOrders('SPY');
      assert.strictEqual(validation.valid, false);
      // Phase 0.5.2: Error message changed to "Incomplete snapshot: missing ..."
      assert.ok(validation.reason.includes('Incomplete snapshot'));
    });

    it('fails validation when data is stale', () => {
      const result = manager.subscribe({ symbol: 'SPY', conId: 756733 });
      const reqId = result.reqId;

      // Update all prices
      dispatcher.dispatch('test-account', EventType.TICK_PRICE, {
        tickerId: reqId, field: TickType.BID_PRICE, value: 450.50
      });
      dispatcher.dispatch('test-account', EventType.TICK_PRICE, {
        tickerId: reqId, field: TickType.ASK_PRICE, value: 450.55
      });
      dispatcher.dispatch('test-account', EventType.TICK_PRICE, {
        tickerId: reqId, field: TickType.LAST_PRICE, value: 450.52
      });

      // Fast forward past staleness threshold
      const originalTime = clock.now();
      clock.now = () => originalTime + 60000; // 60 seconds

      const validation = manager.isValidForOrders('SPY');
      assert.strictEqual(validation.valid, false);
      assert.ok(validation.reason.includes('Stale'));
    });
  });

  describe('Mid Price', () => {
    it('computes mid price from bid/ask', () => {
      const result = manager.subscribe({ symbol: 'SPY', conId: 756733 });
      const reqId = result.reqId;

      dispatcher.dispatch('test-account', EventType.TICK_PRICE, {
        tickerId: reqId, field: TickType.BID_PRICE, value: 450.50
      });
      dispatcher.dispatch('test-account', EventType.TICK_PRICE, {
        tickerId: reqId, field: TickType.ASK_PRICE, value: 450.60
      });

      const mid = manager.getMidPrice('SPY');
      assert.strictEqual(mid, 450.55);
    });

    it('returns null when bid/ask missing', () => {
      manager.subscribe({ symbol: 'SPY', conId: 756733 });

      const mid = manager.getMidPrice('SPY');
      assert.strictEqual(mid, null);
    });
  });
});
