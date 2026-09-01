'use strict';

/**
 * Test Adapter - Phase 2
 *
 * In-process test adapter for isolation verification. Implements the full
 * adapter interface without touching the network.
 *
 * CRITICAL DESIGN DECISIONS:
 * 1. NEVER touches the network
 * 2. NEVER instantiated outside tests
 * 3. Maintains independent position and order state
 * 4. Supports deliberate failure injection
 * 5. Registered as type 'test' with enabled=0 in production
 */

const EventEmitter = require('events');
const clock = require('../core/clock');
const resourceRegistry = require('../core/resource-registry');

/**
 * Failure injection modes.
 */
const FailureMode = {
  NONE: 'none',
  DISCONNECT: 'disconnect',
  REJECT_ORDER: 'rejectOrder',
  DELAY: 'delay',
  MISMATCH: 'mismatch',
  PARTIAL_FILL: 'partialFill',
  TIMEOUT: 'timeout'
};

/**
 * Test Adapter for isolation testing.
 */
class TestAdapter extends EventEmitter {
  /**
   * Create a test adapter.
   *
   * @param {Object} account - Account configuration
   */
  constructor(account) {
    super();

    this.accountId = account.id;
    this.accountType = 'test';

    // Connection state
    this.connected = false;
    this.connectTime = null;

    // Independent state
    this.positions = new Map();
    this.orders = new Map();
    this.executions = [];
    this.nextOrderId = 1000;

    // Account values
    this.accountValues = {
      netLiquidation: 100000,
      availableFunds: 100000,
      buyingPower: 400000,
      marginUsed: 0,
      unrealizedPnl: 0,
      realizedPnl: 0
    };

    // Failure injection
    this.failureMode = FailureMode.NONE;
    this.failureConfig = {};

    // Metrics
    this.apiCallCount = 0;
    this.orderSubmitCount = 0;
    this.fillCount = 0;
  }

  /**
   * Connect (simulated).
   */
  connect() {
    return new Promise((resolve, reject) => {
      if (this.failureMode === FailureMode.DISCONNECT) {
        reject(new Error('Simulated connection failure'));
        return;
      }

      if (this.failureMode === FailureMode.DELAY) {
        const delay = this.failureConfig.delayMs || 5000;
        resourceRegistry.registerTimeout(`test-adapter-connect-delay-${this.accountId}`, () => {
          this._doConnect();
          resolve();
        }, delay);
        return;
      }

      this._doConnect();
      resolve();
    });
  }

  _doConnect() {
    this.connected = true;
    this.connectTime = clock.now();
    this.emit('connected', { accountId: this.accountId });
    this.emit('ready', { accountId: this.accountId, nextOrderId: this.nextOrderId });
    this.emit('managedAccounts', {
      accountId: this.accountId,
      managedAccounts: [this.accountId]
    });
  }

  /**
   * Disconnect (simulated).
   */
  disconnect() {
    this.connected = false;
    this.connectTime = null;
    this.emit('disconnected', { accountId: this.accountId });
  }

  /**
   * Check if connected.
   */
  isConnected() {
    return this.connected;
  }

  /**
   * Get connection status.
   */
  getStatus() {
    return {
      accountId: this.accountId,
      accountType: this.accountType,
      connected: this.connected,
      connectTime: this.connectTime,
      positionCount: this.positions.size,
      orderCount: this.orders.size,
      apiCallCount: this.apiCallCount,
      failureMode: this.failureMode
    };
  }

  /**
   * Get the API instance (returns null for test adapter).
   */
  getApi() {
    return null;
  }

  // =========================================================================
  // FAILURE INJECTION
  // =========================================================================

  /**
   * Set failure mode for testing.
   *
   * @param {string} mode - Failure mode
   * @param {Object} config - Failure configuration
   */
  setFailureMode(mode, config = {}) {
    this.failureMode = mode;
    this.failureConfig = config;
  }

  /**
   * Clear failure mode.
   */
  clearFailureMode() {
    this.failureMode = FailureMode.NONE;
    this.failureConfig = {};
  }

  /**
   * Simulate a disconnection.
   */
  simulateDisconnect() {
    this.connected = false;
    this.emit('disconnected', { accountId: this.accountId });
  }

  /**
   * Simulate a reconnection.
   */
  simulateReconnect() {
    this._doConnect();
  }

  // =========================================================================
  // POSITION MANAGEMENT
  // =========================================================================

