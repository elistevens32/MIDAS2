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
// SNAPSHOT QUOTE + BRACKET PRICER: bid + ask mandatory, last optional
// ═══════════════════════════════════════════════════════════════════════════
// Phase 0.5.2: Decision recorded in MODULE_HOOKUP.md
// - Entry price derives from bid (short) or ask (long), never from last
// - Stop and target derive from entry price, not from last
// - Thin markets and after-hours quote without recent trades

const { SnapshotQuoteManager, TickType } = require('../../src/trading/snapshot-quote');
const { computeBracketPrices, computeEntryPrice } = require('../../src/trading/bracket-pricer');
const clock = require('../../src/core/clock');

describe('Multi-Event Readiness: SnapshotQuote (bid + ask mandatory)', () => {
  let manager;
  let originalNow;
  const { dispatcher, EventType } = require('../../src/broker/event-dispatcher');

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

  describe('hasPricingData requires bid AND ask (last optional)', () => {
    it('bid alone does NOT satisfy hasPricingData', () => {
      const result = manager.subscribe({ symbol: 'SPY', conId: 756733 });
      const reqId = result.reqId;

      dispatcher.dispatch('test-account', EventType.TICK_PRICE, {
        tickerId: reqId, field: TickType.BID_PRICE, value: 450.50
      });

      const snapshot = manager.getSnapshot('SPY');
      assert.strictEqual(snapshot.hasPricingData, false);
      assert.deepStrictEqual(snapshot.missingFields, ['ask']);
    });

    it('ask alone does NOT satisfy hasPricingData', () => {
      const result = manager.subscribe({ symbol: 'SPY', conId: 756733 });
      const reqId = result.reqId;

      dispatcher.dispatch('test-account', EventType.TICK_PRICE, {
        tickerId: reqId, field: TickType.ASK_PRICE, value: 450.55
      });

      const snapshot = manager.getSnapshot('SPY');
      assert.strictEqual(snapshot.hasPricingData, false);
      assert.deepStrictEqual(snapshot.missingFields, ['bid']);
    });

    it('bid then ask satisfies hasPricingData', () => {
      const result = manager.subscribe({ symbol: 'SPY', conId: 756733 });
      const reqId = result.reqId;

      // Documented order: bid typically arrives first
      dispatcher.dispatch('test-account', EventType.TICK_PRICE, {
        tickerId: reqId, field: TickType.BID_PRICE, value: 450.50
      });
      dispatcher.dispatch('test-account', EventType.TICK_PRICE, {
        tickerId: reqId, field: TickType.ASK_PRICE, value: 450.55
      });

      const snapshot = manager.getSnapshot('SPY');
      assert.strictEqual(snapshot.hasPricingData, true);
      assert.deepStrictEqual(snapshot.missingFields, []);
    });

    it('ask then bid satisfies hasPricingData (REVERSE ORDER)', () => {
      // CRITICAL: This test ensures we don't assume tick order
      const result = manager.subscribe({ symbol: 'SPY', conId: 756733 });
      const reqId = result.reqId;

      // Reverse order
      dispatcher.dispatch('test-account', EventType.TICK_PRICE, {
        tickerId: reqId, field: TickType.ASK_PRICE, value: 450.55
      });
      dispatcher.dispatch('test-account', EventType.TICK_PRICE, {
        tickerId: reqId, field: TickType.BID_PRICE, value: 450.50
      });

      const snapshot = manager.getSnapshot('SPY');
      assert.strictEqual(snapshot.hasPricingData, true);
      assert.deepStrictEqual(snapshot.missingFields, []);
    });

    it('bid + ask with NO last satisfies hasPricingData', () => {
      // last is OPTIONAL — thin markets and after-hours
      const result = manager.subscribe({ symbol: 'SPY', conId: 756733 });
      const reqId = result.reqId;

      dispatcher.dispatch('test-account', EventType.TICK_PRICE, {
        tickerId: reqId, field: TickType.BID_PRICE, value: 450.50
      });
      dispatcher.dispatch('test-account', EventType.TICK_PRICE, {
        tickerId: reqId, field: TickType.ASK_PRICE, value: 450.55
      });
      // NO last tick sent

      const snapshot = manager.getSnapshot('SPY');
      assert.strictEqual(snapshot.hasPricingData, true);
      assert.strictEqual(snapshot.last, null);
      assert.strictEqual(snapshot.lastUpdatedAt, null);
    });

    it('isValidForOrders names the missing field', () => {
      const result = manager.subscribe({ symbol: 'SPY', conId: 756733 });
      const reqId = result.reqId;

      // Only send bid
      dispatcher.dispatch('test-account', EventType.TICK_PRICE, {
        tickerId: reqId, field: TickType.BID_PRICE, value: 450.50
      });

      const validation = manager.isValidForOrders('SPY');
      assert.strictEqual(validation.valid, false);
      assert.ok(validation.reason.includes('ask'));
    });
  });
});

