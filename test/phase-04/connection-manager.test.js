'use strict';

/**
 * Connection Manager Tests - Phase 4.2
 *
 * Tests the connection state machine and trading-enabled gate.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('assert');
const { ConnectionManager, ConnectionState, TradingPreconditions } = require('../../src/broker/connection-manager');

describe('ConnectionManager', () => {
  let manager;

  beforeEach(() => {
    manager = new ConnectionManager({ accountId: 'test-account' });
  });

  afterEach(() => {
    manager.reset();
  });

  describe('State Machine', () => {
    it('starts in disconnected state', () => {
      assert.strictEqual(manager.getState(), ConnectionState.DISCONNECTED);
      assert.strictEqual(manager.isReady(), false);
    });

    it('transitions through valid states', () => {
      // disconnected -> connecting
      manager.transition(ConnectionState.CONNECTING);
      assert.strictEqual(manager.getState(), ConnectionState.CONNECTING);

      // connecting -> connected
      manager.transition(ConnectionState.CONNECTED);
      assert.strictEqual(manager.getState(), ConnectionState.CONNECTED);

      // connected -> handshaking
      manager.transition(ConnectionState.HANDSHAKING);
      assert.strictEqual(manager.getState(), ConnectionState.HANDSHAKING);

      // handshaking -> ready
      manager.transition(ConnectionState.READY);
      assert.strictEqual(manager.getState(), ConnectionState.READY);
      assert.strictEqual(manager.isReady(), true);
    });

    it('rejects invalid transitions', () => {
      // Can't go from disconnected directly to ready
      assert.throws(() => {
        manager.transition(ConnectionState.READY);
      }, /Invalid state transition/);
    });

    it('tracks state history', () => {
      manager.transition(ConnectionState.CONNECTING);
      manager.transition(ConnectionState.CONNECTED);
      manager.transition(ConnectionState.DISCONNECTED);

      const history = manager.getStateHistory();
      assert.strictEqual(history.length, 3);
      assert.strictEqual(history[0].from, ConnectionState.DISCONNECTED);
      assert.strictEqual(history[0].to, ConnectionState.CONNECTING);
    });

    it('emits stateChange events', () => {
      let eventFired = false;
      manager.on('stateChange', (event) => {
        eventFired = true;
        assert.strictEqual(event.from, ConnectionState.DISCONNECTED);
        assert.strictEqual(event.to, ConnectionState.CONNECTING);
      });

      manager.transition(ConnectionState.CONNECTING);
      assert.strictEqual(eventFired, true);
    });
  });

  describe('Handshake Handling', () => {
    it('handles server version', () => {
      manager.transition(ConnectionState.CONNECTING);
      manager.transition(ConnectionState.CONNECTED);

      manager.handleServerVersion(176, '2026-08-31');

      const status = manager.getStatus();
      assert.strictEqual(status.handshake.serverVersion, 176);
      assert.strictEqual(manager.getState(), ConnectionState.HANDSHAKING);
    });

    it('handles nextValidId and transitions to ready', () => {
      manager.transition(ConnectionState.CONNECTING);
      manager.transition(ConnectionState.CONNECTED);
      manager.transition(ConnectionState.HANDSHAKING);

      manager.handleNextValidId(1001);

      assert.strictEqual(manager.getState(), ConnectionState.READY);
      assert.strictEqual(manager.getNextValidId(), 1001);
    });

    it('consumes and increments nextValidId', () => {
      manager.transition(ConnectionState.CONNECTING);
      manager.transition(ConnectionState.CONNECTED);
      manager.transition(ConnectionState.HANDSHAKING);
      manager.handleNextValidId(1001);

      const id1 = manager.consumeNextValidId();
      const id2 = manager.consumeNextValidId();

      assert.strictEqual(id1, 1001);
      assert.strictEqual(id2, 1002);
    });

    it('throws when consuming order ID before ready', () => {
      assert.throws(() => {
        manager.consumeNextValidId();
      }, /not ready/);
    });
  });

  describe('Readiness Gate', () => {
    it('assertReady throws when not ready', () => {
      assert.throws(() => {
        manager.assertReady();
      }, /Connection not ready/);
    });

    it('assertReady passes when ready', () => {
      manager.transition(ConnectionState.CONNECTING);
      manager.transition(ConnectionState.CONNECTED);
      manager.transition(ConnectionState.HANDSHAKING);
      manager.handleNextValidId(1001);

      // Should not throw
      manager.assertReady();
    });

    it('whenReady executes function only when ready', () => {
      assert.throws(() => {
        manager.whenReady(() => 'result');
      }, /Connection not ready/);

      manager.transition(ConnectionState.CONNECTING);
      manager.transition(ConnectionState.CONNECTED);
      manager.transition(ConnectionState.HANDSHAKING);
      manager.handleNextValidId(1001);

      const result = manager.whenReady(() => 'success');
      assert.strictEqual(result, 'success');
    });
  });

  describe('Trading Enabled Gate', () => {
    it('starts with all preconditions unmet', () => {
      assert.strictEqual(manager.isTradingEnabled(), false);

      const status = manager.getTradingGateStatus();
      assert.strictEqual(status.tradingEnabled, false);
      assert.ok(status.unmetConditions.length > 0);
    });

    it('tracks individual preconditions', () => {
      manager.setPrecondition(TradingPreconditions.ACCOUNT_VERIFIED, true, 'Account verified');

      const status = manager.getTradingGateStatus();
      assert.strictEqual(status.preconditions[TradingPreconditions.ACCOUNT_VERIFIED].met, true);
    });

    it('reports which preconditions are unmet', () => {
      const reason = manager.getTradingDisabledReason();
      assert.ok(reason !== null);
      assert.ok(reason.includes(TradingPreconditions.CONNECTION_READY));
    });

    it('trading becomes enabled when all preconditions met', () => {
      // Set all preconditions
      for (const name of Object.values(TradingPreconditions)) {
        manager.setPrecondition(name, true, 'Test');
      }

      assert.strictEqual(manager.isTradingEnabled(), true);
      assert.strictEqual(manager.getTradingDisabledReason(), null);
    });

    it('assertTradingEnabled throws when disabled', () => {
      assert.throws(() => {
        manager.assertTradingEnabled();
      }, /Trading disabled/);
    });

    it('whenTradingEnabled executes function only when enabled', () => {
      assert.throws(() => {
        manager.whenTradingEnabled(() => 'result');
      }, /Trading disabled/);

      // Enable trading
      for (const name of Object.values(TradingPreconditions)) {
        manager.setPrecondition(name, true, 'Test');
      }

      const result = manager.whenTradingEnabled(() => 'success');
      assert.strictEqual(result, 'success');
    });
  });

  describe('Requests Before Ready Impossible', () => {
    it('requests before ready are structurally impossible', () => {
      // This tests the exit criterion:
      // "Requests issued before `ready` are **structurally impossible**"

      const makeRequest = () => {
        manager.assertReady();
        return manager.consumeNextValidId();
      };

      // Before handshake complete - impossible
      assert.throws(makeRequest, /not ready/);

      // Still connecting - impossible
      manager.transition(ConnectionState.CONNECTING);
      assert.throws(makeRequest, /not ready/);

      // Connected but not handshake - impossible
      manager.transition(ConnectionState.CONNECTED);
      assert.throws(makeRequest, /not ready/);

      // Handshaking but no nextValidId - impossible
      manager.transition(ConnectionState.HANDSHAKING);
      assert.throws(makeRequest, /not ready/);

      // Only after handshake complete - possible
      manager.handleNextValidId(1001);
      const id = makeRequest();
      assert.strictEqual(id, 1001);
    });
  });
});
