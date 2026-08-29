'use strict';

/**
 * Phase 17.6: Session Verification Tests
 *
 * Verifies:
 * - Local state matches broker state at session close
 * - Trade visualization works correctly
 * - Real-time trade streaming
 * - Chart markers are generated correctly
 */

const {
  SessionVerificationError,
  PositionVerification,
  SessionCloseVerifier,
  TradeVisualizer,
  ChartTradeMarker,
  RealTimeTradeStream
} = require('../../src/control/session-verification');

describe('Phase 17.6: Session Verification', () => {
  describe('PositionVerification', () => {
    test('matches when local equals broker', () => {
      const verification = new PositionVerification('AAPL')
        .setLocal(100, 150.50)
        .setBroker(100, 150.50);

      expect(verification.matches).toBe(true);
      expect(verification.discrepancy).toBeNull();
    });

    test('mismatch when quantities differ', () => {
      const verification = new PositionVerification('AAPL')
        .setLocal(100, 150.50)
        .setBroker(90, 150.50);

      expect(verification.matches).toBe(false);
      expect(verification.discrepancy.quantityDiff).toBe(-10);
    });

    test('allows small cost difference due to rounding', () => {
      const verification = new PositionVerification('AAPL')
        .setLocal(100, 150.505)
        .setBroker(100, 150.509);

      expect(verification.matches).toBe(true);
    });

    test('mismatch when cost differs significantly', () => {
      const verification = new PositionVerification('AAPL')
        .setLocal(100, 150.50)
        .setBroker(100, 151.00);

      expect(verification.matches).toBe(false);
      expect(verification.discrepancy.costDiff).toBeCloseTo(0.50, 2);
    });

    test('handles null avg cost', () => {
      const verification = new PositionVerification('AAPL')
        .setLocal(100, null)
        .setBroker(100, null);

      expect(verification.matches).toBe(true);
    });

    test('toJSON returns complete state', () => {
      const verification = new PositionVerification('AAPL')
        .setLocal(100, 150.50)
        .setBroker(100, 150.50);

      const json = verification.toJSON();

      expect(json.symbol).toBe('AAPL');
      expect(json.local.quantity).toBe(100);
      expect(json.broker.quantity).toBe(100);
      expect(json.matches).toBe(true);
      expect(json.timestamp).toBeDefined();
    });
  });

  describe('SessionCloseVerifier', () => {
    let logs = [];
    let errors = [];
    let verifier;

    beforeEach(() => {
      logs = [];
      errors = [];
      verifier = new SessionCloseVerifier({
        onLog: msg => logs.push(msg),
        onError: msg => errors.push(msg)
      });
    });

    test('verifies single position match', () => {
      verifier.startVerification('SESSION-001');

      const result = verifier.verifyPosition(
        'AAPL',
        { quantity: 100, avgCost: 150.00 },
        { quantity: 100, avgCost: 150.00 }
      );

      expect(result.matches).toBe(true);
      expect(logs.some(l => l.includes('MATCH'))).toBe(true);
    });

    test('verifies single position mismatch', () => {
      verifier.startVerification('SESSION-001');

      const result = verifier.verifyPosition(
        'AAPL',
        { quantity: 100, avgCost: 150.00 },
        { quantity: 50, avgCost: 150.00 }
      );

      expect(result.matches).toBe(false);
      expect(errors.some(l => l.includes('MISMATCH'))).toBe(true);
    });

    test('verifies all positions - all match', () => {
      verifier.startVerification('SESSION-001');

      const summary = verifier.verifyAllPositions(
        { AAPL: { quantity: 100 }, GOOG: { quantity: -50 } },
        { AAPL: { quantity: 100 }, GOOG: { quantity: -50 } }
      );

      expect(summary.allMatch).toBe(true);
      expect(summary.totalPositions).toBe(2);
      expect(summary.matchedPositions).toBe(2);
      expect(summary.mismatchedPositions).toBe(0);
    });

    test('verifies all positions - some mismatch', () => {
      verifier.startVerification('SESSION-001');

      const summary = verifier.verifyAllPositions(
        { AAPL: { quantity: 100 }, GOOG: { quantity: -50 } },
        { AAPL: { quantity: 100 }, GOOG: { quantity: -40 } }
      );

      expect(summary.allMatch).toBe(false);
      expect(summary.mismatchedPositions).toBe(1);
      expect(summary.mismatches[0].symbol).toBe('GOOG');
    });

    test('handles position only in local', () => {
      verifier.startVerification('SESSION-001');

      const summary = verifier.verifyAllPositions(
        { AAPL: { quantity: 100 } },
        {}
      );

      expect(summary.allMatch).toBe(false);
      expect(summary.mismatchedPositions).toBe(1);
    });

    test('handles position only in broker', () => {
      verifier.startVerification('SESSION-001');

      const summary = verifier.verifyAllPositions(
        {},
        { AAPL: { quantity: 100 } }
      );

      expect(summary.allMatch).toBe(false);
      expect(summary.mismatchedPositions).toBe(1);
    });

    test('finalize returns summary on success', () => {
      verifier.startVerification('SESSION-001');
      verifier.verifyPosition('AAPL', { quantity: 0 }, { quantity: 0 });

      const summary = verifier.finalize(false);

      expect(summary.allMatch).toBe(true);
      expect(summary.sessionId).toBe('SESSION-001');
    });

    test('finalize throws on mismatch when requested', () => {
      verifier.startVerification('SESSION-001');
      verifier.verifyPosition('AAPL', { quantity: 100 }, { quantity: 50 });

      expect(() => verifier.finalize(true))
        .toThrow(SessionVerificationError);
    });

    test('finalize does not throw when throwOnMismatch=false', () => {
      verifier.startVerification('SESSION-001');
      verifier.verifyPosition('AAPL', { quantity: 100 }, { quantity: 50 });

      const summary = verifier.finalize(false);

      expect(summary.allMatch).toBe(false);
    });

    test('supports Map inputs', () => {
      verifier.startVerification('SESSION-001');

      const localMap = new Map([['AAPL', { quantity: 100 }]]);
      const brokerMap = new Map([['AAPL', { quantity: 100 }]]);

      const summary = verifier.verifyAllPositions(localMap, brokerMap);

      expect(summary.allMatch).toBe(true);
    });
  });

  describe('TradeVisualizer', () => {
    let visualizer;
    let logs = [];
    let emittedTrades = [];

    beforeEach(() => {
      logs = [];
      emittedTrades = [];
      visualizer = new TradeVisualizer({
        onLog: msg => logs.push(msg),
        onTrade: trade => emittedTrades.push(trade)
      });
    });

    test('emits trade events', () => {
      visualizer.emitTrade({
        symbol: 'AAPL',
        side: 'buy',
        quantity: 100,
        price: 150.00
      });

      expect(emittedTrades.length).toBe(1);
      expect(emittedTrades[0].symbol).toBe('AAPL');
      expect(emittedTrades[0].visualTimestamp).toBeDefined();
    });

    test('logs trade', () => {
      visualizer.emitTrade({
        symbol: 'AAPL',
        side: 'buy',
        quantity: 100,
        price: 150.00
      });

      expect(logs.some(l => l.includes('buy 100 AAPL'))).toBe(true);
    });

    test('notifies subscribers', () => {
      const received = [];
      visualizer.subscribe(trade => received.push(trade));

      visualizer.emitTrade({
        symbol: 'AAPL',
        side: 'buy',
        quantity: 100,
        price: 150.00
      });

      expect(received.length).toBe(1);
      expect(received[0].symbol).toBe('AAPL');
    });

    test('unsubscribe works', () => {
      const received = [];
      const unsubscribe = visualizer.subscribe(trade => received.push(trade));

      visualizer.emitTrade({ symbol: 'AAPL', side: 'buy', quantity: 100, price: 150.00 });
      unsubscribe();
      visualizer.emitTrade({ symbol: 'GOOG', side: 'buy', quantity: 50, price: 100.00 });

      expect(received.length).toBe(1);
      expect(received[0].symbol).toBe('AAPL');
    });

    test('tracks all trades', () => {
      visualizer.emitTrade({ symbol: 'AAPL', side: 'buy', quantity: 100, price: 150.00 });
      visualizer.emitTrade({ symbol: 'GOOG', side: 'sell', quantity: 50, price: 100.00 });

      expect(visualizer.getTradeCount()).toBe(2);
      expect(visualizer.getTrades().length).toBe(2);
    });

    test('clear removes all trades', () => {
      visualizer.emitTrade({ symbol: 'AAPL', side: 'buy', quantity: 100, price: 150.00 });
      visualizer.clear();

      expect(visualizer.getTradeCount()).toBe(0);
    });

    test('handles listener errors gracefully', () => {
      visualizer.subscribe(() => { throw new Error('Listener failed'); });

      // Should not throw
      expect(() => visualizer.emitTrade({
        symbol: 'AAPL',
        side: 'buy',
        quantity: 100,
        price: 150.00
      })).not.toThrow();

      expect(logs.some(l => l.includes('Listener error'))).toBe(true);
    });
  });

  describe('ChartTradeMarker', () => {
    test('creates buy marker below bar', () => {
      const marker = ChartTradeMarker.createMarker({
        timestamp: 1234567890,
        side: 'buy',
        quantity: 100,
        action: 'entry'
      });

      expect(marker.position).toBe('belowBar');
      expect(marker.color).toBe('#26a69a'); // Green
      expect(marker.shape).toBe('arrowUp');
      expect(marker.text).toBe('BUY 100');
    });

    test('creates sell marker above bar', () => {
      const marker = ChartTradeMarker.createMarker({
        timestamp: 1234567890,
        side: 'sell',
        quantity: 50,
        action: 'exit'
      });

      expect(marker.position).toBe('aboveBar');
      expect(marker.color).toBe('#ef5350'); // Red
      expect(marker.shape).toBe('arrowDown');
      expect(marker.text).toBe('SELL 50');
    });

    test('creates multiple markers', () => {
      const trades = [
        { timestamp: 1, side: 'buy', quantity: 100, action: 'entry' },
        { timestamp: 2, side: 'sell', quantity: 100, action: 'exit' }
      ];

      const markers = ChartTradeMarker.createMarkers(trades);

      expect(markers.length).toBe(2);
      expect(markers[0].text).toBe('BUY 100');
      expect(markers[1].text).toBe('SELL 100');
    });
  });

  describe('RealTimeTradeStream', () => {
    let stream;
    let logs = [];

    beforeEach(() => {
      logs = [];
      stream = new RealTimeTradeStream({
        onLog: msg => logs.push(msg)
      });
    });

    test('starts and ends session', () => {
      stream.startSession('TEST-001');
      expect(stream.isActive()).toBe(true);

      const summary = stream.endSession({});
      expect(stream.isActive()).toBe(false);
      expect(summary.sessionId).toBe('TEST-001');
    });

    test('processes trades and updates positions', () => {
      stream.startSession('TEST-001');

      stream.processTrade({
        symbol: 'AAPL',
        side: 'buy',
        quantity: 100,
        price: 150.00
      });

      const positions = stream.getPositions();
      expect(positions.get('AAPL').quantity).toBe(100);
    });

    test('accumulates position on multiple buys', () => {
      stream.startSession('TEST-001');

      stream.processTrade({ symbol: 'AAPL', side: 'buy', quantity: 100, price: 150.00 });
      stream.processTrade({ symbol: 'AAPL', side: 'buy', quantity: 50, price: 155.00 });

      const positions = stream.getPositions();
      expect(positions.get('AAPL').quantity).toBe(150);
    });

    test('reduces position on sell', () => {
      stream.startSession('TEST-001');

      stream.processTrade({ symbol: 'AAPL', side: 'buy', quantity: 100, price: 150.00 });
      stream.processTrade({ symbol: 'AAPL', side: 'sell', quantity: 30, price: 155.00 });

      const positions = stream.getPositions();
      expect(positions.get('AAPL').quantity).toBe(70);
    });

    test('goes short on selling more than long', () => {
      stream.startSession('TEST-001');

      stream.processTrade({ symbol: 'AAPL', side: 'buy', quantity: 100, price: 150.00 });
      stream.processTrade({ symbol: 'AAPL', side: 'sell', quantity: 150, price: 155.00 });

      const positions = stream.getPositions();
      expect(positions.get('AAPL').quantity).toBe(-50);
    });

    test('verifies against broker on end', () => {
      stream.startSession('TEST-001');
      stream.processTrade({ symbol: 'AAPL', side: 'buy', quantity: 100, price: 150.00 });

      const summary = stream.endSession({
        AAPL: { quantity: 100 }
      });

      expect(summary.allMatch).toBe(true);
    });

    test('detects mismatch on end', () => {
      stream.startSession('TEST-001');
      stream.processTrade({ symbol: 'AAPL', side: 'buy', quantity: 100, price: 150.00 });

      const summary = stream.endSession({
        AAPL: { quantity: 50 } // Broker has different quantity
      });

      expect(summary.allMatch).toBe(false);
    });

    test('throws when processing trade without session', () => {
      expect(() => stream.processTrade({
        symbol: 'AAPL',
        side: 'buy',
        quantity: 100,
        price: 150.00
      })).toThrow(SessionVerificationError);
    });

    test('throws when ending non-existent session', () => {
      expect(() => stream.endSession({}))
        .toThrow(SessionVerificationError);
    });

    test('provides access to visualizer', () => {
      const visualizer = stream.getVisualizer();
      expect(visualizer).toBeInstanceOf(TradeVisualizer);
    });

    test('emits trades to visualizer', () => {
      stream.startSession('TEST-001');

      const received = [];
      stream.getVisualizer().subscribe(trade => received.push(trade));

      stream.processTrade({ symbol: 'AAPL', side: 'buy', quantity: 100, price: 150.00 });

      expect(received.length).toBe(1);
      expect(received[0].symbol).toBe('AAPL');
      expect(received[0].sessionId).toBe('TEST-001');
      expect(received[0].positionAfter).toBe(100);
    });
  });

  describe('Integration: Full session flow', () => {
    test('complete session with multiple trades and verification', () => {
      const logs = [];
      const stream = new RealTimeTradeStream({
        onLog: msg => logs.push(msg)
      });

      // Start session
      stream.startSession('INTEGRATION-001');

      // Simulate trading
      const trades = [
        { symbol: 'AAPL', side: 'buy', quantity: 100, price: 150.00 },
        { symbol: 'GOOG', side: 'buy', quantity: 50, price: 100.00 },
        { symbol: 'AAPL', side: 'sell', quantity: 30, price: 155.00 },
        { symbol: 'MSFT', side: 'buy', quantity: 200, price: 300.00 },
        { symbol: 'GOOG', side: 'sell', quantity: 50, price: 105.00 }
      ];

      for (const trade of trades) {
        stream.processTrade(trade);
      }

      // Check positions before verification
      const positions = stream.getPositions();
      expect(positions.get('AAPL').quantity).toBe(70);
      expect(positions.get('GOOG').quantity).toBe(0);
      expect(positions.get('MSFT').quantity).toBe(200);

      // End session with matching broker positions
      const summary = stream.endSession({
        AAPL: { quantity: 70 },
        GOOG: { quantity: 0 },
        MSFT: { quantity: 200 }
      });

      expect(summary.allMatch).toBe(true);
      expect(summary.totalPositions).toBe(3);
      expect(stream.getVisualizer().getTradeCount()).toBe(5);
    });

    test('session with chart markers', () => {
      const stream = new RealTimeTradeStream();
      stream.startSession('MARKER-TEST');

      const receivedTrades = [];
      stream.getVisualizer().subscribe(trade => receivedTrades.push(trade));

      stream.processTrade({ symbol: 'AAPL', side: 'buy', quantity: 100, price: 150.00, action: 'entry', timestamp: 1 });
      stream.processTrade({ symbol: 'AAPL', side: 'sell', quantity: 100, price: 155.00, action: 'exit', timestamp: 2 });

      stream.endSession({ AAPL: { quantity: 0 } });

      // Generate chart markers
      const markers = ChartTradeMarker.createMarkers(receivedTrades);

      expect(markers.length).toBe(2);
      expect(markers[0].position).toBe('belowBar');
      expect(markers[1].position).toBe('aboveBar');
    });
  });
});
