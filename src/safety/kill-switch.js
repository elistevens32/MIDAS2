'use strict';

/**
 * Kill Switch - Phase 8.6
 *
 * Emergency position flattening that operates in ALL modes.
 * No rule or mode can block the kill switch.
 *
 * SEQUENCE (must be followed exactly):
 * 1. Cancel bracket children (stops, profit targets)
 * 2. CONFIRM cancellation (wait for broker acknowledgment)
 * 3. Flatten all positions (submit market exit orders)
 * 4. Poll until confirmed flat (verify all positions closed)
 *
 * Each step must complete before moving to the next.
 */

const db = require('../core/db');
const clock = require('../core/clock');

// Kill switch states
const KILL_SWITCH_STATE = Object.freeze({
  IDLE: 'idle',
  CANCELLING_CHILDREN: 'cancelling_children',
  AWAITING_CANCEL_CONFIRM: 'awaiting_cancel_confirm',
  FLATTENING: 'flattening',
  AWAITING_FLAT_CONFIRM: 'awaiting_flat_confirm',
  COMPLETED: 'completed',
  FAILED: 'failed'
});

// Step outcomes
const STEP_OUTCOME = Object.freeze({
  SUCCESS: 'success',
  PENDING: 'pending',
  TIMEOUT: 'timeout',
  ERROR: 'error'
});

// Default configuration
const DEFAULT_CONFIG = Object.freeze({
  // Maximum time to wait for cancel confirmation (ms)
  cancelConfirmTimeoutMs: 30000,

  // Maximum time to wait for flat confirmation (ms)
  flatConfirmTimeoutMs: 60000,

  // Polling interval for confirmations (ms)
  pollIntervalMs: 500,

  // Maximum retries for each step
  maxRetries: 3
});

// Module state
let state = KILL_SWITCH_STATE.IDLE;
let activationTime = null;
let triggeredBy = null;
let reason = null;
let stepResults = [];
let config = { ...DEFAULT_CONFIG };

// Callbacks for broker operations (injected)
let cancelChildrenFn = null;
let getCancelStatusFn = null;
let flattenPositionsFn = null;
let getPositionsFn = null;

/**
 * Initialize the kill switch with callbacks.
 *
 * @param {Object} options - Kill switch options
 * @param {Function} [options.cancelChildren] - Cancel bracket children
 * @param {Function} [options.getCancelStatus] - Check if cancels confirmed
 * @param {Function} [options.flattenPositions] - Submit flatten orders
 * @param {Function} [options.getPositions] - Get current positions
 */
function init(options = {}) {
  if (options.cancelChildren) cancelChildrenFn = options.cancelChildren;
  if (options.getCancelStatus) getCancelStatusFn = options.getCancelStatus;
  if (options.flattenPositions) flattenPositionsFn = options.flattenPositions;
  if (options.getPositions) getPositionsFn = options.getPositions;

  if (options.cancelConfirmTimeoutMs) config.cancelConfirmTimeoutMs = options.cancelConfirmTimeoutMs;
  if (options.flatConfirmTimeoutMs) config.flatConfirmTimeoutMs = options.flatConfirmTimeoutMs;
  if (options.pollIntervalMs) config.pollIntervalMs = options.pollIntervalMs;
  if (options.maxRetries) config.maxRetries = options.maxRetries;
}

/**
 * Reset the kill switch (for testing).
 */
function reset() {
  state = KILL_SWITCH_STATE.IDLE;
  activationTime = null;
  triggeredBy = null;
  reason = null;
  stepResults = [];
  config = { ...DEFAULT_CONFIG };
  cancelChildrenFn = null;
  getCancelStatusFn = null;
  flattenPositionsFn = null;
  getPositionsFn = null;
}

/**
 * Trigger the kill switch.
 *
 * CRITICAL: This operates in ALL modes. No rule may block it.
 *
 * @param {Object} params - Trigger parameters
 * @param {string} params.triggeredBy - Who/what triggered (operator, detector, etc.)
 * @param {string} params.reason - Why it was triggered
 * @returns {Object} Activation result
 */
function trigger({ triggeredBy: by, reason: why }) {
  if (state !== KILL_SWITCH_STATE.IDLE) {
    return {
      activated: false,
      reason: 'already_active',
      currentState: state
    };
  }

  const now = clock.now();
  state = KILL_SWITCH_STATE.CANCELLING_CHILDREN;
  activationTime = now;
  triggeredBy = by;
  reason = why;
  stepResults = [];

  // Log the activation
  logEvent({
    type: 'kill_switch_triggered',
    triggeredBy: by,
    reason: why,
    timestamp: now
  });

  // Raise alert
  raiseAlert({
    severity: 'critical',
    alertKey: 'kill_switch:activated',
    message: formatActivationAlert({ triggeredBy: by, reason: why })
  });

  return {
    activated: true,
    state,
    activationTime: now,
    triggeredBy: by,
    reason: why
  };
}

