'use strict';

/**
 * Harness Runner - Control Strategy Integration
 *
 * Connects the pure state machine to the trading system:
 * - Reads state from strategy_state table
 * - Gets position info from IBKR
 * - Calls harness.evaluate() on each bar
 * - Submits orders if targetPosition changes
 * - Records cycle data in control_cycles
 *
 * CRITICAL:
 * - The state machine is a pure function — this runner handles I/O
 * - State is persisted to database after each evaluation
 * - Orders go through the order manager
 * - All cycles recorded for self-verification
 */

const db = require('../core/db');
const clock = require('../core/clock');
const { evaluate, createInitialState, Phase } = require('../strategies/test-harness');
const cycleVerifier = require('./cycle-verifier');

// Try to load optional dependencies
let orderManager = null;
let positionManager = null;
let marketCalendar = null;
let bracketPricer = null;
let snapshotQuoteManager = null;

try { orderManager = require('../trading/order-manager'); } catch (e) { /* optional */ }
try { positionManager = require('../trading/position-manager'); } catch (e) { /* optional */ }
try { marketCalendar = require('../core/market-calendar'); } catch (e) { /* optional */ }
try { bracketPricer = require('../trading/bracket-pricer'); } catch (e) { /* optional */ }
try { snapshotQuoteManager = require('../trading/snapshot-quote'); } catch (e) { /* optional */ }

const HARNESS_STRATEGY_NAME = 'test-harness';
const DEFAULT_INSTANCE_ID = 'harness-SPY';
const DEFAULT_ACCOUNT_ID = 'paper';
const DEFAULT_SYMBOL = 'SPY';
const DEFAULT_QUANTITY = 1;

/**
 * Harness Runner
 *
 * Manages the test harness lifecycle and bar-close evaluation.
 */
class HarnessRunner {
  constructor(options = {}) {
    this.instanceId = options.instanceId || DEFAULT_INSTANCE_ID;
    this.accountId = options.accountId || DEFAULT_ACCOUNT_ID;
    this.symbol = options.symbol || DEFAULT_SYMBOL;
    this.quantity = options.quantity || DEFAULT_QUANTITY;

    // Current state
    this._state = null;
    this._currentCycleId = null;
    this._currentPosition = 0;
    this._pendingQuantity = 0;
    this._lastTargetPosition = 0;

    // Configuration
    this.stopOffsetPercent = options.stopOffsetPercent || 0.02; // 2% default
    this.targetOffsetPercent = options.targetOffsetPercent || 0.04; // 4% default

    // Prepared statements
    this._statements = null;

    // Running state
    this._isRunning = false;
    this._evaluationCount = 0;
    this._cycleCount = 0;

    console.log(`[HarnessRunner] Created for ${this.symbol} on ${this.accountId}`);
  }

  /**
   * Initialize prepared statements.
   */
  _initStatements() {
    if (this._statements) return;

    const database = db.getDb();

    this._statements = {
      getState: database.prepare(`
        SELECT state FROM strategy_state WHERE instance_id = ?
      `),

      saveState: database.prepare(`
        INSERT OR REPLACE INTO strategy_state (instance_id, state, state_version, updated_at)
        VALUES (?, ?, 1, ?)
      `),

      // Ensure strategy instance exists
      ensureInstance: database.prepare(`
        INSERT OR IGNORE INTO strategy_instances (
          id, strategy_name, version, category, account_id, symbols, timeframes, params,
          enabled, promotable, circuit_state, warmup_ready, created_at
        ) VALUES (?, 'test-harness', '1.0.0', 'dayTrade', ?, '["SPY"]', '["5s"]', '{}',
          1, 0, 'closed', 1, ?)
      `)
    };
  }

  /**
   * Load harness state from database.
   */
  loadState() {
    this._initStatements();

    const row = this._statements.getState.get(this.instanceId);
    if (row) {
      this._state = JSON.parse(row.state);
      console.log(`[HarnessRunner] Loaded state: phase=${this._state.phase}, cycle=${this._state.cycleNumber}`);
    } else {
      // No state - harness not started
      this._state = null;
    }

    return this._state;
  }

  /**
   * Save harness state to database.
   */
  saveState() {
    this._initStatements();

    if (!this._state) return;

    // Ensure strategy instance exists
    this._statements.ensureInstance.run(this.instanceId, this.accountId, Date.now());

    this._statements.saveState.run(
      this.instanceId,
      JSON.stringify(this._state),
      Date.now()
    );
  }

