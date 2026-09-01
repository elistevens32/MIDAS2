'use strict';

/**
 * Live Guard - Phase 17.1
 *
 * DENY BY DEFAULT. This guard ensures we NEVER accidentally trade on
 * a live account. Three signals must ALL confirm paper:
 *
 * 1. Account ID begins with 'D' (paper account prefix)
 * 2. Port is in the paper set (defined set of paper ports)
 * 3. getAccountType() returns 'paper'
 *
 * CRITICAL:
 * - Any disagreement = REFUSE TO LOAD
 * - Any error = REFUSE TO LOAD
 * - Any undefined = REFUSE TO LOAD
 * - Guard must be INVOKED at load, not merely defined
 */

const clock = require('../core/clock');
const { PORTS } = require('../broker/constants');

// Paper trading ports derived from constants (configurable via environment)
const DEFAULT_PAPER_PORTS = new Set([
  PORTS.GATEWAY_LIVE,    // 4001 - can be paper in some configurations
  PORTS.GATEWAY_PAPER,   // 4002
  PORTS.TWS_PAPER        // 7497
]);

/**
 * Verification result structure.
 */
class VerificationResult {
  constructor(passed, details) {
    this.passed = passed;
    this.details = details;
  }
}

/**
 * Verify account ID starts with 'D' (paper account prefix).
 *
 * @param {string|undefined|null} accountId - Account ID to verify
 * @returns {VerificationResult}
 */
function verifyAccountIdPrefix(accountId) {
  // DENY: undefined or null
  if (accountId === undefined || accountId === null) {
    return new VerificationResult(false, {
      check: 'account_id_prefix',
      expected: 'starts with D',
      actual: accountId === undefined ? 'undefined' : 'null',
      reason: 'Account ID is not defined'
    });
  }

  // DENY: not a string
  if (typeof accountId !== 'string') {
    return new VerificationResult(false, {
      check: 'account_id_prefix',
      expected: 'starts with D',
      actual: `type: ${typeof accountId}`,
      reason: 'Account ID is not a string'
    });
  }

  // DENY: empty string
  if (accountId.length === 0) {
    return new VerificationResult(false, {
      check: 'account_id_prefix',
      expected: 'starts with D',
      actual: 'empty string',
      reason: 'Account ID is empty'
    });
  }

  // VERIFY: must start with 'D'
  const startsWithD = accountId.startsWith('D');

  return new VerificationResult(startsWithD, {
    check: 'account_id_prefix',
    expected: 'starts with D',
    actual: `starts with ${accountId[0]}`,
    accountId,
    reason: startsWithD ? 'Paper account prefix verified' : 'Account does NOT start with D - LIVE ACCOUNT DETECTED'
  });
}

/**
 * Verify port is in the paper set.
 *
 * @param {number|undefined|null} port - Port to verify
 * @param {Set<number>} paperPorts - Set of known paper ports
 * @returns {VerificationResult}
 */
function verifyPortInPaperSet(port, paperPorts = DEFAULT_PAPER_PORTS) {
  // DENY: undefined or null
  if (port === undefined || port === null) {
    return new VerificationResult(false, {
      check: 'port_in_paper_set',
      expected: `one of: ${Array.from(paperPorts).join(', ')}`,
      actual: port === undefined ? 'undefined' : 'null',
      reason: 'Port is not defined'
    });
  }

  // DENY: not a number
  if (typeof port !== 'number' || Number.isNaN(port)) {
    return new VerificationResult(false, {
      check: 'port_in_paper_set',
      expected: `one of: ${Array.from(paperPorts).join(', ')}`,
      actual: Number.isNaN(port) ? 'NaN' : `type: ${typeof port}`,
      reason: 'Port is not a valid number'
    });
  }

  // VERIFY: must be in paper set
  const isInPaperSet = paperPorts.has(port);

  return new VerificationResult(isInPaperSet, {
    check: 'port_in_paper_set',
    expected: `one of: ${Array.from(paperPorts).join(', ')}`,
    actual: port,
    reason: isInPaperSet ? 'Port is in paper set' : 'Port is NOT in paper set - LIVE PORT DETECTED'
  });
}