/**
 * Execute the next step in the kill switch sequence.
 *
 * Call this repeatedly until state is COMPLETED or FAILED.
 *
 * @returns {Promise<Object>} Step result
 */
async function executeStep() {
  const now = clock.now();

  switch (state) {
    case KILL_SWITCH_STATE.IDLE:
      return { step: 'idle', outcome: STEP_OUTCOME.SUCCESS, message: 'Not active' };

    case KILL_SWITCH_STATE.CANCELLING_CHILDREN:
      return await executeCancelChildren();

    case KILL_SWITCH_STATE.AWAITING_CANCEL_CONFIRM:
      return await executeAwaitCancelConfirm();

    case KILL_SWITCH_STATE.FLATTENING:
      return await executeFlatten();

    case KILL_SWITCH_STATE.AWAITING_FLAT_CONFIRM:
      return await executeAwaitFlatConfirm();

    case KILL_SWITCH_STATE.COMPLETED:
      return { step: 'completed', outcome: STEP_OUTCOME.SUCCESS, message: 'Kill switch completed' };

    case KILL_SWITCH_STATE.FAILED:
      return { step: 'failed', outcome: STEP_OUTCOME.ERROR, message: 'Kill switch failed' };

    default:
      return { step: 'unknown', outcome: STEP_OUTCOME.ERROR, message: `Unknown state: ${state}` };
  }
}

/**
 * Execute cancel children step.
 */
async function executeCancelChildren() {
  const stepStart = clock.now();

  try {
    if (cancelChildrenFn) {
      const result = await cancelChildrenFn();
      recordStepResult({
        step: 'cancel_children',
        outcome: STEP_OUTCOME.SUCCESS,
        detail: result,
        durationMs: clock.now() - stepStart
      });
    } else {
      // Not wired: nothing was cancelled. Never record that as success.
      recordStepResult({
        step: 'cancel_children',
        outcome: STEP_OUTCOME.ERROR,
        detail: 'not_wired',
        error: 'kill switch has no cancel callback - nothing was cancelled',
        durationMs: clock.now() - stepStart
      });
    }

    // Move to awaiting confirmation
    state = KILL_SWITCH_STATE.AWAITING_CANCEL_CONFIRM;

    return {
      step: 'cancel_children',
      outcome: STEP_OUTCOME.SUCCESS,
      nextState: state
    };
  } catch (err) {
    recordStepResult({
      step: 'cancel_children',
      outcome: STEP_OUTCOME.ERROR,
      error: err.message,
      durationMs: clock.now() - stepStart
    });

    // Still proceed - we must attempt to flatten even if cancel failed
    state = KILL_SWITCH_STATE.AWAITING_CANCEL_CONFIRM;

    return {
      step: 'cancel_children',
      outcome: STEP_OUTCOME.ERROR,
      error: err.message,
      nextState: state
    };
  }
}

/**
 * Execute await cancel confirmation step.
 */