  /**
   * Add a position (for test setup).
   *
   * @param {Object} position - Position data
   */
  addPosition(position) {
    const key = `${position.symbol}:${position.conId || 0}`;
    this.positions.set(key, {
      account: this.accountId,
      contract: {
        symbol: position.symbol,
        conId: position.conId || Math.floor(Math.random() * 1000000),
        secType: position.secType || 'STK',
        exchange: position.exchange || 'SMART',
        currency: position.currency || 'USD'
      },
      position: position.quantity,
      avgCost: position.avgCost || 0,
      marketValue: position.marketValue || 0,
      unrealizedPnl: position.unrealizedPnl || 0
    });
  }

  /**
   * Get all positions.
   */
  getPositions() {
    return Array.from(this.positions.values());
  }

  /**
   * Request positions (simulated API call).
   */
  reqPositions() {
    this.apiCallCount++;

    if (!this.connected) {
      this.emit('error', {
        accountId: this.accountId,
        code: 504,
        message: 'Not connected'
      });
      return;
    }

    // Emit positions
    for (const pos of this.positions.values()) {
      this.emit('position', {
        accountId: this.accountId,
        account: pos.account,
        contract: pos.contract,
        position: pos.position,
        avgCost: pos.avgCost
      });
    }

    this.emit('positionEnd', { accountId: this.accountId });
  }

  // =========================================================================
  // ORDER MANAGEMENT
  // =========================================================================

  /**
   * Submit an order (simulated).
   *
   * @param {Object} contract - Contract details
   * @param {Object} order - Order details
   * @returns {number} Order ID
   */
  placeOrder(contract, order) {
    this.apiCallCount++;
    this.orderSubmitCount++;

    if (!this.connected) {
      this.emit('error', {
        accountId: this.accountId,
        code: 504,
        message: 'Not connected'
      });
      return -1;
    }

    // Check for order rejection
    if (this.failureMode === FailureMode.REJECT_ORDER) {
      const orderId = this.nextOrderId++;
      this.emit('orderStatus', {
        accountId: this.accountId,
        orderId,
        status: 'Rejected',
        filled: 0,
        remaining: order.totalQuantity,
        avgFillPrice: 0,
        whyHeld: this.failureConfig.rejectReason || 'Test rejection'
      });
      return orderId;
    }

    const orderId = this.nextOrderId++;

    // Store the order
    this.orders.set(orderId, {
      orderId,
      contract,
      order: {
        ...order,
        orderId
      },
      status: 'Submitted',
      filled: 0,
      remaining: order.totalQuantity,
      avgFillPrice: 0,
      submittedAt: clock.now()
    });

    // Emit order acknowledgment
    this.emit('openOrder', {
      accountId: this.accountId,
      orderId,
      contract,
      order: this.orders.get(orderId).order,
      orderState: { status: 'Submitted' }
    });

    this.emit('orderStatus', {
      accountId: this.accountId,
      orderId,
      status: 'Submitted',
      filled: 0,
      remaining: order.totalQuantity,
      avgFillPrice: 0
    });

    // Auto-fill based on failure mode
    if (this.failureMode === FailureMode.PARTIAL_FILL) {
      this._simulatePartialFill(orderId);
    } else if (this.failureMode !== FailureMode.TIMEOUT) {
      // Default: immediate fill
      resourceRegistry.registerTimeout(`test-adapter-fill-${this.accountId}-${orderId}`, () => this._simulateFill(orderId), 100);
    }

    return orderId;
  }

  /**
   * Cancel an order (simulated).
   *
   * @param {number} orderId - Order ID
   */
  cancelOrder(orderId) {
    this.apiCallCount++;

    if (!this.connected) {
      this.emit('error', {
        accountId: this.accountId,
        code: 504,
        message: 'Not connected'
      });
      return;
    }

    const order = this.orders.get(orderId);
    if (!order) {
      this.emit('error', {
        accountId: this.accountId,
        code: 10147,
        message: `Order ${orderId} not found`
      });
      return;
    }

    order.status = 'Cancelled';

    this.emit('orderStatus', {
      accountId: this.accountId,
      orderId,
      status: 'Cancelled',
      filled: order.filled,
      remaining: 0,
      avgFillPrice: order.avgFillPrice
    });
  }

  /**
   * Request open orders (simulated).
   */
  reqAllOpenOrders() {
    this.apiCallCount++;

    if (!this.connected) {
      this.emit('error', {
        accountId: this.accountId,
        code: 504,
        message: 'Not connected'
      });
      return;
    }

    // Emit only orders for THIS account
    for (const [orderId, order] of this.orders) {
      if (order.status !== 'Filled' && order.status !== 'Cancelled') {
        this.emit('openOrder', {
          accountId: this.accountId,
          orderId,
          contract: order.contract,
          order: order.order,
          orderState: { status: order.status }
        });
      }
    }

    this.emit('openOrderEnd', { accountId: this.accountId });
  }

