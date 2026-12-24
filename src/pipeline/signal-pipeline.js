'use strict';

/**
 * Signal Pipeline - Phase 9.1
 *
 * THIN: Calls stages in order, no business logic.
 * The pipeline is a pure orchestrator.
 *
 * Signal Flow:
 * 1. Context Builder - assembles bars, position, account state
 * 2. Assay (signal source) - emits normalized target (-1.0 to +1.0)
 * 2b. Rules (optional, Hookup H3.5) - may veto an entry; never an exit
 * 3. Risk Gate - one real check (trading mode)
 * 4. Position Sizer - real formula converts target to shares
 * 5. Intent Translator - flat→long handling
 * 6. Order Builder - constructs bracket order
 * 7. Order Manager - journal, submit, track
 *
 * Standing Constraint 3: Risk gate → broker submission is one synchronous call stack.
 * Standing Constraint 5: Every pipeline stage fails closed.
 */

const clock = require('../core/clock');
const decisionLog = require('../logging/decision-log');

/**
 * Log decision to decision log.
 */
function logDecision(result) {
  decisionLog.log({
    accountId: result.accountId,
    evaluationId: result.evaluationId,
    instanceId: result.instanceId,
    conId: result.conId,
    symbol: result.symbol,
    barTimestamp: result.barTimestamp,
    outcome: result.outcome,
    stages: result.stages,
    error: result.error,
    orderIds: result.stages.submission ? result.stages.submission.orderIds : undefined,
    ruleVerdicts: result.stages.rules && result.stages.rules.result ? result.stages.rules.result : undefined,
    durationMs: result.durationMs
  });
}

/**
 * Generate unique evaluation ID.
 */
function generateEvaluationId() {
  const timestamp = clock.now();
  const random = Math.random().toString(36).substring(2, 8);
  return `eval-${timestamp}-${random}`;
}

/**
 * Create a pipeline with its own stages and instance (Hookup H7.1). Every
 * strategy instance gets one, so instances cannot overwrite each other.
 *
 * @param {Object} [initialStages] - Same as init(); omit to init later
 * @returns {Object} { init, reset, evaluate, getStatus }
 */
