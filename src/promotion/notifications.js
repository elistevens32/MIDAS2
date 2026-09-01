'use strict';

/**
 * Promotion Notifications - Phase 9.7
 *
 * Telegram notifications for promotion/demotion/auto-demotion events.
 *
 * Uses the existing notification router with appropriate severities:
 * - Promotion: info
 * - Demotion: warning
 * - Auto-demotion: error
 * - Global kill: critical
 */

const router = require('../notifications/router');
const logger = require('../core/logger');
const clock = require('../core/clock');

/**
 * Alert key prefixes for deduplication.
 */
const AlertKeys = {
  PROMOTED: 'promotion:promoted',
  DEMOTED: 'promotion:demoted',
  AUTO_DEMOTED: 'promotion:auto_demoted',
  GLOBAL_KILL: 'promotion:global_kill',
  RAMP_COMPLETE: 'promotion:ramp_complete',
  CRITERIA_FAILED: 'promotion:criteria_failed'
};

/**
 * Format an instance identifier for messages.
 *
 * @param {string} instanceId - Instance ID
 * @param {string} [strategyName] - Strategy name
 * @returns {string} Formatted identifier
 */
function formatInstance(instanceId, strategyName) {
  if (strategyName) {
    return `${strategyName} (${instanceId})`;
  }
  return instanceId;
}

/**
 * Notify about a successful promotion.
 *
 * @param {Object} data - Promotion data
 * @param {string} data.instanceId - Instance ID
 * @param {string} data.accountId - Account ID
 * @param {string} [data.strategyName] - Strategy name
 * @param {string} [data.promotedBy] - Who promoted
 * @param {number} [data.rampSessions] - Ramp session count
 */
function notifyPromotion(data) {
  const { instanceId, accountId, strategyName, promotedBy, rampSessions } = data;

  const instanceStr = formatInstance(instanceId, strategyName);
  let text = `PROMOTED: ${instanceStr}\n`;
  text += `Account: ${accountId}\n`;

  if (promotedBy) {
    text += `By: ${promotedBy}\n`;
  }

  if (rampSessions) {
    text += `Ramp: ${rampSessions} sessions at reduced size`;
  }

  sendNotification({
    alertKey: `${AlertKeys.PROMOTED}:${instanceId}`,
    text,
    severity: 'info'
  });

  logger.info('promotion-notifications', {
    msg: 'Promotion notification sent',
    instanceId,
    accountId
  });
}

/**
 * Notify about a manual demotion.
 *
 * @param {Object} data - Demotion data
 * @param {string} data.instanceId - Instance ID
 * @param {string} data.accountId - Account ID
 * @param {string} [data.strategyName] - Strategy name
 * @param {string} [data.demotedBy] - Who demoted
 * @param {string} [data.reason] - Demotion reason
 */
function notifyDemotion(data) {
  const { instanceId, accountId, strategyName, demotedBy, reason } = data;

  const instanceStr = formatInstance(instanceId, strategyName);
  let text = `DEMOTED: ${instanceStr}\n`;
  text += `Account: ${accountId}\n`;

  if (demotedBy) {
    text += `By: ${demotedBy}\n`;
  }

  if (reason) {
    text += `Reason: ${reason}`;
  }

  sendNotification({
    alertKey: `${AlertKeys.DEMOTED}:${instanceId}`,
    text,
    severity: 'warning'
  });

  logger.info('promotion-notifications', {
    msg: 'Demotion notification sent',
    instanceId,
    accountId
  });
}

/**
 * Notify about an auto-demotion.
 *
 * @param {Object} data - Auto-demotion data
 * @param {string} data.instanceId - Instance ID
 * @param {string} data.accountId - Account ID
 * @param {string} [data.strategyName] - Strategy name
 * @param {string} data.trigger - Trigger that fired
 * @param {Object} [data.triggerDetails] - Details about the trigger
 */