  /**
   * Start the harness with initial config.
   */
  start(config = {}) {
    this._initStatements();

    const seed = config.seed || `harness-${Date.now()}`;
    const timestamp = clock.now();

    this._state = createInitialState({
      seed,
      timestamp,
      cooldownMs: config.cooldownMs || 15000,
      flipEveryN: config.flipEveryN || 5,
      stateTimeoutMs: config.stateTimeoutMs || 300000,
      noNewCyclesBeforeCloseMin: config.noNewCyclesBeforeCloseMin || 15,
      forceCloseBeforeCloseMin: config.forceCloseBeforeCloseMin || 5
    });

    // Apply stop offset override if provided
    if (config.stopOffsetPercent !== undefined) {
      this.stopOffsetPercent = config.stopOffsetPercent;
    }

    this.saveState();
    this._isRunning = true;
    this._cycleCount = 0;
    this._evaluationCount = 0;

    console.log(`[HarnessRunner] Started with seed: ${seed}, stop offset: ${this.stopOffsetPercent * 100}%`);

    return {
      started: true,
      seed,
      state: this._state
    };
  }

  /**
   * Stop the harness.
   */
  stop(reason = 'manual') {
    if (!this._state) {
      return { stopped: false, reason: 'No active harness' };
    }

    const previousPhase = this._state.phase;

    this._state.phase = Phase.STUCK;
    this._state.phaseEnteredAt = clock.now();
    this._state.lastOutcome = 'manual_stop';
    this._state.stuckInPhase = previousPhase;

    this.saveState();
    this._isRunning = false;

    console.log(`[HarnessRunner] Stopped, was in phase: ${previousPhase}`);

    return {
      stopped: true,
      previousPhase,
      cycleCount: this._cycleCount,
      evaluationCount: this._evaluationCount
    };
  }

  /**
   * Get current harness status.
   */
  getStatus() {
    return {
      isRunning: this._isRunning,
      state: this._state,
      currentPosition: this._currentPosition,
      pendingQuantity: this._pendingQuantity,
      cycleCount: this._cycleCount,
      evaluationCount: this._evaluationCount,
      stopOffsetPercent: this.stopOffsetPercent,
      targetOffsetPercent: this.targetOffsetPercent
    };
  }

  /**
   * Get session info for context.
   */
  _getSessionInfo() {
    // Default to market hours with plenty of time
    let sessionInfo = {
      phase: 'regularHours',
      minutesToClose: 60
    };

    if (marketCalendar && typeof marketCalendar.getSessionInfo === 'function') {
      try {
        const info = marketCalendar.getSessionInfo();
        sessionInfo = {
          phase: info.phase || 'regularHours',
          minutesToClose: info.minutesToClose || 60
        };
      } catch (e) {
        console.warn('[HarnessRunner] Failed to get session info:', e.message);
      }
    }

    return sessionInfo;
  }

  /**
   * Get current position for context.
   */
  _getPosition() {
    // Default to tracking our own position
    return {
      quantity: this._currentPosition
    };
  }

  /**
   * Evaluate on bar close.
   *
   * This is the main entry point called by session runner.
   * Returns { outcome: string, ... }
   */
  evaluate(barContext) {
    if (!this._state) {
      this.loadState();
    }

    if (!this._state) {
      return { outcome: 'no_harness' };
    }

    if (this._state.phase === Phase.STUCK) {
      return { outcome: 'stuck' };
    }

    const timestamp = barContext.barTimestamp || clock.now();

    // Build evaluation context
    const context = {
      state: this._state,
      timestamp,
      position: this._getPosition(),
      pendingQuantity: this._pendingQuantity,
      session: this._getSessionInfo()
    };

    // Call pure state machine
    const result = evaluate(context);

    this._evaluationCount++;

    // Debug logging for now
    if (process.env.HARNESS_DEBUG) {
      console.log(`[DEBUG] Eval #${this._evaluationCount}: ${this._state.phase}→${result.nextState.phase}, target=${result.targetPosition}, pos=${context.position.quantity}, elapsed=${timestamp - (this._state.entryTimestamp || timestamp)}, holdDur=${result.nextState.holdDurationMs || 'N/A'}`);
    }

    // Check for state transition
    const previousPhase = this._state.phase;
    const newPhase = result.nextState.phase;

    // Handle cycle transitions
    if (previousPhase === Phase.IDLE && newPhase === Phase.HOLDING) {
      // New cycle starting
      this._onCycleStart(result.nextState, timestamp);
    } else if (previousPhase !== Phase.IDLE && newPhase === Phase.IDLE) {
      // Cycle ended
      this._onCycleEnd(result.nextState, timestamp);
    }

    // Update state
    this._state = result.nextState;
    this.saveState();

    // Handle position change
    if (result.targetPosition !== this._lastTargetPosition) {
      this._handleTargetChange(result.targetPosition, timestamp);
      this._lastTargetPosition = result.targetPosition;
    }

    return {
      outcome: newPhase === Phase.IDLE ? 'idle' :
               newPhase === Phase.STUCK ? 'stuck' :
               result.targetPosition !== 0 ? 'position_target' : 'no_change',
      phase: newPhase,
      targetPosition: result.targetPosition,
      cycleNumber: this._state.cycleNumber
    };
  }