function create(initialStages) {
  // Pipeline stages (injected to avoid circular deps)
  let contextBuilder = null;
  let signalSource = null;
  let rulesStage = null;
  let riskGate = null;
  let positionSizer = null;
  let intentTranslator = null;
  let orderBuilder = null;
  let orderManager = null;

  // Pipeline state
  let initialized = false;
  let instanceId = null;

  /**
   * Initialize the pipeline with stages.
   *
   * @param {Object} stages - Pipeline stage modules
   * @param {string} stages.instanceId - Strategy instance ID
   */
  function init(stages) {
    if (!stages.instanceId) {
      throw new Error('instanceId is required');
    }

    instanceId = stages.instanceId;
    contextBuilder = stages.contextBuilder;
    signalSource = stages.signalSource;
    rulesStage = stages.rulesStage || null;
    riskGate = stages.riskGate;
    positionSizer = stages.positionSizer;
    intentTranslator = stages.intentTranslator;
    orderBuilder = stages.orderBuilder;
    orderManager = stages.orderManager;

    initialized = true;
  }

  /**
   * Reset the pipeline (for testing).
   */
  function reset() {
    initialized = false;
    instanceId = null;
    contextBuilder = null;
    signalSource = null;
    rulesStage = null;
    riskGate = null;
    positionSizer = null;
    intentTranslator = null;
    orderBuilder = null;
    orderManager = null;
  }

  /**
   * Execute one pipeline evaluation.
   *
   * This is the synchronous call stack from signal to order submission.
   * Fails closed at every stage.
   *
   * @param {Object} params - Evaluation parameters
   * @param {string} params.symbol - Symbol to evaluate
   * @param {number} params.conId - Contract ID
   * @param {number} params.barTimestamp - Closed bar timestamp
   * @returns {Object} Pipeline result
   */
  function evaluate({ symbol, conId, barTimestamp, bar }) {
    if (!initialized) {
      throw new Error('Pipeline not initialized');
    }

    const evaluationId = generateEvaluationId();
    const startTime = clock.now();

    // Result accumulator
    const result = {
      evaluationId,
      instanceId,
      symbol,
      conId,
      barTimestamp,
      startedAt: startTime,
      stages: {},
      outcome: null,
      error: null
    };

    try {
      // Stage 1: Build context
      const context = buildContext(symbol, conId, barTimestamp, bar);
      result.accountId = context.accountId;
      result.stages.context = { success: true, timestamp: clock.now() };

      // Stage 2: Get signal (normalized target)
      const signal = getSignal(context);
      result.stages.signal = {
        success: true,
        normalizedTarget: signal.normalizedTarget,
        reason: signal.reason,
        timestamp: clock.now()
      };

      // No signal = no action, but still log
      if (signal.normalizedTarget === null || signal.normalizedTarget === undefined) {
        result.outcome = 'no_signal';
        result.stages.signal.noSignal = true;
        logDecision(result);
        return result;
      }

      // Flat and staying flat with nothing working: nothing to decide. (The
      // gate would otherwise size a zero target and report a block.)
      if (signal.normalizedTarget === 0 &&
          (context.position?.quantity || 0) === 0 &&
          (context.pendingQuantity || 0) === 0) {
        result.outcome = 'no_position_change';
        logDecision(result);
        return result;
      }

      // Stage 2b: Rules (Hookup H3.5). Vetoes entries only; exits always pass.
      if (rulesStage) {
        const rules = rulesStage.check(context, signal, { evaluationId });
        result.stages.rules = { success: true, ...rules, timestamp: clock.now() };
        if (!rules.permitted) {
          result.outcome = 'blocked_by_rules';
          logDecision(result);
          return result;
        }
      }

      // Stage 3: Risk gate check
      const gateResult = checkRiskGate(context, signal);
      result.stages.riskGate = {
        success: true,
        passed: gateResult.passed,
        checks: gateResult.checks,
        timestamp: clock.now()
      };

      if (!gateResult.passed && /^Delta is zero/.test(gateResult.blockReason || '')) {
        // Already at target (e.g. holding with the share cap reached): not a block.
        result.outcome = 'no_position_change';
        logDecision(result);
        return result;
      }

      if (!gateResult.passed) {
        result.outcome = 'blocked_by_risk_gate';
        result.stages.riskGate.blockReason = gateResult.blockReason;
        logDecision(result);
        return result;
      }

      // Stage 4: Position sizing
      const sizing = calculateSize(context, signal);
      result.stages.sizing = {
        success: true,
        normalizedTarget: signal.normalizedTarget,
        targetShares: sizing.targetShares,
        currentShares: sizing.currentShares,
        deltaShares: sizing.deltaShares,
        timestamp: clock.now()
      };

      // No delta = no action
      if (sizing.deltaShares === 0) {
        result.outcome = 'no_position_change';
        logDecision(result);
        return result;
      }

      // Stage 5: Translate intent
      const intent = translateIntent(context, sizing);
      result.stages.intent = {
        success: true,
        action: intent.action,
        quantity: intent.quantity,
        timestamp: clock.now()
      };

      // Stage 6: Build orders (bracket)
      const orders = buildOrders(context, intent, signal);
      result.stages.orderBuild = {
        success: true,
        orderCount: orders.length,
        timestamp: clock.now()
      };

      // Stage 7: Submit to order manager
      const submission = submitOrders(orders, context);
      result.stages.submission = {
        success: submission.submitted === true,
        submitted: submission.submitted === true,
        reason: submission.reason || null,
        error: submission.error || null,
        clientOrderId: submission.clientOrderId || null,
        orderIds: orders.map(o => o.clientOrderId),
        timestamp: clock.now()
      };

      if (submission.submitted) {
        result.outcome = 'orders_submitted';
        result.clientOrderId = submission.clientOrderId;
      } else {
        // order_in_flight | cancelling_protective | rejected_at_adapter | no_orders
        result.outcome = submission.reason || 'not_submitted';
        result.clientOrderId = submission.clientOrderId || null;
        if (submission.error) result.error = submission.error;
      }

    } catch (err) {
      // Fail closed - error is logged but pipeline stops
      result.outcome = 'error';
      result.error = err.message;
      result.errorStack = err.stack;
    }

    result.completedAt = clock.now();
    result.durationMs = result.completedAt - startTime;

    // Log every evaluation
    logDecision(result);

    return result;
  }

  /**
   * Stage 1: Build context for evaluation.
   */
  function buildContext(symbol, conId, barTimestamp, bar) {
    if (!contextBuilder) {
      throw new Error('contextBuilder not configured');
    }
    return contextBuilder.build({ symbol, conId, barTimestamp, instanceId, bar });
  }

  /**
   * Stage 2: Get signal from signal source.
   */
  function getSignal(context) {
    if (!signalSource) {
      throw new Error('signalSource not configured');
    }
    return signalSource.evaluate(context);
  }

  /**
   * Stage 3: Check risk gate.
   */
  function checkRiskGate(context, signal) {
    if (!riskGate) {
      throw new Error('riskGate not configured');
    }
    return riskGate.check(context, signal);
  }

  /**
   * Stage 4: Calculate position size.
   */
  function calculateSize(context, signal) {
    if (!positionSizer) {
      throw new Error('positionSizer not configured');
    }
    return positionSizer.calculate(context, signal);
  }

  /**
   * Stage 5: Translate intent.
   */
  function translateIntent(context, sizing) {
    if (!intentTranslator) {
      throw new Error('intentTranslator not configured');
    }
    return intentTranslator.translate(context, sizing);
  }

  /**
   * Stage 6: Build orders.
   */
  function buildOrders(context, intent, signal) {
    if (!orderBuilder) {
      throw new Error('orderBuilder not configured');
    }
    return orderBuilder.build(context, intent, signal);
  }

  /**
   * Stage 7: Submit orders.
   */
  function submitOrders(orders, context) {
    if (!orderManager) {
      throw new Error('orderManager not configured');
    }
    return orderManager.submit(orders, context);
  }

  /**
   * Get pipeline status.
   */
  function getStatus() {
    return {
      initialized,
      instanceId,
      hasContextBuilder: contextBuilder !== null,
      hasSignalSource: signalSource !== null,
      hasRulesStage: rulesStage !== null,
      hasRiskGate: riskGate !== null,
      hasPositionSizer: positionSizer !== null,
      hasIntentTranslator: intentTranslator !== null,
      hasOrderBuilder: orderBuilder !== null,
      hasOrderManager: orderManager !== null
    };
  }

  if (initialStages) init(initialStages);
  return { init, reset, evaluate, getStatus };
}

// One shared pipeline for callers that use this module directly.
module.exports = { create, ...create() };
