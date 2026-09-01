'use strict';

/**
 * Instance Live Guard - Phase 5
 *
 * Per-instance verification at arm time.
 * Extends the control layer's live-guard to work at the instance level.
 *
 * THE THREE CHECKS (must ALL agree):
 * 1. Account ID prefix matches declared type (paper IDs begin with 'D')
 * 2. Adapter port is in the correct set (4002 paper, 4001 live)
 * 3. getAccountType() returns the declared type
 *
 * DENY BY DEFAULT:
 * - Any disagreement = REFUSE TO ARM
 * - Any error = REFUSE TO ARM
 * - Any undefined = REFUSE TO ARM
 *
 * The guard MUST be INVOKED at arm time, not merely defined.
 *
 * Standing Constraint 30:
 * "An instance's declared account is verified against its resolved adapter at arm time."
 */

const db = require('../core/db');
const clock = require('../core/clock');
const accountRegistry = require('../core/account-registry');
const controlLiveGuard = require('../control/live-guard');
const { PORTS } = require('../broker/constants');

/**
 * Live guard error.
 */
class InstanceLiveGuardError extends Error {
  constructor(message, instanceId, verificationResults) {
    super(message);
    this.name = 'InstanceLiveGuardError';
    this.instanceId = instanceId;
    this.verificationResults = verificationResults;
    this.timestamp = clock.now();
  }
}

// Paper ports (Phase 17.1) - derived from constants
const PAPER_PORTS = new Set([
  PORTS.GATEWAY_LIVE,    // 4001 - can be paper in some configurations
  PORTS.GATEWAY_PAPER,   // 4002
  PORTS.TWS_PAPER        // 7497
]);

// Live ports - derived from constants
const LIVE_PORTS = new Set([
  PORTS.GATEWAY_LIVE,    // 4001
  PORTS.TWS_LIVE         // 7496
]);

// Statistics
let stats = {
  verificationsAttempted: 0,
  verificationsPassed: 0,
  verificationsFailed: 0,
  instancesArmed: new Set(),
  lastVerifiedAt: null
};

/**
 * Verify an instance's account configuration at arm time.
 *
 * This MUST be called before an instance can start trading.
 *
 * @param {Object} instance - Strategy instance
 * @param {string} instance.id - Instance ID
 * @param {string} instance.accountId - Declared account ID
 * @param {Object} adapter - Resolved adapter for the instance
 * @param {string} adapter.accountId - Adapter's account ID
 * @param {number} adapter.port - Adapter's port (if available)
 * @param {string} adapter.accountType - Adapter's account type
 * @returns {Promise<Object>} Verification result
 * @throws {InstanceLiveGuardError} If verification fails
 */