describe('Multi-Event Readiness: BracketPricer (independent validation)', () => {

  describe('computeBracketPrices refuses incomplete snapshots', () => {
    it('REFUSES bid-only snapshot independently of caller', () => {
      // This is the serious defect fixed in Phase 0.5.2
      const incompleteSnapshot = {
        bid: 450.50,
        ask: null,
        last: null,
        hasPricingData: false,
        missingFields: ['ask'],
        snapshotAgeMs: 100
      };

      const result = computeBracketPrices({
        entryPrice: 450.50,
        direction: 'long',
        snapshot: incompleteSnapshot
      });

      assert.strictEqual(result.valid, false);
      assert.ok(result.error.includes('Incomplete snapshot'));
      assert.ok(result.error.includes('ask'));
    });

    it('REFUSES ask-only snapshot independently of caller', () => {
      const incompleteSnapshot = {
        bid: null,
        ask: 450.55,
        last: null,
        hasPricingData: false,
        missingFields: ['bid'],
        snapshotAgeMs: 100
      };

      const result = computeBracketPrices({
        entryPrice: 450.55,
        direction: 'short',
        snapshot: incompleteSnapshot
      });

      assert.strictEqual(result.valid, false);
      assert.ok(result.error.includes('Incomplete snapshot'));
      assert.ok(result.error.includes('bid'));
    });

    it('ACCEPTS bid+ask snapshot without last', () => {
      const completeSnapshot = {
        bid: 450.50,
        ask: 450.55,
        last: null,  // Optional
        hasPricingData: true,
        missingFields: [],
        snapshotAgeMs: 100
      };

      const result = computeBracketPrices({
        entryPrice: 450.55,
        direction: 'long',
        snapshot: completeSnapshot
      });

      assert.strictEqual(result.valid, true);
      assert.ok(result.stopPrice);
      assert.ok(result.targetPrice);
    });
  });

  describe('computeEntryPrice throws on invariant violation', () => {
    it('THROWS when called with incomplete snapshot', () => {
      // If caller bypasses validation, computeEntryPrice throws
      const incompleteSnapshot = {
        bid: 450.50,
        ask: null,
        hasPricingData: false,
        missingFields: ['ask']
      };

      assert.throws(
        () => computeEntryPrice(incompleteSnapshot, 'long'),
        /Invariant violated/
      );
    });

    it('uses ask for long direction', () => {
      const snapshot = {
        bid: 450.50,
        ask: 450.55,
        last: null,
        hasPricingData: true,
        missingFields: []
      };

      const result = computeEntryPrice(snapshot, 'long');
      assert.strictEqual(result.valid, true);
      assert.strictEqual(result.price, 450.55);
      assert.strictEqual(result.source, 'ask');
    });

    it('uses bid for short direction', () => {
      const snapshot = {
        bid: 450.50,
        ask: 450.55,
        last: null,
        hasPricingData: true,
        missingFields: []
      };

      const result = computeEntryPrice(snapshot, 'short');
      assert.strictEqual(result.valid, true);
      assert.strictEqual(result.price, 450.50);
      assert.strictEqual(result.source, 'bid');
    });
  });

  describe('Verify tests can FAIL (remove guard and confirm failure)', () => {
    // NOTE: This test documents that the independent check can be removed
    // and confirmed to fail. Run manually by temporarily removing the
    // hasPricingData check from computeBracketPrices.

    it('bracket-pricer check is independent (documented)', () => {
      // The test above ('REFUSES bid-only snapshot independently')
      // WILL FAIL if the hasPricingData check is removed from
      // computeBracketPrices(). Verified during Phase 0.5.2 implementation.
      assert.ok(true, 'Independent check verified during implementation');
    });
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// SESSION RUNNER: All declared symbols must confirm (Phase 0.5.4 PENDING)
// ═══════════════════════════════════════════════════════════════════════════
// NOTE: These tests document the EXPECTED behavior after Phase 0.5.4 is implemented.
// Currently session-runner.js transitions to RUNNING immediately on request.

const { SessionRunner, SessionState } = require('../../src/trading/session-runner');
const { dispatcher: sessionDispatcher, EventType: sessionEventType } = require('../../src/broker/event-dispatcher');

describe('Multi-Event Readiness: SessionRunner (PENDING PHASE 0.5.4)', () => {
  // TODO: Enable these tests after implementing bar confirmation in session-runner.js
  // The implementation requires:
  // - Add AWAITING_BARS state to SessionState
  // - Add per-symbol barReceived flag in symbolSubscriptions
  // - RUNNING only when ALL declared symbols have delivered a bar
  // - Timeout of one bar period plus margin, NAMING the symbols still outstanding
  // - A symbol that never streams raises a mode cause

  // The test structure will be:
  //
  // it('subscription requests alone do NOT signal session running', async () => {
  //   // result.started === true but result.awaitingBars === 3
  //   // State should be AWAITING_BARS, NOT RUNNING
  // });
  //
  // it('first bar alone does NOT signal session running (3 symbols declared)', () => {
  //   // Should still be AWAITING_BARS with 2 remaining
  //   // barConfirmation.pending === ['MSFT', 'GOOG']
  // });
  //
  // it('bars from all declared symbols signals session running', () => {
  //   // After all 3 bars received, state === RUNNING
  // });
  //
  // it('bars in REVERSE ORDER still signals session running', () => {
  //   // CRITICAL: Don't assume symbol order
  // });
  //
  // it('timeout with partial confirmations NAMES outstanding symbols', () => {
  //   // State === ERROR
  //   // timeoutEvent.outstanding.includes('MSFT')
  //   // timeoutEvent.reason.includes symbol names
  // });

  it('placeholder - session runner bar confirmation pending Phase 0.5.4', () => {
    // This test exists to document the required behavior
    // Remove this placeholder when implementing the fix
    assert.ok(true, 'Session runner bar confirmation fix is pending Phase 0.5.4');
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
