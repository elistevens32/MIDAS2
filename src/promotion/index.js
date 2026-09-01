'use strict';

/**
 * Promotion Module - Phase 9
 *
 * Exports all promotion workflow components.
 *
 * Design principle: ASYMMETRIC FRICTION
 * - Promoting takes ceremony (criteria check, typed confirmation)
 * - Demoting is instant (one click, no criteria, always available)
 */

const criteriaChecker = require('./criteria-checker');
const rampEnforcer = require('./ramp-enforcer');
const promotionWorkflow = require('./promotion-workflow');
const autoDemotion = require('./auto-demotion');
const globalKill = require('./global-kill');
const notifications = require('./notifications');

/**
 * Initialize promotion tables.
 * Should be called during application startup.
 */
function init() {
  promotionWorkflow.ensurePromotionEventsTable();
  globalKill.ensureGlobalKillEventsTable();
}

module.exports = {
  // Module initialization
  init,

  // Phase 9.1 - Criteria checking
  criteriaChecker,
  checkCriteria: criteriaChecker.checkCriteria,
  formatCriteriaSummary: criteriaChecker.formatSummary,

  // Phase 9.2 - Ramp enforcement
  rampEnforcer,
  applyRampCap: rampEnforcer.applyRampCap,
  getRampStatus: rampEnforcer.getRampStatus,
  decrementRampSession: rampEnforcer.decrementSession,
  decrementAllRampSessions: rampEnforcer.decrementAllSessions,

  // Phase 9.3, 9.4 - Promotion/Demotion workflow
  promotionWorkflow,
  beginPromotion: promotionWorkflow.beginPromotion,
  completePromotion: promotionWorkflow.completePromotion,
  demote: promotionWorkflow.demote,
  getPromotionStatus: promotionWorkflow.getStatus,
  getPromotedInstances: promotionWorkflow.getPromotedInstances,
  getPromotionHistory: promotionWorkflow.getHistory,

  // Phase 9.5 - Auto-demotion
  autoDemotion,
  checkAutoDemotionTriggers: autoDemotion.checkTriggers,
  executeAutoDemotion: autoDemotion.executeIfTriggered,
  checkAllPromotedForDemotion: autoDemotion.checkAllPromoted,
  onFill: autoDemotion.onFill,
  onCircuitTrip: autoDemotion.onCircuitTrip,

  // Phase 9.6 - Global kill
  globalKill,
  executeGlobalKill: globalKill.execute,
  executeGlobalKillWithConfirmation: globalKill.executeWithConfirmation,
  getGlobalKillStatus: globalKill.getStatus,

  // Phase 9.7 - Notifications
  notifications,
  notifyPromotion: notifications.notifyPromotion,
  notifyDemotion: notifications.notifyDemotion,
  notifyAutoDemotion: notifications.notifyAutoDemotion,
  notifyGlobalKill: notifications.notifyGlobalKill,
  notifyRampComplete: notifications.notifyRampComplete
};