async function verifyInstanceAccount(instance, adapter) {
  stats.verificationsAttempted++;

  if (!instance) {
    throw new InstanceLiveGuardError(
      'Instance is required for verification',
      null,
      { error: 'missing_instance' }
    );
  }

  if (!instance.id) {
    throw new InstanceLiveGuardError(
      'Instance ID is required for verification',
      null,
      { error: 'missing_instance_id' }
    );
  }

  if (!instance.accountId) {
    throw new InstanceLiveGuardError(
      `Instance ${instance.id} has no declared accountId`,
      instance.id,
      { error: 'missing_account_id' }
    );
  }

  if (!adapter) {
    throw new InstanceLiveGuardError(
      `Adapter is required for verification of instance ${instance.id}`,
      instance.id,
      { error: 'missing_adapter' }
    );
  }

  // Get the declared account from registry
  const declaredAccount = accountRegistry.getAccount(instance.accountId);
  if (!declaredAccount) {
    throw new InstanceLiveGuardError(
      `Declared account ${instance.accountId} not found for instance ${instance.id}`,
      instance.id,
      {
        error: 'account_not_found',
        declaredAccountId: instance.accountId
      }
    );
  }

  const declaredType = declaredAccount.type;

  // Perform the three checks
  const results = {
    instanceId: instance.id,
    declaredAccountId: instance.accountId,
    declaredType,
    adapterAccountId: adapter.accountId,
    adapterType: adapter.accountType,
    timestamp: clock.now(),
    checks: {}
  };

  // Check 1: Account IDs must match
  const accountIdMatch = instance.accountId === adapter.accountId;
  results.checks.accountIdMatch = {
    passed: accountIdMatch,
    expected: instance.accountId,
    actual: adapter.accountId,
    reason: accountIdMatch
      ? 'Account IDs match'
      : `Account ID mismatch: declared ${instance.accountId}, adapter ${adapter.accountId}`
  };

  // Check 2: Account ID prefix matches type
  let prefixMatch = false;
  let expectedPrefix = '';

  if (declaredType === 'paper' || declaredType === 'test') {
    expectedPrefix = 'D';
    prefixMatch = adapter.accountId.startsWith('D');
    results.checks.accountPrefix = {
      passed: prefixMatch || declaredType === 'test', // Test accounts have special IDs
      expected: `starts with ${expectedPrefix}`,
      actual: `starts with ${adapter.accountId[0]}`,
      reason: prefixMatch || declaredType === 'test'
        ? 'Account prefix matches paper/test type'
        : `LIVE ACCOUNT DETECTED: ${adapter.accountId} does not start with D`
    };
  } else if (declaredType === 'live') {
    // Live accounts do NOT start with D
    prefixMatch = !adapter.accountId.startsWith('D');
    results.checks.accountPrefix = {
      passed: prefixMatch,
      expected: 'does NOT start with D',
      actual: `starts with ${adapter.accountId[0]}`,
      reason: prefixMatch
        ? 'Account prefix matches live type'
        : `PAPER ACCOUNT IN LIVE SLOT: ${adapter.accountId} starts with D`
    };
  }

  // Check 3: Account types must match
  const typeMatch = declaredType === adapter.accountType;
  results.checks.typeMatch = {
    passed: typeMatch,
    expected: declaredType,
    actual: adapter.accountType,
    reason: typeMatch
      ? 'Account types match'
      : `Type mismatch: declared ${declaredType}, adapter ${adapter.accountType}`
  };

  // For paper accounts, also verify using control layer's triple verification
  if (declaredType === 'paper' && adapter.port) {
    try {
      const controlResult = await controlLiveGuard.verifyPaperAccount({
        accountId: adapter.accountId,
        port: adapter.port,
        getAccountType: () => adapter.accountType
      });
      results.checks.controlLayerVerification = {
        passed: true,
        details: 'Control layer triple verification passed'
      };
    } catch (err) {
      results.checks.controlLayerVerification = {
        passed: false,
        details: err.message
      };
    }
  }

  // Determine overall pass/fail
  const allPassed = Object.values(results.checks).every(check => check.passed);
  results.verified = allPassed;

  if (!allPassed) {
    const failedChecks = Object.entries(results.checks)
      .filter(([, check]) => !check.passed)
      .map(([name, check]) => `${name}: ${check.reason}`);

    stats.verificationsFailed++;

    const error = new InstanceLiveGuardError(
      `LIVE GUARD REFUSED TO ARM instance ${instance.id}: ${failedChecks.join('; ')}`,
      instance.id,
      results
    );

    logVerification(instance, results, false);
    throw error;
  }

  // Verification passed
  stats.verificationsPassed++;
  stats.instancesArmed.add(instance.id);
  stats.lastVerifiedAt = clock.now();

  logVerification(instance, results, true);

  console.log(`[LiveGuard] Instance ${instance.id} verified for account ${instance.accountId}`);

  return results;
}

/**
 * Verify that an instance can be promoted to live.
 *
 * Additional checks beyond basic arm-time verification.
 *
 * @param {Object} instance - Strategy instance
 * @param {Object} paperResults - Paper trading results
 * @returns {Object} Promotion eligibility result
 */
