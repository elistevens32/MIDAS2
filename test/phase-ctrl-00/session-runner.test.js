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

    it('transitions to AWAITING_BARS on start, RUNNING on first bar', async () => {
      // Mock IBKR functions
      let realTimeBarsRequested = false;

      const result = await runner.start({
        requestRealTimeBars: () => { realTimeBarsRequested = true; },
        requestMarketDataType: () => {},
        requestMktData: (reqId) => {
          // Simulate live market data
          setImmediate(() => {
            dispatcher.dispatch('test-account', EventType.MARKET_DATA_TYPE, {
              reqId,
              marketDataType: MARKET_DATA_TYPES.LIVE
            });
          });
        }
      });

      assert.strictEqual(result.started, true);
      // Phase 0.5.4: Now starts in AWAITING_BARS, not RUNNING
      assert.strictEqual(runner.state, SessionState.AWAITING_BARS);
      assert.strictEqual(realTimeBarsRequested, true);

      // Simulate first bar - should transition to RUNNING
      dispatcher.dispatch('test-account', EventType.REALTIME_BAR, {
        reqId: 2000,
        time: Math.floor(Date.now() / 1000),
        open: 450.00, high: 450.50, low: 449.80, close: 450.25,
        volume: 1000, wap: 450.15, count: 50
      });

      assert.strictEqual(runner.state, SessionState.RUNNING);
    });

    it('fails to start with delayed market data (HARD GATE)', async () => {
      const result = await runner.start({
        requestRealTimeBars: () => {},
        requestMarketDataType: () => {},
        requestMktData: (reqId) => {
          setImmediate(() => {
            dispatcher.dispatch('test-account', EventType.MARKET_DATA_TYPE, {
              reqId,
              marketDataType: MARKET_DATA_TYPES.DELAYED
            });
          });
        }
      });

      assert.strictEqual(result.started, false);
      assert.ok(result.reason.includes('gate failed'));
      assert.strictEqual(runner.state, SessionState.ERROR);
    });

    it('stops cleanly from AWAITING_BARS', async () => {
      // Start (will be in AWAITING_BARS state)
      await runner.start({
        requestRealTimeBars: () => {},
        requestMarketDataType: () => {},
        requestMktData: (reqId) => {
          setImmediate(() => {
            dispatcher.dispatch('test-account', EventType.MARKET_DATA_TYPE, {
              reqId,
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

    it('stops cleanly from RUNNING', async () => {
      await runner.start({
        requestRealTimeBars: () => {},
        requestMarketDataType: () => {},
        requestMktData: (reqId) => {
          setImmediate(() => {
            dispatcher.dispatch('test-account', EventType.MARKET_DATA_TYPE, {
              reqId,
              marketDataType: MARKET_DATA_TYPES.LIVE
            });
          });
        }
      });

      // Simulate first bar to get to RUNNING state
      dispatcher.dispatch('test-account', EventType.REALTIME_BAR, {
        reqId: 2000,
        time: Math.floor(Date.now() / 1000),
        open: 450.00, high: 450.50, low: 449.80, close: 450.25,
        volume: 1000, wap: 450.15, count: 50
      });

      assert.strictEqual(runner.state, SessionState.RUNNING);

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
    it('receives real-time bars (first bar confirms subscription)', async () => {
      // Start session
      await runner.start({
        requestRealTimeBars: () => {},
        requestMarketDataType: () => {},
        requestMktData: (reqId) => {
          setImmediate(() => {
            dispatcher.dispatch('test-account', EventType.MARKET_DATA_TYPE, {
              reqId,
              marketDataType: MARKET_DATA_TYPES.LIVE
            });
          });
        }
      });

      // Simulate real-time bar (first bar confirms subscription)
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
      // Phase 0.5.4: First bar should transition to RUNNING
      assert.strictEqual(runner.state, SessionState.RUNNING);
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
        requestMarketDataType: () => {},
        requestMktData: (reqId) => {
          setImmediate(() => {
            dispatcher.dispatch('test-account', EventType.MARKET_DATA_TYPE, {
              reqId,
              marketDataType: MARKET_DATA_TYPES.LIVE
            });
          });
        }
      });

      // Phase 0.5.4: First bar confirms subscription and evaluates pipeline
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
    it('reports correct status after first bar', async () => {
      await runner.start({
        requestRealTimeBars: () => {},
        requestMarketDataType: () => {},
        requestMktData: (reqId) => {
          setImmediate(() => {
            dispatcher.dispatch('test-account', EventType.MARKET_DATA_TYPE, {
              reqId,
              marketDataType: MARKET_DATA_TYPES.LIVE
            });
          });
        }
      });

      // Phase 0.5.4: Need first bar to transition to RUNNING
      dispatcher.dispatch('test-account', EventType.REALTIME_BAR, {
        reqId: 2000,
        time: Math.floor(Date.now() / 1000),
        open: 450.00, high: 450.50, low: 449.80, close: 450.25,
        volume: 1000, wap: 450.15, count: 50
      });

      const status = runner.getStatus();
      assert.strictEqual(status.isRunning, true);
      assert.strictEqual(status.accountId, 'test-account');
      assert.ok(status.subscriptions.includes('SPY'));
      // Phase 0.5.4: Bar confirmation status included
      assert.strictEqual(status.barConfirmation.allConfirmed, true);
    });

    it('reports AWAITING_BARS status before first bar', async () => {
      await runner.start({
        requestRealTimeBars: () => {},
        requestMarketDataType: () => {},
        requestMktData: (reqId) => {
          setImmediate(() => {
            dispatcher.dispatch('test-account', EventType.MARKET_DATA_TYPE, {
              reqId,
              marketDataType: MARKET_DATA_TYPES.LIVE
            });
          });
        }
      });

      const status = runner.getStatus();
      assert.strictEqual(status.isRunning, false);
      assert.strictEqual(status.isAwaitingBars, true);
      assert.strictEqual(status.barConfirmation.allConfirmed, false);
      assert.ok(status.barConfirmation.pending.includes('SPY'));
    });
  });
});