function notifyAutoDemotion(data) {
  const { instanceId, accountId, strategyName, trigger, triggerDetails } = data;

  const instanceStr = formatInstance(instanceId, strategyName);
  let text = `AUTO-DEMOTED: ${instanceStr}\n`;
  text += `Account: ${accountId}\n`;
  text += `Trigger: ${trigger}\n`;

  if (triggerDetails && triggerDetails.message) {
    text += `Detail: ${triggerDetails.message}`;
  }

  sendNotification({
    alertKey: `${AlertKeys.AUTO_DEMOTED}:${instanceId}`,
    text,
    severity: 'error'
  });

  logger.warn('promotion-notifications', {
    msg: 'Auto-demotion notification sent',
    instanceId,
    accountId,
    trigger
  });
}

/**
 * Notify about a global kill event.
 *
 * @param {Object} data - Global kill data
 * @param {string} [data.killedBy] - Who triggered the kill
 * @param {string} [data.reason] - Reason for the kill
 * @param {number} data.instancesDemoted - Count of demoted instances
 * @param {number} [data.instancesFailed] - Count of failed demotions
 */
function notifyGlobalKill(data) {
  const { killedBy, reason, instancesDemoted, instancesFailed } = data;

  let text = 'GLOBAL KILL EXECUTED\n';
  text += `Instances demoted: ${instancesDemoted}\n`;

  if (instancesFailed && instancesFailed > 0) {
    text += `Failures: ${instancesFailed}\n`;
  }

  if (killedBy) {
    text += `By: ${killedBy}\n`;
  }

  if (reason) {
    text += `Reason: ${reason}`;
  }

  sendNotification({
    alertKey: `${AlertKeys.GLOBAL_KILL}:${clock.now()}`,
    text,
    severity: 'critical'
  });

  logger.warn('promotion-notifications', {
    msg: 'Global kill notification sent',
    instancesDemoted,
    killedBy
  });
}

/**
 * Notify about ramp completion.
 *
 * @param {Object} data - Ramp completion data
 * @param {string} data.instanceId - Instance ID
 * @param {string} data.accountId - Account ID
 * @param {string} [data.strategyName] - Strategy name
 */
function notifyRampComplete(data) {
  const { instanceId, accountId, strategyName } = data;

  const instanceStr = formatInstance(instanceId, strategyName);
  const text = `RAMP COMPLETE: ${instanceStr}\n` +
               `Account: ${accountId}\n` +
               `Now trading at full size`;

  sendNotification({
    alertKey: `${AlertKeys.RAMP_COMPLETE}:${instanceId}`,
    text,
    severity: 'info'
  });

  logger.info('promotion-notifications', {
    msg: 'Ramp complete notification sent',
    instanceId,
    accountId
  });
}

/**
 * Notify about a failed promotion attempt (criteria not met).
 *
 * @param {Object} data - Failure data
 * @param {string} data.instanceId - Instance ID
 * @param {string} data.accountId - Account ID
 * @param {string} [data.strategyName] - Strategy name
 * @param {Array} data.failures - List of failed criteria
 */
function notifyPromotionFailed(data) {
  const { instanceId, accountId, strategyName, failures } = data;

  const instanceStr = formatInstance(instanceId, strategyName);
  let text = `PROMOTION REFUSED: ${instanceStr}\n`;
  text += `Account: ${accountId}\n`;
  text += 'Failed criteria:\n';

  for (const failure of failures) {
    text += `  - ${failure.criterion}: ${failure.message}\n`;
  }

  sendNotification({
    alertKey: `${AlertKeys.CRITERIA_FAILED}:${instanceId}`,
    text,
    severity: 'warning'
  });

  logger.info('promotion-notifications', {
    msg: 'Promotion failed notification sent',
    instanceId,
    accountId,
    failedCriteria: failures.map(f => f.criterion)
  });
}

/**
 * Send a notification through the router.
 *
 * @param {Object} alert - Alert data
 * @returns {Object} Routing result
 */
function sendNotification(alert) {
  try {
    return router.route(alert);
  } catch (err) {
    logger.error('promotion-notifications', {
      msg: 'Failed to send notification',
      alertKey: alert.alertKey,
      error: err.message
    });
    return { queued: false, error: err.message };
  }
}

module.exports = {
  AlertKeys,
  notifyPromotion,
  notifyDemotion,
  notifyAutoDemotion,
  notifyGlobalKill,
  notifyRampComplete,
  notifyPromotionFailed
};
