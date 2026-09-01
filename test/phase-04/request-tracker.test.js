'use strict';

/**
 * Request Tracker Tests - Phase 4.4
 *
 * Tests request tracking, timeouts, and escalation.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('assert');
const { RequestTracker, RequestType, RequestState } = require('../../src/broker/request-tracker');
const clock = require('../../src/core/clock');

describe('RequestTracker', () => {
  let tracker;
  let originalNow;

  beforeEach(() => {
    tracker = new RequestTracker({ accountId: 'test-account' });
    originalNow = clock.now;
  });

  afterEach(() => {
    tracker.reset();
    clock.now = originalNow;
  });

  describe('Request Lifecycle', () => {
    it('generates unique request IDs', () => {
      const id1 = tracker.nextReqId();
      const id2 = tracker.nextReqId();
      const id3 = tracker.nextReqId();

      assert.strictEqual(id1, 1);
      assert.strictEqual(id2, 2);
      assert.strictEqual(id3, 3);
    });

    it('tracks started requests', () => {
      const reqId = tracker.nextReqId();
      tracker.startRequest(reqId, RequestType.CONTRACT_DETAILS, { symbol: 'AAPL' });

      const request = tracker.getRequest(reqId);
      assert.ok(request);
      assert.strictEqual(request.reqId, reqId);
      assert.strictEqual(request.type, RequestType.CONTRACT_DETAILS);
      assert.strictEqual(request.state, RequestState.PENDING);
    });

    it('acknowledges requests', () => {
      const reqId = tracker.nextReqId();
      tracker.startRequest(reqId, RequestType.HISTORICAL_DATA);

      tracker.acknowledgeRequest(reqId);

      const request = tracker.getRequest(reqId);
      assert.strictEqual(request.state, RequestState.ACKNOWLEDGED);
      assert.ok(request.acknowledgedAt);
    });

    it('completes requests', () => {
      const reqId = tracker.nextReqId();
      tracker.startRequest(reqId, RequestType.POSITIONS);

      tracker.completeRequest(reqId, { count: 5 });

      // Request should be removed after completion
      assert.strictEqual(tracker.getRequest(reqId), null);

      const metrics = tracker.getMetrics();
      assert.strictEqual(metrics.requestsCompleted, 1);
    });

    it('fails requests with error', () => {
      const reqId = tracker.nextReqId();
      tracker.startRequest(reqId, RequestType.PLACE_ORDER);

      tracker.failRequest(reqId, { code: 201, message: 'Rejected' });

      assert.strictEqual(tracker.getRequest(reqId), null);

      const metrics = tracker.getMetrics();
      assert.strictEqual(metrics.requestsErrored, 1);
    });

    it('cancels requests', () => {
      const reqId = tracker.nextReqId();
      tracker.startRequest(reqId, RequestType.MARKET_DATA);

      tracker.cancelRequest(reqId, 'user cancelled');

      assert.strictEqual(tracker.getRequest(reqId), null);

      const metrics = tracker.getMetrics();
      assert.strictEqual(metrics.requestsCancelled, 1);
    });
  });

  describe('Timeouts', () => {
    it('emits timeout event for expired requests', (done) => {
      // Use short timeout for test
      tracker = new RequestTracker({
        accountId: 'test-account',
        timeouts: { [RequestType.CURRENT_TIME]: 100 }
      });

      tracker.on('requestTimeout', (event) => {
        assert.strictEqual(event.type, RequestType.CURRENT_TIME);
        tracker.stop();
        done();
      });

      const reqId = tracker.nextReqId();
      tracker.startRequest(reqId, RequestType.CURRENT_TIME);
      tracker.start();
    });

    it('timeout is never silent - must escalate', () => {
      // This tests the exit criterion:
      // "A startup request that receives no callback raises an alert rather than silent continuation"

      let timeoutEventFired = false;

      tracker.on('requestTimeout', (event) => {
        timeoutEventFired = true;
        // Verify the event contains enough info for alerting
        assert.ok(event.reqId);
        assert.ok(event.type);
        assert.ok(event.timeoutMs);
      });

      // Manually trigger timeout handling
      const reqId = tracker.nextReqId();
      tracker.startRequest(reqId, RequestType.CONNECT);

      // Directly call the timeout handler (simulating time passage)
      tracker._handleTimeout(reqId);

      assert.strictEqual(timeoutEventFired, true, 'Timeout MUST emit an event');
    });
  });

  describe('Queries', () => {
    it('returns pending requests', () => {
      tracker.startRequest(1, RequestType.POSITIONS);
      tracker.startRequest(2, RequestType.ACCOUNT_SUMMARY);
      tracker.startRequest(3, RequestType.CONTRACT_DETAILS);

      const pending = tracker.getPendingRequests();
      assert.strictEqual(pending.length, 3);
    });

    it('filters pending by type', () => {
      tracker.startRequest(1, RequestType.POSITIONS);
      tracker.startRequest(2, RequestType.POSITIONS);
      tracker.startRequest(3, RequestType.CONTRACT_DETAILS);

      const positions = tracker.getPendingByType(RequestType.POSITIONS);
      assert.strictEqual(positions.length, 2);
    });

    it('reports metrics', () => {
      tracker.startRequest(1, RequestType.POSITIONS);
      tracker.completeRequest(1);
      tracker.startRequest(2, RequestType.ACCOUNT_SUMMARY);
      tracker.failRequest(2, { message: 'error' });

      const metrics = tracker.getMetrics();
      assert.strictEqual(metrics.requestsStarted, 2);
      assert.strictEqual(metrics.requestsCompleted, 1);
      assert.strictEqual(metrics.requestsErrored, 1);
    });
  });

  describe('Cleanup', () => {
    it('clears all pending on disconnect', () => {
      tracker.startRequest(1, RequestType.POSITIONS);
      tracker.startRequest(2, RequestType.ACCOUNT_SUMMARY);
      tracker.startRequest(3, RequestType.CONTRACT_DETAILS);

      assert.strictEqual(tracker.getPendingCount(), 3);

      tracker.clearAll('connection lost');

      assert.strictEqual(tracker.getPendingCount(), 0);
    });
  });

  describe('Status', () => {
    it('provides status for health endpoint', () => {
      tracker.startRequest(1, RequestType.POSITIONS);

      const status = tracker.getStatus();
      assert.strictEqual(status.accountId, 'test-account');
      assert.strictEqual(status.pendingCount, 1);
      assert.ok(Array.isArray(status.pendingRequests));
      assert.ok(status.metrics);
    });
  });
});
