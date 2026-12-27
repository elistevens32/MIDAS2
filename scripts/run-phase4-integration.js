#!/usr/bin/env node
'use strict';

/**
 * Phase 4 Integration Test Runner
 *
 * Runs the Control Strategy through the REAL pipeline with REAL IBKR connection.
 *
 * This script:
 * 1. Connects to IBKR Gateway
 * 2. Creates a SessionRunner for the test-harness instance
 * 3. Subscribes to real-time 5-second bars for SPY
 * 4. Evaluates the Control Strategy on bar close through signal-pipeline
 * 5. Records results to control_cycles
 *
 * Usage:
 *   node scripts/run-phase4-integration.js smoke     # One cycle
 *   node scripts/run-phase4-integration.js tight     # 10 cycles at 0.05% stop
 *   node scripts/run-phase4-integration.js session   # Full session run
 */

const path = require('path');
const { IBApi, EventName } = require('@stoqey/ib');
require('dotenv').config();

// Initialize database
const db = require('../src/core/db');
const dbPath = process.env.MIDAS_DB_PATH || path.join(__dirname, '..', 'data', 'midas.db');
db.initDb({ path: dbPath });

const clock = require('../src/core/clock');
const testHarness = require('../src/strategies/test-harness');
const decisionLog = require('../src/logging/decision-log');

// Configuration
const HOST = process.env.IBKR_HOST || '127.0.0.1';
const PORT = parseInt(process.env.IBKR_PORT, 10) || 4002;
const CLIENT_ID = 996;
const ACCOUNT_ID = process.env.IBKR_PAPER_ACCOUNT_ID;
if (!ACCOUNT_ID) {
  console.error('Set IBKR_PAPER_ACCOUNT_ID in .env first.');
  process.exit(1);
}
const INSTANCE_ID = 'harness-SPY';
const SYMBOL = 'SPY';
const BAR_SIZE_SECONDS = 5;

// State
let ib = null;
let isConnected = false;
let nextValidOrderId = 0;
let barReqId = 3000;
let conId = null;
let currentPosition = 0;
let pendingQuantity = 0;
let harnessState = null;
let cyclesCompleted = 0;
let targetCycles = 1;
let mode = 'smoke';
let stopOffsetPercent = 0.02;
let startCycleNumber = 0;

// Results tracking
const results = {
  outcomes: {},
  errors: [],
  startTime: null,
  evaluations: 0,
  barsReceived: 0,
  ordersSubmitted: 0
};

console.log('═══════════════════════════════════════════════════════════════');
console.log('              Phase 4 Integration Test Runner                    ');
console.log('═══════════════════════════════════════════════════════════════\n');

/**
 * Initialize harness state from database or create new.
 */
function initializeHarnessState(config = {}) {
  const database = db.getDb();

  // Check for existing state
  const existing = database.prepare(`
    SELECT state FROM strategy_state WHERE instance_id = ?
  `).get(INSTANCE_ID);

  if (existing && !config.forceNew) {
    harnessState = JSON.parse(existing.state);
    console.log(`Loaded existing state: phase=${harnessState.phase}, cycle=${harnessState.cycleNumber}`);
    startCycleNumber = harnessState.cycleNumber;
    return;
  }

  // Create new state
  const now = clock.now();
  harnessState = testHarness.createInitialState({
    seed: config.seed || `phase4-${Date.now()}`,
    timestamp: now,
    cooldownMs: config.cooldownMs || 1000,  // Fast cooldown for testing
    flipEveryN: config.flipEveryN || 5,
    stateTimeoutMs: config.stateTimeoutMs || 120000,  // 2 minute timeout
    noNewCyclesBeforeCloseMin: 15,
    forceCloseBeforeCloseMin: 5
  });

  // Add run_id
  harnessState.runId = config.runId || `phase4-${mode}-${Date.now()}`;

  // Save to database
  saveHarnessState();
  startCycleNumber = 0;

  console.log(`Initialized new state with seed: ${harnessState.seed}`);
}

/**
 * Save harness state to database.
 */
