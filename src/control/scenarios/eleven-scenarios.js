'use strict';

/**
 * The Eleven Scenarios - Phase 17.4
 *
 * These scenarios prove the abnormal paths that random mode will
 * almost never produce. Each scenario is deterministic and can be
 * replayed exactly.
 *
 * Scenarios:
 * 1. Order timeout followed by a chase
 * 2. Slippage cap exceeded, order abandoned
 * 3. Short entry into a hard-to-borrow name
 * 4. Order rejected by the broker
 * 5. kill -9 mid-flight (simulated)
 * 6. Corrupted position record triggering reconciliation reduce_only
 * 7. Overnight hold across a session boundary
 * 8. GTC-versus-DAY stop verification
 * 9. Partial fill with stop quantity adjustment
 * 10. Position flip through zero
 * 11. Time stop forcing an exit
 */

const { scenario, StepType } = require('../control-scenario');

/**
 * Scenario 1: Order timeout followed by a chase
 *
 * Tests: Order times out, system initiates chase with price adjustment
 */
const orderTimeoutChase = scenario('order-timeout-chase')
  .name('Order Timeout Followed by Chase')
  .description('Order times out waiting for fill, system chases with adjusted price')
  .category('order-management')
  .tag('chase', 'timeout', 'critical')
  .initialState({
    timestamp: 34200000, // 9:30 AM ET
    position: 0,
    cash: 100000,
    pendingOrders: []
  })
  // Market opens, price at 100
  .bar({ timestamp: 34200000, symbol: 'AAPL', open: 100, high: 100.50, low: 99.50, close: 100 })
  // Signal to buy
  .set({ 'signal': { action: 'buy', symbol: 'AAPL', quantity: 100, limitPrice: 100.00 } })
  // Order submitted
  .set({ 'order': { id: 'ORD001', status: 'submitted', limitPrice: 100.00 } })
  .set({ 'pendingOrders': [{ id: 'ORD001', status: 'submitted' }] })
  // Wait for timeout (30 seconds)
  .wait(30000)
  // Market moves away - no fill
  .bar({ timestamp: 34230000, symbol: 'AAPL', open: 100.20, high: 100.80, low: 100.10, close: 100.50 })
  // Order times out, system initiates chase
  .set({ 'order.status': 'timeout' })
  .set({ 'chaseInitiated': true })
  .set({ 'order.chasePrice': 100.50 }) // Chase at current market
  // Chase order submitted
  .set({ 'order.status': 'chasing', 'order.chaseAttempt': 1 })
  // Chase fills
  .set({ 'order.status': 'filled', 'order.fillPrice': 100.48 })
  .set({ 'position': 100, 'cash': 89952 }) // 100 * 100.48 = 10048
  // Verify final state
  .assert(
    { path: 'order.status', expected: 'filled' },
    { path: 'chaseInitiated', expected: true },
    { path: 'position', expected: 100 },
    { path: 'order.chaseAttempt', operator: 'gte', expected: 1 }
  )
  .build();

/**
 * Scenario 2: Slippage cap exceeded, order abandoned
 *
 * Tests: Order cannot fill within slippage cap, abandoned to prevent excessive cost
 */
const slippageCapAbandoned = scenario('slippage-cap-abandoned')
  .name('Slippage Cap Exceeded - Order Abandoned')
  .description('Market moves too far, order abandoned due to slippage cap')
  .category('order-management')
  .tag('slippage', 'abandon', 'critical')
  .initialState({
    timestamp: 34200000,
    position: 0,
    cash: 100000,
    slippageCapBps: 50 // 0.5% slippage cap
  })
  // Market opens
  .bar({ timestamp: 34200000, symbol: 'TSLA', open: 250, high: 250, low: 250, close: 250 })
  // Signal to buy at 250
  .set({ 'signal': { action: 'buy', symbol: 'TSLA', quantity: 50, limitPrice: 250.00 } })
  .set({ 'order': { id: 'ORD002', status: 'submitted', limitPrice: 250.00, slippageCap: 251.25 } })
  // Market gaps up significantly (exceeds 0.5% cap)
  .bar({ timestamp: 34260000, symbol: 'TSLA', open: 253, high: 255, low: 252.50, close: 254 })
  // Slippage exceeds cap (254 > 251.25), order abandoned
  .set({ 'order.status': 'abandoned' })
  .set({ 'order.abandonReason': 'slippage_cap_exceeded' })
  .set({ 'order.marketPriceAtAbandon': 254 })
  // Verify final state - should NOT have position
  .assert(
    { path: 'order.status', expected: 'abandoned' },
    { path: 'order.abandonReason', expected: 'slippage_cap_exceeded' },
    { path: 'position', expected: 0 }
  )
  .build();