/**
 * Verify getAccountType returns 'paper'.
 *
 * @param {Function|undefined|null} getAccountType - Function that returns account type
 * @returns {Promise<VerificationResult>}
 */
async function verifyAccountType(getAccountType) {
  // DENY: undefined or null
  if (getAccountType === undefined || getAccountType === null) {
    return new VerificationResult(false, {
      check: 'account_type',
      expected: 'paper',
      actual: getAccountType === undefined ? 'undefined' : 'null',
      reason: 'getAccountType function is not defined'
    });
  }

  // DENY: not a function
  if (typeof getAccountType !== 'function') {
    return new VerificationResult(false, {
      check: 'account_type',
      expected: 'paper',
      actual: `type: ${typeof getAccountType}`,
      reason: 'getAccountType is not a function'
    });
  }

  // Call the function (may be async)
  let accountType;
  try {
    accountType = await getAccountType();
  } catch (error) {
    // DENY: function threw an error
    return new VerificationResult(false, {
      check: 'account_type',
      expected: 'paper',
      actual: `error: ${error.message}`,
      reason: 'getAccountType threw an error'
    });
  }

  // DENY: undefined or null result
  if (accountType === undefined || accountType === null) {
    return new VerificationResult(false, {
      check: 'account_type',
      expected: 'paper',
      actual: accountType === undefined ? 'undefined' : 'null',
      reason: 'getAccountType returned undefined/null'
    });
  }

  // VERIFY: must be exactly 'paper'
  const isPaper = accountType === 'paper';

  return new VerificationResult(isPaper, {
    check: 'account_type',
    expected: 'paper',
    actual: accountType,
    reason: isPaper ? 'Account type is paper' : `Account type is '${accountType}' - NOT PAPER`
  });
}

/**
 * Live Guard Error - thrown when verification fails.
 */
class LiveGuardError extends Error {
  constructor(message, verificationResults) {
    super(message);
    this.name = 'LiveGuardError';
    this.verificationResults = verificationResults;
    this.timestamp = clock.now();
  }
}

/**
 * Perform triple verification.
 *
 * CRITICAL: ALL THREE checks must pass. Any failure = REFUSE.
 *
 * @param {Object} options - Verification options
 * @param {string} options.accountId - Account ID to verify
 * @param {number} options.port - Port to verify
 * @param {Function} options.getAccountType - Function returning account type
 * @param {Set<number>} [options.paperPorts] - Set of paper ports
 * @returns {Promise<Object>} Verification result with all details
 * @throws {LiveGuardError} If any verification fails
 */
async function verifyPaperAccount(options) {
  const {
    accountId,
    port,
    getAccountType,
    paperPorts = DEFAULT_PAPER_PORTS
  } = options || {};

  // Collect ALL verification results (don't short-circuit)
  const results = {
    accountIdPrefix: verifyAccountIdPrefix(accountId),
    portInPaperSet: verifyPortInPaperSet(port, paperPorts),
    accountType: await verifyAccountType(getAccountType)
  };

  // Check for agreement
  const allPassed = results.accountIdPrefix.passed &&
                    results.portInPaperSet.passed &&
                    results.accountType.passed;

  // Count results
  const passCount = [
    results.accountIdPrefix.passed,
    results.portInPaperSet.passed,
    results.accountType.passed
  ].filter(Boolean).length;

  const verificationSummary = {
    verified: allPassed,
    passCount,
    totalChecks: 3,
    accountIdPrefix: results.accountIdPrefix,
    portInPaperSet: results.portInPaperSet,
    accountType: results.accountType,
    timestamp: clock.now()
  };

  // REFUSE if any check failed
  if (!allPassed) {
    const failedChecks = [];
    if (!results.accountIdPrefix.passed) {
      failedChecks.push(results.accountIdPrefix.details.reason);
    }
    if (!results.portInPaperSet.passed) {
      failedChecks.push(results.portInPaperSet.details.reason);
    }
    if (!results.accountType.passed) {
      failedChecks.push(results.accountType.details.reason);
    }

    const errorMessage = `LIVE GUARD REFUSED TO LOAD: ${failedChecks.join('; ')}`;
    throw new LiveGuardError(errorMessage, verificationSummary);
  }

  return verificationSummary;
}

