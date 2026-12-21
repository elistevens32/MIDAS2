'use strict';

/**
 * Control harness: restart handling and cycle-level circuit breaker.
 *
 * CONTROL_STRATEGY_GAPS MISSING 2 — "The harness must not survive a restart
 * mid-cycle": on startup any cycle not in IDLE is closed as 'interrupted' and
 * the harness restarts from IDLE. If MIDAS still shows a position or working
 * orders for the instance, the harness is parked in STUCK
 * (stuckInPhase 'restart_unreconciled') and opens nothing until the operator
 * has checked the broker and reset it. (Automatic broker reconciliation needs
 * the Gateway and is not wired yet.)
 *
 * CONTROL_STRATEGY_GAPS MISSING 1 — "Cycle-level circuit breaker": N
 * consecutive failed cycles (default 3, params.maxConsecutiveFailures) park
 * the harness in STUCK (stuckInPhase 'circuit_breaker'), record why, and
 * alert. Distinct from the per-state timeout.
 */

const db = require('../core/db');
const clock = require('../core/clock');
const stateManager = require('../assay/state-manager');

const FAILED_OUTCOMES = ['failed', 'entry_failed', 'timeout'];
const DEFAULT_MAX_CONSECUTIVE_FAILURES = 3;

function logEvent(type, detail) {
  try {
    db.run('INSERT INTO events (type, source, detail, created_at) VALUES (?, ?, ?, ?)',
      [type, 'harness-recovery', JSON.stringify(detail), clock.now()]);
  } catch (err) { /* never block on logging */ }
}

function alert(message) {
  console.error(`[HarnessRecovery] ${message}`);
  try {
    require('../notifications/router').route({
      type: 'control_harness_stopped', severity: 'critical', message
    });
  } catch (err) { /* router may be unavailable in tests */ }
}

function park(instanceId, state, stuckInPhase, lastOutcome) {
  const now = clock.now();
  stateManager.saveState(instanceId, {
    ...state,
    phase: 'STUCK',
    phaseEnteredAt: now,
    stuckInPhase,
    lastOutcome
  }, now);
}

/**
 * Run once per process before the harness is evaluated.
 * @returns {Object} what was done
 */
function recoverOnStartup(instanceId) {
  const state = stateManager.getState(instanceId);
  const result = { instanceId, interruptedCycles: 0, action: 'none' };

  // Close cycles left open by the previous process
  const open = db.query(`SELECT id FROM control_cycles WHERE instance_id = ? AND outcome = 'in_progress'`, [instanceId]);
  for (const c of open) {
    db.run(`UPDATE control_cycles SET outcome = 'interrupted', failure_stage = 'restart' WHERE id = ?`, [c.id]);
  }
  result.interruptedCycles = open.length;

  if (!state || Object.keys(state).length === 0) return result;

  const midCycle = !['IDLE', 'SESSION_END', 'STUCK'].includes(state.phase);

  const pos = require('../positions/tracker').getPosition(null, instanceId);
  const working = require('../orders/order-manager').getWorkingOrders({ instanceId });
  const unreconciled = (pos && pos.quantity !== 0) || working.length > 0;

  if (unreconciled && state.phase !== 'STUCK') {
    park(instanceId, state, 'restart_unreconciled', 'interrupted');
    result.action = 'parked_unreconciled';
    alert(`Control harness ${instanceId} parked after restart: MIDAS shows position ${pos ? pos.quantity : 0} and ${working.length} working order(s). Check the broker, flatten, then reset the harness.`);
  } else if (midCycle) {
    const now = clock.now();
    const idle = {};
    for (const k of ['seed', 'cycleNumber', 'cooldownMs', 'flipEveryN', 'stateTimeoutMs',
      'noNewCyclesBeforeCloseMin', 'forceCloseBeforeCloseMin']) idle[k] = state[k];
    Object.assign(idle, { phase: 'IDLE', phaseEnteredAt: now, lastCycleEndedAt: now, lastOutcome: 'interrupted' });
    stateManager.saveState(instanceId, idle, now);
    result.action = 'reset_to_idle';
  }

  if (result.action !== 'none' || result.interruptedCycles > 0) logEvent('control_harness_restart', result);
  return result;
}

/**
 * After a cycle is finalized: stop the harness on N consecutive failures.
 * @returns {boolean} true if the harness was stopped
 */
function checkCircuitBreaker(instanceId, params = {}) {
  const limit = Number.isInteger(params.maxConsecutiveFailures) && params.maxConsecutiveFailures > 0
    ? params.maxConsecutiveFailures : DEFAULT_MAX_CONSECUTIVE_FAILURES;
  const recent = db.query(`
    SELECT outcome FROM control_cycles
    WHERE instance_id = ? AND outcome NOT IN ('in_progress', 'interrupted')
    ORDER BY id DESC LIMIT ?`, [instanceId, limit]);
  if (recent.length < limit || !recent.every(r => FAILED_OUTCOMES.includes(r.outcome))) return false;

  const state = stateManager.getState(instanceId) || {};
  if (state.phase === 'STUCK') return false;
  park(instanceId, state, 'circuit_breaker', 'failed');
  logEvent('control_harness_circuit_breaker', { instanceId, consecutiveFailures: limit, outcomes: recent.map(r => r.outcome) });
  alert(`Control harness ${instanceId} STOPPED: ${limit} consecutive failed cycles (${recent.map(r => r.outcome).join(', ')}). The pipeline is broken; state preserved for diagnosis.`);
  return true;
}

/**
 * Operator reset: back to IDLE (only when MIDAS shows flat and nothing working).
 */
function resetHarness(instanceId) {
  const pos = require('../positions/tracker').getPosition(null, instanceId);
  const working = require('../orders/order-manager').getWorkingOrders({ instanceId });
  if ((pos && pos.quantity !== 0) || working.length > 0) {
    return { reset: false, reason: 'position or working orders still present' };
  }
  const state = stateManager.getState(instanceId) || {};
  const now = clock.now();
  stateManager.saveState(instanceId, {
    ...state, phase: 'IDLE', phaseEnteredAt: now, lastCycleEndedAt: now, stuckInPhase: null
  }, now);
  logEvent('control_harness_reset', { instanceId });
  return { reset: true };
}

module.exports = { recoverOnStartup, checkCircuitBreaker, resetHarness, DEFAULT_MAX_CONSECUTIVE_FAILURES };
