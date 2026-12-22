'use strict';

/**
 * Message Classifier Tests - Phase 4.5
 *
 * Tests IBKR error code classification and farm status parsing.
 */

const { describe, it } = require('node:test');
const assert = require('assert');
const {
  classify,
  parseFarmStatus,
  isConnectionCode,
  isFarmCode,
  requiresAction,
  isKnownCode,
  MessageClass,
  Action
} = require('../../src/broker/message-classifier');

describe('MessageClassifier', () => {
  describe('classify', () => {
    it('classifies connection lost (1100)', () => {
      const result = classify(1100, 'Connectivity lost');

      assert.strictEqual(result.code, 1100);
      assert.strictEqual(result.class, MessageClass.CONNECTION_LOST);
      assert.strictEqual(result.action, Action.REDUCE_ONLY);
      assert.strictEqual(result.known, true);
    });

    it('classifies connection restored with data loss (1101)', () => {
      const result = classify(1101, 'Connectivity restored - data lost');

      assert.strictEqual(result.class, MessageClass.CONNECTION_RESTORED);
      assert.strictEqual(result.action, Action.RESUBSCRIBE);
    });

    it('classifies connection restored with data maintained (1102)', () => {
      const result = classify(1102, 'Connectivity restored - data maintained');

      assert.strictEqual(result.class, MessageClass.CONNECTION_RESTORED);
      assert.strictEqual(result.action, Action.RESUME);
    });

    it('classifies farm OK (2104)', () => {
      const result = classify(2104, 'Market data farm connection is OK:usfarm');

      assert.strictEqual(result.class, MessageClass.FARM_OK);
      assert.strictEqual(result.action, Action.LOG_INFO);
    });

    it('classifies farm broken (2103)', () => {
      const result = classify(2103, 'Market data farm connection is broken:usfarm');

      assert.strictEqual(result.class, MessageClass.FARM_BROKEN);
      assert.strictEqual(result.action, Action.LOG_WARNING);
    });

    it('classifies client ID conflict (326)', () => {
      const result = classify(326, 'Client ID already in use');

      assert.strictEqual(result.class, MessageClass.CLIENT_ID_CONFLICT);
      assert.strictEqual(result.action, Action.RETRY);
    });

    it('classifies connection refused (502)', () => {
      const result = classify(502, "Couldn't connect to TWS");

      assert.strictEqual(result.class, MessageClass.CONNECTION_LOST);
      assert.strictEqual(result.action, Action.RECONNECT);
    });

    it('classifies order rejection (201)', () => {
      const result = classify(201, 'Order rejected');

      assert.strictEqual(result.class, MessageClass.ORDER_REJECTED);
      assert.strictEqual(result.action, Action.LOG_ERROR);
    });

    it('classifies rate limiting (162)', () => {
      const result = classify(162, 'Historical data request pacing violation');

      assert.strictEqual(result.class, MessageClass.RATE_LIMITED);
      assert.strictEqual(result.action, Action.BACKOFF);
    });

    it('classifies unknown codes with ALERT action', () => {
      // Use a code that's definitely not in the map
      const result = classify(99999, 'Unknown error');

      assert.strictEqual(result.class, MessageClass.UNKNOWN);
      assert.strictEqual(result.action, Action.ALERT);
      assert.strictEqual(result.known, false);
    });
  });

  describe('Unknown codes MUST alert', () => {
    it('unknown codes always require alert - never silent', () => {
      // This tests the exit criterion:
      // "An unrecognised IBKR error code is logged and alerted, never silently ignored"

      const unknownCodes = [12345, 98765, 11111];

      for (const code of unknownCodes) {
        const result = classify(code, 'Unknown message');

        assert.strictEqual(result.class, MessageClass.UNKNOWN, `Code ${code} should be UNKNOWN`);
        assert.strictEqual(result.action, Action.ALERT, `Code ${code} MUST trigger ALERT`);
        assert.strictEqual(result.known, false, `Code ${code} should not be known`);
      }
    });
  });

  describe('parseFarmStatus', () => {
    it('parses farm OK status', () => {
      const result = parseFarmStatus('Market data farm connection is OK:usfarm');

      assert.ok(result);
      assert.strictEqual(result.status, 'ok');
      assert.strictEqual(result.farmName, 'usfarm');
      assert.strictEqual(result.isOk, true);
    });

    it('parses farm broken status', () => {
      const result = parseFarmStatus('Market data farm connection is broken:ushmds');

      assert.ok(result);
      assert.strictEqual(result.status, 'broken');
      assert.strictEqual(result.farmName, 'ushmds');
      assert.strictEqual(result.isOk, false);
    });

    it('parses farm inactive status', () => {
      const result = parseFarmStatus('HMDS data farm connection is inactive:cashfarm');

      assert.ok(result);
      assert.strictEqual(result.status, 'inactive');
      assert.strictEqual(result.farmName, 'cashfarm');
      assert.strictEqual(result.isOk, false);
    });

    it('returns null for non-farm messages', () => {
      const result = parseFarmStatus('Some other error message');
      assert.strictEqual(result, null);
    });
  });

  describe('isConnectionCode', () => {
    it('identifies connection codes', () => {
      assert.strictEqual(isConnectionCode(1100), true);
      assert.strictEqual(isConnectionCode(1101), true);
      assert.strictEqual(isConnectionCode(1102), true);
      assert.strictEqual(isConnectionCode(502), true);
    });

    it('rejects non-connection codes', () => {
      assert.strictEqual(isConnectionCode(2104), false);
      assert.strictEqual(isConnectionCode(326), false);
      assert.strictEqual(isConnectionCode(201), false);
    });
  });

  describe('isFarmCode', () => {
    it('identifies farm codes', () => {
      assert.strictEqual(isFarmCode(2104), true);
      assert.strictEqual(isFarmCode(2106), true);
      assert.strictEqual(isFarmCode(2103), true);
      assert.strictEqual(isFarmCode(2105), true);
    });

    it('rejects non-farm codes', () => {
      assert.strictEqual(isFarmCode(1100), false);
      assert.strictEqual(isFarmCode(326), false);
      assert.strictEqual(isFarmCode(502), false);
    });
  });

  describe('requiresAction', () => {
    it('returns true for codes requiring action', () => {
      assert.strictEqual(requiresAction(1100), true); // REDUCE_ONLY
      assert.strictEqual(requiresAction(505), true);  // ALERT
    });

    it('returns true for unknown codes', () => {
      assert.strictEqual(requiresAction(99999), true);
    });

    it('returns false for info codes', () => {
      assert.strictEqual(requiresAction(2104), false); // LOG_INFO
    });
  });

  describe('isKnownCode', () => {
    it('identifies known codes', () => {
      assert.strictEqual(isKnownCode(1100), true);
      assert.strictEqual(isKnownCode(326), true);
      assert.strictEqual(isKnownCode(502), true);
      assert.strictEqual(isKnownCode(2104), true);
    });

    it('identifies unknown codes', () => {
      assert.strictEqual(isKnownCode(99999), false);
      assert.strictEqual(isKnownCode(12345), false);
    });
  });
});