async function executeAwaitCancelConfirm() {
  const stepStart = clock.now();

  try {
    if (getCancelStatusFn) {
      const status = await getCancelStatusFn();

      if (status.confirmed) {
        recordStepResult({
          step: 'await_cancel_confirm',
          outcome: STEP_OUTCOME.SUCCESS,
          detail: status,
          durationMs: clock.now() - stepStart
        });

        state = KILL_SWITCH_STATE.FLATTENING;

        return {
          step: 'await_cancel_confirm',
          outcome: STEP_OUTCOME.SUCCESS,
          nextState: state
        };
      }

      // Check timeout
      const elapsed = clock.now() - activationTime;
      if (elapsed > config.cancelConfirmTimeoutMs) {
        recordStepResult({
          step: 'await_cancel_confirm',
          outcome: STEP_OUTCOME.TIMEOUT,
          detail: { elapsed, timeout: config.cancelConfirmTimeoutMs },
          durationMs: clock.now() - stepStart
        });

        // Proceed anyway - must attempt flatten
        state = KILL_SWITCH_STATE.FLATTENING;

        raiseAlert({
          severity: 'warning',
          alertKey: 'kill_switch:cancel_timeout',
          message: formatTimeoutAlert('cancel confirmation', elapsed)
        });

        return {
          step: 'await_cancel_confirm',
          outcome: STEP_OUTCOME.TIMEOUT,
          nextState: state
        };
      }

      // Still pending
      return {
        step: 'await_cancel_confirm',
        outcome: STEP_OUTCOME.PENDING,
        pending: status.pending || 0
      };
    } else {
      // No callback - cannot confirm. Record the error, still try to flatten.
      recordStepResult({
        step: 'await_cancel_confirm',
        outcome: STEP_OUTCOME.ERROR,
        detail: 'not_wired',
        error: 'kill switch has no cancel-status callback - cancels unconfirmed',
        durationMs: clock.now() - stepStart
      });

      state = KILL_SWITCH_STATE.FLATTENING;

      return {
        step: 'await_cancel_confirm',
        outcome: STEP_OUTCOME.ERROR,
        nextState: state
      };
    }
  } catch (err) {
    recordStepResult({
      step: 'await_cancel_confirm',
      outcome: STEP_OUTCOME.ERROR,
      error: err.message,
      durationMs: clock.now() - stepStart
    });

    // Proceed to flatten anyway
    state = KILL_SWITCH_STATE.FLATTENING;

    return {
      step: 'await_cancel_confirm',
      outcome: STEP_OUTCOME.ERROR,
      error: err.message,
      nextState: state
    };
  }
}

/**
 * Execute flatten positions step.
 */
async function executeFlatten() {
  const stepStart = clock.now();

  try {
    if (flattenPositionsFn) {
      const result = await flattenPositionsFn();
      recordStepResult({
        step: 'flatten',
        outcome: STEP_OUTCOME.SUCCESS,
        detail: result,
        durationMs: clock.now() - stepStart
      });
    } else {
      // Not wired: no closing orders were sent. Never record that as success.
      recordStepResult({
        step: 'flatten',
        outcome: STEP_OUTCOME.ERROR,
        detail: 'not_wired',
        error: 'kill switch has no flatten callback - no positions were closed',
        durationMs: clock.now() - stepStart
      });
    }

    state = KILL_SWITCH_STATE.AWAITING_FLAT_CONFIRM;

    return {
      step: 'flatten',
      outcome: STEP_OUTCOME.SUCCESS,
      nextState: state
    };
  } catch (err) {
    recordStepResult({
      step: 'flatten',
      outcome: STEP_OUTCOME.ERROR,
      error: err.message,
      durationMs: clock.now() - stepStart
    });

    // Still proceed to await - some orders may have gone through
    state = KILL_SWITCH_STATE.AWAITING_FLAT_CONFIRM;

    return {
      step: 'flatten',
      outcome: STEP_OUTCOME.ERROR,
      error: err.message,
      nextState: state
    };
  }
}

/**
 * Execute await flat confirmation step.
 */
async function executeAwaitFlatConfirm() {
  const stepStart = clock.now();
  const flattenStart = getFlattenStartTime();

  try {
    if (getPositionsFn) {
      const positions = await getPositionsFn();

      if (positions.length === 0 || positions.every(p => p.quantity === 0)) {
        recordStepResult({
          step: 'await_flat_confirm',
          outcome: STEP_OUTCOME.SUCCESS,
          detail: { positions: positions.length },
          durationMs: clock.now() - stepStart
        });

        state = KILL_SWITCH_STATE.COMPLETED;

        logEvent({
          type: 'kill_switch_completed',
          triggeredBy,
          reason,
          durationMs: clock.now() - activationTime
        });

        raiseAlert({
          severity: 'info',
          alertKey: 'kill_switch:completed',
          message: formatCompletionAlert()
        });

        return {
          step: 'await_flat_confirm',
          outcome: STEP_OUTCOME.SUCCESS,
          nextState: state
        };
      }

      // Check timeout
      const elapsed = clock.now() - flattenStart;
      if (elapsed > config.flatConfirmTimeoutMs) {
        recordStepResult({
          step: 'await_flat_confirm',
          outcome: STEP_OUTCOME.TIMEOUT,
          detail: { elapsed, timeout: config.flatConfirmTimeoutMs, remainingPositions: positions.length },
          durationMs: clock.now() - stepStart
        });

        state = KILL_SWITCH_STATE.FAILED;

        raiseAlert({
          severity: 'critical',
          alertKey: 'kill_switch:flat_timeout',
          message: formatFlatTimeoutAlert(positions)
        });

        return {
          step: 'await_flat_confirm',
          outcome: STEP_OUTCOME.TIMEOUT,
          remainingPositions: positions,
          nextState: state
        };
      }

      // Still pending
      return {
        step: 'await_flat_confirm',
        outcome: STEP_OUTCOME.PENDING,
        remainingPositions: positions.length
      };
    } else {
      // No way to see positions: we cannot claim to be flat. FAIL loudly.
      recordStepResult({
        step: 'await_flat_confirm',
        outcome: STEP_OUTCOME.ERROR,
        detail: 'not_wired',
        error: 'kill switch has no positions callback - flat state unknown',
        durationMs: clock.now() - stepStart
      });

      state = KILL_SWITCH_STATE.FAILED;

      raiseAlert({
        severity: 'critical',
        alertKey: 'kill_switch:not_wired',
        message: 'KILL SWITCH NOT WIRED: cannot confirm positions are flat. Check the broker manually NOW.'
      });

      return {
        step: 'await_flat_confirm',
        outcome: STEP_OUTCOME.ERROR,
        error: 'not_wired',
        nextState: state
      };
    }
  } catch (err) {
    recordStepResult({
      step: 'await_flat_confirm',
      outcome: STEP_OUTCOME.ERROR,
      error: err.message,
      durationMs: clock.now() - stepStart
    });

    // Don't immediately fail - keep polling
    return {
      step: 'await_flat_confirm',
      outcome: STEP_OUTCOME.ERROR,
      error: err.message
    };
  }
}