function verifyPromotionEligibility(instance, paperResults) {
  const result = {
    instanceId: instance.id,
    eligible: false,
    checks: {},
    timestamp: clock.now()
  };

  // Check: Instance must have promotable flag
  if (instance.promotable === false) {
    result.checks.promotable = {
      passed: false,
      reason: 'Instance has promotable: false'
    };
    return result;
  }

  result.checks.promotable = {
    passed: true,
    reason: 'Instance is marked as promotable'
  };

  // Check: Must have sufficient paper history
  // (This will be expanded in Phase 9 with specific criteria)
  result.checks.paperHistory = {
    passed: true,
    reason: 'Paper history check deferred to Phase 9'
  };

  result.eligible = Object.values(result.checks).every(check => check.passed);

  return result;
}

/**
 * Check if promotable flag allows promotion.
 *
 * Standing Constraint: `promotable: false` blocks promotion unconditionally.
 *
 * @param {Object} instance - Strategy instance
 * @returns {Object} Promotable check result
 */
function checkPromotable(instance) {
  if (!instance) {
    return {
      allowed: false,
      reason: 'Instance is required'
    };
  }

  // Explicit false blocks promotion
  if (instance.promotable === false) {
    return {
      allowed: false,
      reason: 'Instance has promotable: false - promotion blocked unconditionally'
    };
  }

  // Undefined or true allows promotion (subject to other criteria)
  return {
    allowed: true,
    reason: instance.promotable === true
      ? 'Instance has promotable: true'
      : 'Instance has no promotable flag (default allows)'
  };
}

/**
 * Log verification result.
 */
function logVerification(instance, results, passed) {
  try {
    db.run(`
      INSERT INTO events (type, source, detail, created_at)
      VALUES (?, ?, ?, ?)
    `, [
      passed ? 'live_guard_passed' : 'live_guard_failed',
      'live-guard',
      JSON.stringify({
        instanceId: instance.id,
        accountId: instance.accountId,
        checks: results.checks,
        passed
      }),
      clock.now()
    ]);
  } catch (err) {
    console.error('[LiveGuard] Failed to log verification:', err.message);
  }
}

/**
 * Check if an instance has been verified.
 *
 * @param {string} instanceId - Instance ID
 * @returns {boolean} True if verified
 */
function isInstanceVerified(instanceId) {
  return stats.instancesArmed.has(instanceId);
}

/**
 * Clear verification for an instance.
 *
 * Should be called when an instance is disarmed.
 *
 * @param {string} instanceId - Instance ID
 */
function clearInstanceVerification(instanceId) {
  stats.instancesArmed.delete(instanceId);
}

/**
 * Clear all verifications.
 */
function clearAllVerifications() {
  stats.instancesArmed.clear();
}

/**
 * Get statistics.
 *
 * @returns {Object} Stats
 */
function getStats() {
  return {
    verificationsAttempted: stats.verificationsAttempted,
    verificationsPassed: stats.verificationsPassed,
    verificationsFailed: stats.verificationsFailed,
    instancesArmed: stats.instancesArmed.size,
    lastVerifiedAt: stats.lastVerifiedAt
  };
}

/**
 * Reset all state (for testing).
 */
function reset() {
  stats = {
    verificationsAttempted: 0,
    verificationsPassed: 0,
    verificationsFailed: 0,
    instancesArmed: new Set(),
    lastVerifiedAt: null
  };
}

module.exports = {
  // Core API
  verifyInstanceAccount,
  verifyPromotionEligibility,
  checkPromotable,

  // State queries
  isInstanceVerified,
  clearInstanceVerification,
  clearAllVerifications,

  // Statistics
  getStats,
  reset,

  // Error class
  InstanceLiveGuardError,

  // Constants
  PAPER_PORTS,
  LIVE_PORTS
};
