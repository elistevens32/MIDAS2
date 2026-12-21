'use strict';

/**
 * Control Service - Phase 16.3/16.4
 *
 * Shared control functions called by BOTH UI and Telegram.
 * NO divergent implementations. Single source of truth.
 *
 * CRITICAL:
 * - Every control action logged with who and when
 * - Kill switch flattens REAL paper positions
 * - All actions go through this service
 */

const db = require('../core/db');
const clock = require('../core/clock');
const killSwitch = require('../safety/kill-switch');
const tradingModes = require('../safety/trading-modes');

// Control sources
const CONTROL_SOURCE = Object.freeze({
  UI: 'ui',
  TELEGRAM: 'telegram',
  API: 'api',
  SYSTEM: 'system'
});

// Action types
const ACTION_TYPE = Object.freeze({
  KILL_SWITCH: 'kill_switch',
  MODE_CHANGE: 'mode_change',
  CLEAR_ALERTS: 'clear_alerts',
  INSTANCE_ENABLE: 'instance_enable',
  INSTANCE_DISABLE: 'instance_disable',
  CONFIG_RELOAD: 'config_reload',
  MANUAL_RECONCILE: 'manual_reconcile'
});

// Module state
let instanceStates = new Map(); // instanceId -> { enabled, lastChange, changedBy }
let configReloader = null;
let reconciler = null;

/**
 * Initialize control service.
 *
 * @param {Object} options - Options
 * @param {Function} [options.configReloader] - Function to reload config
 * @param {Function} [options.reconciler] - Function to trigger reconciliation
 */
function init(options = {}) {
  if (options.configReloader) {
    configReloader = options.configReloader;
  }
  if (options.reconciler) {
    reconciler = options.reconciler;
  }
}

/**
 * Reset module state (for testing).
 */
function reset() {
  instanceStates.clear();
  configReloader = null;
  reconciler = null;
}

/**
 * Log a control action.
 *
 * @param {Object} params - Action parameters
 * @param {string} params.action - Action type
 * @param {string} params.source - Control source (ui, telegram, api)
 * @param {string} params.user - Who triggered (username, chat ID, etc.)
 * @param {Object} [params.detail] - Additional details
 */
function logAction({ action, source, user, detail = {} }) {
  const now = clock.now();

  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [
    'control_action',
    'control-service',
    JSON.stringify({
      action,
      controlSource: source,
      user,
      detail,
      timestamp: now
    }),
    now
  ]);
}

/**
 * Trigger kill switch.
 *
 * CRITICAL: This flattens REAL paper positions.
 *
 * @param {Object} params - Parameters
 * @param {string} params.source - Control source
 * @param {string} params.user - Who triggered
 * @param {string} params.reason - Why triggered
 * @returns {Promise<Object>} Result
 */
async function triggerKillSwitch({ source, user, reason }) {
  // Log the action FIRST
  logAction({
    action: ACTION_TYPE.KILL_SWITCH,
    source,
    user,
    detail: { reason }
  });

  // Make sure the kill switch acts on the real order path (idempotent)
  const killSwitchWiring = require('../safety/kill-switch-wiring');
  if (!killSwitchWiring.isWired()) killSwitchWiring.wire();

  // Trigger kill switch
  const triggerResult = killSwitch.trigger({
    triggeredBy: `${source}:${user}`,
    reason
  });

  if (!triggerResult.activated) {
    return {
      success: false,
      reason: triggerResult.reason,
      currentState: triggerResult.currentState
    };
  }

  // Run to completion
  const completionResult = await killSwitch.runToCompletion({ wait: true });

  return {
    success: completionResult.success,
    state: completionResult.state,
    stepResults: completionResult.stepResults,
    iterations: completionResult.iterations
  };
}

/**
 * Change trading mode.
 *
 * @param {Object} params - Parameters
 * @param {string} params.source - Control source
 * @param {string} params.user - Who triggered
 * @param {string} params.newMode - New trading mode
 * @param {string} [params.reason] - Why changing
 * @returns {Object} Result
 */
function changeMode({ source, user, newMode, reason = 'manual change' }) {
  const previousMode = tradingModes.getMode();

  // Log the action
  logAction({
    action: ACTION_TYPE.MODE_CHANGE,
    source,
    user,
    detail: { previousMode, newMode, reason }
  });

  // Change mode
  const result = tradingModes.setMode(newMode, {
    changedBy: `${source}:${user}`,
    reason
  });

  return {
    success: result.success !== false,
    previousMode,
    newMode,
    result
  };
}

/**
 * Clear alerts.
 *
 * @param {Object} params - Parameters
 * @param {string} params.source - Control source
 * @param {string} params.user - Who triggered
 * @param {string} [params.alertKey] - Specific alert key to clear (or all)
 * @returns {Object} Result
 */
function clearAlerts({ source, user, alertKey = null }) {
  // Log the action
  logAction({
    action: ACTION_TYPE.CLEAR_ALERTS,
    source,
    user,
    detail: { alertKey: alertKey || 'all' }
  });

  const now = clock.now();

  // Clear alerts in outbox
  let result;
  if (alertKey) {
    result = db.run(`
      UPDATE outbox
      SET cleared_at = ?
      WHERE alert_key = ? AND cleared_at IS NULL
    `, [now, alertKey]);
  } else {
    result = db.run(`
      UPDATE outbox
      SET cleared_at = ?
      WHERE cleared_at IS NULL
    `, [now]);
  }

  return {
    success: true,
    cleared: result.changes
  };
}

