'use strict';

/**
 * Pipeline Stages — Control Strategy Verification
 *
 * The twenty stages a signal passes through, and therefore
 * every place a cycle can die. Used by:
 * - control_cycles.failure_stage
 * - control_cycle_events.stage
 * - Diagnostic page funnel
 *
 * When cycle 47 fails, failure_stage tells you which one in under ten seconds.
 */

const PIPELINE_STAGES = Object.freeze({
  // Bar arrival and context
  BAR_CLOSE: 'bar_close',
  CONTEXT_BUILDER: 'context_builder',

  // Strategy evaluation
  STRATEGY_EVALUATE: 'strategy_evaluate',

  // Pre-order checks
  RULES: 'rules',
  RISK_GATE: 'risk_gate',
  SIZER: 'sizer',
  RESERVATION: 'reservation',

  // Order construction
  INTENT_TRANSLATOR: 'intent_translator',
  ORDER_BUILDER: 'order_builder',
  BRACKET_VALIDATOR: 'bracket_validator',

  // Order submission
  JOURNAL: 'journal',
  PACER: 'pacer',
  BROKER_SUBMIT: 'broker_submit',

  // Order lifecycle
  ACK: 'ack',
  FILL: 'fill',

  // Post-fill
  POSITION_UPDATE: 'position_update',
  TRIPWIRE_ARM: 'tripwire_arm',
  COMMISSION: 'commission',
  SLIPPAGE: 'slippage',
  DECISION_LOG: 'decision_log'
});

/**
 * Ordered list for funnel display
 */
const PIPELINE_STAGES_ORDERED = Object.freeze([
  PIPELINE_STAGES.BAR_CLOSE,
  PIPELINE_STAGES.CONTEXT_BUILDER,
  PIPELINE_STAGES.STRATEGY_EVALUATE,
  PIPELINE_STAGES.RULES,
  PIPELINE_STAGES.RISK_GATE,
  PIPELINE_STAGES.SIZER,
  PIPELINE_STAGES.RESERVATION,
  PIPELINE_STAGES.INTENT_TRANSLATOR,
  PIPELINE_STAGES.ORDER_BUILDER,
  PIPELINE_STAGES.BRACKET_VALIDATOR,
  PIPELINE_STAGES.JOURNAL,
  PIPELINE_STAGES.PACER,
  PIPELINE_STAGES.BROKER_SUBMIT,
  PIPELINE_STAGES.ACK,
  PIPELINE_STAGES.FILL,
  PIPELINE_STAGES.POSITION_UPDATE,
  PIPELINE_STAGES.TRIPWIRE_ARM,
  PIPELINE_STAGES.COMMISSION,
  PIPELINE_STAGES.SLIPPAGE,
  PIPELINE_STAGES.DECISION_LOG
]);

/**
 * Stage descriptions for UI
 */
const PIPELINE_STAGE_DESCRIPTIONS = Object.freeze({
  [PIPELINE_STAGES.BAR_CLOSE]: 'Bar data received from market',
  [PIPELINE_STAGES.CONTEXT_BUILDER]: 'Context assembled for strategy',
  [PIPELINE_STAGES.STRATEGY_EVALUATE]: 'Strategy produced a signal',
  [PIPELINE_STAGES.RULES]: 'Signal passed rule checks',
  [PIPELINE_STAGES.RISK_GATE]: 'Signal passed risk gate',
  [PIPELINE_STAGES.SIZER]: 'Position size calculated',
  [PIPELINE_STAGES.RESERVATION]: 'Exposure reserved in ledger',
  [PIPELINE_STAGES.INTENT_TRANSLATOR]: 'Intent translated to orders',
  [PIPELINE_STAGES.ORDER_BUILDER]: 'Order constructed',
  [PIPELINE_STAGES.BRACKET_VALIDATOR]: 'Bracket order validated',
  [PIPELINE_STAGES.JOURNAL]: 'Order journaled to database',
  [PIPELINE_STAGES.PACER]: 'Order queued for submission',
  [PIPELINE_STAGES.BROKER_SUBMIT]: 'Order submitted to broker',
  [PIPELINE_STAGES.ACK]: 'Order acknowledged by broker',
  [PIPELINE_STAGES.FILL]: 'Order filled',
  [PIPELINE_STAGES.POSITION_UPDATE]: 'Position tracker updated',
  [PIPELINE_STAGES.TRIPWIRE_ARM]: 'Stop/target tripwires armed',
  [PIPELINE_STAGES.COMMISSION]: 'Commission report received',
  [PIPELINE_STAGES.SLIPPAGE]: 'Slippage calculated and recorded',
  [PIPELINE_STAGES.DECISION_LOG]: 'Decision logged for attribution'
});

module.exports = {
  PIPELINE_STAGES,
  PIPELINE_STAGES_ORDERED,
  PIPELINE_STAGE_DESCRIPTIONS
};
