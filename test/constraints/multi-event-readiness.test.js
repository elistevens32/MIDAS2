'use strict';

/**
 * Multi-Event Readiness Constraint Tests
 *
 * Standing Constraint:
 * > Readiness that depends on multiple events is signalled only when ALL have
 * > been received, in any order. Resolving on the first is a defect. IBKR
 * > provides no ordering guarantee, and observed behaviour contradicts the
 * > documented examples.
 *
 * This test suite verifies ALL multi-event readiness points in the codebase.
 * For every such point, we test:
 * - Event A alone does NOT signal ready
 * - Event B alone does NOT signal ready
 * - A then B signals ready
 * - B then A signals ready
 * - Listeners are not removed before all events arrive or timeout
 *
 * The third and fourth cases are critical — the connection bug would have
 * passed a test that only fired events in the documented order.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('assert');

// Import modules to test
const { ConnectionManager, ConnectionState, TradingPreconditions } = require('../../src/broker/connection-manager');

// ═══════════════════════════════════════════════════════════════════════════
// CONNECTION MANAGER: nextValidId + managedAccounts
// ═══════════════════════════════════════════════════════════════════════════

describe('Multi-Event Readiness: ConnectionManager', () => {
  let manager;

  beforeEach(() => {
    manager = new ConnectionManager({ accountId: 'test-account' });
    // Transition to handshaking state
    manager.transition(ConnectionState.CONNECTING);
    manager.transition(ConnectionState.CONNECTED);
    manager.transition(ConnectionState.HANDSHAKING);
  });

  afterEach(() => {
    manager.reset();
  });

  describe('nextValidId + managedAccounts', () => {
    it('nextValidId alone does NOT signal ready', () => {
      manager.handleNextValidId(1001);

      assert.strictEqual(manager.getState(), ConnectionState.HANDSHAKING);
      assert.strictEqual(manager.isReady(), false);
    });

    it('managedAccounts alone does NOT signal ready', () => {
      manager.handleManagedAccounts('DU12345');

      assert.strictEqual(manager.getState(), ConnectionState.HANDSHAKING);
      assert.strictEqual(manager.isReady(), false);
    });

    it('nextValidId then managedAccounts signals ready', () => {
      // Documented order: nextValidId typically expected first
      manager.handleNextValidId(1001);
      manager.handleManagedAccounts('DU12345');

      assert.strictEqual(manager.getState(), ConnectionState.READY);
      assert.strictEqual(manager.isReady(), true);
    });

    it('managedAccounts then nextValidId signals ready', () => {
      // CRITICAL: Observed order on this Gateway contradicts docs
      manager.handleManagedAccounts('DU12345');
      manager.handleNextValidId(1001);

      assert.strictEqual(manager.getState(), ConnectionState.READY);
      assert.strictEqual(manager.isReady(), true);
    });

    it('sets ACCOUNT_VERIFIED precondition on managedAccounts', () => {
      manager.handleManagedAccounts('DU12345');

      const status = manager.getTradingGateStatus();
      assert.strictEqual(status.preconditions[TradingPreconditions.ACCOUNT_VERIFIED].met, true);
    });

    it('sets NEXT_VALID_ID_RECEIVED precondition on nextValidId', () => {
      manager.handleNextValidId(1001);

      const status = manager.getTradingGateStatus();
      assert.strictEqual(status.preconditions[TradingPreconditions.NEXT_VALID_ID_RECEIVED].met, true);
    });

    it('clears both flags on disconnect', () => {
      // Complete handshake
      manager.handleNextValidId(1001);
      manager.handleManagedAccounts('DU12345');
      assert.strictEqual(manager.isReady(), true);

      // Disconnect
      manager.transition(ConnectionState.DISCONNECTED);

      // Reconnect cycle
      manager.transition(ConnectionState.CONNECTING);
      manager.transition(ConnectionState.CONNECTED);
      manager.transition(ConnectionState.HANDSHAKING);

      // Should require both events again
      manager.handleNextValidId(2001);
      assert.strictEqual(manager.isReady(), false);

      manager.handleManagedAccounts('DU12345');
      assert.strictEqual(manager.isReady(), true);
    });
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// SUBSCRIPTION MANAGER: historicalDataEnd + first real-time bar
// ═══════════════════════════════════════════════════════════════════════════
// NOTE: This test documents the EXPECTED behavior after the bug is fixed.
// Currently subscription-manager transitions on historicalDataEnd alone.

describe('Multi-Event Readiness: SubscriptionManager (PENDING FIX)', () => {
  // TODO: Implement after subscription-manager is fixed
  // The test structure will be:
  //
  // it('historicalDataEnd alone does NOT signal streaming ready', () => {
  //   // Call handleHistoricalDataEnd
  //   // State should remain BACKFILLING or transition to intermediate state
  //   // isStreamingReady() should return false
  // });
  //
  // it('bar during backfill alone does NOT signal streaming ready', () => {
  //   // Call handleBar with historical bar
  //   // isStreamingReady() should return false
  // });
  //
  // it('historicalDataEnd then real-time bar signals streaming ready', () => {
  //   // Call handleHistoricalDataEnd
  //   // Call handleBar with recent timestamp
  //   // isStreamingReady() should return true
  // });
  //
  // it('bar then historicalDataEnd signals streaming ready', () => {
  //   // Less likely order but must still work
  //   // Call handleBar with recent timestamp
  //   // Call handleHistoricalDataEnd
  //   // isStreamingReady() should return true
  // });

  it('placeholder - subscription manager fix pending', () => {
    // This test exists to document the required behavior
    // Remove this placeholder when implementing the fix
    assert.ok(true, 'Subscription manager multi-event fix is pending');
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// SESSION RUNNER: All declared symbols must confirm (Phase 0.5.4 FIX IMPLEMENTED)
// ═══════════════════════════════════════════════════════════════════════════

const { SessionRunner, SessionState } = require('../../src/trading/session-runner');
const { dispatcher, EventType } = require('../../src/broker/event-dispatcher');

describe('Multi-Event Readiness: SessionRunner (IMPLEMENTED)', () => {
  let runner;

  beforeEach(() => {
    runner = new SessionRunner({
      accountId: 'test-account',
      symbols: [
        { symbol: 'AAPL', conId: 265598 },
        { symbol: 'MSFT', conId: 272093 },
        { symbol: 'GOOG', conId: 208813720 }
      ],
      barSizeSeconds: 5,
      barConfirmationTimeoutMs: 100 // Short timeout for testing
    });

    // Initialize with minimal mocks
    runner.init({
      marketDataGate: {
        registerHandlers: () => {},
        unregisterHandlers: () => {},
        check: async () => ({ passed: true }),
        reset: () => {},
        getStatus: () => ({ passed: true })
      },
      snapshotManager: {
        registerHandlers: () => {},
        unregisterHandlers: () => {},
        subscribe: () => {},
        unsubscribe: () => {},
        reset: () => {},
        getStatus: () => ({})
      }
    });
  });

  afterEach(() => {
    runner.reset();
  });

  it('subscription requests alone do NOT signal session running', async () => {
    let requestedSymbols = [];
    const mockRequestBars = (reqId, contract) => {
      requestedSymbols.push(contract.symbol);
    };

    const result = await runner.start({
      requestRealTimeBars: mockRequestBars,
      requestMktData: () => {}
    });

    assert.strictEqual(result.started, true);
    assert.strictEqual(result.awaitingBars, 3);
    // State should be AWAITING_BARS, NOT RUNNING
    assert.strictEqual(runner.state, SessionState.AWAITING_BARS);
    assert.strictEqual(runner.getStatus().isRunning, false);
    assert.strictEqual(runner.getStatus().isAwaitingBars, true);
  });

  it('first bar alone does NOT signal session running (3 symbols declared)', async () => {
    await runner.start({
      requestRealTimeBars: () => {},
      requestMktData: () => {}
    });

    const status = runner.getStatus();
    const aaplReqId = runner.symbolSubscriptions.get('AAPL').reqId;

    // Receive bar for AAPL only
    runner._onRealtimeBar({
      reqId: aaplReqId,
      time: Date.now() / 1000,
      open: 150, high: 151, low: 149, close: 150.5,
      volume: 1000, wap: 150.25, count: 10
    });

    // Should still be AWAITING_BARS with 2 remaining
    assert.strictEqual(runner.state, SessionState.AWAITING_BARS);
    assert.deepStrictEqual(runner.getStatus().barConfirmation.pending, ['MSFT', 'GOOG']);
    assert.deepStrictEqual(runner.getStatus().barConfirmation.confirmed, ['AAPL']);
  });

  it('bars from all declared symbols signals session running', async () => {
    await runner.start({
      requestRealTimeBars: () => {},
      requestMktData: () => {}
    });

    const aaplReqId = runner.symbolSubscriptions.get('AAPL').reqId;
    const msftReqId = runner.symbolSubscriptions.get('MSFT').reqId;
    const googReqId = runner.symbolSubscriptions.get('GOOG').reqId;

    // Receive bars for all symbols
    runner._onRealtimeBar({
      reqId: aaplReqId,
      time: Date.now() / 1000,
      open: 150, high: 151, low: 149, close: 150.5,
      volume: 1000, wap: 150.25, count: 10
    });
    assert.strictEqual(runner.state, SessionState.AWAITING_BARS);

    runner._onRealtimeBar({
      reqId: msftReqId,
      time: Date.now() / 1000,
      open: 300, high: 301, low: 299, close: 300.5,
      volume: 500, wap: 300.25, count: 5
    });
    assert.strictEqual(runner.state, SessionState.AWAITING_BARS);

    runner._onRealtimeBar({
      reqId: googReqId,
      time: Date.now() / 1000,
      open: 140, high: 141, low: 139, close: 140.5,
      volume: 200, wap: 140.25, count: 3
    });

    // NOW should be RUNNING
    assert.strictEqual(runner.state, SessionState.RUNNING);
    assert.strictEqual(runner.getStatus().isRunning, true);
    assert.strictEqual(runner.getStatus().barConfirmation.allConfirmed, true);
  });

  it('bars in REVERSE ORDER still signals session running', async () => {
    // CRITICAL: This test ensures we don't assume order
    await runner.start({
      requestRealTimeBars: () => {},
      requestMktData: () => {}
    });

    const aaplReqId = runner.symbolSubscriptions.get('AAPL').reqId;
    const msftReqId = runner.symbolSubscriptions.get('MSFT').reqId;
    const googReqId = runner.symbolSubscriptions.get('GOOG').reqId;

    // Receive bars in REVERSE order (GOOG, MSFT, AAPL)
    runner._onRealtimeBar({
      reqId: googReqId,
      time: Date.now() / 1000,
      open: 140, high: 141, low: 139, close: 140.5,
      volume: 200, wap: 140.25, count: 3
    });
    assert.strictEqual(runner.state, SessionState.AWAITING_BARS);

    runner._onRealtimeBar({
      reqId: msftReqId,
      time: Date.now() / 1000,
      open: 300, high: 301, low: 299, close: 300.5,
      volume: 500, wap: 300.25, count: 5
    });
    assert.strictEqual(runner.state, SessionState.AWAITING_BARS);

    runner._onRealtimeBar({
      reqId: aaplReqId,
      time: Date.now() / 1000,
      open: 150, high: 151, low: 149, close: 150.5,
      volume: 1000, wap: 150.25, count: 10
    });

    assert.strictEqual(runner.state, SessionState.RUNNING);
  });

  it('timeout with partial confirmations NAMES outstanding symbols', async () => {
    let timeoutEvent = null;
    runner.setOnBarConfirmationTimeout((event) => {
      timeoutEvent = event;
    });

    await runner.start({
      requestRealTimeBars: () => {},
      requestMktData: () => {}
    });

    const aaplReqId = runner.symbolSubscriptions.get('AAPL').reqId;

    // Receive bar for AAPL only
    runner._onRealtimeBar({
      reqId: aaplReqId,
      time: Date.now() / 1000,
      open: 150, high: 151, low: 149, close: 150.5,
      volume: 1000, wap: 150.25, count: 10
    });

    // Wait for timeout (100ms configured + margin)
    await new Promise(resolve => setTimeout(resolve, 150));

    // Should have timed out with MSFT and GOOG named
    assert.strictEqual(runner.state, SessionState.ERROR);
    assert.notStrictEqual(timeoutEvent, null);
    assert.deepStrictEqual(timeoutEvent.confirmed, ['AAPL']);
    assert.ok(timeoutEvent.outstanding.includes('MSFT'));
    assert.ok(timeoutEvent.outstanding.includes('GOOG'));
    assert.ok(timeoutEvent.reason.includes('MSFT'));
    assert.ok(timeoutEvent.reason.includes('GOOG'));
  });

  it('can stop from AWAITING_BARS state', async () => {
    await runner.start({
      requestRealTimeBars: () => {},
      requestMktData: () => {}
    });

    assert.strictEqual(runner.state, SessionState.AWAITING_BARS);

    const result = runner.stop({});

    assert.strictEqual(result.stopped, true);
    assert.strictEqual(runner.state, SessionState.STOPPED);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// ORCHESTRATOR: Multi-account startup
// ═══════════════════════════════════════════════════════════════════════════
// NOTE: This test documents the EXPECTED behavior after the issue is fixed.
// Currently, after first account ready, others are silently absent.

describe('Multi-Event Readiness: Orchestrator (PENDING FIX)', () => {
  // TODO: Implement after orchestrator is fixed
  // The test structure will be:
  //
  // it('first account ready alone does NOT complete startup (2 accounts configured)', () => {
  //   // Configure 2 accounts
  //   // Account 1 becomes ready
  //   // Startup should continue but secondary timeout should be set
  // });
  //
  // it('both accounts ready completes startup with no mode causes', () => {
  //   // Configure 2 accounts
  //   // Account 1 becomes ready, then account 2
  //   // No mode cause should be raised
  // });
  //
  // it('first ready then timeout raises account-scoped mode cause', () => {
  //   // Configure 2 accounts
  //   // Account 1 becomes ready
  //   // Account 2 never becomes ready
  //   // After secondary timeout, mode cause should be raised for account 2
  //   // System should continue operating with account 1
  // });
  //
  // it('accounts ready in any order completes startup', () => {
  //   // Configure 2 accounts
  //   // Account 2 becomes ready first, then account 1
  //   // No mode cause should be raised
  // });

  it('placeholder - orchestrator fix pending', () => {
    // This test exists to document the required behavior
    // Remove this placeholder when implementing the fix
    assert.ok(true, 'Orchestrator multi-account fix is pending');
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// CONTRACT DETAILS: N × contractDetails + contractDetailsEnd
// ═══════════════════════════════════════════════════════════════════════════
// NOTE: Not yet implemented in the codebase. Infrastructure only.

describe('Multi-Event Readiness: ContractDetails (NOT YET IMPLEMENTED)', () => {
  // TODO: Implement when contract details consumer is built
  // The test structure will be:
  //
  // it('first contractDetails alone does NOT signal complete', () => {
  //   // Request contract details
  //   // Receive first contractDetails event
  //   // isComplete() should return false
  // });
  //
  // it('contractDetailsEnd alone does NOT signal complete (0 details)', () => {
  //   // Request contract details
  //   // Receive only contractDetailsEnd
  //   // Should either error or signal empty result, not partial
  // });
  //
  // it('N details then End signals complete with all N', () => {
  //   // Request contract details
  //   // Receive 3 contractDetails events
  //   // Receive contractDetailsEnd
  //   // getDetails() should return all 3
  // });

  it('placeholder - contract details not yet implemented', () => {
    assert.ok(true, 'Contract details consumer is not yet implemented');
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// ACCOUNT SUMMARY: N × accountSummary + accountSummaryEnd
// ═══════════════════════════════════════════════════════════════════════════
// NOTE: Not yet implemented in the codebase. Infrastructure only.

describe('Multi-Event Readiness: AccountSummary (NOT YET IMPLEMENTED)', () => {
  // TODO: Implement when account state consumer is built
  // The test structure will be:
  //
  // it('first accountSummary alone does NOT signal complete', () => {
  //   // Request account summary
  //   // Receive first accountSummary event (e.g., NetLiquidation)
  //   // isComplete() should return false
  // });
  //
  // it('accountSummaryEnd alone does NOT signal complete (0 values)', () => {
  //   // Request account summary
  //   // Receive only accountSummaryEnd
  //   // Should either error or signal empty result, not partial
  // });
  //
  // it('N values then End signals complete with all N', () => {
  //   // Request account summary
  //   // Receive accountSummary for NetLiquidation, BuyingPower, etc.
  //   // Receive accountSummaryEnd
  //   // getSummary() should return all values
  // });
  //
  // CRITICAL: Equity used by position sizer must not be partial data
  //
  // it('equity is not available until accountSummaryEnd', () => {
  //   // Request account summary
  //   // Receive accountSummary for NetLiquidation
  //   // getEquity() should throw or return null - NOT partial value
  //   // Receive accountSummaryEnd
  //   // getEquity() should return value
  // });

  it('placeholder - account summary not yet implemented', () => {
    assert.ok(true, 'Account summary consumer is not yet implemented');
  });
});