/**
 * Enable an instance.
 *
 * @param {Object} params - Parameters
 * @param {string} params.source - Control source
 * @param {string} params.user - Who triggered
 * @param {string} params.instanceId - Instance to enable
 * @returns {Object} Result
 */
function enableInstance({ source, user, instanceId }) {
  // Log the action
  logAction({
    action: ACTION_TYPE.INSTANCE_ENABLE,
    source,
    user,
    detail: { instanceId }
  });

  const now = clock.now();
  const previous = instanceStates.get(instanceId);

  instanceStates.set(instanceId, {
    enabled: true,
    lastChange: now,
    changedBy: `${source}:${user}`
  });

  return {
    success: true,
    instanceId,
    enabled: true,
    previouslyEnabled: previous ? previous.enabled : undefined
  };
}

/**
 * Disable an instance.
 *
 * @param {Object} params - Parameters
 * @param {string} params.source - Control source
 * @param {string} params.user - Who triggered
 * @param {string} params.instanceId - Instance to disable
 * @returns {Object} Result
 */
function disableInstance({ source, user, instanceId }) {
  // Log the action
  logAction({
    action: ACTION_TYPE.INSTANCE_DISABLE,
    source,
    user,
    detail: { instanceId }
  });

  const now = clock.now();
  const previous = instanceStates.get(instanceId);

  instanceStates.set(instanceId, {
    enabled: false,
    lastChange: now,
    changedBy: `${source}:${user}`
  });

  return {
    success: true,
    instanceId,
    enabled: false,
    previouslyEnabled: previous ? previous.enabled : undefined
  };
}

/**
 * Check if an instance is enabled.
 *
 * @param {string} instanceId - Instance ID
 * @returns {boolean} True if enabled (default: true)
 */
function isInstanceEnabled(instanceId) {
  const state = instanceStates.get(instanceId);
  return state ? state.enabled : true; // Default enabled
}

/**
 * Get instance state.
 *
 * @param {string} instanceId - Instance ID
 * @returns {Object|null} Instance state or null
 */
function getInstanceState(instanceId) {
  return instanceStates.get(instanceId) || null;
}

/**
 * Get all instance states.
 *
 * @returns {Object} Map of instance states
 */
function getAllInstanceStates() {
  const result = {};
  for (const [id, state] of instanceStates) {
    result[id] = { ...state };
  }
  return result;
}

/**
 * Reload configuration.
 *
 * @param {Object} params - Parameters
 * @param {string} params.source - Control source
 * @param {string} params.user - Who triggered
 * @returns {Promise<Object>} Result
 */
async function reloadConfig({ source, user }) {
  // Log the action
  logAction({
    action: ACTION_TYPE.CONFIG_RELOAD,
    source,
    user,
    detail: {}
  });

  if (!configReloader) {
    return {
      success: false,
      reason: 'no_reloader_configured'
    };
  }

  try {
    const result = await configReloader();
    return {
      success: true,
      result
    };
  } catch (err) {
    return {
      success: false,
      error: err.message
    };
  }
}

/**
 * Trigger manual reconciliation.
 *
 * @param {Object} params - Parameters
 * @param {string} params.source - Control source
 * @param {string} params.user - Who triggered
 * @returns {Promise<Object>} Result
 */
async function triggerReconcile({ source, user }) {
  // Log the action
  logAction({
    action: ACTION_TYPE.MANUAL_RECONCILE,
    source,
    user,
    detail: {}
  });

  if (!reconciler) {
    return {
      success: false,
      reason: 'no_reconciler_configured'
    };
  }

  try {
    const result = await reconciler();
    return {
      success: true,
      result
    };
  } catch (err) {
    return {
      success: false,
      error: err.message
    };
  }
}

/**
 * Get control action history.
 *
 * @param {Object} options - Options
 * @param {number} [options.limit=50] - Max entries
 * @param {string} [options.action] - Filter by action type
 * @param {string} [options.source] - Filter by source
 * @returns {Array} Action history
 */
function getActionHistory({ limit = 50, action = null, source = null } = {}) {
  let query = `
    SELECT *
    FROM events
    WHERE type = 'control_action'
  `;
  const params = [];

  if (action) {
    query += ` AND json_extract(detail, '$.action') = ?`;
    params.push(action);
  }

  if (source) {
    query += ` AND json_extract(detail, '$.controlSource') = ?`;
    params.push(source);
  }

  query += ` ORDER BY created_at DESC LIMIT ?`;
  params.push(limit);

  const rows = db.query(query, params);

  return rows.map(row => ({
    id: row.id,
    createdAt: row.created_at,
    ...JSON.parse(row.detail)
  }));
}

/**
 * Get current system state for controls.
 *
 * @returns {Object} Current state
 */
function getCurrentState() {
  return {
    tradingMode: tradingModes.getMode(),
    killSwitchState: killSwitch.getState(),
    killSwitchActive: killSwitch.isActive(),
    instances: getAllInstanceStates(),
    timestamp: clock.now()
  };
}

module.exports = {
  // Lifecycle
  init,
  reset,

  // Control actions
  triggerKillSwitch,
  changeMode,
  clearAlerts,
  enableInstance,
  disableInstance,
  reloadConfig,
  triggerReconcile,

  // Instance state
  isInstanceEnabled,
  getInstanceState,
  getAllInstanceStates,

  // History and state
  getActionHistory,
  getCurrentState,
  logAction,

  // Constants
  CONTROL_SOURCE,
  ACTION_TYPE
};
