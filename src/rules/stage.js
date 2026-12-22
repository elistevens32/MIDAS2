'use strict';

/**
 * Rules stage - Hookup Plan V2, H3.5
 *
 * Runs between the strategy (signal) and the risk gate in the signal
 * pipeline. It can veto an entry or an increase; it can never block a move
 * toward flat (rules/exit-guard, applied inside the engine and again here
 * when the runtime is not ready or the engine fails).
 *
 * The rules compare share counts (signal.targetPosition vs position.quantity),
 * so the normalized target is turned into shares with the position sizer,
 * the same calculation the pipeline does after the gate. A hold (target equal
 * to the current position) has nothing to decide and is not evaluated.
 *
 * Every evaluation that runs is recorded (rules/recorder: rule_evaluations,
 * and rule_blocks for a veto). This stage never throws.
 *
 * Switch: hookup.h3_rules in config/system.yaml (false = stage skipped).
 */

const hookup = require('../core/hookup');
const runtime = require('./runtime');
const engine = require('./engine');
const exitGuard = require('./exit-guard');
const scoping = require('./scoping');
const recorder = require('./recorder');
const rulesContext = require('./context');

let positionSizer = null;
function getSizer() {
  if (!positionSizer) positionSizer = require('../risk/position-sizer');
  return positionSizer;
}

/**
 * Share target the rules see.
 */
function shareTarget(context, signal) {
  const current = context.position?.quantity || 0;
  const n = signal.normalizedTarget;
  if (n === 0) return { targetPosition: 0, source: 'flat' };
  try {
    const sizing = getSizer().calculate(context, signal);
    if (sizing && sizing.valid !== false && Number.isFinite(sizing.targetShares)) {
      return { targetPosition: sizing.targetShares || 0, source: 'sizer' };
    }
  } catch (err) { /* fall through */ }
  // Sizer could not size (no equity): judge by direction only.
  if (current === 0) return { targetPosition: Math.sign(n), source: 'direction' };
  if (Math.sign(n) !== Math.sign(current)) return { targetPosition: Math.sign(n), source: 'direction' };
  return { targetPosition: current, source: 'direction' };
}

function summarize(r) {
  return {
    vetoed: r.vetoed,
    vetoingRules: (r.vetoingRules || []).map(v => ({ id: v.id, reason: v.reason, detail: v.detail })),
    passingRules: (r.passingRules || []).map(p => p.id),
    skippedRules: (r.skippedRules || []).map(s => ({ id: s.id, reason: s.reason })),
    logOnlyVetoes: (r.logOnlyVetoes || []).map(v => ({ id: v.id, reason: v.reason, detail: v.detail })),
    erroredRules: (r.erroredRules || []).map(e => ({ id: e.id, error: e.error })),
    exitGuardApplied: r.exitGuardApplied || false,
    exitGuardReason: r.exitGuardReason || null,
    bypassedRules: r.bypassedRules || false,
    rulesEvaluated: r.rulesEvaluated,
    evaluationMs: r.evaluationMs
  };
}

/**
 * Fail-closed result for entries when the rules cannot be evaluated;
 * still permits any move toward flat.
 */
function failClosed(ruleSignal, ruleCtx, reason, detail) {
  const base = {
    vetoed: true,
    permitted: false,
    rulesEvaluated: 0,
    vetoingRules: [{ id: 'rules-runtime', version: '0', reason, detail }],
    passingRules: [],
    skippedRules: [],
    evaluationMs: 0
  };
  return exitGuard.applyExitGuard(base, ruleSignal, ruleCtx);
}

function record(context, signal, ruleSignal, ruleCtx, result, evaluationId) {
  try {
    recorder.recordEvaluation({
      signalId: evaluationId || `rules-${Date.now()}`,
      instanceId: context.instanceId,
      symbol: context.symbol,
      direction: scoping.getSignalDirection(ruleSignal, ruleCtx) || 'none',
      normalizedTarget: signal.normalizedTarget,
      timestamp: ruleCtx.timestamp,
      barOpenTime: context.barTimestamp || null,
      priceAtBlock: context.lastPriceCents || null,
      evaluationResult: result
    });
    return true;
  } catch (err) {
    console.error(`[Rules] could not record evaluation for ${context.instanceId}: ${err.message}`);
    return false;
  }
}

/**
 * Evaluate the rules for one signal.
 *
 * @param {Object} context - pipeline context
 * @param {Object} signal - strategy signal ({ normalizedTarget, reason, ... })
 * @param {Object} [options]
 * @param {string} [options.evaluationId] - pipeline evaluation id (recorded as signal id)
 * @returns {Object} { ran, permitted, skipped?, targetPosition, currentPosition, result? }
 */
function check(context, signal, options = {}) {
  const currentPosition = context.position?.quantity || 0;

  if (!hookup.isEnabled('h3_rules')) {
    return { ran: false, permitted: true, skipped: 'hookup_off', currentPosition };
  }

  let ruleSignal;
  let ruleCtx;
  let target;
  try {
    target = shareTarget(context, signal);
    if (target.targetPosition === currentPosition) {
      return { ran: false, permitted: true, skipped: 'no_change', targetPosition: target.targetPosition, currentPosition };
    }
    ruleSignal = {
      targetPosition: target.targetPosition,
      normalizedTarget: signal.normalizedTarget,
      reason: signal.reason,
      source: signal.source,
      emergency: signal.emergency === true
    };

    runtime.ensureLoaded();
    ruleCtx = rulesContext.build(context, runtime.getSessionSettings());

    let result;
    if (!runtime.isReady()) {
      result = failClosed(ruleSignal, ruleCtx, 'rules_not_ready', { errors: runtime.getStatus().errors });
    } else {
      const eff = runtime.forInstance(context.instanceId);
      result = engine.evaluate(ruleSignal, ruleCtx, eff.paramOverrides, { rules: eff.rules });
    }

    const recorded = record(context, signal, ruleSignal, ruleCtx, result, options.evaluationId);
    return {
      ran: true,
      permitted: result.permitted !== false && !result.vetoed,
      targetPosition: target.targetPosition,
      targetSource: target.source,
      currentPosition,
      missingContext: ruleCtx.missing,
      recorded,
      result: summarize(result)
    };
  } catch (err) {
    // Never throw into the pipeline: an exception there would also stop exits.
    console.error(`[Rules] stage error for ${context.instanceId}: ${err.message}`);
    const sig = ruleSignal || { targetPosition: target ? target.targetPosition : (signal.normalizedTarget === 0 ? 0 : Math.sign(signal.normalizedTarget || 0)) };
    const ctx = ruleCtx || context;
    const result = failClosed(sig, ctx, 'rules_stage_error', { error: err.message });
    return {
      ran: true,
      permitted: !result.vetoed,
      error: err.message,
      targetPosition: sig.targetPosition,
      currentPosition,
      result: summarize(result)
    };
  }
}

function _setPositionSizer(s) {
  positionSizer = s;
}

module.exports = {
  check,
  shareTarget,
  _setPositionSizer
};