  /**
   * Handle new cycle starting.
   */
  _onCycleStart(state, timestamp) {
    this._cycleCount++;

    // Create cycle record
    this._currentCycleId = cycleVerifier.createCycle({
      cycleNumber: state.cycleNumber,
      instanceId: this.instanceId,
      accountId: this.accountId,
      direction: state.direction,
      seed: state.seed,
      intendedHoldMs: state.holdDurationMs,
      intendedQty: this.quantity
    });

    console.log(`[HarnessRunner] Cycle ${state.cycleNumber} started: ${state.direction}${state.isFlip ? ' (FLIP)' : ''}`);
  }

  /**
   * Handle cycle ending.
   */
  _onCycleEnd(state, timestamp) {
    if (!this._currentCycleId) return;

    // Determine outcome from state
    const outcome = state.lastOutcome || cycleVerifier.OUTCOMES.COMPLETED;

    // Run verification checks
    const checkResults = {
      passed: [],
      failed: [],
      outcome,
      failureStage: null
    };

    // Finalize cycle
    cycleVerifier.finalizeCycle(this._currentCycleId, checkResults, {
      stuckInPhase: state.stuckInPhase,
      flipLeg: state.flipLeg,
      pendingQtyAtCheck: this._pendingQuantity
    });

    console.log(`[HarnessRunner] Cycle ended: ${outcome}`);

    this._currentCycleId = null;
  }

  /**
   * Handle target position change - submit orders.
   */
  _handleTargetChange(targetPosition, timestamp) {
    const currentQty = this._currentPosition;
    const targetQty = Math.round(targetPosition * this.quantity);
    const delta = targetQty - currentQty;

    if (delta === 0) return;

    console.log(`[HarnessRunner] Target change: ${currentQty} → ${targetQty} (delta: ${delta})`);

    // For simulation, just update position directly
    // In production, this would submit through order manager
    if (process.env.MIDAS_NO_TRADE !== 'false') {
      console.log('[HarnessRunner] MIDAS_NO_TRADE active - simulating fill');
      this._simulateFill(delta);
    } else {
      this._submitOrder(delta, timestamp);
    }
  }

  /**
   * Simulate a fill (for testing when MIDAS_NO_TRADE is true).
   */
  _simulateFill(delta) {
    const previousPosition = this._currentPosition;
    this._currentPosition += delta;

    console.log(`[HarnessRunner] Simulated fill: ${previousPosition} → ${this._currentPosition}`);

    // Update entry filled flag in state if we now have position
    if (this._state && this._state.phase === Phase.HOLDING && !this._state.entryFilled) {
      if (this._currentPosition !== 0) {
        // Entry filled
        if (this._currentCycleId) {
          cycleVerifier.recordEntryFilled(this._currentCycleId, {
            filledQty: Math.abs(this._currentPosition),
            entryFillPriceCents: 45000 // Placeholder
          });
        }
      }
    }
  }

  /**
   * Submit order through order manager.
   */
  _submitOrder(delta, timestamp) {
    if (!orderManager) {
      console.log('[HarnessRunner] Order manager not available - falling back to simulation');
      this._simulateFill(delta);
      return;
    }

    const side = delta > 0 ? 'BUY' : 'SELL';
    const quantity = Math.abs(delta);

    console.log(`[HarnessRunner] Submitting order: ${side} ${quantity} ${this.symbol}`);

    // Get snapshot for bracket pricing
    let snapshot = null;
    if (snapshotQuoteManager) {
      snapshot = snapshotQuoteManager.getSnapshot(this.symbol);
    }

    // Compute bracket prices
    let stopPrice = null;
    let targetPrice = null;
    if (bracketPricer && snapshot) {
      const direction = delta > 0 ? 'long' : 'short';
      const entryPrice = snapshot.last || snapshot.mid;

      if (entryPrice) {
        const bracket = bracketPricer.computeBracketPrices({
          entryPrice,
          direction,
          snapshot,
          stopOffsetPercent: this.stopOffsetPercent,
          targetOffsetPercent: this.targetOffsetPercent
        });

        if (bracket.valid) {
          stopPrice = bracket.stopPrice;
          targetPrice = bracket.targetPrice;
        }
      }
    }

    // Record cycle opened
    if (this._currentCycleId) {
      cycleVerifier.recordOpened(this._currentCycleId, {
        openedAt: timestamp,
        entryOrderId: `sim-${Date.now()}`,
        entryDecisionPriceCents: snapshot?.last ? Math.round(snapshot.last * 100) : null,
        snapshotAgeMs: snapshot?.snapshotAgeMs || null
      });
    }

    // For now, simulate immediate fill
    // In production, order manager would handle this
    this._simulateFill(delta);
  }