  /**
   * Simulate a fill.
   *
   * @param {number} orderId - Order ID
   */
  _simulateFill(orderId) {
    const order = this.orders.get(orderId);
    if (!order || order.status === 'Filled') return;

    const fillPrice = order.contract.lastPrice || 100 * 100; // cents
    const fillQty = order.remaining;

    order.filled += fillQty;
    order.remaining = 0;
    order.avgFillPrice = fillPrice;
    order.status = 'Filled';

    this.fillCount++;

    // Update position
    const key = `${order.contract.symbol}:${order.contract.conId || 0}`;
    const currentPos = this.positions.get(key);
    const direction = order.order.action === 'BUY' ? 1 : -1;
    const newQty = (currentPos?.position || 0) + (fillQty * direction);

    if (newQty !== 0) {
      this.positions.set(key, {
        account: this.accountId,
        contract: order.contract,
        position: newQty,
        avgCost: fillPrice
      });
    } else {
      this.positions.delete(key);
    }

    // Emit fill events
    this.emit('execDetails', {
      accountId: this.accountId,
      reqId: -1,
      contract: order.contract,
      execution: {
        execId: `exec_${clock.now()}`,
        orderId,
        shares: fillQty,
        price: fillPrice / 100,
        side: order.order.action,
        time: clock.toDate().toISOString()
      }
    });

    this.emit('orderStatus', {
      accountId: this.accountId,
      orderId,
      status: 'Filled',
      filled: order.filled,
      remaining: 0,
      avgFillPrice: fillPrice / 100
    });

    this.emit('commissionReport', {
      accountId: this.accountId,
      commissionReport: {
        execId: `exec_${clock.now()}`,
        commission: 1.00,
        currency: 'USD'
      }
    });
  }

  /**
   * Simulate a partial fill.
   *
   * @param {number} orderId - Order ID
   */
  _simulatePartialFill(orderId) {
    const order = this.orders.get(orderId);
    if (!order) return;

    const fillRatio = this.failureConfig.fillRatio || 0.5;
    const fillQty = Math.floor(order.order.totalQuantity * fillRatio);

    if (fillQty > 0) {
      order.filled = fillQty;
      order.remaining = order.order.totalQuantity - fillQty;
      order.status = 'PartiallyFilled';

      this.emit('orderStatus', {
        accountId: this.accountId,
        orderId,
        status: 'PartiallyFilled',
        filled: fillQty,
        remaining: order.remaining,
        avgFillPrice: 100
      });
    }
  }

  // =========================================================================
  // ACCOUNT DATA
  // =========================================================================

  /**
   * Set account values (for test setup).
   *
   * @param {Object} values - Account values
   */
  setAccountValues(values) {
    this.accountValues = { ...this.accountValues, ...values };
  }

  /**
   * Request account summary (simulated).
   */
  reqAccountSummary() {
    this.apiCallCount++;

    if (!this.connected) {
      this.emit('error', {
        accountId: this.accountId,
        code: 504,
        message: 'Not connected'
      });
      return;
    }

    // Return potentially mismatched values if in mismatch mode
    let values = this.accountValues;
    if (this.failureMode === FailureMode.MISMATCH) {
      values = {
        ...values,
        netLiquidation: values.netLiquidation * 0.8,
        unrealizedPnl: values.unrealizedPnl + 1000
      };
    }

    const tags = [
      ['NetLiquidation', values.netLiquidation],
      ['AvailableFunds', values.availableFunds],
      ['BuyingPower', values.buyingPower],
      ['MaintMarginReq', values.marginUsed],
      ['UnrealizedPnL', values.unrealizedPnl],
      ['RealizedPnL', values.realizedPnl]
    ];

    for (const [tag, value] of tags) {
      this.emit('accountSummary', {
        accountId: this.accountId,
        reqId: 1,
        account: this.accountId,
        tag,
        value: String(value),
        currency: 'USD'
      });
    }
  }

  // =========================================================================
  // CLEANUP
  // =========================================================================

  /**
   * Reset all state (for test teardown).
   */
  reset() {
    this.positions.clear();
    this.orders.clear();
    this.executions = [];
    this.nextOrderId = 1000;
    this.apiCallCount = 0;
    this.orderSubmitCount = 0;
    this.fillCount = 0;
    this.clearFailureMode();

    this.accountValues = {
      netLiquidation: 100000,
      availableFunds: 100000,
      buyingPower: 400000,
      marginUsed: 0,
      unrealizedPnl: 0,
      realizedPnl: 0
    };
  }
}

module.exports = {
  TestAdapter,
  FailureMode
};