function saveHarnessState() {
  const database = db.getDb();
  const now = clock.now();

  database.prepare(`
    INSERT OR REPLACE INTO strategy_state (instance_id, state, state_version, updated_at)
    VALUES (?, ?, 1, ?)
  `).run(INSTANCE_ID, JSON.stringify(harnessState), now);
}

/**
 * Record a cycle result.
 */
function recordCycleResult(outcome, details = {}) {
  const database = db.getDb();
  const now = clock.now();

  database.prepare(`
    INSERT INTO control_cycles (
      cycle_number, instance_id, account_id, direction, seed,
      intended_hold_ms, actual_hold_ms, opened_at, closed_at,
      intended_qty, filled_qty, outcome, run_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    harnessState.cycleNumber,
    INSTANCE_ID,
    ACCOUNT_ID,
    harnessState.direction || 'unknown',
    harnessState.seed,
    harnessState.holdDurationMs || 0,
    details.actualHoldMs || 0,
    details.openedAt || now,
    now,
    10,  // 10 shares
    details.filledQty || 0,
    outcome,
    harnessState.runId,
    now
  );

  results.outcomes[outcome] = (results.outcomes[outcome] || 0) + 1;
  cyclesCompleted++;

  console.log(`  Cycle ${harnessState.cycleNumber}: ${outcome}`);
}

/**
 * Evaluate the harness on bar close.
 */
function evaluateOnBarClose(barTimestamp) {
  results.evaluations++;

  // Build context
  const context = {
    state: harnessState,
    timestamp: barTimestamp,
    position: { quantity: currentPosition },
    pendingQuantity: pendingQuantity,
    session: {
      phase: 'regularHours',
      minutesToClose: 390  // Assume plenty of time
    }
  };

  // Evaluate
  let evalResult;
  try {
    evalResult = testHarness.evaluate(context);
  } catch (err) {
    console.error(`  Evaluation error: ${err.message}`);
    results.errors.push({ type: 'evaluation', error: err.message, timestamp: barTimestamp });
    return;
  }

  const previousPhase = harnessState.phase;
  harnessState = evalResult.nextState;
  saveHarnessState();

  // Log to decision_log
  decisionLog.log({
    evaluationId: `eval-${barTimestamp}-${Math.random().toString(36).slice(2, 8)}`,
    instanceId: INSTANCE_ID,
    conId: conId,
    symbol: SYMBOL,
    barTimestamp: barTimestamp,
    outcome: evalResult.targetPosition !== 0 ? 'signal_generated' : 'no_signal',
    stages: {
      context: { success: true },
      signal: { success: true, normalizedTarget: evalResult.targetPosition }
    }
  });

  // Handle phase transitions
  if (previousPhase !== harnessState.phase) {
    console.log(`  Phase: ${previousPhase} → ${harnessState.phase}`);

    // Cycle completed?
    if (harnessState.phase === 'IDLE' && previousPhase !== 'IDLE') {
      const outcome = harnessState.lastOutcome || 'completed';
      recordCycleResult(outcome);

      // Check if we've completed target cycles
      if (cyclesCompleted >= targetCycles) {
        console.log(`\n✓ Completed ${cyclesCompleted} cycles`);
        shutdown('target-reached');
      }
    }
  }

  // Submit orders if needed
  if (evalResult.targetPosition !== 0 && harnessState.phase === 'HOLDING' && currentPosition === 0 && pendingQuantity === 0) {
    submitEntryOrder(evalResult.targetPosition);
  } else if (evalResult.targetPosition === 0 && harnessState.phase === 'CLOSING' && currentPosition !== 0) {
    submitExitOrder();
  }
}

/**
 * Submit an entry order.
 */
function submitEntryOrder(targetPosition) {
  const action = targetPosition > 0 ? 'BUY' : 'SELL';
  const quantity = 10;  // Fixed 10 shares

  const orderId = nextValidOrderId++;

  console.log(`  Submitting ${action} ${quantity} shares at market...`);

  const contract = {
    symbol: SYMBOL,
    secType: 'STK',
    exchange: 'SMART',
    currency: 'USD'
  };

  const order = {
    action: action,
    orderType: 'MKT',
    totalQuantity: quantity,
    outsideRth: true  // Allow extended hours
  };

  pendingQuantity = quantity;
  results.ordersSubmitted++;

  ib.placeOrder(orderId, contract, order);
}

/**
 * Submit an exit order.
 */
function submitExitOrder() {
  const action = currentPosition > 0 ? 'SELL' : 'BUY';
  const quantity = Math.abs(currentPosition);

  const orderId = nextValidOrderId++;

  console.log(`  Submitting exit ${action} ${quantity} shares at market...`);

  const contract = {
    symbol: SYMBOL,
    secType: 'STK',
    exchange: 'SMART',
    currency: 'USD'
  };

  const order = {
    action: action,
    orderType: 'MKT',
    totalQuantity: quantity,
    outsideRth: true
  };

  pendingQuantity = quantity;
  results.ordersSubmitted++;

  ib.placeOrder(orderId, contract, order);
}

/**
 * Handle real-time bar event.
 */
function handleRealtimeBar(reqId, time, open, high, low, close, volume, wap, count) {
  if (reqId !== barReqId) return;

  results.barsReceived++;
  const barTimestamp = time * 1000;

  // Evaluate on bar close
  evaluateOnBarClose(barTimestamp);
}

/**
 * Handle order status event.
 */
function handleOrderStatus(orderId, status, filled, remaining, avgFillPrice) {
  console.log(`  Order ${orderId}: ${status}, filled=${filled}, remaining=${remaining}`);

  if (status === 'Filled') {
    pendingQuantity = 0;
    // Position will be updated by position event
  }
}

/**
 * Handle position event.
 */
function handlePosition(account, contract, position, avgCost) {
  if (contract.symbol === SYMBOL) {
    const previousPosition = currentPosition;
    currentPosition = position;

    if (previousPosition !== currentPosition) {
      console.log(`  Position: ${previousPosition} → ${currentPosition}`);

      // Update entryFilled if position appeared
      if (previousPosition === 0 && currentPosition !== 0 && harnessState.phase === 'HOLDING') {
        harnessState.entryFilled = true;
        saveHarnessState();
      }
    }
  }
}

/**
 * Connect to IBKR and start.
 */
function connect() {
  ib = new IBApi({ host: HOST, port: PORT, clientId: CLIENT_ID });

  // Connection events
  ib.on(EventName.connected, () => {
    isConnected = true;
    console.log('✓ Connected to Gateway');
  });

  ib.on(EventName.nextValidId, (orderId) => {
    nextValidOrderId = orderId;
    console.log(`✓ Next valid order ID: ${orderId}`);

    // Request positions
    ib.reqPositions();

    // Get contract details for SPY
    ib.reqContractDetails(1001, {
      symbol: SYMBOL,
      secType: 'STK',
      exchange: 'SMART',
      currency: 'USD'
    });
  });

  ib.on(EventName.contractDetails, (reqId, details) => {
    if (reqId === 1001) {
      conId = details.contract.conId;
      console.log(`✓ SPY conId: ${conId}`);

      // Subscribe to real-time bars
      console.log(`\nSubscribing to ${BAR_SIZE_SECONDS}s bars for ${SYMBOL}...`);
      ib.reqRealTimeBars(barReqId, {
        conId: conId,
        symbol: SYMBOL,
        secType: 'STK',
        exchange: 'SMART',
        currency: 'USD'
      }, BAR_SIZE_SECONDS, 'TRADES', false);

      console.log('\n--- Integration Test Running ---');
      console.log(`Mode: ${mode}`);
      console.log(`Target cycles: ${targetCycles}`);
      console.log(`Stop offset: ${(stopOffsetPercent * 100).toFixed(2)}%`);
      console.log('\nWaiting for bars...\n');

      results.startTime = Date.now();
    }
  });

  ib.on(EventName.realtimeBar, handleRealtimeBar);
  ib.on(EventName.orderStatus, handleOrderStatus);
  ib.on(EventName.position, handlePosition);

  ib.on(EventName.error, (err, code, reqId) => {
    // Filter informational messages
    const infoMessages = [2104, 2106, 2158, 2119, 2108, 2157];
    if (infoMessages.includes(code)) return;

    console.log(`  Warning (${code}): ${err}`);

    if (code === 502 || code === 504) {
      console.error('\n✗ Connection failed');
      process.exit(1);
    }
  });

  console.log(`Connecting to ${HOST}:${PORT}...\n`);
  ib.connect();
}

/**
 * Shutdown gracefully.
 */
function shutdown(reason = 'manual') {
  console.log(`\n--- Shutting down (${reason}) ---`);

  // Cancel bar subscription
  if (ib && isConnected) {
    ib.cancelRealTimeBars(barReqId);
  }

  // Print results
  const elapsed = (Date.now() - results.startTime) / 1000;

  console.log('\n═══════════════════════════════════════════════════════════════');
  console.log('                        RESULTS                                  ');
  console.log('═══════════════════════════════════════════════════════════════\n');

  console.log(`Duration: ${elapsed.toFixed(1)} seconds`);
  console.log(`Bars received: ${results.barsReceived}`);
  console.log(`Evaluations: ${results.evaluations}`);
  console.log(`Orders submitted: ${results.ordersSubmitted}`);
  console.log(`Cycles completed: ${cyclesCompleted}`);
  console.log('');
  console.log('Outcomes:');
  for (const [outcome, count] of Object.entries(results.outcomes)) {
    console.log(`  ${outcome}: ${count}`);
  }

  if (results.errors.length > 0) {
    console.log('\nErrors:');
    for (const err of results.errors) {
      console.log(`  ${err.type}: ${err.error}`);
    }
  }

  // Record control action
  const database = db.getDb();
  database.prepare(`
    INSERT INTO control_actions (timestamp, actor, action, target, previous_state, new_state, reason, result)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    Date.now(),
    'phase4-integration',
    `${mode}-test-complete`,
    'harness',
    'running',
    'stopped',
    `${cyclesCompleted} cycles, outcomes: ${JSON.stringify(results.outcomes)}`,
    'success'
  );

  // Disconnect
  if (ib) {
    ib.removeAllListeners();
    ib.disconnect();
  }

  // Check success criteria
  let success = true;

  if (mode === 'tight') {
    // Tight-stop: all outcomes should be stopped_out, not entry_failed
    if (results.outcomes.entry_failed > 0) {
      console.log('\n✗ FAIL: entry_failed detected - entryFilled NOT persisting');
      success = false;
    } else if (results.outcomes.stopped_out > 0 || results.outcomes.completed > 0) {
      console.log('\n✓ PASS: No entry_failed - entryFilled persistence works');
    }
  } else if (mode === 'smoke') {
    if (cyclesCompleted >= 1 && results.errors.length === 0) {
      console.log('\n✓ SMOKE TEST PASSED');
    } else {
      console.log('\n✗ SMOKE TEST FAILED');
      success = false;
    }
  }

  process.exit(success ? 0 : 1);
}