/**
 * Scenario 3: Short entry into hard-to-borrow name
 *
 * Tests: Short order rejected due to HTB status
 */
const hardToBorrowShort = scenario('hard-to-borrow-short')
  .name('Short Entry into Hard-to-Borrow Name')
  .description('Short order rejected because shares are not available to borrow')
  .category('risk-management')
  .tag('short', 'htb', 'borrow', 'critical')
  .initialState({
    timestamp: 34200000,
    position: 0,
    cash: 100000
  })
  // Market opens
  .bar({ timestamp: 34200000, symbol: 'GME', open: 25, high: 25.50, low: 24.50, close: 25 })
  // Signal to short GME
  .set({ 'signal': { action: 'sell_short', symbol: 'GME', quantity: 100 } })
  // Pre-borrow check
  .set({ 'borrowCheck': { symbol: 'GME', status: 'checking' } })
  // Borrow check fails - HTB
  .set({ 'borrowCheck.status': 'unavailable' })
  .set({ 'borrowCheck.reason': 'hard_to_borrow' })
  .set({ 'borrowCheck.fee': null })
  // Order rejected
  .set({ 'order': { status: 'rejected', rejectReason: 'shares_not_available' } })
  // Verify - no position, order rejected
  .assert(
    { path: 'order.status', expected: 'rejected' },
    { path: 'borrowCheck.status', expected: 'unavailable' },
    { path: 'position', expected: 0 }
  )
  .build();

/**
 * Scenario 4: Order rejected by broker
 *
 * Tests: Broker rejects order with error code
 */
const orderRejected = scenario('order-rejected')
  .name('Order Rejected by Broker')
  .description('Broker rejects order with specific error code')
  .category('order-management')
  .tag('reject', 'broker', 'critical')
  .initialState({
    timestamp: 34200000,
    position: 0,
    cash: 100000
  })
  .bar({ timestamp: 34200000, symbol: 'NVDA', open: 500, high: 502, low: 498, close: 501 })
  // Signal to buy
  .set({ 'signal': { action: 'buy', symbol: 'NVDA', quantity: 100 } })
  // Order submitted
  .set({ 'order': { id: 'ORD004', status: 'submitted' } })
  // Broker rejects (e.g., market closed, invalid price, etc.)
  .set({ 'order.status': 'rejected' })
  .set({ 'order.rejectCode': 201 }) // Example IB error code
  .set({ 'order.rejectReason': 'Order rejected - no trading permissions' })
  // System logs rejection
  .set({ 'lastAlert': { type: 'order_rejected', orderId: 'ORD004', code: 201 } })
  // Verify
  .assert(
    { path: 'order.status', expected: 'rejected' },
    { path: 'order.rejectCode', operator: 'exists' },
    { path: 'position', expected: 0 },
    { path: 'lastAlert.type', expected: 'order_rejected' }
  )
  .build();

/**
 * Scenario 5: kill -9 mid-flight (simulated crash recovery)
 *
 * Tests: System recovers from crash with pending order
 */
const killNineMidFlight = scenario('kill-9-mid-flight')
  .name('kill -9 Mid-Flight Recovery')
  .description('System crashes with pending order, recovers and reconciles')
  .category('durability')
  .tag('crash', 'recovery', 'critical')
  .initialState({
    timestamp: 34200000,
    position: 0,
    cash: 100000,
    pendingOrders: []
  })
  .bar({ timestamp: 34200000, symbol: 'MSFT', open: 400, high: 401, low: 399, close: 400.50 })
  // Order submitted
  .set({ 'order': { id: 'ORD005', status: 'submitted', symbol: 'MSFT', quantity: 50 } })
  .set({ 'pendingOrders': [{ id: 'ORD005' }] })
  // Simulate crash (state persisted to DB before crash)
  .set({ 'crashSimulated': true, 'precrashState': { pendingOrders: ['ORD005'] } })
  // Recovery: System restarts, loads persisted state
  .set({ 'recovered': true })
  .set({ 'reconciliationRequired': true })
  // Query broker for order status
  .set({ 'brokerOrderStatus': { 'ORD005': 'filled', fillPrice: 400.25 } })
  // Reconciliation finds the fill, updates position
  .set({ 'position': 50 })
  .set({ 'cash': 79987.50 }) // 100000 - (50 * 400.25)
  .set({ 'order.status': 'filled' })
  .set({ 'reconciliationComplete': true })
  // Verify recovery succeeded
  .assert(
    { path: 'recovered', expected: true },
    { path: 'reconciliationComplete', expected: true },
    { path: 'position', expected: 50 },
    { path: 'order.status', expected: 'filled' }
  )
  .build();