/**
 * Get the time when flatten step started.
 */
function getFlattenStartTime() {
  const flattenStep = stepResults.find(s => s.step === 'flatten');
  return flattenStep ? flattenStep.timestamp : activationTime;
}

/**
 * Record a step result.
 */
function recordStepResult(result) {
  stepResults.push({
    ...result,
    timestamp: clock.now()
  });
}

/**
 * Log an event to the database.
 */
function logEvent(eventData) {
  const now = clock.now();

  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, ['kill_switch', 'kill-switch', JSON.stringify(eventData), now]);
}

/**
 * Raise an alert.
 */
function raiseAlert({ severity, alertKey, message }) {
  const now = clock.now();

  db.run(`
    INSERT INTO outbox (channel, severity, message, alert_key, created_at)
    VALUES (?, ?, ?, ?, ?)
  `, ['telegram', severity, message, alertKey, now]);
}

/**
 * Format activation alert message.
 */
function formatActivationAlert({ triggeredBy, reason }) {
  return [
    'KILL SWITCH ACTIVATED',
    '',
    `Triggered by: ${triggeredBy}`,
    `Reason: ${reason}`,
    '',
    'WHAT IS HAPPENING:',
    '1. Cancelling all bracket children (stops, profit targets)',
    '2. Will confirm cancellations',
    '3. Will submit flatten orders for all positions',
    '4. Will poll until confirmed flat',
    '',
    'WHAT TO DO:',
    '1. Monitor TWS/IBKR Client Portal for order activity',
    '2. Do NOT place manual orders until completed',
    '3. Wait for completion confirmation',
    '',
    'RUNBOOK: #kill-switch'
  ].join('\n');
}

/**
 * Format timeout alert message.
 */
function formatTimeoutAlert(stepName, elapsedMs) {
  const elapsedSeconds = Math.round(elapsedMs / 1000);
  return [
    `KILL SWITCH TIMEOUT: ${stepName.toUpperCase()}`,
    '',
    `Waited: ${elapsedSeconds} seconds`,
    '',
    'WHAT HAPPENED:',
    `Timeout waiting for ${stepName}.`,
    'Proceeding to next step anyway.',
    '',
    'WHAT TO DO:',
    '1. Check IBKR Client Portal for order status',
    '2. Verify orders were processed',
    '',
    'RUNBOOK: #kill-switch-timeout'
  ].join('\n');
}

/**
 * Format flat timeout alert message.
 */
function formatFlatTimeoutAlert(remainingPositions) {
  const positionSummary = remainingPositions
    .map(p => `  ${p.symbol || p.conId}: ${p.quantity}`)
    .join('\n');

  return [
    'KILL SWITCH FAILED: POSITIONS REMAIN',
    '',
    'WHAT HAPPENED:',
    'Kill switch timed out with positions still open.',
    '',
    'REMAINING POSITIONS:',
    positionSummary || '  (unable to determine)',
    '',
    'WHAT TO DO:',
    '1. IMMEDIATELY check IBKR Client Portal',
    '2. Manually close remaining positions',
    '3. Investigate why flatten orders did not complete',
    '',
    'RUNBOOK: #kill-switch-failed'
  ].join('\n');
}