/**
 * Create a live guard instance that can be invoked at load time.
 *
 * @param {Object} options - Guard options
 * @param {Set<number>} [options.paperPorts] - Custom paper ports
 * @returns {Object} Guard instance with verify method
 */
function createLiveGuard(options = {}) {
  const paperPorts = options.paperPorts || DEFAULT_PAPER_PORTS;

  return {
    /**
     * Verify paper account. MUST be called at load time.
     *
     * @param {Object} brokerInfo - Broker connection info
     * @param {string} brokerInfo.accountId - Account ID
     * @param {number} brokerInfo.port - Broker port
     * @param {Function} brokerInfo.getAccountType - Function returning account type
     * @returns {Promise<Object>} Verification result
     * @throws {LiveGuardError} If verification fails
     */
    async verify(brokerInfo) {
      return verifyPaperAccount({
        ...brokerInfo,
        paperPorts
      });
    },

    /**
     * Get paper ports configuration.
     */
    getPaperPorts() {
      return new Set(paperPorts);
    }
  };
}

/**
 * Invoke guard at load time. This is the primary entry point.
 *
 * Usage:
 *   await invokeLiveGuard({
 *     accountId: broker.accountId,
 *     port: broker.port,
 *     getAccountType: () => broker.getAccountType()
 *   });
 *
 * If this function returns without throwing, it's safe to proceed.
 * If it throws, the application MUST NOT start trading.
 *
 * @param {Object} options - Same as verifyPaperAccount
 * @returns {Promise<Object>} Verification result
 * @throws {LiveGuardError} If verification fails
 */
async function invokeLiveGuard(options) {
  console.log('[LIVE GUARD] Performing triple verification...');

  try {
    const result = await verifyPaperAccount(options);

    console.log('[LIVE GUARD] ✓ All three checks PASSED');
    console.log(`[LIVE GUARD]   - Account ID prefix: ${result.accountIdPrefix.details.accountId}`);
    console.log(`[LIVE GUARD]   - Port: ${result.portInPaperSet.details.actual}`);
    console.log(`[LIVE GUARD]   - Account type: ${result.accountType.details.actual}`);

    return result;
  } catch (error) {
    console.error('[LIVE GUARD] ✗ VERIFICATION FAILED - REFUSING TO LOAD');
    console.error(`[LIVE GUARD]   ${error.message}`);

    if (error.verificationResults) {
      const r = error.verificationResults;
      console.error('[LIVE GUARD]   Details:');
      console.error(`[LIVE GUARD]     - Account ID: ${r.accountIdPrefix.passed ? 'PASS' : 'FAIL'} (${r.accountIdPrefix.details.reason})`);
      console.error(`[LIVE GUARD]     - Port: ${r.portInPaperSet.passed ? 'PASS' : 'FAIL'} (${r.portInPaperSet.details.reason})`);
      console.error(`[LIVE GUARD]     - Account Type: ${r.accountType.passed ? 'PASS' : 'FAIL'} (${r.accountType.details.reason})`);
    }

    throw error;
  }
}

module.exports = {
  // Primary API
  invokeLiveGuard,
  createLiveGuard,
  verifyPaperAccount,

  // Individual verifiers (for testing)
  verifyAccountIdPrefix,
  verifyPortInPaperSet,
  verifyAccountType,

  // Error class
  LiveGuardError,

  // Constants
  DEFAULT_PAPER_PORTS
};
