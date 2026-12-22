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
 *
 * Hookup Plan V2, H1.5: every detector raises its cause through
 * applyPolicy(), never through the enforcer directly. The policy decides
 * WHETHER a cause is raised (alert = logged only); the triage registry still
 * decides tier and scope. checkAgainstRegistry() reports policies the
 * registry would not honour (e.g. reduce_only for a tier 1 cause).
 * Switch: hookup.h1_policy. Off = every detector raises its cause as it did
 * before H1.5 (straight to the enforcer).
 */

const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');
const enforcer = require('../triage/enforcer');
const registry = require('../triage/registry');
const hookup = require('../core/hookup');

const DEFAULT_CONFIG_DIR = path.join(__dirname, '..', '..', 'config');
const TIER_FOR_RESPONSE = Object.freeze({ reduce_only: 2, wind_down: 3 });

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
  pacer_backlog: 'alert',

  // Raised straight to the enforcer (reduce_only) before H1.5; routed
  // through the policy since, with the same response, so nothing got weaker.
  stale_account_data: 'reduce_only',
  market_data_delayed: 'reduce_only',

  // Hookup H1.8: disk almost full (registry PERS-010)
  disk_space_critical: 'reduce_only'
});

let loadedPolicies = null;
let configDir = DEFAULT_CONFIG_DIR;

/**
 * Initialize with config directory.
 *
 * @param {string} dir - Config directory path
 */
function init(dir) {
  configDir = dir || DEFAULT_CONFIG_DIR;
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
function applyPolicy({ detectorId, detail, clearCondition, resource = null, sourceModule = null }) {
  // Switched off: behave as before H1.5 (raise straight through the enforcer).
  if (!(hookup.isEnabled('h1') && hookup.isEnabled('h1_policy'))) {
    const result = enforcer.raiseModeCause(detectorId, { detail, clearCondition, resource, sourceModule });
    return { response: 'bypassed', causeRaised: result.wasRaised, cause: result.cause, detectorId };
  }

  const response = getResponse(detectorId);

  if (response === 'alert') {
    recordAlertOnly({ detectorId, detail, resource, sourceModule });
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
      clearCondition,
      resource,
      sourceModule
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
 * A detector fired but its policy is 'alert': keep a record, change no mode.
 */
function recordAlertOnly({ detectorId, detail, resource, sourceModule }) {
  try {
    const db = require('../core/db');
    const clock = require('../core/clock');
    db.run('INSERT INTO events (type, source, detail, created_at) VALUES (?, ?, ?, ?)', [
      'policy_alert', sourceModule || 'trading-mode-policy',
      JSON.stringify({ detectorId, resource, detail }), clock.now()
    ]);
  } catch (err) {
    // Recording is best effort (no database in some unit tests)
  }
}

/**
 * Policies the triage registry would not carry out: the cause is not
 * catalogued, or its tier gives a different mode than the policy asks for.
 *
 * @returns {Array<{detectorId, response, problem}>}
 */
function checkAgainstRegistry() {
  const problems = [];
  for (const [detectorId, response] of Object.entries(getAllPolicies())) {
    if (response === 'alert') continue;
    const entry = registry.lookup(detectorId);
    if (!entry) {
      problems.push({ detectorId, response, problem: 'not in the triage registry' });
    } else if (entry.tier !== TIER_FOR_RESPONSE[response]) {
      problems.push({ detectorId, response, problem: `registry tier ${entry.tier} does not give ${response}` });
    }
  }
  return problems;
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
  checkAgainstRegistry,
  VALID_RESPONSES,
  DEFAULT_POLICIES
};
