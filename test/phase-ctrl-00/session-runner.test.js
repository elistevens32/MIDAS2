'use strict';

/**
 * Session Runner Tests - Phase 1
 *
 * Tests trading session wiring:
 * - Real-time bar subscription
 * - Bar-close evaluation
 * - Order handler wiring
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('assert');
const { SessionRunner, SessionState } = require('../../src/trading/session-runner');
const { dispatcher, EventType } = require('../../src/broker/event-dispatcher');
const { MARKET_DATA_TYPES } = require('../../src/broker/market-data-type');
const clock = require('../../src/core/clock');

describe('SessionRunner', () => {
  let runner;
  let originalNow;

  beforeEach(() => {
    runner = new SessionRunner({
      accountId: 'test-account',
      symbols: [{ symbol: 'SPY', conId: 756733 }]
    });
    runner.init({});
    originalNow = clock.now;
  });

  afterEach(() => {
    runner.unregisterHandlers();
    runner.reset();
    clock.now = originalNow;
  });

  describe('Lifecycle', () => {
    it('starts in CREATED state', () => {
      assert.strictEqual(runner.state, SessionState.CREATED);
    });

    it('transitions to RUNNING on successful start', async () => {
      // Mock IBKR functions
      let realTimeBarsRequested = false;

      const result = await runner.start({
        requestRealTimeBars: () => { realTimeBarsRequested = true; },
        requestMktData: () => {},
        requestMarketDataType: () => {
          // Simulate live market data
          setImmediate(() => {
            dispatcher.dispatch('test-account', EventType.MARKET_DATA_TYPE, {
              reqId: 1,
              marketDataType: MARKET_DATA_TYPES.LIVE
            });
          });
        }
      });

      assert.strictEqual(result.started, true);
      assert.strictEqual(runner.state, SessionState.RUNNING);
      assert.strictEqual(realTimeBarsRequested, true);
    });

    it('fails to start with delayed market data (HARD GATE)', async () => {
      const result = await runner.start({
        requestRealTimeBars: () => {},
        requestMktData: () => {},
        requestMarketDataType: () => {
          setImmediate(() => {
            dispatcher.dispatch('test-account', EventType.MARKET_DATA_TYPE, {
              reqId: 1,
              marketDataType: MARKET_DATA_TYPES.DELAYED
            });
          });
        }
      });

      assert.strictEqual(result.started, false);
      assert.ok(result.reason.includes('gate failed'));
      assert.strictEqual(runner.state, SessionState.ERROR);
    });

    it('stops cleanly', async () => {
      // Start first
      await runner.start({
        requestRealTimeBars: () => {},
        requestMktData: () => {},
        requestMarketDataType: () => {
          setImmediate(() => {
            dispatcher.dispatch('test-account', EventType.MARKET_DATA_TYPE, {
              reqId: 1,
              marketDataType: MARKET_DATA_TYPES.LIVE
            });
          });
        }
      });

      let barsCancelled = false;
      const result = runner.stop({
        cancelRealTimeBars: () => { barsCancelled = true; },
        cancelMktData: () => {}
      });

      assert.strictEqual(result.stopped, true);
      assert.strictEqual(runner.state, SessionState.STOPPED);
      assert.strictEqual(barsCancelled, true);
    });
  });

  describe('Bar-Close Evaluation', () => {
    it('receives real-time bars', async () => {
      // Start session
      await runner.start({
        requestRealTimeBars: () => {},
        requestMktData: () => {},
        requestMarketDataType: () => {
          setImmediate(() => {
            dispatcher.dispatch('test-account', EventType.MARKET_DATA_TYPE, {
              reqId: 1,
              marketDataType: MARKET_DATA_TYPES.LIVE
            });
          });
        }
      });

      // Simulate real-time bar
      dispatcher.dispatch('test-account', EventType.REALTIME_BAR, {
        reqId: 2000, // First reqId for real-time bars
        time: Math.floor(Date.now() / 1000),
        open: 450.00,
        high: 450.50,
        low: 449.80,
        close: 450.25,
        volume: 1000,
        wap: 450.15,
        count: 50
      });

      assert.strictEqual(runner.metrics.barsReceived, 1);
    });

    it('evaluates pipeline on bar close', async () => {
      let pipelineEvaluated = false;
      let evaluatedSymbol = null;

      const mockPipeline = {
        evaluate: ({ symbol, conId, barTimestamp }) => {
          pipelineEvaluated = true;
          evaluatedSymbol = symbol;
          return { outcome: 'no_signal' };
        }
      };

      runner.init({ pipeline: mockPipeline });

      await runner.start({
        requestRealTimeBars: () => {},
        requestMktData: () => {},
        requestMarketDataType: () => {
          setImmediate(() => {
            dispatcher.dispatch('test-account', EventType.MARKET_DATA_TYPE, {
              reqId: 1,
              marketDataType: MARKET_DATA_TYPES.LIVE
            });
          });
        }
      });

      // Simulate bar close
      dispatcher.dispatch('test-account', EventType.REALTIME_BAR, {
        reqId: 2000,
        time: Math.floor(Date.now() / 1000),
        open: 450.00,
        high: 450.50,
        low: 449.80,
        close: 450.25,
        volume: 1000,
        wap: 450.15,
        count: 50
      });

      assert.strictEqual(pipelineEvaluated, true);
      assert.strictEqual(evaluatedSymbol, 'SPY');
      assert.strictEqual(runner.metrics.evaluations, 1);
    });
  });

  describe('Order Handler Wiring (Phase 1.3)', () => {
    it('handlers are registered', () => {
      runner.registerHandlers();

      const status = runner.getHandlerStatus();
      assert.strictEqual(status.handlersRegistered, true);
      assert.strictEqual(status.hasOrderStatusHandler, true);
      assert.strictEqual(status.hasExecDetailsHandler, true);
      assert.strictEqual(status.hasOpenOrderHandler, true);
    });

    it('ORDER_STATUS event reaches handler', async () => {
      let statusReceived = false;
      let receivedOrderId = null;

      const mockOrderManager = {
        handleStatusUpdate: (params) => {
          statusReceived = true;
          receivedOrderId = params.clientOrderId;
        }
      };

      runner.init({ orderManager: mockOrderManager });
      runner.registerHandlers();
      runner.state = SessionState.RUNNING; // Skip full start

      // Simulate order status event
      dispatcher.dispatch('test-account', EventType.ORDER_STATUS, {
        orderId: 12345,
        status: 'Filled',
        filled: 100,
        remaining: 0,
        avgFillPrice: 450.25
      });

      assert.strictEqual(statusReceived, true);
      assert.strictEqual(receivedOrderId, 12345);
    });

    it('EXEC_DETAILS event reaches handler', async () => {
      let fillReceived = false;
      let receivedExecId = null;

      const mockOrderManager = {
        handleFill: (params) => {
          fillReceived = true;
          receivedExecId = params.executionId;
        }
      };

      runner.init({ orderManager: mockOrderManager });
      runner.registerHandlers();
      runner.state = SessionState.RUNNING;

      // Simulate exec details event
      dispatcher.dispatch('test-account', EventType.EXEC_DETAILS, {
        reqId: 1,
        contract: { symbol: 'SPY' },
        execution: {
          execId: 'E123456',
          orderId: 12345,
          shares: 100,
          price: 450.25,
          side: 'BOT',
          time: '20260901 10:30:00'
        }
      });

      assert.strictEqual(fillReceived, true);
      assert.strictEqual(receivedExecId, 'E123456');
    });

    it('OPEN_ORDER event reaches handler', async () => {
      let ackReceived = false;
      let receivedOrderId = null;

      const mockOrderManager = {
        handleAck: (clientOrderId, brokerId) => {
          ackReceived = true;
          receivedOrderId = clientOrderId;
        }
      };

      runner.init({ orderManager: mockOrderManager });
      runner.registerHandlers();
      runner.state = SessionState.RUNNING;

      // Simulate open order event
      dispatcher.dispatch('test-account', EventType.OPEN_ORDER, {
        orderId: 12345,
        contract: { symbol: 'SPY' },
        order: { action: 'BUY', totalQuantity: 100 },
        orderState: { status: 'Submitted' }
      });

      assert.strictEqual(ackReceived, true);
      assert.strictEqual(receivedOrderId, 12345);
    });
  });

  describe('Status', () => {
    it('reports correct status', async () => {
      await runner.start({
        requestRealTimeBars: () => {},
        requestMktData: () => {},
        requestMarketDataType: () => {
          setImmediate(() => {
            dispatcher.dispatch('test-account', EventType.MARKET_DATA_TYPE, {
              reqId: 1,
              marketDataType: MARKET_DATA_TYPES.LIVE
            });
          });
        }
      });

      const status = runner.getStatus();
      assert.strictEqual(status.isRunning, true);
      assert.strictEqual(status.accountId, 'test-account');
      assert.ok(status.subscriptions.includes('SPY'));
    });
  });
});