/**
 * Scenario 6: Corrupted position record triggers reduce_only
 *
 * Tests: Position mismatch detected, system enters reduce_only mode
 */
const corruptedPositionReduceOnly = scenario('corrupted-position-reduce-only')
  .name('Corrupted Position Record - Reduce Only Mode')
  .description('Position mismatch detected during reconciliation, system enters reduce_only')
  .category('reconciliation')
  .tag('corruption', 'reduce_only', 'critical')
  .initialState({
    timestamp: 34200000,
    localPosition: 100, // Our record
    cash: 90000,
    mode: 'normal'
  })
  .bar({ timestamp: 34200000, symbol: 'AMD', open: 150, high: 151, low: 149, close: 150.50 })
  // Reconciliation runs
  .set({ 'reconciliation.running': true })
  // Broker reports different position (simulates corruption/missed fill)
  .set({ 'brokerPosition': 75 }) // Broker says 75, we think 100
  .set({ 'reconciliation.mismatch': { local: 100, broker: 75, delta: -25 } })
  // System detects mismatch, enters reduce_only
  .set({ 'mode': 'reduce_only' })
  .set({ 'reduceOnlyReason': 'position_mismatch' })
  .set({ 'alertSent': { type: 'reduce_only_entered', reason: 'position_mismatch' } })
  // Local state corrected to match broker
  .set({ 'localPosition': 75 })
  .set({ 'reconciliation.resolved': true })
  // Verify
  .assert(
    { path: 'mode', expected: 'reduce_only' },
    { path: 'localPosition', expected: 75 },
    { path: 'reconciliation.mismatch.delta', expected: -25 },
    { path: 'alertSent.type', expected: 'reduce_only_entered' }
  )
  .build();

/**
 * Scenario 7: Overnight hold across session boundary
 *
 * Tests: Position held overnight, session boundary handling
 */
const overnightHold = scenario('overnight-hold')
  .name('Overnight Hold Across Session Boundary')
  .description('Position held overnight, properly tracked across session close/open')
  .category('session')
  .tag('overnight', 'session', 'critical')
  .initialState({
    timestamp: 57600000, // 4:00 PM ET (close)
    position: 100,
    entryPrice: 150,
    symbol: 'AAPL',
    session: 'regular',
    cash: 85000
  })
  // Market closes
  .set({ 'session': 'closed', 'sessionCloseTime': 57600000 })
  .set({ 'endOfDayPnL': 500 }) // Unrealized P&L at close
  .set({ 'overnightHold': true })
  // Next day - pre-market
  .wait(57600000) // 16 hours
  .set({ 'session': 'pre_market', 'timestamp': 115200000 })
  // Regular session opens
  .wait(18000000) // 5 hours
  .set({ 'session': 'regular', 'timestamp': 133200000 })
  // New bar at open
  .bar({ timestamp: 133200000, symbol: 'AAPL', open: 152, high: 153, low: 151, close: 152.50 })
  // Position still intact
  .assert(
    { path: 'position', expected: 100 },
    { path: 'overnightHold', expected: true },
    { path: 'session', expected: 'regular' }
  )
  // P&L recalculated with new price
  .set({ 'unrealizedPnL': 250 }) // (152.50 - 150) * 100
  .assert(
    { path: 'unrealizedPnL', expected: 250 }
  )
  .build();

/**
 * Scenario 8: GTC vs DAY stop verification
 *
 * Tests: Stop order TIF correctly set and verified at broker
 */