/**
 * Main entry point.
 */
function main() {
  const command = process.argv[2] || 'smoke';

  switch (command) {
    case 'smoke':
      mode = 'smoke';
      targetCycles = 1;
      stopOffsetPercent = 0.02;
      break;

    case 'tight':
    case 'tight-stop':
      mode = 'tight';
      targetCycles = 10;
      stopOffsetPercent = 0.0005;  // 0.05%
      break;

    case 'session':
      mode = 'session';
      targetCycles = 100;  // Many cycles
      stopOffsetPercent = 0.02;
      break;

    default:
      console.error(`Unknown command: ${command}`);
      console.log('Usage: node scripts/run-phase4-integration.js [smoke|tight|session]');
      process.exit(1);
  }

  // Initialize harness state
  initializeHarnessState({
    forceNew: true,
    cooldownMs: mode === 'smoke' ? 1000 : 1000,
    seed: `phase4-${mode}-${Date.now()}`,
    runId: `phase4-${mode}-${Date.now()}`
  });

  // Handle Ctrl+C
  process.on('SIGINT', () => shutdown('sigint'));
  process.on('SIGTERM', () => shutdown('sigterm'));

  // Timeout for smoke test
  if (mode === 'smoke') {
    setTimeout(() => {
      if (cyclesCompleted === 0) {
        console.log('\n✗ TIMEOUT: No cycles completed');
        shutdown('timeout');
      }
    }, 5 * 60 * 1000);  // 5 minutes
  }

  // Connect and start
  connect();
}

main();