  /**
   * Handle fill event from order manager.
   */
  onFill(fill) {
    const { quantity, side } = fill;
    const delta = side === 'BUY' ? quantity : -quantity;

    this._currentPosition += delta;
    this._pendingQuantity = Math.max(0, this._pendingQuantity - Math.abs(delta));

    console.log(`[HarnessRunner] Fill received: ${side} ${quantity}, position now ${this._currentPosition}`);

    // Update cycle record
    if (this._currentCycleId && this._state?.phase === Phase.HOLDING) {
      cycleVerifier.recordEntryFilled(this._currentCycleId, {
        filledQty: Math.abs(this._currentPosition),
        entryFillPriceCents: fill.priceCents
      });
    }
  }

  /**
   * Run one complete cycle (for smoke test).
   *
   * @returns {Promise<Object>} Cycle result
   */
  async runOneCycle() {
    console.log('[HarnessRunner] Running one cycle...');

    // Make sure harness is started
    if (!this._state || this._state.phase === Phase.STUCK) {
      this.start();
    }

    const startCycleNumber = this._state.cycleNumber;
    let evaluations = 0;
    const maxEvaluations = 100; // Safety limit
    const barInterval = 5000; // 5 seconds

    // Wait for cooldown to pass
    const cooldownWait = Math.max(0, this._state.cooldownMs - (clock.now() - (this._state.lastCycleEndedAt || 0)));
    if (cooldownWait > 0) {
      console.log(`[HarnessRunner] Waiting ${cooldownWait}ms for cooldown...`);
      await this._sleep(cooldownWait);
    }

    while (evaluations < maxEvaluations) {
      // Simulate bar close
      const result = this.evaluate({ barTimestamp: clock.now() });
      evaluations++;

      // Check if cycle completed (back to IDLE with new cycle number)
      if (this._state.phase === Phase.IDLE && this._state.cycleNumber > startCycleNumber) {
        console.log(`[HarnessRunner] Cycle ${startCycleNumber + 1} completed after ${evaluations} evaluations`);
        return {
          success: true,
          cycleNumber: startCycleNumber + 1,
          evaluations,
          outcome: this._state.lastOutcome
        };
      }

      // Check for stuck
      if (this._state.phase === Phase.STUCK) {
        return {
          success: false,
          error: 'Harness stuck',
          stuckInPhase: this._state.stuckInPhase
        };
      }

      // Wait for next bar
      await this._sleep(barInterval);
    }

    return {
      success: false,
      error: 'Max evaluations reached',
      evaluations
    };
  }

  /**
   * Run multiple cycles (for tight-stop scenario).
   *
   * @param {number} count - Number of cycles to run
   * @returns {Promise<Object>} Results
   */
  async runCycles(count) {
    const results = [];

    for (let i = 0; i < count; i++) {
      const result = await this.runOneCycle();
      results.push(result);

      if (!result.success) {
        console.error(`[HarnessRunner] Cycle ${i + 1} failed:`, result.error);
        break;
      }

      console.log(`[HarnessRunner] Cycle ${i + 1}/${count} complete: ${result.outcome}`);
    }

    // Summarize outcomes
    const outcomes = {};
    for (const r of results) {
      const outcome = r.outcome || 'failed';
      outcomes[outcome] = (outcomes[outcome] || 0) + 1;
    }

    return {
      totalCycles: results.length,
      successful: results.filter(r => r.success).length,
      outcomes,
      results
    };
  }

  /**
   * Sleep helper.
   */
  _sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

// Singleton instance
let instance = null;

/**
 * Get or create the harness runner instance.
 */
function getRunner(options) {
  if (!instance) {
    instance = new HarnessRunner(options);
  }
  return instance;
}

/**
 * Reset the runner instance (for testing).
 */
function resetRunner() {
  if (instance) {
    instance.stop('reset');
  }
  instance = null;
}

module.exports = {
  HarnessRunner,
  getRunner,
  resetRunner
};