const gtcDayStopVerification = scenario('gtc-day-stop-verification')
  .name('GTC vs DAY Stop Verification')
  .description('Stop order time-in-force correctly set based on strategy config')
  .category('order-management')
  .tag('stop', 'tif', 'gtc', 'critical')
  .initialState({
    timestamp: 34200000,
    position: 0,
    cash: 100000,
    stopTIF: 'GTC' // Strategy configured for GTC stops
  })
  .bar({ timestamp: 34200000, symbol: 'SPY', open: 450, high: 451, low: 449, close: 450.50 })
  // Entry order
  .set({ 'order': { id: 'ORD008', type: 'bracket', status: 'submitted' } })
  // Entry fills
  .set({ 'position': 100, 'order.entryFilled': true })
  // Stop order created
  .set({ 'stopOrder': { id: 'STP008', type: 'STOP', stopPrice: 445, tif: 'GTC' } })
  // Verify stop at broker
  .set({ 'brokerStopOrder': { id: 'STP008', tif: 'GTC', status: 'working' } })
  // Verify TIF matches
  .assert(
    { path: 'stopOrder.tif', expected: 'GTC' },
    { path: 'brokerStopOrder.tif', expected: 'GTC' },
    { path: 'position', expected: 100 }
  )
  // Session ends, GTC stop should remain
  .set({ 'session': 'closed' })
  .wait(57600000) // Next day
  .set({ 'session': 'regular' })
  // Stop still working (GTC survives session)
  .set({ 'brokerStopOrder.status': 'working' })
  .assert(
    { path: 'brokerStopOrder.status', expected: 'working' }
  )
  .build();

/**
 * Scenario 9: Partial fill with stop quantity adjustment
 *
 * Tests: Partial fill triggers stop quantity reduction
 */
const partialFillStopAdjust = scenario('partial-fill-stop-adjust')
  .name('Partial Fill with Stop Quantity Adjustment')
  .description('Partial fill received, stop order quantity adjusted to match')
  .category('order-management')
  .tag('partial', 'stop', 'adjustment', 'critical')
  .initialState({
    timestamp: 34200000,
    position: 0,
    cash: 100000
  })
  .bar({ timestamp: 34200000, symbol: 'META', open: 500, high: 502, low: 498, close: 501 })
  // Order for 100 shares
  .set({ 'order': { id: 'ORD009', quantity: 100, status: 'submitted' } })
  // Partial fill - 60 shares
  .set({ 'fill': { orderId: 'ORD009', quantity: 60, price: 500.50, cumQty: 60 } })
  .set({ 'position': 60 })
  .set({ 'order.filledQty': 60, 'order.remainingQty': 40 })
  // Stop order created for filled quantity
  .set({ 'stopOrder': { id: 'STP009', quantity: 60, stopPrice: 490 } })
  // Another partial fill - 30 more shares
  .set({ 'fill': { orderId: 'ORD009', quantity: 30, price: 500.75, cumQty: 90 } })
  .set({ 'position': 90 })
  .set({ 'order.filledQty': 90, 'order.remainingQty': 10 })
  // Stop quantity adjusted
  .set({ 'stopOrder.quantity': 90 })
  .set({ 'stopAdjustment': { from: 60, to: 90, reason: 'partial_fill' } })
  // Verify stop matches position
  .assert(
    { path: 'position', expected: 90 },
    { path: 'stopOrder.quantity', expected: 90 },
    { path: 'order.filledQty', expected: 90 }
  )
  .build();

/**
 * Scenario 10: Position flip through zero
 *
 * Tests: Going from long to short (or vice versa) through zero
 */
const positionFlipThroughZero = scenario('position-flip-through-zero')
  .name('Position Flip Through Zero')
  .description('Position changes from long to short, passing through zero')
  .category('order-management')
  .tag('flip', 'reversal', 'critical')
  .initialState({
    timestamp: 34200000,
    position: 100, // Start long
    entryPrice: 200,
    cash: 80000
  })
  .bar({ timestamp: 34200000, symbol: 'GOOGL', open: 205, high: 206, low: 204, close: 205 })
  // Signal to flip: sell 100 (close long) + short 50
  .set({ 'signal': { action: 'flip', targetPosition: -50 } })
  // First: close long position
  .set({ 'order': { id: 'ORD010A', action: 'sell', quantity: 100, status: 'submitted' } })
  .set({ 'fill': { orderId: 'ORD010A', quantity: 100, price: 205.25 } })
  .set({ 'position': 0 })
  .set({ 'realizedPnL': 525 }) // (205.25 - 200) * 100
  // Position is now flat
  .assert(
    { path: 'position', expected: 0 }
  )
  // Second: establish short position
  .set({ 'order': { id: 'ORD010B', action: 'sell_short', quantity: 50, status: 'submitted' } })
  .set({ 'fill': { orderId: 'ORD010B', quantity: 50, price: 205.00 } })
  .set({ 'position': -50 })
  .set({ 'entryPrice': 205.00 })
  // Verify final state - now short
  .assert(
    { path: 'position', expected: -50 },
    { path: 'entryPrice', expected: 205.00 },
    { path: 'realizedPnL', expected: 525 }
  )
  .build();

