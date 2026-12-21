'use strict';

/**
 * Trading Mode Policy - Phase 8.1
 *
 * Loads per-detector response configuration from config/trading-mode-policy.yaml.
 * Each detector's response is configurable: alert | reduce_only | wind_down.
 *
 * Default for all detectors: 'alert'
 * Only two detectors default to 'reduce_only':
 * - stale_market_data
 * - genuine_reconciliation_break
 */

const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');
const enforcer = require('../triage/enforcer');

// Valid responses for any detector
const VALID_RESPONSES = Object.freeze(['alert', 'reduce_only', 'wind_down']);

// Default policies - see Specifications §14
// Only two conditions trigger reduce_only by default
const DEFAULT_POLICIES = Object.freeze({
  // The two that trigger reduce_only
  stale_market_data: 'reduce_only',
  genuine_reconciliation_break: 'reduce_only',

  // All others default to alert
  connection_lost: 'alert',
  reconnect_failed: 'alert',
  order_rejected: 'alert',
  fill_mismatch: 'alert',
  position_mismatch_timing: 'alert',
  cash_mismatch: 'alert',
  gateway_restart: 'alert',
  queue_depth_exceeded: 'alert',
  consecutive_errors: 'alert',
  journal_ambiguity: 'alert',
  naked_position: 'alert',
  protective_order_stuck: 'alert',
  kill_switch_failed: 'alert',
  pacer_backlog: 'alert'
});

let loadedPolicies = null;
let configDir = null;

/**
 * Initialize with config directory.
 *
 * @param {string} dir - Config directory path
 */
function init(dir) {
  configDir = dir;
  loadedPolicies = null;
}

/**
 * Load policies from config file.
 * Falls back to defaults for any missing keys.
 *
 * @returns {Object} Map of detector -> response
 */
function loadPolicies() {
  let configPolicies = {};

  // Try to load from config file if configDir is set
  if (configDir) {
    const configPath = path.join(configDir, 'trading-mode-policy.yaml');
    if (fs.existsSync(configPath)) {
      try {
        const content = fs.readFileSync(configPath, 'utf8');
        const parsed = yaml.load(content);
        configPolicies = (parsed && parsed.detectors) || {};
      } catch (err) {
        console.error(`[trading-mode-policy] Failed to load config: ${err.message}`);
      }
    }
  }

  // Validate and merge with defaults
  const policies = { ...DEFAULT_POLICIES };

  for (const [detector, response] of Object.entries(configPolicies)) {
    if (!VALID_RESPONSES.includes(response)) {
      console.error(
        `[trading-mode-policy] Invalid response '${response}' for detector '${detector}'. ` +
        `Must be one of: ${VALID_RESPONSES.join(', ')}. Using default.`
      );
      continue;
    }

    policies[detector] = response;
  }

  loadedPolicies = policies;
  return policies;
}

/**
 * Get the configured response for a detector.
 *
 * @param {string} detectorId - The detector identifier
 * @returns {string} Response: 'alert', 'reduce_only', or 'wind_down'
 */
function getResponse(detectorId) {
  if (!loadedPolicies) {
    loadPolicies();
  }

  // Return configured response or default to 'alert'
  return loadedPolicies[detectorId] || 'alert';
}

/**
 * Apply the policy for a detector event.
 *
 * If the policy is 'alert', this returns without raising a cause.
 * If the policy is 'reduce_only' or 'wind_down', this raises the appropriate cause.
 *
 * @param {Object} params - Event parameters
 * @param {string} params.detectorId - The detector identifier
 * @param {string} params.detail - Human-readable description
 * @param {string} params.clearCondition - What must be true to clear
 * @returns {Object} Result with response and any cause raised
 */
function applyPolicy({ detectorId, detail, clearCondition }) {
  const response = getResponse(detectorId);

  if (response === 'alert') {
    return {
      response: 'alert',
      causeRaised: false,
      detectorId
    };
  }

  // Raise a cause for reduce_only or wind_down
  // The detectorId IS the cause_key (e.g., 'stale_market_data')
  // Tier/scope come from the registry, not the policy
  try {
    const result = enforcer.raiseModeCause(detectorId, {
      detail,
      clearCondition
    });

    return {
      response,
      causeRaised: result.wasRaised,
      cause: result.cause,
      detectorId
    };
  } catch (err) {
    // If cause_key not in registry, log error but don't crash
    console.error(`[TradingModePolicy] Failed to raise cause for ${detectorId}:`, err.message);
    return {
      response,
      causeRaised: false,
      error: err.message,
      detectorId
    };
  }
}

/**
 * Get all configured policies.
 *
 * @returns {Object} Map of detector -> response
 */
function getAllPolicies() {
  if (!loadedPolicies) {
    loadPolicies();
  }

  return { ...loadedPolicies };
}

/**
 * Check if a detector will trigger a mode change.
 *
 * @param {string} detectorId - The detector identifier
 * @returns {boolean} True if detector triggers reduce_only or wind_down
 */
function willTriggerModeChange(detectorId) {
  const response = getResponse(detectorId);
  return response !== 'alert';
}

/**
 * Reload policies from config.
 * Called when config is reloaded.
 */
function reloadPolicies() {
  loadedPolicies = null;
  return loadPolicies();
}

/**
 * Get default policies (for documentation/reference).
 *
 * @returns {Object} Default policies
 */
function getDefaultPolicies() {
  return { ...DEFAULT_POLICIES };
}

module.exports = {
  init,
  loadPolicies,
  reloadPolicies,
  getResponse,
  applyPolicy,
  getAllPolicies,
  willTriggerModeChange,
  getDefaultPolicies,
  VALID_RESPONSES,
  DEFAULT_POLICIES
};