/**
 * Format completion alert message.
 */
function formatCompletionAlert() {
  const durationSeconds = Math.round((clock.now() - activationTime) / 1000);

  return [
    'KILL SWITCH COMPLETED',
    '',
    `Duration: ${durationSeconds} seconds`,
    `Triggered by: ${triggeredBy}`,
    `Reason: ${reason}`,
    '',
    'All positions confirmed flat.',
    '',
    'WHAT TO DO:',
    '1. Review kill switch events in journal',
    '2. Investigate root cause',
    '3. Reset system when ready to resume trading',
    '',
    'RUNBOOK: #kill-switch-recovery'
  ].join('\n');
}

/**
 * Get current kill switch status.
 *
 * @returns {Object} Status
 */
function getStatus() {
  return {
    state,
    isActive: state !== KILL_SWITCH_STATE.IDLE &&
              state !== KILL_SWITCH_STATE.COMPLETED &&
              state !== KILL_SWITCH_STATE.FAILED,
    activationTime,
    triggeredBy,
    reason,
    stepResults: [...stepResults],
    durationMs: activationTime ? clock.now() - activationTime : null
  };
}

/**
 * Get current state.
 *
 * @returns {string} State
 */
function getState() {
  return state;
}

/**
 * Check if kill switch is active.
 *
 * @returns {boolean} True if active
 */
function isActive() {
  return state !== KILL_SWITCH_STATE.IDLE &&
         state !== KILL_SWITCH_STATE.COMPLETED &&
         state !== KILL_SWITCH_STATE.FAILED;
}

/**
 * Force reset the kill switch (for recovery after failure).
 *
 * @param {Object} params - Reset parameters
 * @param {string} params.resetBy - Who is resetting
 * @param {string} params.reason - Why resetting
 * @returns {Object} Result
 */
function forceReset({ resetBy, reason: resetReason }) {
  const previousState = state;

  logEvent({
    type: 'kill_switch_force_reset',
    previousState,
    resetBy,
    reason: resetReason
  });

  state = KILL_SWITCH_STATE.IDLE;
  activationTime = null;
  triggeredBy = null;
  reason = null;
  stepResults = [];

  return {
    reset: true,
    previousState
  };
}

/**
 * Get kill switch history.
 *
 * @param {Object} options - Query options
 * @param {number} [options.limit=10] - Maximum entries
 * @returns {Array<Object>} History entries
 */
function getHistory({ limit = 10 } = {}) {
  const rows = db.query(`
    SELECT *
    FROM events
    WHERE type = 'kill_switch'
    ORDER BY created_at DESC
    LIMIT ?
  `, [limit]);

  return rows.map(row => ({
    ...row,
    detail: JSON.parse(row.detail)
  }));
}

/**
 * Run the full kill switch sequence.
 *
 * This is a convenience method that runs all steps to completion.
 * In production, you might call executeStep() in a loop instead.
 *
 * @returns {Promise<Object>} Final result
 */
async function runToCompletion({ wait = false } = {}) {
  const maxIterations = 100000; // Safety limit
  let iterations = 0;

  while (iterations < maxIterations) {
    iterations++;

    const result = await executeStep();

    if (state === KILL_SWITCH_STATE.COMPLETED) {
      return {
        success: true,
        state,
        iterations,
        stepResults: [...stepResults]
      };
    }

    if (state === KILL_SWITCH_STATE.FAILED) {
      return {
        success: false,
        state,
        iterations,
        stepResults: [...stepResults]
      };
    }

    if (state === KILL_SWITCH_STATE.IDLE) {
      return {
        success: false,
        state,
        reason: 'not_triggered',
        iterations
      };
    }

    // For pending states, we'd normally wait pollIntervalMs
    // In tests, this is mocked by advancing clock
    if (result.outcome === STEP_OUTCOME.PENDING) {
      if (!wait) {
        // Tests drive the clock themselves and call again
        break;
      }
      // Real usage: poll until confirmed or the step's own timeout fails it
      await new Promise(resolve => setTimeout(resolve, config.pollIntervalMs));
    }
  }

  return {
    success: false,
    state,
    reason: 'max_iterations',
    iterations
  };
}

module.exports = {
  // Lifecycle
  init,
  reset,

  // Trigger and execute
  trigger,
  executeStep,
  runToCompletion,

  // Status
  getStatus,
  getState,
  isActive,
  getHistory,

  // Recovery
  forceReset,

  // Constants
  KILL_SWITCH_STATE,
  STEP_OUTCOME
};
