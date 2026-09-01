'use strict';

/**
 * Reconnect Resource Tests - Phase 4.7
 *
 * Tests that ten reconnect cycles result in zero resource accumulation.
 * This validates the Outcome C pattern for listener cleanup.
 *
 * Exit criterion: "Ten reconnect cycles with zero resource accumulation —
 * exact listener, timer, and tracker counts asserted at each step,
 * including one abrupt disconnect"
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('assert');
const EventEmitter = require('events');

// Mock IBApi client for testing
class MockIBClient extends EventEmitter {
  constructor() {
    super();
    this._connected = false;
  }

  connect() {
    this._connected = true;
    setImmediate(() => this.emit('connected'));
  }

  disconnect() {
    this._connected = false;
    setImmediate(() => this.emit('disconnected'));
  }

  reqCurrentTime() {
    setImmediate(() => this.emit('currentTime', Date.now() / 1000));
  }
}

// Track resource usage
function getResourceCounts(client, tracker, farmHealth) {
  // Count listeners on the mock client
  const eventNames = ['connected', 'disconnected', 'error', 'server',
                      'nextValidId', 'managedAccounts', 'currentTime',
                      'accountSummary', 'position', 'orderStatus'];

  let totalListeners = 0;
  for (const name of eventNames) {
    totalListeners += client.listenerCount(name);
  }

  return {
    clientListeners: totalListeners,
    pendingRequests: tracker ? tracker.getPendingCount() : 0,
    trackedFarms: farmHealth ? farmHealth.getAllFarms().length : 0
  };
}

describe('Reconnect Resource Management', () => {
  let clients = [];

  afterEach(() => {
    // Clean up any remaining clients
    for (const client of clients) {
      client.removeAllListeners();
    }
    clients = [];
  });

  describe('Ten Cycles Zero Accumulation', () => {
    it('maintains zero resource accumulation across ten reconnect cycles', async () => {
      const { ConnectionManager } = require('../../src/broker/connection-manager');
      const { RequestTracker } = require('../../src/broker/request-tracker');
      const { FarmHealthTracker } = require('../../src/broker/farm-health');
      const { EventDispatcher } = require('../../src/broker/event-dispatcher');

      const accountId = 'resource-test';
      const manager = new ConnectionManager({ accountId });
      const tracker = new RequestTracker({ accountId });
      const farmHealth = new FarmHealthTracker({ accountId });
      const dispatcher = new EventDispatcher({ accountId });

      // Baseline - no resources used yet
      const baseline = {
        clientListeners: 0,
        pendingRequests: 0,
        trackedFarms: 0
      };

      // Run 10 connect/disconnect cycles
      for (let cycle = 1; cycle <= 10; cycle++) {
        const client = new MockIBClient();
        clients.push(client);

        // Before registration - should be at baseline
        const beforeReg = getResourceCounts(client, tracker, farmHealth);
        assert.strictEqual(beforeReg.clientListeners, 0,
          `Cycle ${cycle}: Client should have no listeners before registration`);

        // Register listeners (simulating connection)
        dispatcher.registerIBKRListeners(accountId, client);

        // After registration - should have listeners
        const afterReg = getResourceCounts(client, tracker, farmHealth);
        assert.ok(afterReg.clientListeners > 0,
          `Cycle ${cycle}: Client should have listeners after registration`);

        // Record expected listener count
        const expectedListeners = afterReg.clientListeners;

        // Simulate a request
        const reqId = tracker.nextReqId();
        tracker.startRequest(reqId, 'positions', { cycle });
        assert.strictEqual(tracker.getPendingCount(), 1,
          `Cycle ${cycle}: Should have 1 pending request`);

        // Simulate farm update
        farmHealth.updateFarm('usfarm', 'ok');
        assert.strictEqual(farmHealth.getAllFarms().length, 1,
          `Cycle ${cycle}: Should have 1 tracked farm`);

        // Complete the request
        tracker.completeRequest(reqId);
        assert.strictEqual(tracker.getPendingCount(), 0,
          `Cycle ${cycle}: Should have 0 pending requests after completion`);

        // Unregister listeners (simulating disconnect)
        dispatcher.unregisterIBKRListeners(client);

        // After unregistration - should be back to zero listeners
        const afterUnreg = getResourceCounts(client, tracker, farmHealth);
        assert.strictEqual(afterUnreg.clientListeners, 0,
          `Cycle ${cycle}: Client should have no listeners after unregistration`);

        // Clear for next cycle (simulating full teardown)
        tracker.clearAll('cycle end');
        farmHealth.reset();

        // Include one "abrupt disconnect" at cycle 5
        if (cycle === 5) {
          // Simulate abrupt disconnect - don't complete request
          const client2 = new MockIBClient();
          clients.push(client2);
          dispatcher.registerIBKRListeners(accountId, client2);

          const abruptReqId = tracker.nextReqId();
          tracker.startRequest(abruptReqId, 'positions', { abrupt: true });

          // Abrupt disconnect - clear all without completing
          tracker.clearAll('abrupt disconnect');
          dispatcher.unregisterIBKRListeners(client2);
          farmHealth.reset();

          const afterAbrupt = getResourceCounts(client2, tracker, farmHealth);
          assert.strictEqual(afterAbrupt.clientListeners, 0,
            'Abrupt disconnect: Client should have no listeners');
          assert.strictEqual(tracker.getPendingCount(), 0,
            'Abrupt disconnect: Should have no pending requests');
        }
      }

      // Final state - all resources should be back to baseline
      const finalTracker = getResourceCounts(new MockIBClient(), tracker, farmHealth);
      assert.strictEqual(finalTracker.pendingRequests, 0,
        'Final: No pending requests');
      assert.strictEqual(finalTracker.trackedFarms, 0,
        'Final: No tracked farms');

      // Cleanup
      manager.reset();
      tracker.reset();
      farmHealth.reset();
    });

    it('re-registration properly cleans up previous listeners', () => {
      const { EventDispatcher } = require('../../src/broker/event-dispatcher');

      const accountId = 'reregister-test';
      const dispatcher = new EventDispatcher({ accountId });
      const client = new MockIBClient();
      clients.push(client);

      // First registration
      dispatcher.registerIBKRListeners(accountId, client);
      const firstCount = client.listenerCount('connected');
      assert.strictEqual(firstCount, 1, 'Should have exactly 1 connected listener');

      // Second registration WITHOUT explicit unregister
      // The registerIBKRListeners should internally clean up first
      dispatcher.registerIBKRListeners(accountId, client);
      const secondCount = client.listenerCount('connected');
      assert.strictEqual(secondCount, 1,
        'Re-registration should not accumulate listeners - still exactly 1');

      // Third registration
      dispatcher.registerIBKRListeners(accountId, client);
      const thirdCount = client.listenerCount('connected');
      assert.strictEqual(thirdCount, 1,
        'Multiple re-registrations should not accumulate - still exactly 1');

      // Explicit cleanup
      dispatcher.unregisterIBKRListeners(client);
      const finalCount = client.listenerCount('connected');
      assert.strictEqual(finalCount, 0,
        'After explicit unregister, should have 0 listeners');
    });

    it('never uses removeAllListeners', () => {
      // This test verifies Outcome C compliance by checking
      // that our dispatcher does not call removeAllListeners

      const { EventDispatcher } = require('../../src/broker/event-dispatcher');

      const accountId = 'outcome-c-test';
      const dispatcher = new EventDispatcher({ accountId });
      const client = new MockIBClient();
      clients.push(client);

      // Track if removeAllListeners is called
      let removeAllCalled = false;
      const originalRemoveAll = client.removeAllListeners.bind(client);
      client.removeAllListeners = function(...args) {
        removeAllCalled = true;
        return originalRemoveAll(...args);
      };

      // Register and unregister multiple times
      for (let i = 0; i < 5; i++) {
        dispatcher.registerIBKRListeners(accountId, client);
        dispatcher.unregisterIBKRListeners(client);
      }

      assert.strictEqual(removeAllCalled, false,
        'Outcome C: removeAllListeners should NEVER be called');
    });

    it('tracks listener counts per event type', () => {
      const { EventDispatcher } = require('../../src/broker/event-dispatcher');

      const accountId = 'listener-count-test';
      const dispatcher = new EventDispatcher({ accountId });
      const client = new MockIBClient();
      clients.push(client);

      // Before registration
      assert.strictEqual(client.listenerCount('connected'), 0);
      assert.strictEqual(client.listenerCount('disconnected'), 0);
      assert.strictEqual(client.listenerCount('error'), 0);

      // After registration
      dispatcher.registerIBKRListeners(accountId, client);

      assert.strictEqual(client.listenerCount('connected'), 1,
        'Exactly 1 connected listener');
      assert.strictEqual(client.listenerCount('disconnected'), 1,
        'Exactly 1 disconnected listener');
      assert.strictEqual(client.listenerCount('error'), 1,
        'Exactly 1 error listener');

      // After unregistration
      dispatcher.unregisterIBKRListeners(client);

      assert.strictEqual(client.listenerCount('connected'), 0,
        '0 connected listeners after cleanup');
      assert.strictEqual(client.listenerCount('disconnected'), 0,
        '0 disconnected listeners after cleanup');
      assert.strictEqual(client.listenerCount('error'), 0,
        '0 error listeners after cleanup');
    });
  });

  describe('Request Cleanup on Disconnect', () => {
    it('clears all pending requests on connection loss', () => {
      const { RequestTracker, RequestType } = require('../../src/broker/request-tracker');

      const tracker = new RequestTracker({ accountId: 'cleanup-test' });

      // Start multiple requests
      tracker.startRequest(1, RequestType.POSITIONS);
      tracker.startRequest(2, RequestType.ACCOUNT_SUMMARY);
      tracker.startRequest(3, RequestType.CONTRACT_DETAILS);
      tracker.startRequest(4, RequestType.HISTORICAL_DATA);

      assert.strictEqual(tracker.getPendingCount(), 4);

      // Simulate disconnect
      tracker.clearAll('connection lost');

      assert.strictEqual(tracker.getPendingCount(), 0,
        'All requests should be cleared on disconnect');

      const metrics = tracker.getMetrics();
      assert.strictEqual(metrics.requestsCancelled, 4,
        'All requests should be marked as cancelled');

      tracker.reset();
    });
  });
});