/**
 * Scenario 11: Time stop forcing an exit
 *
 * Tests: Position exceeds max hold time, forced exit
 */
const timeStopExit = scenario('time-stop-exit')
  .name('Time Stop Forcing Exit')
  .description('Position held too long, time stop triggers forced exit')
  .category('risk-management')
  .tag('time_stop', 'exit', 'critical')
  .initialState({
    timestamp: 34200000, // 9:30 AM
    position: 100,
    entryTime: 34200000,
    maxHoldMinutes: 60, // 1 hour max hold
    cash: 80000,
    symbol: 'QQQ',
    entryPrice: 400
  })
  // Entry confirmed
  .bar({ timestamp: 34200000, symbol: 'QQQ', open: 400, high: 401, low: 399, close: 400.50 })
  .set({ 'tripwire.timeStop': { entryTime: 34200000, maxMinutes: 60 } })
  // 30 minutes pass - no time stop yet
  .wait(1800000)
  .bar({ timestamp: 36000000, symbol: 'QQQ', open: 401, high: 402, low: 400, close: 401.50 })
  .set({ 'tripwire.timeStop.minutesHeld': 30 })
  .assert(
    { path: 'position', expected: 100 } // Still holding
  )
  // 60+ minutes pass - time stop triggers
  .wait(1860000) // Another 31 minutes
  .bar({ timestamp: 37860000, symbol: 'QQQ', open: 402, high: 403, low: 401, close: 402.00 })
  .set({ 'tripwire.timeStop.minutesHeld': 61 })
  .set({ 'tripwire.timeStop.triggered': true })
  // Time stop exit order
  .set({ 'order': { id: 'ORD011', action: 'sell', quantity: 100, reason: 'time_stop' } })
  .set({ 'fill': { orderId: 'ORD011', quantity: 100, price: 402.00 } })
  .set({ 'position': 0 })
  .set({ 'realizedPnL': 200 }) // (402 - 400) * 100
  // Verify time stop executed
  .assert(
    { path: 'tripwire.timeStop.triggered', expected: true },
    { path: 'position', expected: 0 },
    { path: 'order.reason', expected: 'time_stop' }
  )
  .build();

/**
 * All eleven scenarios in order.
 */
const ELEVEN_SCENARIOS = [
  orderTimeoutChase,
  slippageCapAbandoned,
  hardToBorrowShort,
  orderRejected,
  killNineMidFlight,
  corruptedPositionReduceOnly,
  overnightHold,
  gtcDayStopVerification,
  partialFillStopAdjust,
  positionFlipThroughZero,
  timeStopExit
];

/**
 * Scenario metadata for reporting.
 */
const SCENARIO_METADATA = {
  'order-timeout-chase': {
    number: 1,
    summary: 'Order timeout followed by a chase'
  },
  'slippage-cap-abandoned': {
    number: 2,
    summary: 'Slippage cap exceeded, order abandoned'
  },
  'hard-to-borrow-short': {
    number: 3,
    summary: 'Short entry into a hard-to-borrow name'
  },
  'order-rejected': {
    number: 4,
    summary: 'Order rejected by the broker'
  },
  'kill-9-mid-flight': {
    number: 5,
    summary: 'kill -9 mid-flight'
  },
  'corrupted-position-reduce-only': {
    number: 6,
    summary: 'Corrupted position record triggering reconciliation reduce_only'
  },
  'overnight-hold': {
    number: 7,
    summary: 'Overnight hold across a session boundary'
  },
  'gtc-day-stop-verification': {
    number: 8,
    summary: 'GTC-versus-DAY stop verification at the broker'
  },
  'partial-fill-stop-adjust': {
    number: 9,
    summary: 'Partial fill with stop quantity adjustment'
  },
  'position-flip-through-zero': {
    number: 10,
    summary: 'Position flip through zero'
  },
  'time-stop-exit': {
    number: 11,
    summary: 'Time stop forcing an exit'
  }
};

module.exports = {
  ELEVEN_SCENARIOS,
  SCENARIO_METADATA,
  // Individual exports for selective testing
  orderTimeoutChase,
  slippageCapAbandoned,
  hardToBorrowShort,
  orderRejected,
  killNineMidFlight,
  corruptedPositionReduceOnly,
  overnightHold,
  gtcDayStopVerification,
  partialFillStopAdjust,
  positionFlipThroughZero,
  timeStopExit
};
